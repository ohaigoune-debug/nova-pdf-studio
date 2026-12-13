import Foundation
import AVFoundation
import UIKit
import Observation

enum VideoQuality: String, CaseIterable, Identifiable {
    case hd1080 = "1080p", uhd4K = "4K"
    var id: String { rawValue }
    var preset: AVCaptureSession.Preset { self == .uhd4K ? .hd4K3840x2160 : .hd1920x1080 }
}

/// Camera capture (front/back, 1080p/4K, external microphones) writing a fragmented .mov,
/// so a call, a crash or a full disk never loses what was already recorded.
@MainActor
@Observable
final class VideoRecorder: NSObject {
    enum Status: Equatable { case idle, configuring, ready, recording, finishing, failed(String) }

    private(set) var status: Status = .idle
    private(set) var position: AVCaptureDevice.Position = .front
    private(set) var activeQuality: VideoQuality = .hd1080
    private(set) var elapsed: TimeInterval = 0
    private(set) var supports4K: [AVCaptureDevice.Position: Bool] = [:]
    private(set) var wasInterrupted = false

    @ObservationIgnored let session = AVCaptureSession()
    @ObservationIgnored private let queue = DispatchQueue(label: "nova.capture")
    @ObservationIgnored private let output = AVCaptureMovieFileOutput()
    @ObservationIgnored private var videoInput: AVCaptureDeviceInput?
    @ObservationIgnored private var audioInput: AVCaptureDeviceInput?
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var finishContinuation: CheckedContinuation<(URL, Bool), Never>?
    @ObservationIgnored private var markerURL: URL?
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    static func requestCamera() async -> Bool {
        await AVCaptureDevice.requestAccess(for: .video)
    }

    func configure(position: AVCaptureDevice.Position, quality: VideoQuality) async {
        status = .configuring
        let result: Result<VideoQuality, Error> = await withCheckedContinuation { c in
            queue.async { [session, output] in
                do {
                    try AudioSessionManager.configureForRecording(video: true)
                    session.beginConfiguration()
                    defer { session.commitConfiguration() }
                    session.automaticallyConfiguresApplicationAudioSession = false
                    session.inputs.forEach { session.removeInput($0) }
                    guard let cam = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: position) else {
                        throw NSError(domain: "Nova", code: 10, userInfo: [NSLocalizedDescriptionKey: "الكاميرا غير متاحة"])
                    }
                    let vIn = try AVCaptureDeviceInput(device: cam)
                    guard session.canAddInput(vIn) else { throw NSError(domain: "Nova", code: 11) }
                    session.addInput(vIn)
                    if let mic = AVCaptureDevice.default(for: .audio), let aIn = try? AVCaptureDeviceInput(device: mic), session.canAddInput(aIn) {
                        session.addInput(aIn)
                    }
                    if !session.outputs.contains(output), session.canAddOutput(output) { session.addOutput(output) }
                    output.movieFragmentInterval = CMTime(seconds: 2, preferredTimescale: 600)
                    var q = quality
                    if q == .uhd4K, !session.canSetSessionPreset(q.preset) { q = .hd1080 }
                    if session.canSetSessionPreset(q.preset) { session.sessionPreset = q.preset } else { session.sessionPreset = .high }
                    try? cam.lockForConfiguration()
                    if cam.activeFormat.videoSupportedFrameRateRanges.contains(where: { $0.maxFrameRate >= 30 }) {
                        cam.activeVideoMinFrameDuration = CMTime(value: 1, timescale: 30)
                        cam.activeVideoMaxFrameDuration = CMTime(value: 1, timescale: 30)
                    }
                    if cam.isFocusModeSupported(.continuousAutoFocus) { cam.focusMode = .continuousAutoFocus }
                    if cam.isExposureModeSupported(.continuousAutoExposure) { cam.exposureMode = .continuousAutoExposure }
                    cam.unlockForConfiguration()
                    if let conn = output.connection(with: .video) {
                        if conn.isVideoStabilizationSupported { conn.preferredVideoStabilizationMode = .standard }
                        if output.availableVideoCodecTypes.contains(.hevc) {
                            output.setOutputSettings([AVVideoCodecKey: AVVideoCodecType.hevc], for: conn)
                        }
                    }
                    c.resume(returning: .success(q))
                } catch {
                    c.resume(returning: .failure(error))
                }
            }
        }
        switch result {
        case .success(let q):
            self.position = position
            self.activeQuality = q
            supports4K[position] = (q == .uhd4K) || supports4K[position] == true
            startRunning()
            status = .ready
            observeInterruptions()
        case .failure(let e):
            status = .failed(e.localizedDescription)
        }
    }

    private func startRunning() {
        queue.async { [session] in if !session.isRunning { session.startRunning() } }
    }

    func stopRunning() {
        removeObservers()
        queue.async { [session] in if session.isRunning { session.stopRunning() } }
    }

    func switchCamera(quality: VideoQuality) async {
        guard status != .recording else { return }
        await configure(position: position == .front ? .back : .front, quality: quality)
    }

    /// Rotation for the current interface orientation (portrait reels by default).
    static func rotationAngle(for orientation: UIInterfaceOrientation) -> CGFloat {
        switch orientation {
        case .landscapeLeft: 180
        case .landscapeRight: 0
        case .portraitUpsideDown: 270
        default: 90
        }
    }

    func start(takeId: UUID, scriptId: UUID?, orientation: UIInterfaceOrientation) {
        guard status == .ready else { return }
        let url = FileStore.inProgress.appendingPathComponent("\(takeId.uuidString).mov")
        markerURL = RecoveryService.writeMarker(takeId: takeId, scriptId: scriptId, kind: "video", format: "mov", file: url.lastPathComponent)
        let angle = Self.rotationAngle(for: orientation)
        wasInterrupted = false
        queue.async { [output] in
            if let conn = output.connection(with: .video), conn.isVideoRotationAngleSupported(angle) {
                conn.videoRotationAngle = angle
            }
            output.startRecording(to: url, recordingDelegate: self)
        }
        elapsed = 0
        status = .recording
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                let t = self.output.recordedDuration.seconds
                if t.isFinite { self.elapsed = t }
            }
        }
    }

    /// Stops and returns the final file in Recordings. `complete` is false if the take was cut by an interruption.
    func stop(takeId: UUID) async -> (URL, TimeInterval, Bool)? {
        guard status == .recording || status == .finishing else { return nil }
        status = .finishing
        timer?.invalidate()
        let (tmp, ok) = await withCheckedContinuation { (c: CheckedContinuation<(URL, Bool), Never>) in
            finishContinuation = c
            queue.async { [output] in
                if output.isRecording { output.stopRecording() }
            }
        }
        return await finalize(tmp: tmp, ok: ok, takeId: takeId)
    }

    func finalize(tmp: URL, ok: Bool, takeId: UUID) async -> (URL, TimeInterval, Bool)? {
        let dest = FileStore.recordings.appendingPathComponent("\(takeId.uuidString).mov")
        try? FileManager.default.removeItem(at: dest)
        do { try FileManager.default.moveItem(at: tmp, to: dest) } catch {
            status = .failed("تعذّر حفظ الملف: \(error.localizedDescription)")
            return nil
        }
        if let markerURL { try? FileManager.default.removeItem(at: markerURL) }
        markerURL = nil
        let d = (try? await AVURLAsset(url: dest).load(.duration).seconds) ?? elapsed
        status = .ready
        startRunning()
        return (dest, d.isFinite ? d : elapsed, ok && !wasInterrupted)
    }

    private func observeInterruptions() {
        removeObservers()
        let nc = NotificationCenter.default
        observers.append(nc.addObserver(forName: AVCaptureSession.wasInterruptedNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.wasInterrupted = true }
        })
        observers.append(nc.addObserver(forName: AVCaptureSession.interruptionEndedNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.startRunning() }
        })
        observers.append(nc.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.startRunning() }
        })
    }

    private func removeObservers() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
    }

    /// Delivered when the recorder stopped on its own (interruption, error) rather than via `stop`.
    var onUnexpectedFinish: ((URL, Bool) -> Void)?
}

extension VideoRecorder: AVCaptureFileOutputRecordingDelegate {
    nonisolated func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo url: URL, from connections: [AVCaptureConnection], error: Error?) {
        // An error with "successfully finished" still produced a playable file (e.g. a phone call or low disk).
        var ok = error == nil
        if let e = error as NSError?, (e.userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool) == true { ok = true }
        let playable = error == nil || ok
        Task { @MainActor in
            if let c = self.finishContinuation {
                self.finishContinuation = nil
                c.resume(returning: (url, playable && error == nil))
            } else {
                self.timer?.invalidate()
                self.onUnexpectedFinish?(url, playable)
            }
        }
    }
}
