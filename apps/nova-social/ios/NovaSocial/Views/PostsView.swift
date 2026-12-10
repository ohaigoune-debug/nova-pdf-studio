import SwiftUI

enum PostFilter: String, CaseIterable, Identifiable {
    case all, scheduled, published, failed
    var id: String { rawValue }
    var title: String {
        switch self { case .all: return "الكل"; case .scheduled: return "مجدولة"; case .published: return "منشورة"; case .failed: return "فشلت" }
    }
    func matches(_ p: Post) -> Bool {
        switch self {
        case .all: return true
        case .scheduled: return p.status == .scheduled || p.status == .publishing
        case .published: return p.status == .published || p.status == .partial
        case .failed: return p.status == .failed || p.status == .partial
        }
    }
}

struct PostsView: View {
    @Environment(AppState.self) private var state
    @State private var filter: PostFilter = .all
    @State private var path: [Post] = []
    @State private var pendingDelete: Post?

    private var filtered: [Post] { state.posts.filter(filter.matches) }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                if let s = state.status, s.accountsNeedingReconnect > 0 || state.accounts.isEmpty {
                    ConnectBanner(empty: state.accounts.isEmpty)
                }
                filterBar
                if filtered.isEmpty && !state.isLoading {
                    EmptyStateView(icon: "calendar.badge.plus",
                                   title: filter == .all ? "لا توجد منشورات بعد" : "لا شيء هنا",
                                   message: "اضغط زر + لجدولة أول منشور على فيسبوك وإنستغرام.")
                        .padding(.top, 40)
                }
                LazyVStack(spacing: 12) {
                    ForEach(filtered) { post in
                        NavigationLink(value: post) { PostCard(post: post) }
                            .buttonStyle(.plain)
                            .contextMenu {
                                if post.status.isEditable {
                                    Button { state.composer = ComposerRequest(editing: post) } label: { Label("تعديل", systemImage: "pencil") }
                                }
                                if post.status.canRetry {
                                    Button { Task { await state.retry(post) } } label: { Label("إعادة المحاولة", systemImage: "arrow.clockwise") }
                                }
                                if post.status != .publishing {
                                    Button(role: .destructive) { pendingDelete = post } label: { Label("حذف", systemImage: "trash") }
                                }
                            }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle("المنشورات")
        .navigationBarTitleDisplayMode(.large)
        .navigationDestination(for: Post.self) { PostDetailView(postId: $0.id) }
        .navigationDestination(isPresented: Binding(get: { state.openPostId != nil }, set: { if !$0 { state.openPostId = nil } })) {
            if let id = state.openPostId { PostDetailView(postId: id) }
        }
        .refreshable { await state.refreshAll() }
        .task(id: "poll") {
            // تحديث تلقائي خفيف ما دامت الشاشة مفتوحة
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                if state.posts.contains(where: { $0.status == .publishing || ($0.status == .scheduled && $0.publishAt < Date().addingTimeInterval(120)) }) {
                    await state.refreshPosts()
                }
            }
        }
        .confirmationDialog("حذف المنشور؟", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible) {
            Button("حذف", role: .destructive) { if let p = pendingDelete { Task { await state.delete(p) } } }
        } message: {
            Text(pendingDelete?.status == .published ? "يُحذف من التطبيق فقط ويبقى على فيسبوك وإنستغرام." : "لن يُنشر هذا المنشور.")
        }
    }

    private var filterBar: some View {
        HStack(spacing: 6) {
            ForEach(PostFilter.allCases) { f in
                let count = state.posts.filter(f.matches).count
                Button {
                    withAnimation(.snappy) { filter = f }
                } label: {
                    HStack(spacing: 4) {
                        Text(f.title)
                        if f != .all && count > 0 { Text("\(count)").font(Theme.font(11, .bold)).opacity(0.8) }
                    }
                    .font(Theme.font(14, .semibold))
                    .foregroundStyle(filter == f ? .white : Theme.secondaryText)
                    .frame(maxWidth: .infinity, minHeight: 38)
                    .background(Capsule().fill(filter == f ? AnyShapeStyle(Theme.brandGradient) : AnyShapeStyle(Color.clear)))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(4)
        .background(Capsule().fill(Theme.card))
        .overlay(Capsule().stroke(Theme.cardStroke, lineWidth: 0.6))
    }
}

struct PostCard: View {
    let post: Post

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            MediaThumb(media: post.media)
                .frame(width: 96, height: 96)
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    StatusPill(status: post.status)
                    if post.isStory { FormatTag(text: "ستوري", icon: PostFormat.story.icon) }
                    if post.fromClaude { FormatTag(text: "Claude", icon: "sparkles") }
                    Spacer()
                    if post.status == .publishing { ProgressView().controlSize(.small) }
                }
                Text(post.caption.isEmpty ? (post.isStory ? "ستوري" : "بدون وصف") : post.caption)
                    .font(Theme.font(14))
                    .foregroundStyle(post.caption.isEmpty ? Theme.secondaryText : Theme.text)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                HStack(spacing: 6) {
                    Image(systemName: "clock").font(.system(size: 12))
                    Text("\(Formatters.day.string(from: post.publishAt)) · \(Formatters.time.string(from: post.publishAt))")
                        .font(Theme.font(12, .semibold))
                    Spacer()
                    ForEach(post.platforms, id: \.self) { PlatformBadge(platform: $0, size: 20) }
                }
                .foregroundStyle(Theme.secondaryText)
            }
        }
        .padding(12)
        .card()
    }
}

struct FormatTag: View {
    let text: String
    let icon: String

    var body: some View {
        Label(text, systemImage: icon)
            .font(Theme.font(11, .bold))
            .foregroundStyle(Theme.tint)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(Theme.tint.opacity(0.12)))
    }
}

struct ConnectBanner: View {
    @Environment(AppState.self) private var state
    let empty: Bool
    var body: some View {
        Button { state.selectedTab = .settings } label: {
            HStack(spacing: 12) {
                Image(systemName: empty ? "link.badge.plus" : "exclamationmark.triangle.fill")
                    .font(.system(size: 22))
                    .foregroundStyle(empty ? Theme.tint : Theme.warning)
                VStack(alignment: .leading, spacing: 2) {
                    Text(empty ? "اربط صفحاتك أولًا" : "حساب يحتاج إعادة ربط")
                        .font(Theme.font(15, .bold)).foregroundStyle(Theme.text)
                    Text(empty ? "اربط فيسبوك وإنستغرام من الإعدادات للبدء." : "انتهت صلاحية الوصول لأحد الحسابات.")
                        .font(Theme.font(13)).foregroundStyle(Theme.secondaryText)
                }
                Spacer()
                Image(systemName: "chevron.forward").foregroundStyle(Theme.secondaryText)
            }
            .padding(14)
            .card()
        }
        .buttonStyle(.plain)
    }
}
