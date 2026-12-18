import AVFoundation
import UIKit

struct CameraOption: Identifiable, Equatable {
    let id: String
    let name: String
    /// A USB (UVC) camera plugged into the iPad, as opposed to one of the iPad's own cameras.
    let external: Bool
    let front: Bool
}

/// The teacher's camera for the live studio: a USB camera plugged into the iPad (webcam, or a camera in
/// USB-streaming mode), or one of the iPad's own cameras. Published state changes on the main thread;
/// the capture session is driven on its own queue.
final class CameraFeed: NSObject, ObservableObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    enum Status: Equatable {
        case idle, unauthorized, noCamera, starting, running, interrupted, failed
    }

    @Published private(set) var status: Status = .idle
    @Published private(set) var options: [CameraOption] = []
    @Published private(set) var selectedID: String?
    /// Flip the picture like a mirror. On by default for the iPad's front camera only.
    @Published var mirrored = false {
        didSet {
            guard mirrored != oldValue else { return }
            lock.lock(); mirrorFlag = mirrored; lock.unlock()
            queue.async { [weak self] in self?.applyOrientation() }
        }
    }

    let session: AVCaptureSession
    /// One preview layer for the whole app: the studio shows the camera in one place at a time.
    let previewLayer: AVCaptureVideoPreviewLayer
    /// UI tests run on a simulator without cameras: a drawn picture stands in for the camera there.
    let isDemo: Bool

    private let queue = DispatchQueue(label: "novaboard.camera.session")
    private let frameQueue = DispatchQueue(label: "novaboard.camera.frames", qos: .userInteractive)
    private let output = AVCaptureVideoDataOutput()
    private let discovery: AVCaptureDevice.DiscoverySession
    private var input: AVCaptureDeviceInput?
    private var devicesObservation: NSKeyValueObservation?
    private var rotationObservation: NSKeyValueObservation?
    private var rotation: AVCaptureDevice.RotationCoordinator?
    private var angle: CGFloat = 0
    private let lock = NSLock()
    private var latest: CVPixelBuffer?
    private var mirrorFlag = false
    private var wanted = false
    private var userPicked = false
    private static let savedKey = "novaboard.studio.camera"

    override init() {
        let s = AVCaptureSession()
        session = s
        let layer = AVCaptureVideoPreviewLayer(session: s)
        layer.videoGravity = .resizeAspectFill
        previewLayer = layer
        isDemo = ProcessInfo.processInfo.arguments.contains("-uitest")
        discovery = AVCaptureDevice.DiscoverySession(deviceTypes: [.external, .builtInWideAngleCamera],
                                                     mediaType: .video, position: .unspecified)
        super.init()
        devicesObservation = discovery.observe(\.devices, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.devicesChanged() }
        }
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(wasInterrupted), name: Notification.Name("AVCaptureSessionWasInterruptedNotification"), object: s)
        nc.addObserver(self, selector: #selector(interruptionEnded), name: Notification.Name("AVCaptureSessionInterruptionEndedNotification"), object: s)
        nc.addObserver(self, selector: #selector(runtimeError), name: Notification.Name("AVCaptureSessionRuntimeErrorNotification"), object: s)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    // MARK: Devices

    private func currentOptions() -> [CameraOption] {
        if isDemo { return [CameraOption(id: "demo", name: "USB Camera", external: true, front: false)] }
        let all = discovery.devices.map { d -> CameraOption in
            let external = d.deviceType == .external
            let name = external ? d.localizedName : (d.position == .front ? L("كاميرا الآيباد الأمامية") : L("كاميرا الآيباد الخلفية"))
            return CameraOption(id: d.uniqueID, name: name, external: external, front: !external && d.position == .front)
        }
        return all.filter(\.external) + all.filter { !$0.external && $0.front } + all.filter { !$0.external && !$0.front }
    }

    /// The camera to use when the teacher has not chosen one: a USB camera if there is one, else the front camera.
    static func preferred(_ options: [CameraOption], current: String?, saved: String?) -> CameraOption? {
        if let current, let o = options.first(where: { $0.id == current }) { return o }
        if let saved, let o = options.first(where: { $0.id == saved && $0.external }) { return o }
        return options.first(where: \.external) ?? options.first(where: \.front) ?? options.first
    }

    private func devicesChanged() {
        let old = options
        options = currentOptions()
        guard wanted, !isDemo, AVCaptureDevice.authorizationStatus(for: .video) == .authorized else { return }
        let current = options.first { $0.id == selectedID }
        let newExternal = options.first { o in o.external && !old.contains(where: { $0.id == o.id }) }
        if current == nil {
            // The camera in use was unplugged.
            selectedID = nil
            userPicked = false
            activate()
        } else if let newExternal, current?.external == false, !userPicked {
            // A USB camera was just plugged in while the iPad's own camera was the fallback.
            use(newExternal)
        }
    }

    // MARK: Start and stop

    func start() {
        wanted = true
        options = currentOptions()
        if isDemo {
            selectedID = "demo"
            status = .running
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            activate()
        case .notDetermined:
            status = .starting
            AVCaptureDevice.requestAccess(for: .video) { [weak self] ok in
                DispatchQueue.main.async {
                    guard let self, self.wanted else { return }
                    if ok { self.activate() } else { self.status = .unauthorized }
                }
            }
        default:
            status = .unauthorized
        }
    }

    private func activate() {
        options = currentOptions()
        let saved = UserDefaults.standard.string(forKey: Self.savedKey)
        guard let pick = Self.preferred(options, current: selectedID, saved: saved) else {
            selectedID = nil
            status = .noCamera
            queue.async { [weak self] in
                guard let self, self.session.isRunning else { return }
                self.session.stopRunning()
            }
            return
        }
        use(pick)
    }

    /// The teacher picked a camera from the list.
    func select(_ id: String) {
        guard let o = options.first(where: { $0.id == id }) else { return }
        userPicked = true
        UserDefaults.standard.set(id, forKey: Self.savedKey)
        guard !isDemo else { return }
        use(o)
    }

    private func use(_ option: CameraOption) {
        selectedID = option.id
        mirrored = option.front
        status = .starting
        let id = option.id
        queue.async { [weak self] in self?.configure(deviceID: id) }
    }

    func stop() {
        wanted = false
        status = .idle
        guard !isDemo else { return }
        queue.async { [weak self] in
            guard let self else { return }
            if self.session.isRunning { self.session.stopRunning() }
            self.lock.lock(); self.latest = nil; self.lock.unlock()
        }
    }

    private func publish(_ s: Status) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.wanted else { return }
            self.status = s
        }
    }

    // MARK: Session (session queue)

    private func configure(deviceID: String) {
        guard let device = AVCaptureDevice(uniqueID: deviceID) else {
            publish(.noCamera)
            return
        }
        do {
            let newInput = try AVCaptureDeviceInput(device: device)
            session.beginConfiguration()
            if let input { session.removeInput(input) }
            input = nil
            guard session.canAddInput(newInput) else {
                session.commitConfiguration()
                publish(.failed)
                return
            }
            session.addInput(newInput)
            input = newInput
            if !session.outputs.contains(output) {
                output.alwaysDiscardsLateVideoFrames = true
                output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA)]
                output.setSampleBufferDelegate(self, queue: frameQueue)
                if session.canAddOutput(output) { session.addOutput(output) }
            }
            if session.canSetSessionPreset(.hd1920x1080) {
                session.sessionPreset = .hd1920x1080
            } else if session.canSetSessionPreset(.hd1280x720) {
                session.sessionPreset = .hd1280x720
            } else if session.canSetSessionPreset(.high) {
                session.sessionPreset = .high
            }
            // Keeps the camera on when the iPad shows several apps at once (Split View, Stage Manager).
            if session.isMultitaskingCameraAccessSupported { session.isMultitaskingCameraAccessEnabled = true }
            session.commitConfiguration()
            setUpRotation(for: device)
            if !session.isRunning { session.startRunning() }
            publish(session.isRunning ? .running : .failed)
        } catch {
            publish(.failed)
        }
    }

    private func setUpRotation(for device: AVCaptureDevice) {
        rotationObservation = nil
        rotation = nil
        if device.deviceType == .external {
            // A USB camera stands on its own: its picture does not turn with the iPad.
            angle = 0
            applyOrientation()
        } else {
            let c = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: previewLayer)
            rotation = c
            rotationObservation = c.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) { [weak self] c, _ in
                let a = c.videoRotationAngleForHorizonLevelPreview
                self?.queue.async {
                    self?.angle = a
                    self?.applyOrientation()
                }
            }
        }
    }

    /// The preview and the recorded frames get the same rotation and mirroring, so the MP4 matches the screen.
    private func applyOrientation() {
        lock.lock(); let mirror = mirrorFlag; lock.unlock()
        for c in [previewLayer.connection, output.connection(with: .video)] {
            guard let c else { continue }
            if c.isVideoRotationAngleSupported(angle) { c.videoRotationAngle = angle }
            if c.isVideoMirroringSupported {
                c.automaticallyAdjustsVideoMirroring = false
                c.isVideoMirrored = mirror
            }
        }
    }

    @objc private func wasInterrupted() { publish(.interrupted) }

    @objc private func interruptionEnded() {
        queue.async { [weak self] in
            guard let self else { return }
            self.publish(self.session.isRunning ? .running : .failed)
        }
    }

    @objc private func runtimeError() {
        publish(.failed)
        queue.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self, self.input != nil, !self.session.isRunning else { return }
            self.session.startRunning()
            if self.session.isRunning { self.publish(.running) }
        }
    }

    // MARK: Frames

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        lock.lock(); latest = buffer; lock.unlock()
    }

    /// The newest camera picture, for the recorder. Nil while the camera is not delivering frames.
    func latestFrame() -> CVPixelBuffer? {
        if isDemo { return Self.demoBuffer }
        lock.lock(); defer { lock.unlock() }
        return latest
    }

    // MARK: Stand-in picture for UI tests

    /// A landscape picture with a centred figure and marks near both edges: a correct reel-shaped crop
    /// keeps the figure and loses the marks.
    static let demoImage: UIImage = {
        let size = CGSize(width: 1280, height: 720)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            let c = ctx.cgContext
            let colors = [UIColor(hex: "#34507F").cgColor, UIColor(hex: "#182846").cgColor] as CFArray
            if let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
                c.drawLinearGradient(g, start: .zero, end: CGPoint(x: 0, y: size.height), options: [])
            }
            UIColor(hex: "#E0483A").setFill()
            c.fill(CGRect(x: 40, y: 0, width: 24, height: size.height))
            UIColor(hex: "#FFD84D").setFill()
            c.fill(CGRect(x: size.width - 64, y: 0, width: 24, height: size.height))
            UIColor(hex: "#0E1830").setFill()
            UIBezierPath(ovalIn: CGRect(x: 440, y: 500, width: 400, height: 520)).fill()
            UIColor(hex: "#F4F6FB").setFill()
            let shirt = UIBezierPath()
            shirt.move(to: CGPoint(x: 600, y: 505))
            shirt.addLine(to: CGPoint(x: 640, y: 600))
            shirt.addLine(to: CGPoint(x: 680, y: 505))
            shirt.close()
            shirt.fill()
            UIColor(hex: "#C99B76").setFill()
            UIBezierPath(roundedRect: CGRect(x: 612, y: 430, width: 56, height: 90), cornerRadius: 20).fill()
            UIColor(hex: "#1A1A1E").setFill()
            UIBezierPath(ovalIn: CGRect(x: 556, y: 236, width: 168, height: 150)).fill()
            UIColor(hex: "#DDB592").setFill()
            UIBezierPath(ovalIn: CGRect(x: 562, y: 276, width: 156, height: 188)).fill()
        }
    }()

    static let demoBuffer: CVPixelBuffer? = {
        guard let cg = demoImage.cgImage, let buffer = PixelBuffers.make(width: cg.width, height: cg.height) else { return nil }
        PixelBuffers.draw(into: buffer) { ctx in
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
        }
        return buffer
    }()
}
