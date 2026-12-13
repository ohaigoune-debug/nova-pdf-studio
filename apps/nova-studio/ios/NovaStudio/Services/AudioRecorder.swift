import Foundation
import AVFoundation
import Observation

enum AudioFormatChoice: String, CaseIterable, Identifiable {
    case wav, m4a
    var id: String { rawValue }
    var label: String { self == .wav ? "WAV (بدون ضغط)" : "M4A (AAC 256k)" }
}

/// Microphone selection and audio-session configuration shared by both studios.
enum AudioSessionManager {
    static func configureForRecording(video: Bool) throws {
        let s = AVAudioSession.sharedInstance()
        try s.setCategory(.playAndRecord, mode: video ? .videoRecording : .default,
                          options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])
        try? s.setPreferredSampleRate(48_000)
        try? s.setPreferredIOBufferDuration(0.01)
        if let saved = UserDefaults.standard.string(forKey: "audio.preferredInput"),
           let port = s.availableInputs?.first(where: { $0.uid == saved }) {
            try? s.setPreferredInput(port)
        }
        try s.setActive(true, options: [])
    }

    static var inputs: [AVAudioSessionPortDescription] {
        AVAudioSession.sharedInstance().availableInputs ?? []
    }

    static var currentInputName: String {
        AVAudioSession.sharedInstance().currentRoute.inputs.first?.portName ?? "الميكروفون المدمج"
    }

    static func select(_ port: AVAudioSessionPortDescription?) {
        UserDefaults.standard.set(port?.uid, forKey: "audio.preferredInput")
        try? AVAudioSession.sharedInstance().setPreferredInput(port)
    }

    static var sampleRate: Double { AVAudioSession.sharedInstance().sampleRate }

    static func requestMicrophone() async -> Bool {
        await AVAudioApplication.requestRecordPermission()
    }
}

/// Records voice to a crash-safe WAV (48 kHz / 24-bit). If M4A was chosen, the WAV is converted after stopping.
@MainActor
@Observable
final class AudioRecorder: NSObject {
    enum Status: Equatable { case idle, recording, paused, interrupted, finishing }

    private(set) var status: Status = .idle
    private(set) var elapsed: TimeInterval = 0
    private(set) var level: Float = 0          // 0…1 (average)
    private(set) var peak: Float = 0           // 0…1
    private(set) var peakDb: Float = -160
    private(set) var clippingEvents = 0
    private(set) var isClipping = false
    private(set) var levelHistory: [Float] = []
    var lastError: String?

    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var meterTimer: Timer?
    @ObservationIgnored private var clipHold = 0
    @ObservationIgnored private(set) var wavURL: URL?
    @ObservationIgnored private var markerURL: URL?
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    func start(takeId: UUID, scriptId: UUID?, format: AudioFormatChoice) throws {
        try AudioSessionManager.configureForRecording(video: false)
        let url = FileStore.inProgress.appendingPathComponent("\(takeId.uuidString).wav")
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: AudioSessionManager.sampleRate >= 48_000 ? 48_000 : AudioSessionManager.sampleRate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 24,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
        ]
        let r = try AVAudioRecorder(url: url, settings: settings)
        r.isMeteringEnabled = true
        r.delegate = self
        guard r.prepareToRecord(), r.record() else { throw NSError(domain: "Nova", code: 1, userInfo: [NSLocalizedDescriptionKey: "تعذّر بدء التسجيل"]) }
        recorder = r
        wavURL = url
        markerURL = RecoveryService.writeMarker(takeId: takeId, scriptId: scriptId, kind: "audio", format: format.rawValue, file: url.lastPathComponent)
        elapsed = 0
        clippingEvents = 0
        peakDb = -160
        levelHistory = []
        status = .recording
        startMeters()
        observeSession()
    }

    func pause() {
        recorder?.pause()
        status = .paused
    }

    func resume() {
        guard let r = recorder else { return }
        try? AVAudioSession.sharedInstance().setActive(true)
        if r.record() { status = .recording }
    }

    /// Stops and returns the final file (moved into Recordings, converted if needed) and its duration.
    func stop(takeId: UUID, format: AudioFormatChoice) async throws -> (URL, TimeInterval) {
        guard let r = recorder, let wav = wavURL else { throw NSError(domain: "Nova", code: 2) }
        status = .finishing
        let duration = r.currentTime > 0 ? r.currentTime : elapsed
        r.stop()
        stopMeters()
        removeObservers()
        recorder = nil
        let wavDest = FileStore.recordings.appendingPathComponent("\(takeId.uuidString).wav")
        try? FileManager.default.removeItem(at: wavDest)
        try FileManager.default.moveItem(at: wav, to: wavDest)
        var final = wavDest
        if format == .m4a {
            let m4a = FileStore.recordings.appendingPathComponent("\(takeId.uuidString).m4a")
            do {
                try await AudioConverter.wavToM4A(wavDest, m4a)
                try? FileManager.default.removeItem(at: wavDest)
                final = m4a
            } catch {
                lastError = "تعذّر التحويل إلى M4A، حُفظ الملف بصيغة WAV."
            }
        }
        if let markerURL { try? FileManager.default.removeItem(at: markerURL) }
        markerURL = nil
        wavURL = nil
        status = .idle
        let asset = AVURLAsset(url: final)
        let d = (try? await asset.load(.duration).seconds) ?? duration
        return (final, d.isFinite && d > 0 ? d : duration)
    }

    /// Discards the current recording entirely.
    func cancel() {
        recorder?.stop()
        recorder?.deleteRecording()
        recorder = nil
        stopMeters()
        removeObservers()
        if let markerURL { try? FileManager.default.removeItem(at: markerURL) }
        status = .idle
    }

    private func startMeters() {
        meterTimer?.invalidate()
        meterTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.updateMeters() }
        }
    }

    private func stopMeters() {
        meterTimer?.invalidate()
        meterTimer = nil
        level = 0
        peak = 0
    }

    private func updateMeters() {
        guard let r = recorder else { return }
        if r.isRecording { elapsed = r.currentTime }
        r.updateMeters()
        let avg = r.averagePower(forChannel: 0)
        let pk = r.peakPower(forChannel: 0)
        level = Self.normalized(avg)
        peak = Self.normalized(pk)
        peakDb = max(peakDb, pk)
        if pk > -0.5 {
            if !isClipping { clippingEvents += 1 }
            isClipping = true
            clipHold = 30
        } else if clipHold > 0 {
            clipHold -= 1
            if clipHold == 0 { isClipping = false }
        }
        if status == .recording {
            levelHistory.append(level)
            if levelHistory.count > 240 { levelHistory.removeFirst(levelHistory.count - 240) }
        }
    }

    nonisolated static func normalized(_ db: Float) -> Float {
        guard db.isFinite else { return 0 }
        let minDb: Float = -60
        return db <= minDb ? 0 : min(1, (db - minDb) / -minDb)
    }

    private func observeSession() {
        removeObservers()
        let nc = NotificationCenter.default
        observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
            let type = (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:))
            let opts = (n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init(rawValue:)) ?? []
            MainActor.assumeIsolated {
                guard let self else { return }
                if type == .began, self.status == .recording {
                    // Phone call / Siri: the file written so far is kept; recording waits.
                    self.status = .interrupted
                } else if type == .ended, self.status == .interrupted {
                    if opts.contains(.shouldResume) { self.resume() } else { self.status = .paused }
                }
            }
        })
        observers.append(nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] n in
            let reason = (n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
            MainActor.assumeIsolated {
                // External mic unplugged → pause instead of silently switching microphones mid-take.
                if reason == .oldDeviceUnavailable, self?.status == .recording { self?.pause() }
            }
        })
    }

    private func removeObservers() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
    }
}

extension AudioRecorder: AVAudioRecorderDelegate {
    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
        Task { @MainActor in self.lastError = error?.localizedDescription ?? "خطأ في الترميز" }
    }
}

enum AudioConverter {
    /// WAV → AAC 256 kbps M4A at the source sample rate.
    static func wavToM4A(_ src: URL, _ dst: URL) async throws {
        try await Task.detached(priority: .userInitiated) {
            let input = try AVAudioFile(forReading: src)
            let fmt = input.processingFormat
            try? FileManager.default.removeItem(at: dst)
            let settings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: fmt.sampleRate,
                AVNumberOfChannelsKey: fmt.channelCount,
                AVEncoderBitRateKey: 256_000,
            ]
            let output = try AVAudioFile(forWriting: dst, settings: settings, commonFormat: fmt.commonFormat, interleaved: fmt.isInterleaved)
            guard let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: 32_768) else { return }
            while input.framePosition < input.length {
                try input.read(into: buf)
                if buf.frameLength == 0 { break }
                try output.write(from: buf)
            }
        }.value
    }
}
