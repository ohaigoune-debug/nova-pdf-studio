import SwiftUI
import SwiftData
import AVKit

struct RecordingsLibraryView: View {
    enum Filter: String, CaseIterable { case all = "الكل", approved = "المعتمدة", video = "فيديو", audio = "صوت", pending = "لم تُرفع" }
    @Query(sort: \Take.createdAt, order: .reverse) private var takes: [Take]
    @State private var filter: Filter = .all
    @State private var sync = SyncService.shared
    @State private var open: Take?

    private var filtered: [Take] {
        takes.filter {
            switch filter {
            case .all: true
            case .approved: $0.approved
            case .video: $0.isVideo
            case .audio: !$0.isVideo
            case .pending: $0.uploadState != .uploaded
            }
        }
    }

    private var grouped: [(String, [Take])] {
        let d = Dictionary(grouping: filtered) { $0.script?.title ?? "بدون سكريبت" }
        return d.map { ($0.key, $0.value.sorted { $0.takeNumber < $1.takeNumber }) }
            .sorted { ($0.1.first?.createdAt ?? .distantPast) > ($1.1.first?.createdAt ?? .distantPast) }
    }

    var body: some View {
        List {
            Picker("", selection: $filter) { ForEach(Filter.allCases, id: \.self) { Text($0.rawValue).tag($0) } }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
            if filtered.isEmpty {
                ContentUnavailableView("لا توجد تسجيلات", systemImage: "waveform", description: Text("التسجيلات التي تنجزها تظهر هنا مع محاولاتها."))
                    .listRowBackground(Color.clear)
            }
            ForEach(grouped, id: \.0) { title, items in
                Section {
                    ForEach(items) { t in
                        Button { open = t } label: { TakeRow(take: t) }
                            .buttonStyle(.plain)
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                    }
                } header: {
                    Text(title).font(AppFont.semibold(14)).foregroundStyle(Theme.purpleGlow)
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .screenBackground()
        .navigationTitle("التسجيلات")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { Task { await sync.processUploadQueue() } } label: { Image(systemName: "icloud.and.arrow.up") }
                    .disabled(!sync.isConfigured)
                    .accessibilityLabel("رفع المعلّق")
            }
        }
        .sheet(item: $open) { t in NavigationStack { TakeReviewView(take: t) } }
    }
}

struct ProjectsView: View {
    @Environment(\.modelContext) private var context
    @Query(sort: \Project.updatedAt, order: .reverse) private var projects: [Project]
    @Query(sort: \Reel.createdAt, order: .reverse) private var reels: [Reel]
    @State private var askingName = false
    @State private var name = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                SectionHeader(title: "الريلز النهائية", systemImage: "play.rectangle.on.rectangle")
                if reels.isEmpty {
                    Text("عندما ينهي Claude مونتاج ريل ويرسله عبر MCP يظهر هنا ويُنزَّل تلقائيًا.")
                        .font(AppFont.regular(14)).foregroundStyle(Theme.textSecondary).card()
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
                        ForEach(reels) { ReelThumb(reel: $0) }
                    }
                }
                SectionHeader(title: "المشاريع", systemImage: "folder")
                if projects.isEmpty {
                    Text("لا توجد مشاريع بعد.").font(AppFont.regular(14)).foregroundStyle(Theme.textSecondary).card()
                }
                ForEach(projects) { p in ProjectCard(project: p, reels: reels.filter { $0.projectId == p.id }) }
            }
            .padding()
            .frame(maxWidth: 900)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
        .navigationTitle("المشاريع والريلز")
        .refreshable { await SyncService.shared.syncNow() }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { askingName = true } label: { Image(systemName: "folder.badge.plus") }.accessibilityLabel("مشروع جديد")
            }
        }
        .alert("مشروع جديد", isPresented: $askingName) {
            TextField("اسم المشروع", text: $name)
            Button("إنشاء") {
                let n = name.trimmingCharacters(in: .whitespaces)
                if !n.isEmpty { context.insert(Project(title: n)); try? context.save(); Task { await SyncService.shared.syncNow() } }
                name = ""
            }
            Button("إلغاء", role: .cancel) { name = "" }
        }
    }
}

struct ProjectCard: View {
    @Bindable var project: Project
    let reels: [Reel]
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(project.title).font(AppFont.bold(17))
                Spacer()
                Menu {
                    ForEach(ProjectStatus.allCases, id: \.self) { s in
                        Button(s.label) { project.status = s; project.needsPush = true; project.updatedAt = .now; Task { await SyncService.shared.syncNow() } }
                    }
                } label: { Pill(text: project.status.label) }
            }
            if !project.detail.isEmpty { Text(project.detail).font(AppFont.regular(13)).foregroundStyle(Theme.textSecondary).lineLimit(3) }
            HStack(spacing: 14) {
                Label("\(project.scripts.filter { !$0.deletedLocally }.count) سكريبت", systemImage: "doc.text")
                Label("\(project.scripts.flatMap(\.takes).count) تسجيل", systemImage: "waveform")
                Label("\(reels.count) ريل", systemImage: "film")
            }
            .font(AppFont.regular(12)).foregroundStyle(Theme.textSecondary)
            ForEach(project.scripts.filter { !$0.deletedLocally }.prefix(5)) { s in
                NavigationLink { ScriptEditorView(script: s) } label: {
                    HStack { Text(s.title).font(AppFont.medium(14)); Spacer(); Image(systemName: "chevron.left").font(.caption) }
                        .padding(.vertical, 4)
                }
                .buttonStyle(.plain)
            }
        }
        .card()
    }
}

struct ReelThumb: View {
    @Bindable var reel: Reel
    @State private var playing = false
    @State private var thumb: UIImage?

    var body: some View {
        Button { if reel.localURL != nil { playing = true } } label: {
            ZStack(alignment: .bottomLeading) {
                Group {
                    if let thumb { Image(uiImage: thumb).resizable().scaledToFill() } else {
                        LinearGradient(colors: [Theme.purple.opacity(0.6), Theme.card], startPoint: .top, endPoint: .bottom)
                    }
                }
                .frame(width: 150, height: 266)
                .clipped()
                LinearGradient(colors: [.clear, .black.opacity(0.8)], startPoint: .center, endPoint: .bottom)
                VStack(alignment: .leading, spacing: 4) {
                    Text(reel.title).font(AppFont.semibold(13)).lineLimit(2)
                    if reel.localURL == nil {
                        Label("يُنزَّل…", systemImage: "arrow.down.circle").font(AppFont.regular(11))
                    } else {
                        Image(systemName: "play.fill").font(.caption)
                    }
                }
                .foregroundStyle(.white)
                .padding(10)
                if !reel.seen {
                    Circle().fill(Theme.record).frame(width: 10, height: 10).padding(8).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                }
            }
            .frame(width: 150, height: 266)
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(Theme.stroke))
        }
        .buttonStyle(.plain)
        .task(id: reel.localFileName) { await makeThumb() }
        .fullScreenCover(isPresented: $playing) { ReelPlayerView(reel: reel) }
    }

    private func makeThumb() async {
        guard let url = reel.localURL else { return }
        let gen = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        gen.appliesPreferredTrackTransform = true
        gen.maximumSize = CGSize(width: 400, height: 720)
        if let cg = try? await gen.image(at: CMTime(seconds: 0.5, preferredTimescale: 600)).image { thumb = UIImage(cgImage: cg) }
    }
}

struct ReelPlayerView: View {
    @Bindable var reel: Reel
    @Environment(\.dismiss) private var dismiss
    @State private var player: AVPlayer?

    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                if let player {
                    VideoPlayer(player: player).aspectRatio(9 / 16, contentMode: .fit)
                }
                if !reel.caption.isEmpty {
                    Text(reel.caption).font(AppFont.regular(14)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).card()
                }
            }
            .padding()
            .screenBackground()
            .navigationTitle(reel.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("إغلاق") { dismiss() } }
                if let url = reel.localURL {
                    ToolbarItem(placement: .primaryAction) { ShareLink(item: url) { Image(systemName: "square.and.arrow.up") } }
                }
            }
        }
        .onAppear {
            reel.seen = true
            if let url = reel.localURL {
                try? AVAudioSession.sharedInstance().setCategory(.playback)
                let p = AVPlayer(url: url); player = p; p.play()
            }
        }
        .onDisappear { player?.pause() }
    }
}
