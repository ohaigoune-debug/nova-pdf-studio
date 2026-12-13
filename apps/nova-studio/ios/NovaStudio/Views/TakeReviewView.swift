import SwiftUI
import SwiftData
import AVKit

@MainActor
@Observable
final class PlayerModel {
    let player: AVPlayer
    var time: Double = 0
    var isPlaying = false
    var duration: Double
    @ObservationIgnored private var observer: Any?
    var endTime: Double?

    init(url: URL, duration: Double) {
        player = AVPlayer(url: url)
        self.duration = duration
        observer = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.03, preferredTimescale: 600), queue: .main) { [weak self] t in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.time = t.seconds
                if let end = self.endTime, t.seconds >= end { self.pause() }
            }
        }
    }

    func play(from start: Double? = nil, until end: Double? = nil) {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
        try? AVAudioSession.sharedInstance().setActive(true)
        endTime = end
        if let start { seek(start) }
        player.play()
        isPlaying = true
    }

    func pause() { player.pause(); isPlaying = false }
    func seek(_ t: Double) { player.seek(to: CMTime(seconds: t, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) }
    func stop() { pause(); if let observer { player.removeTimeObserver(observer) }; observer = nil }
}

/// Listen/watch a take, trim it, approve it, export an enhanced copy. The original file is never modified.
struct TakeReviewView: View {
    @Bindable var take: Take
    @Environment(\.modelContext) private var context
    @Environment(\.dismiss) private var dismiss
    @State private var player: PlayerModel?
    @State private var peaks: [Float] = []
    @State private var trimStart: Double = 0
    @State private var trimEnd: Double = 0
    @State private var busy: String?
    @State private var message: String?
    @State private var confirmDelete = false
    @State private var sync = SyncService.shared

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                if take.isVideo, let player {
                    VideoPlayer(player: player.player)
                        .aspectRatio(9 / 16, contentMode: .fit)
                        .frame(maxHeight: 460)
                        .clipShape(RoundedRectangle(cornerRadius: 18))
                }
                waveformCard
                infoCard
                actions
            }
            .padding()
            .frame(maxWidth: 820)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
        .navigationTitle(take.displayName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("إغلاق") { dismiss() } }
            ToolbarItem(placement: .primaryAction) { ShareLink(item: take.url) { Image(systemName: "square.and.arrow.up") } }
        }
        .task {
            player = PlayerModel(url: take.url, duration: take.duration)
            trimEnd = take.duration
            peaks = (try? await AudioTools.waveform(url: take.url, buckets: 500)) ?? []
        }
        .onDisappear { player?.stop() }
        .overlay {
            if let busy {
                VStack(spacing: 12) { ProgressView(); Text(busy).font(AppFont.medium(15)) }
                    .padding(28).background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 20))
            }
        }
        .alert("Nova Studio", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) {
            Button("حسنًا", role: .cancel) {}
        } message: { Text(message ?? "") }
        .confirmationDialog("حذف هذه المحاولة نهائيًا من الجهاز؟", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("حذف", role: .destructive) {
                try? FileManager.default.removeItem(at: take.url)
                context.delete(take)
                try? context.save()
                dismiss()
            }
        }
    }

    private var waveformCard: some View {
        VStack(spacing: 12) {
            WaveformTrimView(peaks: peaks, duration: max(0.01, take.duration), start: $trimStart, end: $trimEnd, playhead: player?.time ?? 0) { t in
                player?.seek(t)
            }
            .frame(height: 120)
            HStack {
                Text(Format.duration(trimStart)).monospacedDigit()
                Spacer()
                Button {
                    guard let player else { return }
                    if player.isPlaying { player.pause() } else {
                        let from = (player.time < trimStart || player.time >= trimEnd - 0.05) ? trimStart : player.time
                        player.play(from: from, until: trimEnd)
                    }
                } label: {
                    Image(systemName: (player?.isPlaying ?? false) ? "pause.fill" : "play.fill")
                        .font(.system(size: 22, weight: .bold))
                        .frame(width: 58, height: 58)
                        .background(Theme.purple, in: Circle())
                        .foregroundStyle(.white)
                }
                Spacer()
                Text(Format.duration(trimEnd)).monospacedDigit()
            }
            .font(AppFont.medium(14))
            if trimStart > 0.05 || trimEnd < take.duration - 0.05 {
                Button { Task { await saveTrim() } } label: { Label("حفظ نسخة مقصوصة (\(Format.duration(trimEnd - trimStart)))", systemImage: "scissors") }
                    .buttonStyle(SecondaryButtonStyle())
            }
        }
        .card()
    }

    private var infoCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            row("السكريبت", take.script?.title ?? "—")
            row("المدة", Format.duration(take.duration))
            row("الصيغة", "\(take.format.uppercased()) · \(Format.bytes(take.sizeBytes))")
            if !take.deviceInfo.isEmpty { row("المصدر", take.deviceInfo) }
            if !take.isVideo {
                row("أعلى مستوى", take.peakDb > -159 ? String(format: "%.1f dBFS", take.peakDb) : "—")
                if take.clippingEvents > 0 {
                    Label("رُصد تشبّع (Clipping) \(take.clippingEvents) مرة — اخفض كسب الميكروفون أو ابتعد قليلًا.", systemImage: "exclamationmark.triangle.fill")
                        .font(AppFont.medium(13)).foregroundStyle(Theme.warning)
                }
            }
            HStack {
                Text("الرفع إلى الخادم").foregroundStyle(Theme.textSecondary)
                Spacer()
                if let p = sync.uploadProgress[take.id] { ProgressView(value: p).frame(width: 120) } else { Text(take.uploadState.label) }
            }
            if let e = take.uploadError { Text(e).font(AppFont.regular(12)).foregroundStyle(Theme.record) }
        }
        .font(AppFont.regular(14))
        .card()
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack { Text(k).foregroundStyle(Theme.textSecondary); Spacer(); Text(v).lineLimit(1) }
    }

    private var actions: some View {
        VStack(spacing: 10) {
            Button { approve() } label: {
                Label(take.approved ? "معتمدة ✓ (إلغاء الاعتماد)" : "اعتماد هذه المحاولة وإرسالها", systemImage: take.approved ? "checkmark.seal.fill" : "checkmark.seal")
            }
            .buttonStyle(PrimaryButtonStyle(color: take.approved ? Theme.success : Theme.purple))
            HStack(spacing: 10) {
                Button { Task { await enhance() } } label: { Label("نسخة محسّنة صوتيًا", systemImage: "wand.and.stars") }
                    .buttonStyle(SecondaryButtonStyle())
                if take.uploadState != .uploaded {
                    Button { sync.enqueueUpload(take) } label: { Label(take.uploadState == .failed ? "إعادة الرفع" : "رفع الآن", systemImage: "icloud.and.arrow.up") }
                        .buttonStyle(SecondaryButtonStyle())
                        .disabled(!sync.isConfigured)
                }
            }
            Button(role: .destructive) { confirmDelete = true } label: { Label("حذف المحاولة", systemImage: "trash") }
                .font(AppFont.medium(14)).padding(.top, 4)
        }
    }

    private func approve() {
        let newValue = !take.approved
        if newValue, let others = take.script?.takes {
            for t in others where t.id != take.id { t.approved = false }
        }
        take.approved = newValue
        try? context.save()
        if newValue {
            sync.enqueueUpload(take)
            if !sync.isConfigured { message = "اعتُمدت المحاولة. ستُرفع تلقائيًا بعد ربط الخادم في الإعدادات." }
        } else {
            Task { try? await sync.setApprovedRemote(take) }
        }
    }

    private func derived(url: URL, label: String, kind: String) -> Take {
        let d = AVURLAsset(url: url).duration.seconds
        let t = Take(script: take.script, takeNumber: take.takeNumber, kind: kind, format: url.pathExtension.lowercased(),
                     fileName: url.lastPathComponent, duration: d.isFinite ? d : 0, sizeBytes: FileStore.size(of: url), label: label, parentId: take.id,
                     deviceInfo: take.deviceInfo)
        context.insert(t)
        try? context.save()
        return t
    }

    private func saveTrim() async {
        busy = "جارٍ القص…"
        defer { busy = nil }
        let ext = take.isVideo ? "mov" : (take.format == "wav" ? "wav" : "m4a")
        let dest = FileStore.recordings.appendingPathComponent("\(UUID().uuidString).\(ext)")
        do {
            try await AudioTools.trim(source: take.url, start: trimStart, end: trimEnd, destination: dest)
            _ = derived(url: dest, label: "مقصوصة", kind: take.kind)
            message = "حُفظت نسخة مقصوصة كمحاولة جديدة. الأصل لم يتغيّر."
        } catch { message = "تعذّر القص: \(error.localizedDescription)" }
    }

    private func enhance() async {
        busy = "تحسين الصوت…"
        defer { busy = nil }
        do {
            var source = take.url
            if take.isVideo {
                let tmp = FileStore.inProgress.appendingPathComponent("\(UUID().uuidString).m4a")
                try await AudioTools.extractAudio(from: take.url, to: tmp)
                source = tmp
            }
            let dest = FileStore.recordings.appendingPathComponent("\(UUID().uuidString).wav")
            try await AudioTools.enhance(source: source, destination: dest)
            if source != take.url { try? FileManager.default.removeItem(at: source) }
            _ = derived(url: dest, label: "محسّنة", kind: "audio")
            message = "صُدّرت نسخة محسّنة (WAV) كمحاولة جديدة. الملف الأصلي محفوظ كما هو."
        } catch { message = "تعذّر التحسين: \(error.localizedDescription)" }
    }
}

/// Waveform with draggable trim handles and a playhead.
struct WaveformTrimView: View {
    let peaks: [Float]
    let duration: Double
    @Binding var start: Double
    @Binding var end: Double
    let playhead: Double
    var onScrub: (Double) -> Void

    var body: some View {
        GeometryReader { g in
            let w = g.size.width
            let x = { (t: Double) in CGFloat(t / duration) * w }
            ZStack(alignment: .leading) {
                Canvas { ctx, size in
                    guard !peaks.isEmpty else { return }
                    let bw = size.width / CGFloat(peaks.count)
                    for (i, p) in peaks.enumerated() {
                        let h = max(1.5, CGFloat(p) * size.height * 0.95)
                        let t = Double(i) / Double(peaks.count) * duration
                        let inside = t >= start && t <= end
                        let color: Color = p > 0.98 ? Theme.record : (inside ? Theme.purpleGlow : Theme.textSecondary.opacity(0.35))
                        ctx.fill(Path(CGRect(x: CGFloat(i) * bw, y: (size.height - h) / 2, width: max(0.8, bw - 0.6), height: h)), with: .color(color))
                    }
                }
                Rectangle().fill(Color.white).frame(width: 2).offset(x: x(playhead) - 1)
                handle.offset(x: x(start) - 8)
                    .gesture(DragGesture().onChanged { v in start = min(max(0, Double(v.location.x / w) * duration), end - 0.3) })
                handle.offset(x: x(end) - 8)
                    .gesture(DragGesture().onChanged { v in end = max(min(duration, Double(v.location.x / w) * duration), start + 0.3) })
            }
            .contentShape(Rectangle())
            .onTapGesture { loc in onScrub(min(duration, max(0, Double(loc.x / w) * duration))) }
        }
        .environment(\.layoutDirection, .leftToRight) // time flows left → right
        .padding(.vertical, 4)
        .background(Theme.background.opacity(0.6), in: RoundedRectangle(cornerRadius: 12))
        .overlay {
            if peaks.isEmpty { ProgressView() }
        }
    }

    private var handle: some View {
        RoundedRectangle(cornerRadius: 4).fill(Theme.purple).frame(width: 16)
            .overlay(Capsule().fill(.white).frame(width: 3, height: 26))
    }
}
