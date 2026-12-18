import AVFoundation
import CoreImage
import CoreImage.CIFilterBuiltins
import UIKit

/// BGRA pixel buffers that Core Graphics, Core Image and the video encoder can all use.
enum PixelBuffers {
    static func make(width: Int, height: Int) -> CVPixelBuffer? {
        let attrs: [CFString: Any] = [
            kCVPixelBufferCGImageCompatibilityKey: true,
            kCVPixelBufferCGBitmapContextCompatibilityKey: true,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
        ]
        var buffer: CVPixelBuffer?
        CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attrs as CFDictionary, &buffer)
        return buffer
    }

    /// Draws with Core Graphics straight into the buffer. The context's origin is the bottom-left corner.
    static func draw(into buffer: CVPixelBuffer, _ body: (CGContext) -> Void) {
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let base = CVPixelBufferGetBaseAddress(buffer),
              let ctx = CGContext(data: base, width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer),
                                  bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
                                  space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return }
        body(ctx)
    }

    static func solid(width: Int, height: Int, color: UIColor) -> CVPixelBuffer? {
        guard let buffer = make(width: width, height: height) else { return nil }
        draw(into: buffer) { ctx in
            ctx.setFillColor(color.cgColor)
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        return buffer
    }
}

/// Hands out buffers of one size from a pool, so that capturing the board 30 times a second does not allocate.
final class PixelBufferRecycler {
    private var pool: CVPixelBufferPool?
    private var width = 0
    private var height = 0

    func next(width w: Int, height h: Int) -> CVPixelBuffer? {
        guard w > 0, h > 0 else { return nil }
        if pool == nil || w != width || h != height {
            let attrs: [CFString: Any] = [
                kCVPixelBufferPixelFormatTypeKey: Int(kCVPixelFormatType_32BGRA),
                kCVPixelBufferWidthKey: w,
                kCVPixelBufferHeightKey: h,
                kCVPixelBufferCGBitmapContextCompatibilityKey: true,
                kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
            ]
            var created: CVPixelBufferPool?
            CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, attrs as CFDictionary, &created)
            pool = created
            width = w
            height = h
        }
        guard let pool else { return nil }
        var buffer: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &buffer)
        return buffer
    }
}

/// Builds one broadcast frame out of the board picture and the camera picture. Pure Core Image, no state.
enum StudioComposer {
    static let paneColor = CIColor(red: 0.09, green: 0.15, blue: 0.25)

    /// `size` is the output frame in pixels. Layout rectangles are top-left based; Core Image is bottom-left based.
    static func compose(board: CIImage?, camera: CIImage?, layout: StudioLayout, size: CGSize, nameTag: CIImage? = nil) -> CIImage {
        let canvas = CGRect(origin: .zero, size: size)
        let frames = StudioGeometry.frames(layout, in: canvas)
        func flipped(_ r: CGRect) -> CGRect { CGRect(x: r.minX, y: size.height - r.maxY, width: r.width, height: r.height) }

        var out = CIImage(color: CIColor(red: 0, green: 0, blue: 0)).cropped(to: canvas)
        if let board {
            let target = flipped(frames.board)
            out = place(board, in: target).cropped(to: target).composited(over: out)
        }
        guard let rect = frames.camera else { return out }
        let target = flipped(rect)
        let pane: CIImage
        if let camera {
            pane = place(camera, in: StudioGeometry.fill(camera.extent.size, into: target)).cropped(to: target)
        } else {
            pane = CIImage(color: paneColor).cropped(to: target)
        }
        if frames.circle {
            let center = CGPoint(x: target.midX, y: target.midY)
            let radius = target.width / 2
            let ring = disc(center: center, radius: radius + max(3, radius * 0.07))
            let blend = CIFilter.blendWithAlphaMask()
            blend.inputImage = pane
            blend.backgroundImage = ring.composited(over: out)
            blend.maskImage = disc(center: center, radius: radius)
            out = (blend.outputImage ?? out).cropped(to: canvas)
        } else {
            out = pane.composited(over: out)
            if let nameTag {
                let e = nameTag.extent
                let x = target.midX - e.width / 2
                let y = target.minY + (target.width * 0.045).rounded()
                out = nameTag.transformed(by: CGAffineTransform(translationX: x - e.minX, y: y - e.minY)).composited(over: out)
            }
        }
        return out.cropped(to: canvas)
    }

    /// Stretches `image` to exactly cover `rect`.
    private static func place(_ image: CIImage, in rect: CGRect) -> CIImage {
        let e = image.extent
        guard e.width > 0, e.height > 0 else { return image }
        return image
            .transformed(by: CGAffineTransform(translationX: -e.minX, y: -e.minY))
            .transformed(by: CGAffineTransform(scaleX: rect.width / e.width, y: rect.height / e.height))
            .transformed(by: CGAffineTransform(translationX: rect.minX, y: rect.minY))
    }

    /// A white disc on a transparent ground.
    private static func disc(center: CGPoint, radius: CGFloat) -> CIImage {
        let g = CIFilter.radialGradient()
        g.center = center
        g.radius0 = Float(max(radius - 1, 0))
        g.radius1 = Float(radius)
        g.color0 = CIColor(red: 1, green: 1, blue: 1, alpha: 1)
        g.color1 = CIColor(red: 1, green: 1, blue: 1, alpha: 0)
        let box = CGRect(x: center.x - radius - 2, y: center.y - radius - 2, width: radius * 2 + 4, height: radius * 2 + 4)
        return (g.outputImage ?? CIImage.empty()).cropped(to: box)
    }

    /// The name shown at the bottom of the camera pane, drawn once for the recorder.
    static func nameTagImage(_ text: String, paneWidth: CGFloat) -> CIImage? {
        let name = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, paneWidth > 40 else { return nil }
        let m = StudioNameTag.metrics(paneWidth: paneWidth)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let image = UIGraphicsImageRenderer(size: CGSize(width: m.width, height: m.height), format: format).image { _ in
            UIColor(hex: Brand.navyHex).withAlphaComponent(0.94).setFill()
            UIBezierPath(roundedRect: CGRect(x: 0, y: 0, width: m.width, height: m.height), cornerRadius: m.corner).fill()
            let style = NSMutableParagraphStyle()
            style.alignment = .center
            style.lineBreakMode = .byTruncatingTail
            let font = UIFont.systemFont(ofSize: m.font, weight: .bold)
            let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor.white, .paragraphStyle: style]
            let h = font.lineHeight
            (name as NSString).draw(in: CGRect(x: m.padding, y: (m.height - h) / 2, width: m.width - 2 * m.padding, height: h), withAttributes: attrs)
        }
        return image.cgImage.map { CIImage(cgImage: $0) }
    }
}

/// One set of proportions for the name tag, on screen and in the recording.
enum StudioNameTag {
    struct Metrics {
        var width: CGFloat, height: CGFloat, font: CGFloat, corner: CGFloat, padding: CGFloat, margin: CGFloat
    }

    static func metrics(paneWidth w: CGFloat) -> Metrics {
        let margin = (w * 0.045).rounded()
        return Metrics(width: w - 2 * margin, height: (w * 0.15).rounded(), font: (w * 0.062).rounded(),
                       corner: (w * 0.03).rounded(), padding: (w * 0.04).rounded(), margin: margin)
    }
}

/// Writes the broadcast frame (camera + board) and the microphone into an MP4 file, at full quality,
/// independent of Zoom and of the network.
final class StudioRecorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    enum Failure: Error { case setup }

    static let outputSize = CGSize(width: 1920, height: 1080)

    let size: CGSize
    /// True once a microphone was attached to this recording.
    private(set) var hasAudio = false

    private let queue = DispatchQueue(label: "novaboard.recorder", qos: .userInitiated)
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var writer: AVAssetWriter?
    private var videoInput: AVAssetWriterInput?
    private var adaptor: AVAssetWriterInputPixelBufferAdaptor?
    private var audioInput: AVAssetWriterInput?
    private var audioSession: AVCaptureSession?
    private var started = false
    private var paused = false
    private var pauseStart = CMTime.invalid
    private var offset = CMTime.zero
    private var sessionStart = CMTime.invalid
    private var lastPTS = CMTime.invalid
    private let lock = NSLock()
    private var pending = 0
    private var written = 0

    init(size: CGSize = StudioRecorder.outputSize) {
        self.size = size
        super.init()
    }

    /// Frames waiting to be encoded. The caller skips a frame instead of queueing behind a slow encoder.
    var canAcceptFrame: Bool {
        lock.lock(); defer { lock.unlock() }
        return pending < 2
    }

    var writtenFrames: Int {
        lock.lock(); defer { lock.unlock() }
        return written
    }

    func start(url: URL, withAudio: Bool) throws {
        try? FileManager.default.removeItem(at: url)
        let w = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let compression: [String: Any] = [
            AVVideoAverageBitRateKey: 4_500_000,
            AVVideoMaxKeyFrameIntervalKey: 60,
            AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
            AVVideoExpectedSourceFrameRateKey: 30,
        ]
        let settings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: Int(size.width),
            AVVideoHeightKey: Int(size.height),
            AVVideoCompressionPropertiesKey: compression,
        ]
        let v = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
        v.expectsMediaDataInRealTime = true
        let a = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: v, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
            kCVPixelBufferWidthKey as String: Int(size.width),
            kCVPixelBufferHeightKey as String: Int(size.height),
        ])
        guard w.canAdd(v) else { throw Failure.setup }
        w.add(v)
        if withAudio { attachMicrophone(to: w) }
        guard w.startWriting() else { throw w.error ?? Failure.setup }
        writer = w
        videoInput = v
        adaptor = a
        if let session = audioSession {
            queue.async { session.startRunning() }
        }
    }

    /// Records the microphone alongside other apps (Zoom keeps its own audio): the audio session is shared, not taken over.
    private func attachMicrophone(to w: AVAssetWriter) {
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
              let mic = AVCaptureDevice.default(for: .audio),
              let input = try? AVCaptureDeviceInput(device: mic) else { return }
        let shared = AVAudioSession.sharedInstance()
        do {
            try shared.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker])
            try shared.setActive(true)
        } catch {
            return
        }
        let session = AVCaptureSession()
        session.automaticallyConfiguresApplicationAudioSession = false
        let output = AVCaptureAudioDataOutput()
        guard session.canAddInput(input), session.canAddOutput(output) else { return }
        session.addInput(input)
        session.addOutput(output)
        let fallback: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 44_100,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 96_000,
        ]
        let recommended: [String: Any]? = output.recommendedAudioSettingsForAssetWriter(writingTo: .mp4).map { dict in
            var out: [String: Any] = [:]
            for (k, v) in dict { out["\(k)"] = v }
            return out
        }
        let ai = AVAssetWriterInput(mediaType: .audio, outputSettings: recommended ?? fallback)
        ai.expectsMediaDataInRealTime = true
        guard w.canAdd(ai) else { return }
        w.add(ai)
        output.setSampleBufferDelegate(self, queue: queue)
        audioInput = ai
        audioSession = session
        hasAudio = true
    }

    /// Adds one frame. `time` is on the host clock; frames must be offered in increasing time.
    func append(board: CVPixelBuffer?, camera: CVPixelBuffer?, layout: StudioLayout, nameTag: CIImage?, at time: CMTime) {
        lock.lock(); pending += 1; lock.unlock()
        queue.async { [self] in
            defer { lock.lock(); pending -= 1; lock.unlock() }
            guard let writer, writer.status == .writing, let videoInput, let adaptor, !paused else { return }
            let pts = CMTimeSubtract(time, offset)
            if started, CMTimeCompare(pts, lastPTS) <= 0 { return }
            guard videoInput.isReadyForMoreMediaData, let pool = adaptor.pixelBufferPool else { return }
            var buffer: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &buffer)
            guard let buffer else { return }
            let image = StudioComposer.compose(board: board.map { CIImage(cvPixelBuffer: $0) },
                                               camera: camera.map { CIImage(cvPixelBuffer: $0) },
                                               layout: layout, size: size, nameTag: nameTag)
            context.render(image, to: buffer, bounds: CGRect(origin: .zero, size: size), colorSpace: CGColorSpace(name: CGColorSpace.sRGB))
            if !started {
                writer.startSession(atSourceTime: pts)
                sessionStart = pts
                started = true
            }
            if adaptor.append(buffer, withPresentationTime: pts) {
                lastPTS = pts
                lock.lock(); written += 1; lock.unlock()
            }
        }
    }

    /// The app left the screen: frames stop. The gap is cut out of the file when recording resumes.
    func pause(at time: CMTime) {
        queue.async { [self] in
            guard !paused else { return }
            paused = true
            pauseStart = time
        }
    }

    func resume(at time: CMTime) {
        queue.async { [self] in
            guard paused else { return }
            paused = false
            if pauseStart.isValid { offset = CMTimeAdd(offset, CMTimeSubtract(time, pauseStart)) }
        }
    }

    /// Closes the file. `completion` runs on the main queue with true when a playable file was written.
    func finish(completion: @escaping (Bool) -> Void) {
        queue.async { [self] in
            audioSession?.stopRunning()
            audioSession = nil
            if hasAudio { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
            guard let writer else {
                DispatchQueue.main.async { completion(false) }
                return
            }
            self.writer = nil
            guard writer.status == .writing, started else {
                writer.cancelWriting()
                DispatchQueue.main.async { completion(false) }
                return
            }
            videoInput?.markAsFinished()
            audioInput?.markAsFinished()
            writer.finishWriting {
                let ok = writer.status == .completed
                DispatchQueue.main.async { completion(ok) }
            }
        }
    }

    // MARK: Microphone (recorder queue)

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard started, !paused, let audioInput, audioInput.isReadyForMoreMediaData, writer?.status == .writing else { return }
        var pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        // Audio is stamped on the capture session's clock; video frames are stamped on the host clock.
        if let clock = audioSession?.synchronizationClock {
            pts = CMSyncConvertTime(pts, from: clock, to: CMClockGetHostTimeClock())
        }
        pts = CMTimeSubtract(pts, offset)
        guard CMTimeCompare(pts, sessionStart) >= 0 else { return }
        var timing = CMSampleTimingInfo()
        guard CMSampleBufferGetSampleTimingInfo(sampleBuffer, at: 0, timingInfoOut: &timing) == noErr else { return }
        timing.presentationTimeStamp = pts
        timing.decodeTimeStamp = .invalid
        var copy: CMSampleBuffer?
        CMSampleBufferCreateCopyWithNewTiming(allocator: kCFAllocatorDefault, sampleBuffer: sampleBuffer,
                                              sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleBufferOut: &copy)
        if let copy { audioInput.append(copy) }
    }
}
