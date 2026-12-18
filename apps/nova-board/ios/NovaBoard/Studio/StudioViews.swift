import AVFoundation
import AVKit
import SwiftUI
import UIKit

/// Hosts the camera's preview layer.
struct CameraPreviewView: UIViewRepresentable {
    let layer: AVCaptureVideoPreviewLayer

    func makeUIView(context: Context) -> PreviewHost {
        let v = PreviewHost()
        v.backgroundColor = .black
        v.clipsToBounds = true
        v.attach(layer)
        return v
    }

    func updateUIView(_ v: PreviewHost, context: Context) {
        v.attach(layer)
    }

    final class PreviewHost: UIView {
        private weak var hosted: CALayer?

        func attach(_ l: CALayer) {
            if l.superlayer !== layer { layer.addSublayer(l) }
            hosted = l
            setNeedsLayout()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            hosted?.frame = bounds
            CATransaction.commit()
        }
    }
}

/// The teacher's picture inside the broadcast frame, with a plain message when there is no picture to show.
struct StudioCameraPane: View {
    @ObservedObject var camera: CameraFeed
    var nameTag: String
    var circle: Bool

    var body: some View {
        GeometryReader { geo in
            ZStack {
                Color(hex: "#17263F")
                if camera.isDemo {
                    // Clipping hides the overflow of a filled image but does not stop it from taking touches:
                    // without this, the picture would swallow strokes on the board beside the pane.
                    Image(uiImage: CameraFeed.demoImage)
                        .resizable()
                        .scaledToFill()
                        .frame(width: geo.size.width, height: geo.size.height)
                        .clipped()
                        .allowsHitTesting(false)
                } else if camera.status == .running || camera.status == .starting || camera.status == .interrupted {
                    CameraPreviewView(layer: camera.previewLayer)
                }
                if !camera.isDemo { notice(width: geo.size.width) }
                if !circle { tag(width: geo.size.width) }
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("studio-camera-pane")
    }

    @ViewBuilder
    private func notice(width: CGFloat) -> some View {
        switch camera.status {
        case .starting:
            ProgressView().tint(.white)
        case .unauthorized:
            message("video.slash", L("اسمح للتطبيق باستعمال الكاميرا من الإعدادات."), width: width) {
                Button(L("فتح الإعدادات")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                .buttonStyle(.borderedProminent)
            }
        case .noCamera:
            message("cable.connector", L("لا توجد كاميرا. وصّل كاميرا USB بالآيباد."), width: width) { EmptyView() }
        case .interrupted:
            message("pause.circle", L("الكاميرا متوقفة مؤقتًا: يستعملها تطبيق آخر."), width: width) { EmptyView() }
        case .failed:
            message("exclamationmark.triangle", L("تعذّر تشغيل الكاميرا."), width: width) { EmptyView() }
        case .idle, .running:
            EmptyView()
        }
    }

    private func message<Extra: View>(_ symbol: String, _ text: String, width: CGFloat, @ViewBuilder extra: () -> Extra) -> some View {
        VStack(spacing: circle ? 2 : 10) {
            Image(systemName: symbol).font(.system(size: circle ? 20 : 30, weight: .medium))
            if !circle {
                Text(text).font(.subheadline.weight(.semibold)).multilineTextAlignment(.center)
                extra()
            }
        }
        .foregroundStyle(.white)
        .padding(circle ? 4 : 16)
        .frame(maxWidth: width)
        .background(circle ? Color.clear : Color.black.opacity(0.45))
        .accessibilityLabel(text)
    }

    @ViewBuilder
    private func tag(width: CGFloat) -> some View {
        let name = nameTag.trimmingCharacters(in: .whitespacesAndNewlines)
        if !name.isEmpty, width > 40 {
            let m = StudioNameTag.metrics(paneWidth: width)
            Text(name)
                .font(.system(size: m.font, weight: .bold))
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .foregroundStyle(.white)
                .padding(.horizontal, m.padding)
                .frame(width: m.width, height: m.height)
                .background(Brand.navy.opacity(0.94), in: RoundedRectangle(cornerRadius: m.corner))
                .padding(.bottom, m.margin)
                .frame(maxHeight: .infinity, alignment: .bottom)
                .accessibilityIdentifier("studio-name-tag")
        }
    }
}

/// The small tool strip under the broadcast frame. People watching the shared screen see it too, so it stays compact.
struct StudioStrip: View {
    @ObservedObject var studio: LiveStudio
    @ObservedObject var camera: CameraFeed
    @ObservedObject var model: EditorModel
    @ObservedObject var tools: ToolState
    var onExit: () -> Void

    @State private var showMore = false

    var body: some View {
        GeometryReader { geo in
            Group {
                // Two rows whenever the strip is tall enough: the pens then get the full width.
                if geo.size.height < 120 {
                    HStack(spacing: 6) {
                        controls
                        separator
                        ToolPalette(tools: tools, vertical: false)
                        separator
                        pageControls
                    }
                } else {
                    VStack(spacing: 8) {
                        HStack(spacing: 6) {
                            controls
                            Spacer(minLength: 4)
                            pageControls
                        }
                        ToolPalette(tools: tools, vertical: false)
                    }
                }
            }
            .padding(.horizontal, 12)
            // A tall strip (portrait) keeps its tools right under the frame instead of far below it.
            .padding(.top, geo.size.height > 200 ? 14 : 0)
            .frame(width: geo.size.width, height: geo.size.height, alignment: geo.size.height > 200 ? .top : .center)
        }
        .background(Color(hex: "#101A30"))
        .environment(\.colorScheme, .dark)
    }

    private var separator: some View {
        Rectangle().fill(Color.white.opacity(0.22)).frame(width: 1, height: 28).padding(.horizontal, 2)
    }

    @ViewBuilder
    private var controls: some View {
        Button(action: onExit) {
            Image(systemName: "xmark").font(.system(size: 16, weight: .bold)).frame(width: 44, height: 44)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L("الخروج من وضع البث"))
        .accessibilityIdentifier("studio-exit")

        Button { studio.toggleRecording() } label: {
            HStack(spacing: 8) {
                ZStack {
                    Circle().stroke(Color.white, lineWidth: 2).frame(width: 24, height: 24)
                    if studio.isRecording {
                        RoundedRectangle(cornerRadius: 3).fill(Color(hex: "#FF453A")).frame(width: 11, height: 11)
                    } else {
                        Circle().fill(Color(hex: "#FF453A")).frame(width: 16, height: 16)
                    }
                }
                Text(studio.isRecording ? LiveStudio.timeText(studio.seconds) : L("تسجيل"))
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                if studio.isRecording, !studio.recordingHasAudio, !camera.isDemo {
                    Image(systemName: "mic.slash.fill").font(.footnote)
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 44)
            .background(Color.white.opacity(studio.isRecording ? 0.2 : 0.1), in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(studio.isRecording ? L("إيقاف التسجيل") : L("تسجيل الحصة"))
        .accessibilityIdentifier("studio-record")

        Menu {
            ForEach(StudioLayout.allCases) { l in
                Button { studio.layout = l } label: {
                    Label(l.title, systemImage: studio.layout == l ? "checkmark" : l.symbol)
                }
            }
        } label: {
            stripIcon(studio.layout.symbol, L("التخطيط"))
        }
        .accessibilityIdentifier("studio-layout")

        Menu {
            if camera.options.isEmpty {
                Text(L("لا توجد كاميرا. وصّل كاميرا USB بالآيباد."))
            }
            ForEach(camera.options) { o in
                Button { camera.select(o.id) } label: {
                    Label(o.name, systemImage: camera.selectedID == o.id ? "checkmark" : (o.external ? "cable.connector" : "ipad"))
                }
            }
            Divider()
            Toggle(L("عكس الصورة كالمرآة"), isOn: $camera.mirrored)
        } label: {
            stripIcon(studio.layout.showsCamera ? "video.fill" : "video.slash.fill", L("الكاميرا"))
        }
        .accessibilityIdentifier("studio-camera")

        Button { showMore = true } label: {
            stripIcon("slider.horizontal.3", L("إعدادات البث والتسجيلات"))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("studio-more")
        .popover(isPresented: $showMore) {
            StudioSettings(studio: studio)
                .environment(\.colorScheme, .light)
        }
    }

    @ViewBuilder
    private var pageControls: some View {
        stripButton("arrow.uturn.backward", L("تراجع"), id: "studio-undo") { model.canvas.undo() }
        stripButton("arrow.uturn.forward", L("إعادة"), id: "studio-redo") { model.canvas.redo() }
        stripButton("chevron.up", L("الصفحة السابقة"), id: "studio-page-prev") { model.step(-1) }
        Text(verbatim: "\(model.pageIndex + 1) / \(model.pages.count)")
            .font(.subheadline.monospacedDigit())
            .frame(minWidth: 48)
            .accessibilityIdentifier("studio-page-counter")
        stripButton("chevron.down", L("الصفحة التالية"), id: "studio-page-next") { model.step(1) }
        stripButton("plus", L("سبورة جديدة بمقاس البث"), id: "studio-page-add") { model.addBroadcastPage() }
        stripButton("arrow.up.left.and.arrow.down.right", L("ملاءمة الصفحة"), id: "studio-fit") { model.canvas.zoomToFit() }
    }

    private func stripIcon(_ symbol: String, _ title: String) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 17, weight: .medium))
            .frame(width: 40, height: 44)
            .contentShape(Rectangle())
            .accessibilityLabel(title)
    }

    private func stripButton(_ symbol: String, _ title: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { stripIcon(symbol, title) }
            .buttonStyle(.plain)
            .accessibilityIdentifier(id)
            .help(title)
    }
}

/// Name tag, how to go live, and the recordings made on this iPad.
struct StudioSettings: View {
    @ObservedObject var studio: LiveStudio
    @State private var shared: SharedFile?
    @State private var playing: SharedFile?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(L("الاسم تحت الصورة")).font(.headline)
                    TextField(L("مثال: الأستاذ أحمد"), text: $studio.nameTag)
                        .textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("studio-name-field")
                    Text(L("اتركه فارغًا لإخفائه.")).font(.footnote).foregroundStyle(.secondary)
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text(L("للبث عبر Zoom")).font(.headline)
                    Text(L("في Zoom على هذا الآيباد: مشاركة المحتوى ← الشاشة ← بدء البث، ثم ارجع إلى NOVA Board."))
                        .font(.subheadline)
                    Text(L("كل ما على الشاشة يراه الحاضرون، فشغّل «عدم الإزعاج» قبل الحصة."))
                        .font(.footnote).foregroundStyle(.secondary)
                }

                VStack(alignment: .leading, spacing: 8) {
                    Text(L("التسجيلات")).font(.headline)
                    if studio.recordings.isEmpty {
                        Text(L("لا توجد تسجيلات بعد.")).font(.subheadline).foregroundStyle(.secondary)
                    }
                    ForEach(Array(studio.recordings.enumerated()), id: \.element.id) { index, rec in
                        RecordingRow(recording: rec, index: index,
                                     onPlay: { playing = SharedFile(url: rec.url) },
                                     onShare: { shared = SharedFile(url: rec.url) },
                                     onDelete: { studio.delete(rec) })
                    }
                }
            }
            .padding(18)
        }
        .frame(width: 440, height: 520)
        .onAppear { studio.refreshRecordings() }
        .sheet(item: $shared) { file in ActivityView(items: [file.url]) }
        .fullScreenCover(item: $playing) { file in RecordingPlayer(url: file.url) }
    }
}

/// Plays a recording back, so the teacher can check it before sharing.
struct RecordingPlayer: View {
    let url: URL
    @Environment(\.dismiss) private var dismiss
    @State private var player: AVPlayer?

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()
            if let player {
                VideoPlayer(player: player).ignoresSafeArea(edges: .bottom)
            }
            Button { dismiss() } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(Color.black.opacity(0.55), in: Circle())
            }
            .padding(16)
            .accessibilityLabel(L("إغلاق"))
            .accessibilityIdentifier("recording-player-close")
        }
        .onAppear {
            let p = AVPlayer(url: url)
            player = p
            p.play()
        }
        .onDisappear { player?.pause() }
    }
}

struct RecordingRow: View {
    let recording: LiveStudio.Recording
    let index: Int
    var onPlay: () -> Void
    var onShare: () -> Void
    var onDelete: () -> Void
    @State private var thumb: UIImage?
    @State private var duration: String?
    @State private var confirmDelete = false

    var body: some View {
        HStack(spacing: 10) {
            Button(action: onPlay) {
                ZStack {
                    Color.black
                    if let thumb { Image(uiImage: thumb).resizable().scaledToFit() }
                    Image(systemName: "play.circle.fill")
                        .font(.system(size: 26))
                        .foregroundStyle(.white.opacity(0.9))
                }
                .frame(width: 128, height: 72)
                .clipShape(RoundedRectangle(cornerRadius: 8))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L("تشغيل التسجيل"))
            .accessibilityIdentifier("recording-play-\(index)")

            VStack(alignment: .leading, spacing: 3) {
                Text(recording.date.formatted(date: .abbreviated, time: .shortened)).font(.subheadline.weight(.semibold))
                Text(verbatim: [duration, ByteCountFormatter.string(fromByteCount: recording.bytes, countStyle: .file)].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote).foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            Button(action: onShare) {
                Image(systemName: "square.and.arrow.up").frame(width: 40, height: 40)
            }
            .accessibilityLabel(L("مشاركة أو حفظ التسجيل"))
            .accessibilityIdentifier("recording-share-\(index)")
            Button(role: .destructive) { confirmDelete = true } label: {
                Image(systemName: "trash").frame(width: 40, height: 40)
            }
            .accessibilityLabel(L("حذف التسجيل"))
            .accessibilityIdentifier("recording-delete-\(index)")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("recording-row-\(index)")
        .confirmationDialog(L("حذف هذا التسجيل نهائيًا؟"), isPresented: $confirmDelete, titleVisibility: .visible) {
            Button(L("حذف"), role: .destructive, action: onDelete)
            Button(L("إلغاء"), role: .cancel) {}
        }
        .task(id: recording.id) {
            let asset = AVURLAsset(url: recording.url)
            if let d = try? await asset.load(.duration), d.seconds.isFinite {
                duration = LiveStudio.timeText(Int(d.seconds.rounded()))
                let generator = AVAssetImageGenerator(asset: asset)
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 640, height: 360)
                let at = CMTime(seconds: d.seconds / 2, preferredTimescale: 600)
                if let result = try? await generator.image(at: at) { thumb = UIImage(cgImage: result.image) }
            }
        }
    }
}
