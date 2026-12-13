import SwiftUI
import SwiftData
import AVFoundation

enum StudioMode: String {
    case audio, video, practice
    var title: String {
        switch self {
        case .audio: "استوديو التسجيل الصوتي"
        case .video: "استوديو تسجيل الفيديو"
        case .practice: "التدريب على القراءة"
        }
    }
}

struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession
    let position: AVCaptureDevice.Position

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        override func layoutSubviews() {
            super.layoutSubviews()
            let o = window?.windowScene?.interfaceOrientation ?? .portrait
            let angle = VideoRecorder.rotationAngle(for: o)
            if let c = previewLayer.connection, c.isVideoRotationAngleSupported(angle) { c.videoRotationAngle = angle }
        }
    }

    func makeUIView(context: Context) -> PreviewView {
        let v = PreviewView()
        v.previewLayer.session = session
        v.previewLayer.videoGravity = .resizeAspectFill
        v.backgroundColor = .black
        return v
    }

    func updateUIView(_ v: PreviewView, context: Context) { v.setNeedsLayout() }
}

struct RecordingStudioView: View {
    let script: Script
    let mode: StudioMode

    @Environment(\.dismiss) private var dismiss
    @Environment(\.modelContext) private var context
    @AppStorage("video.quality") private var qualityRaw = VideoQuality.hd1080.rawValue
    @AppStorage("audio.format") private var audioFormatRaw = AudioFormatChoice.wav.rawValue
    @AppStorage("video.position") private var positionRaw = "front"

    @State private var settings: PrompterSettings
    @State private var engine: TeleprompterEngine
    @State private var audio = AudioRecorder()
    @State private var video = VideoRecorder()
    @State private var follower: SpeechFollower?
    @State private var countdown: Int?
    @State private var showPrompter = true
    @State private var showSettings = false
    @State private var reviewTake: Take?
    @State private var currentTakeId = UUID()
    @State private var permissionError: String?
    @State private var practiceTime: TimeInterval = 0
    @State private var practiceTimer: Timer?
    @State private var errorMessage: String?

    init(script: Script, mode: StudioMode) {
        self.script = script
        self.mode = mode
        let s = script.prompter
        _settings = State(initialValue: s)
        _engine = State(initialValue: TeleprompterEngine(settings: s))
    }

    private var isRecording: Bool {
        switch mode {
        case .audio: audio.status == .recording || audio.status == .paused || audio.status == .interrupted
        case .video: video.status == .recording
        case .practice: engine.isScrolling || practiceTimer != nil
        }
    }

    private var elapsed: TimeInterval {
        switch mode {
        case .audio: audio.elapsed
        case .video: video.elapsed
        case .practice: practiceTime
        }
    }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                Color.black.ignoresSafeArea()
                if mode == .video {
                    CameraPreview(session: video.session, position: video.position).ignoresSafeArea()
                }
                if showPrompter {
                    prompter(in: geo.size)
                }
                VStack(spacing: 0) {
                    topBar
                    Spacer()
                    if mode == .audio { audioMeters.padding(.horizontal).padding(.bottom, 8) }
                    if mode == .practice, let f = follower { smartScrollStatus(f) }
                    TeleprompterLiveControls(engine: engine) { showSettings = true }
                        .padding(.bottom, 10)
                    bottomBar
                }
                .padding(.horizontal, 8)
                if let countdown { countdownOverlay(countdown) }
                if let permissionError { permissionOverlay(permissionError) }
            }
        }
        .statusBarHidden(true)
        .persistentSystemOverlays(.hidden)
        .environment(\.layoutDirection, .rightToLeft)
        .task { await prepare() }
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
            engine.pause()
            follower?.stop()
            practiceTimer?.invalidate()
            if mode == .video { video.stopRunning() }
            if audio.status != .idle { audio.cancel() }
        }
        .onChange(of: settings) { _, s in
            engine.apply(s)
            script.prompter = s
            try? context.save()
        }
        .onChange(of: engine.finished) { _, done in
            // Text reached the end: stop the practice timer; recordings keep running until the user stops.
            if done, mode == .practice { stopPractice() }
        }
        .sheet(isPresented: $showSettings) {
            NavigationStack { TeleprompterSettingsView(settings: $settings, script: script, contentHeight: engine.contentHeight) }
                .presentationDetents([.medium, .large])
        }
        .sheet(item: $reviewTake, onDismiss: { currentTakeId = UUID() }) { t in
            NavigationStack { TakeReviewView(take: t) }
        }
        .alert("تنبيه", isPresented: Binding(get: { errorMessage != nil }, set: { if !$0 { errorMessage = nil } })) {
            Button("حسنًا", role: .cancel) {}
        } message: { Text(errorMessage ?? "") }
    }

    // MARK: Layout

    @ViewBuilder
    private func prompter(in size: CGSize) -> some View {
        if mode == .video {
            let h = size.height * settings.panelHeight
            VStack(spacing: 0) {
                if !settings.panelAtTop { Spacer() }
                TeleprompterView(paragraphs: script.paragraphs, settings: settings, engine: engine, showsPanel: true)
                    .frame(width: size.width * min(1, settings.textWidth + 0.06), height: h)
                    .clipShape(RoundedRectangle(cornerRadius: 18))
                    .padding(.top, settings.panelAtTop ? 64 : 0)
                if settings.panelAtTop { Spacer() }
            }
        } else {
            TeleprompterView(paragraphs: script.paragraphs, settings: settings, engine: engine, showsPanel: false)
                .padding(.top, 70)
                .padding(.bottom, mode == .audio ? 250 : 180)
        }
    }

    private var topBar: some View {
        HStack(spacing: 10) {
            circleButton("xmark", label: "إغلاق") { close() }
                .disabled(isRecording && mode != .practice)
            Spacer()
            HStack(spacing: 8) {
                if isRecording && mode != .practice {
                    Circle().fill(Theme.record).frame(width: 10, height: 10)
                }
                Text(Format.timer(elapsed)).font(.system(size: 16, weight: .semibold, design: .monospaced))
                if mode == .audio, audio.status == .interrupted { Text("متوقف (مكالمة)").font(AppFont.medium(12)).foregroundStyle(Theme.warning) }
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(.black.opacity(0.55), in: Capsule())
            Spacer()
            if mode == .video {
                Text(video.activeQuality.rawValue).font(AppFont.semibold(12)).padding(.horizontal, 8).padding(.vertical, 4)
                    .background(.black.opacity(0.5), in: Capsule())
                circleButton("arrow.triangle.2.circlepath.camera", label: "تبديل الكاميرا") {
                    Task {
                        await video.switchCamera(quality: VideoQuality(rawValue: qualityRaw) ?? .hd1080)
                        positionRaw = video.position == .front ? "front" : "back"
                    }
                }
                .disabled(isRecording)
            } else {
                Text(mode == .practice ? "تدريب" : AudioSessionManager.currentInputName)
                    .font(AppFont.medium(12)).lineLimit(1)
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .background(.black.opacity(0.5), in: Capsule())
            }
        }
        .foregroundStyle(.white)
        .padding(.top, 8)
    }

    private var audioMeters: some View {
        VStack(spacing: 8) {
            LiveWaveform(levels: audio.levelHistory)
                .frame(height: 54)
            HStack(spacing: 10) {
                LevelMeter(level: audio.level, peak: audio.peak)
                    .frame(height: 10)
                if audio.isClipping || audio.clippingEvents > 0 {
                    Label(audio.isClipping ? "تشبّع!" : "تشبّع ×\(audio.clippingEvents)", systemImage: "exclamationmark.triangle.fill")
                        .font(AppFont.semibold(12))
                        .foregroundStyle(audio.isClipping ? Theme.record : Theme.warning)
                }
            }
        }
        .padding(12)
        .background(Theme.card.opacity(0.85), in: RoundedRectangle(cornerRadius: 16))
    }

    private var bottomBar: some View {
        HStack {
            Button { showPrompter.toggle() } label: {
                VStack(spacing: 4) {
                    Image(systemName: showPrompter ? "text.alignright" : "eye.slash")
                    Text("سكريبت").font(AppFont.medium(11))
                }
                .frame(width: 64, height: 56)
                .background(Theme.card.opacity(0.85), in: RoundedRectangle(cornerRadius: 14))
            }
            Spacer()
            recordButton
            Spacer()
            Button { showSettings = true } label: {
                VStack(spacing: 4) {
                    Image(systemName: "slider.horizontal.3")
                    Text("إعدادات").font(AppFont.medium(11))
                }
                .frame(width: 64, height: 56)
                .background(Theme.card.opacity(0.85), in: RoundedRectangle(cornerRadius: 14))
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 16)
        .padding(.bottom, 12)
    }

    private var recordButton: some View {
        Button { Task { await toggleRecording() } } label: {
            ZStack {
                Circle().stroke(.white, lineWidth: 4).frame(width: 78, height: 78)
                if mode == .practice {
                    Image(systemName: isRecording ? "stop.fill" : "play.fill").font(.system(size: 28, weight: .bold)).foregroundStyle(.white)
                } else if isRecording {
                    RoundedRectangle(cornerRadius: 8).fill(Theme.record).frame(width: 32, height: 32)
                } else {
                    Circle().fill(Theme.record).frame(width: 62, height: 62)
                }
            }
        }
        .disabled(countdown != nil || video.status == .finishing || audio.status == .finishing || (mode == .video && video.status != .ready && video.status != .recording))
        .accessibilityLabel(isRecording ? "إيقاف" : "بدء")
    }

    private func smartScrollStatus(_ f: SpeechFollower) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "waveform.badge.mic")
            switch f.state {
            case .listening: Text(f.onDevice ? "التمرير الذكي يستمع (على الجهاز)" : "التمرير الذكي يستمع")
            case .unauthorized: Text("اسمح بالتعرف على الكلام من الإعدادات")
            case .unavailable: Text("التعرف على العربية غير متاح الآن")
            case .error(let e): Text(e).lineLimit(1)
            case .idle: Text("التمرير الذكي")
            }
        }
        .font(AppFont.medium(12))
        .foregroundStyle(.white)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(Theme.purple.opacity(0.5), in: Capsule())
        .padding(.bottom, 8)
    }

    private func circleButton(_ icon: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 17, weight: .semibold))
                .frame(width: 42, height: 42)
                .background(.black.opacity(0.5), in: Circle())
        }
        .accessibilityLabel(label)
    }

    private func countdownOverlay(_ n: Int) -> some View {
        ZStack {
            Color.black.opacity(0.35).ignoresSafeArea()
            Text("\(n)")
                .font(.system(size: 140, weight: .heavy, design: .rounded))
                .foregroundStyle(.white)
                .shadow(color: Theme.purple, radius: 30)
                .contentTransition(.numericText(countsDown: true))
                .animation(.snappy, value: n)
        }
        .onTapGesture { countdown = nil }
    }

    private func permissionOverlay(_ text: String) -> some View {
        VStack(spacing: 14) {
            Image(systemName: "lock.fill").font(.largeTitle)
            Text(text).font(AppFont.medium(16)).multilineTextAlignment(.center)
            Button("فتح الإعدادات") { if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) } }
                .buttonStyle(PrimaryButtonStyle())
                .frame(maxWidth: 260)
            Button("إغلاق") { dismiss() }.font(AppFont.medium(15))
        }
        .padding(30)
        .foregroundStyle(.white)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 24))
        .padding()
    }

    // MARK: Actions

    private func prepare() async {
        switch mode {
        case .video:
            guard await VideoRecorder.requestCamera() else { permissionError = "يحتاج التطبيق إلى إذن الكاميرا لتسجيل الفيديو."; return }
            guard await AudioSessionManager.requestMicrophone() else { permissionError = "يحتاج التطبيق إلى إذن الميكروفون."; return }
            await video.configure(position: positionRaw == "back" ? .back : .front, quality: VideoQuality(rawValue: qualityRaw) ?? .hd1080)
            if case .failed(let e) = video.status { errorMessage = e }
            video.onUnexpectedFinish = { url, ok in
                Task { await handleUnexpectedVideoStop(url: url, ok: ok) }
            }
        case .audio:
            guard await AudioSessionManager.requestMicrophone() else { permissionError = "يحتاج التطبيق إلى إذن الميكروفون."; return }
        case .practice:
            if settings.smartScroll {
                let f = SpeechFollower(paragraphs: script.paragraphs)
                f.onProgress = { [engine] p, frac in
                    let tops = engine.paragraphTops
                    guard let top = tops[p] else { return }
                    let next = tops[p + 1] ?? engine.contentHeight
                    engine.follow(toOffset: top + (next - top) * frac)
                }
                follower = f
            }
        }
    }

    private func toggleRecording() async {
        if isRecording {
            await stop()
        } else {
            await runCountdown()
        }
    }

    private func runCountdown() async {
        let n = settings.countdown
        if n > 0 {
            for i in stride(from: n, through: 1, by: -1) {
                countdown = i
                try? await Task.sleep(for: .seconds(1))
                if countdown == nil { return } // cancelled by tap
            }
        }
        countdown = nil
        await start()
    }

    private func start() async {
        currentTakeId = UUID()
        switch mode {
        case .audio:
            do {
                try audio.start(takeId: currentTakeId, scriptId: script.id, format: AudioFormatChoice(rawValue: audioFormatRaw) ?? .wav)
            } catch { errorMessage = error.localizedDescription; return }
        case .video:
            let o = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.interfaceOrientation }.first ?? .portrait
            video.start(takeId: currentTakeId, scriptId: script.id, orientation: o)
        case .practice:
            practiceTime = 0
            practiceTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
                MainActor.assumeIsolated { practiceTime += 0.25 }
            }
            if let follower {
                await follower.start()
                return // speech drives the scroll
            }
        }
        if engine.finished { engine.reset() }
        engine.start()
    }

    private func stop() async {
        engine.pause()
        switch mode {
        case .audio:
            let format = AudioFormatChoice(rawValue: audioFormatRaw) ?? .wav
            let peak = Double(audio.peakDb), clips = audio.clippingEvents
            do {
                let (url, duration) = try await audio.stop(takeId: currentTakeId, format: format)
                let t = makeTake(url: url, kind: "audio", duration: duration)
                t.peakDb = peak
                t.clippingEvents = clips
                if let e = audio.lastError { errorMessage = e }
                finishTake(t)
            } catch { errorMessage = "تعذّر حفظ التسجيل: \(error.localizedDescription)" }
        case .video:
            if let result = await video.stop(takeId: currentTakeId) {
                let (url, duration, complete) = result
                let t = makeTake(url: url, kind: "video", duration: duration)
                if !complete { t.label = "مقطوع" }
                finishTake(t)
            } else if case .failed(let e) = video.status { errorMessage = e }
        case .practice:
            stopPractice()
        }
    }

    private func stopPractice() {
        practiceTimer?.invalidate()
        practiceTimer = nil
        follower?.stop()
        engine.pause()
    }

    private func handleUnexpectedVideoStop(url: URL, ok: Bool) async {
        engine.pause()
        guard let result = await video.finalize(tmp: url, ok: ok, takeId: currentTakeId) else { return }
        let (dest, duration, _) = result
        let t = makeTake(url: dest, kind: "video", duration: duration)
        t.label = "مقطوع"
        finishTake(t)
        errorMessage = "توقّف التسجيل بسبب مقاطعة (مكالمة أو تطبيق آخر). حُفظ ما سُجّل حتى تلك اللحظة."
    }

    private func makeTake(url: URL, kind: String, duration: Double) -> Take {
        let info = kind == "video" ? "\(video.position == .front ? "front" : "back") \(video.activeQuality.rawValue)" : AudioSessionManager.currentInputName
        return Take(id: currentTakeId, script: script, takeNumber: script.nextTakeNumber, kind: kind, format: url.pathExtension.lowercased(),
                    fileName: url.lastPathComponent, duration: duration, sizeBytes: FileStore.size(of: url), deviceInfo: info)
    }

    private func finishTake(_ t: Take) {
        context.insert(t)
        script.updatedAt = .now
        if let p = script.project, p.status == .draft || p.status == .scripting { p.status = .recording; p.needsPush = true }
        try? context.save()
        reviewTake = t
    }

    private func close() {
        if mode == .practice { stopPractice() }
        dismiss()
    }
}

struct LevelMeter: View {
    let level: Float
    let peak: Float
    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.white.opacity(0.1))
                Capsule()
                    .fill(LinearGradient(colors: [Theme.success, Theme.warning, Theme.record], startPoint: .leading, endPoint: .trailing))
                    .mask(alignment: .leading) { Rectangle().frame(width: g.size.width * CGFloat(level)) }
                Rectangle().fill(.white).frame(width: 2).offset(x: g.size.width * CGFloat(peak) - 1)
            }
        }
        .environment(\.layoutDirection, .leftToRight)
        .animation(.linear(duration: 0.05), value: level)
    }
}

struct LiveWaveform: View {
    let levels: [Float]
    var body: some View {
        Canvas { ctx, size in
            let n = max(1, levels.count)
            let w = size.width / CGFloat(max(n, 120))
            for (i, l) in levels.enumerated() {
                let h = max(2, CGFloat(l) * size.height)
                let x = size.width - CGFloat(n - i) * w
                let r = CGRect(x: x, y: (size.height - h) / 2, width: max(1, w - 1), height: h)
                ctx.fill(Path(roundedRect: r, cornerRadius: 1), with: .color(l > 0.95 ? Theme.record : Theme.purpleGlow))
            }
        }
        .environment(\.layoutDirection, .leftToRight)
    }
}
