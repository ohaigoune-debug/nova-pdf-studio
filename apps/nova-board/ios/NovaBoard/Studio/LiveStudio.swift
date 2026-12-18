import AVFoundation
import Combine
import SwiftUI
import UIKit

/// The live studio: "broadcast mode" puts the teacher's camera beside the board in one 16:9 frame at the top
/// of the screen, so that sharing the iPad's screen in a meeting app shows the lesson and the teacher together.
/// The same frame can be recorded to an MP4 file.
@MainActor
final class LiveStudio: ObservableObject {
    static let shared = LiveStudio()

    struct Recording: Identifiable, Equatable {
        let url: URL
        let date: Date
        let bytes: Int64
        var id: String { url.lastPathComponent }
    }

    @Published private(set) var isOn = false
    @Published var layout: StudioLayout {
        didSet {
            guard layout != oldValue else { return }
            UserDefaults.standard.set(layout.rawValue, forKey: Self.layoutKey)
            syncCamera()
        }
    }
    /// Shown at the bottom of the camera pane. Empty hides it.
    @Published var nameTag: String {
        didSet {
            UserDefaults.standard.set(nameTag, forKey: Self.nameKey)
            tagCache = nil
        }
    }
    @Published private(set) var isRecording = false
    @Published private(set) var seconds = 0
    @Published private(set) var recordingHasAudio = false
    @Published private(set) var recordings: [Recording] = []
    @Published var message: String?

    let camera = CameraFeed()
    /// The board as it is on screen (the page canvas). Captured for every recorded frame.
    weak var boardView: UIView?

    private var recorder: StudioRecorder?
    private var link: CADisplayLink?
    private let boardBuffers = PixelBufferRecycler()
    private var tagCache: (key: String, image: CIImage?)?
    private var startedAt: CFTimeInterval = 0
    private var pausedTotal: CFTimeInterval = 0
    private var backgroundedAt: CFTimeInterval = 0
    /// The teacher asked for a recording and has not stopped it — it restarts as a new part if iOS closed the file.
    private var wantsRecording = false
    private var part = 1
    private var baseName = ""
    private var backgroundTask = UIBackgroundTaskIdentifier.invalid
    private var bag = Set<AnyCancellable>()

    private static let layoutKey = "novaboard.studio.layout"
    private static let nameKey = "novaboard.studio.name"
    /// Refuse to start below this much free space; stop a running recording below `stopBytes`.
    static let minimumFreeBytes: Int64 = 600_000_000
    static let stopBytes: Int64 = 200_000_000

    private init() {
        let d = UserDefaults.standard
        layout = StudioLayout(rawValue: d.string(forKey: Self.layoutKey) ?? "") ?? .cameraLeft
        nameTag = d.string(forKey: Self.nameKey) ?? ""
        NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)
            .sink { [weak self] _ in self?.enteredBackground() }
            .store(in: &bag)
        NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)
            .sink { [weak self] _ in self?.enteringForeground() }
            .store(in: &bag)
    }

    // MARK: Broadcast mode

    func enter() {
        guard !isOn else { return }
        isOn = true
        UIApplication.shared.isIdleTimerDisabled = true
        syncCamera()
        refreshRecordings()
    }

    func exit() {
        guard isOn else { return }
        stopRecording()
        isOn = false
        camera.stop()
        UIApplication.shared.isIdleTimerDisabled = false
    }

    /// The camera runs only while a layout shows it.
    private func syncCamera() {
        guard isOn else { return }
        if layout.showsCamera {
            if camera.status == .idle { camera.start() }
        } else if camera.status != .idle {
            camera.stop()
        }
    }

    // MARK: Recording

    static var recordingsDirectory: URL {
        let base = ProcessInfo.processInfo.arguments.contains("-uitest")
            ? FileManager.default.temporaryDirectory.appendingPathComponent("uitest-recordings", isDirectory: true)
            : URL.documentsDirectory.appendingPathComponent("Recordings", isDirectory: true)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base
    }

    static func baseFileName(for date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd-HHmm"
        return "NOVA-" + f.string(from: date)
    }

    /// First part keeps the plain name; later parts of the same lesson get a number.
    static func fileName(base: String, part: Int) -> String {
        part <= 1 ? "\(base).mp4" : "\(base)-\(part).mp4"
    }

    static func freeBytes() -> Int64 {
        let values = try? URL.documentsDirectory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return values?.volumeAvailableCapacityForImportantUsage ?? .max
    }

    static func timeText(_ seconds: Int) -> String {
        let s = max(seconds, 0)
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60) : String(format: "%02d:%02d", s / 60, s % 60)
    }

    func toggleRecording() {
        if isRecording { stopRecording() } else { startRecording() }
    }

    func startRecording() {
        guard !isRecording, recorder == nil else { return }
        guard Self.freeBytes() >= Self.minimumFreeBytes else {
            message = L("لا توجد مساحة كافية على الآيباد لبدء التسجيل.")
            return
        }
        baseName = Self.baseFileName(for: Date())
        part = 1
        if camera.isDemo || AVCaptureDevice.authorizationStatus(for: .audio) != .notDetermined {
            beginSegment(announce: true)
        } else {
            AVCaptureDevice.requestAccess(for: .audio) { _ in
                Task { @MainActor [weak self] in self?.beginSegment(announce: true) }
            }
        }
    }

    private func beginSegment(announce: Bool) {
        guard recorder == nil, isOn else { return }
        var url = Self.recordingsDirectory.appendingPathComponent(Self.fileName(base: baseName, part: part))
        while FileManager.default.fileExists(atPath: url.path) {
            part += 1
            url = Self.recordingsDirectory.appendingPathComponent(Self.fileName(base: baseName, part: part))
        }
        let r = StudioRecorder()
        do {
            try r.start(url: url, withAudio: !camera.isDemo)
        } catch {
            wantsRecording = false
            isRecording = false
            message = L("تعذّر بدء التسجيل.")
            return
        }
        recorder = r
        segmentURL = url
        wantsRecording = true
        isRecording = true
        recordingHasAudio = r.hasAudio
        if part == 1 {
            seconds = 0
            startedAt = CACurrentMediaTime()
            pausedTotal = 0
        }
        if announce, !r.hasAudio, !camera.isDemo {
            message = L("التسجيل يعمل دون صوت: اسمح للتطبيق باستعمال الميكروفون من الإعدادات.")
        }
        let l = CADisplayLink(target: self, selector: #selector(tick))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 24, maximum: 30, preferred: 30)
        l.add(to: .main, forMode: .common)
        link = l
    }

    private var segmentURL: URL?

    func stopRecording() {
        guard isRecording || recorder != nil else { return }
        wantsRecording = false
        isRecording = false
        finishSegment(reportFailure: true, then: nil)
    }

    private func finishSegment(reportFailure: Bool, then done: (() -> Void)?) {
        link?.invalidate()
        link = nil
        guard let r = recorder else {
            done?()
            return
        }
        recorder = nil
        let url = segmentURL
        segmentURL = nil
        r.finish { [weak self] ok in
            if !ok, let url {
                try? FileManager.default.removeItem(at: url)
                if reportFailure { self?.message = L("لم يُحفظ التسجيل.") }
            }
            self?.refreshRecordings()
            done?()
        }
    }

    @objc private func tick() {
        guard let recorder, isRecording else { return }
        let s = Int(CACurrentMediaTime() - startedAt - pausedTotal)
        if s != seconds {
            seconds = s
            if s % 10 == 0, Self.freeBytes() < Self.stopBytes {
                stopRecording()
                message = L("توقّف التسجيل: امتلأت مساحة الآيباد.")
                return
            }
        }
        guard recorder.canAcceptFrame else { return }
        let time = CMClockGetTime(CMClockGetHostTimeClock())
        let frames = StudioGeometry.frames(layout, in: CGRect(origin: .zero, size: recorder.size))
        let board = captureBoard(width: Int(frames.board.width), height: Int(frames.board.height))
        var tag: CIImage?
        if let pane = frames.camera, !frames.circle { tag = nameTagImage(paneWidth: pane.width) }
        recorder.append(board: board, camera: layout.showsCamera ? camera.latestFrame() : nil, layout: layout, nameTag: tag, at: time)
    }

    /// A picture of the board exactly as it is on screen: page, ink in progress, laser, zoom.
    private func captureBoard(width: Int, height: Int) -> CVPixelBuffer? {
        guard let view = boardView, view.window != nil, view.bounds.width > 1, view.bounds.height > 1,
              let buffer = boardBuffers.next(width: width, height: height) else { return nil }
        let bounds = view.bounds
        PixelBuffers.draw(into: buffer) { ctx in
            ctx.translateBy(x: 0, y: CGFloat(height))
            ctx.scaleBy(x: CGFloat(width) / bounds.width, y: -CGFloat(height) / bounds.height)
            UIGraphicsPushContext(ctx)
            view.drawHierarchy(in: bounds, afterScreenUpdates: false)
            UIGraphicsPopContext()
        }
        return buffer
    }

    private func nameTagImage(paneWidth: CGFloat) -> CIImage? {
        let key = "\(nameTag)|\(Int(paneWidth))"
        if let c = tagCache, c.key == key { return c.image }
        let image = StudioComposer.nameTagImage(nameTag, paneWidth: paneWidth)
        tagCache = (key, image)
        return image
    }

    // MARK: Leaving and returning to the app while recording

    private func enteredBackground() {
        guard let recorder, isRecording else { return }
        backgroundedAt = CACurrentMediaTime()
        recorder.pause(at: CMClockGetTime(CMClockGetHostTimeClock()))
        link?.isPaused = true
        // A short visit to another app continues the same file. If iOS is about to suspend the app,
        // the file is closed properly first, so nothing recorded so far can be lost.
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "novaboard.recording") { [weak self] in
            Task { @MainActor in self?.closeForSuspension() }
        }
    }

    private func closeForSuspension() {
        let task = backgroundTask
        backgroundTask = .invalid
        finishSegment(reportFailure: false) {
            if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
        }
    }

    private func enteringForeground() {
        if backgroundTask != .invalid {
            UIApplication.shared.endBackgroundTask(backgroundTask)
            backgroundTask = .invalid
        }
        guard wantsRecording else { return }
        if backgroundedAt > 0 {
            pausedTotal += CACurrentMediaTime() - backgroundedAt
            backgroundedAt = 0
        }
        if let recorder {
            recorder.resume(at: CMClockGetTime(CMClockGetHostTimeClock()))
            link?.isPaused = false
        } else if isOn {
            // The file was closed while the app was away: continue the lesson in a new part.
            part += 1
            beginSegment(announce: false)
        }
    }

    // MARK: Recordings on disk

    func refreshRecordings() {
        let dir = Self.recordingsDirectory
        let keys: [URLResourceKey] = [.contentModificationDateKey, .fileSizeKey]
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys)) ?? []
        let current = segmentURL
        recordings = files
            .filter { $0.pathExtension.lowercased() == "mp4" && $0 != current }
            .compactMap { url -> Recording? in
                let v = try? url.resourceValues(forKeys: Set(keys))
                return Recording(url: url, date: v?.contentModificationDate ?? .distantPast, bytes: Int64(v?.fileSize ?? 0))
            }
            .sorted { $0.date > $1.date }
    }

    func delete(_ recording: Recording) {
        try? FileManager.default.removeItem(at: recording.url)
        refreshRecordings()
    }
}
