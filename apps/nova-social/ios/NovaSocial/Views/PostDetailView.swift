import SwiftUI
import AVKit

struct PostDetailView: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let postId: String
    @State private var confirmDelete = false

    private var post: Post? { state.posts.first { $0.id == postId } }

    var body: some View {
        Group {
            if let post {
                content(post)
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle("تفاصيل المنشور")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if let client = state.client, let fresh = try? await client.post(postId) { state.upsert(fresh) }
        }
    }

    @ViewBuilder
    private func content(_ post: Post) -> some View {
        ScrollView {
            VStack(spacing: 16) {
                mediaView(post)
                    .frame(maxWidth: .infinity)
                    .frame(height: 340)
                    .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))

                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        StatusPill(status: post.status)
                        if post.isStory { FormatTag(text: "ستوري", icon: PostFormat.story.icon) }
                        Spacer()
                        Label(Formatters.weekdayDay.string(from: post.publishAt) + " · " + Formatters.time.string(from: post.publishAt),
                              systemImage: "calendar")
                            .font(Theme.font(13, .semibold))
                            .foregroundStyle(Theme.secondaryText)
                    }
                    if !post.caption.isEmpty {
                        Text(post.caption)
                            .font(Theme.font(15))
                            .foregroundStyle(Theme.text)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(16)
                .card()

                VStack(spacing: 0) {
                    SectionTitle(text: "المنصات").padding(.bottom, 8)
                    ForEach(post.targets) { t in
                        TargetRow(target: t) { if let s = t.permalink, let u = URL(string: s) { openURL(u) } }
                        if t.id != post.targets.last?.id { Divider().padding(.vertical, 8) }
                    }
                }
                .padding(16)
                .card()

                VStack(spacing: 10) {
                    if post.status.isEditable {
                        Button { state.composer = ComposerRequest(editing: post) } label: {
                            Label("تعديل المنشور", systemImage: "pencil")
                        }
                        .buttonStyle(PrimaryButtonStyle())
                    }
                    if post.status.canRetry {
                        Button { Task { await state.retry(post) } } label: {
                            Label("إعادة محاولة النشر", systemImage: "arrow.clockwise")
                        }
                        .buttonStyle(PrimaryButtonStyle())
                    }
                    if post.status != .publishing {
                        Button(role: .destructive) { confirmDelete = true } label: {
                            Label("حذف", systemImage: "trash")
                                .font(Theme.font(16, .semibold))
                                .frame(maxWidth: .infinity, minHeight: 48)
                        }
                        .foregroundStyle(Theme.danger)
                    }
                }
            }
            .padding(16)
            .padding(.bottom, 24)
        }
        .refreshable {
            if let client = state.client, let fresh = try? await client.post(postId) { state.upsert(fresh) }
        }
        .confirmationDialog("حذف المنشور؟", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("حذف", role: .destructive) {
                Task { await state.delete(post); dismiss() }
            }
        } message: {
            Text(post.status == .published ? "يُحذف من التطبيق فقط ويبقى على فيسبوك وإنستغرام." : "لن يُنشر هذا المنشور.")
        }
    }

    @ViewBuilder
    private func mediaView(_ post: Post) -> some View {
        if let m = post.media, m.isVideo, let s = m.url, let url = URL(string: s) {
            RemoteVideo(url: url)
        } else if let m = post.media, let s = m.url ?? m.thumbnailUrl, let url = URL(string: s) {
            ZStack {
                Theme.field
                AsyncImage(url: url) { img in img.resizable().scaledToFit() } placeholder: { ProgressView() }
            }
        } else {
            MediaThumb(media: post.media, cornerRadius: 0)
        }
    }
}

struct TargetRow: View {
    let target: PostTarget
    var open: () -> Void

    var color: Color {
        switch target.status {
        case "published": return Theme.success
        case "failed": return Theme.danger
        case "processing", "sending": return Theme.warning
        default: return Theme.scheduled
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                PlatformBadge(platform: target.platform, size: 28)
                VStack(alignment: .leading, spacing: 1) {
                    Text(target.platform.title).font(Theme.font(15, .bold)).foregroundStyle(Theme.text)
                    Text(target.accountName).font(Theme.font(12)).foregroundStyle(Theme.secondaryText)
                }
                Spacer()
                Text(target.statusTitle)
                    .font(Theme.font(12, .bold))
                    .foregroundStyle(color)
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .background(Capsule().fill(color.opacity(0.12)))
            }
            if let e = target.error, !e.isEmpty {
                Text(e)
                    .font(Theme.font(12))
                    .foregroundStyle(target.status == "failed" ? Theme.danger : Theme.secondaryText)
                    .textSelection(.enabled)
            }
            if target.permalink != nil {
                Button(action: open) {
                    Label("فتح المنشور", systemImage: "arrow.up.left.square")
                        .font(Theme.font(13, .semibold))
                }
            }
        }
    }
}

/// مشغل فيديو يُنشأ مرة واحدة فقط
struct RemoteVideo: View {
    let url: URL
    @State private var player: AVPlayer?
    var body: some View {
        VideoPlayer(player: player)
            .onAppear { if player == nil { player = AVPlayer(url: url) } }
            .onDisappear { player?.pause() }
    }
}
