import SwiftUI
import SwiftData

struct StudioLaunch: Identifiable {
    let id = UUID()
    let script: Script
    let mode: StudioMode
}

struct HomeView: View {
    @Binding var tab: AppTab
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<Script> { !$0.deletedLocally }, sort: \Script.updatedAt, order: .reverse) private var scripts: [Script]
    @Query(sort: \Take.createdAt, order: .reverse) private var takes: [Take]
    @Query(sort: \Reel.createdAt, order: .reverse) private var reels: [Reel]
    @State private var sync = SyncService.shared
    @State private var pickingFor: StudioMode?
    @State private var launch: StudioLaunch?
    @State private var recovered = UserDefaults.standard.integer(forKey: "recovery.count")

    private var pendingUploads: Int { takes.filter { $0.uploadState == .queued || $0.uploadState == .uploading || $0.uploadState == .failed }.count }

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                header
                if recovered > 0 {
                    HStack {
                        Image(systemName: "lifepreserver.fill").foregroundStyle(Theme.warning)
                        Text("استُعيد \(recovered) تسجيل بعد إغلاق غير متوقع — تجده في التسجيلات.").font(AppFont.medium(14))
                        Spacer()
                        Button("حسنًا") { recovered = 0; UserDefaults.standard.removeObject(forKey: "recovery.count") }.font(AppFont.semibold(14))
                    }.card()
                }
                quickActions
                claudeCard
                recentScripts
                if !reels.isEmpty { latestReels }
            }
            .padding()
            .frame(maxWidth: 900)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
        .navigationBarHidden(true)
        .refreshable { await sync.syncNow() }
        .sheet(item: $pickingFor) { mode in
            ScriptPickerView(mode: mode) { s in
                pickingFor = nil
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { launch = StudioLaunch(script: s, mode: mode) }
            }
        }
        .fullScreenCover(item: $launch) { l in RecordingStudioView(script: l.script, mode: l.mode) }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 14).fill(LinearGradient(colors: [Theme.purple, Color(hex: 0x5B21B6)], startPoint: .topLeading, endPoint: .bottomTrailing))
                Image(systemName: "waveform.and.mic").font(.system(size: 22, weight: .bold)).foregroundStyle(.white)
            }
            .frame(width: 48, height: 48)
            VStack(alignment: .leading, spacing: 2) {
                Text("Nova Studio").font(AppFont.bold(26)).foregroundStyle(Theme.text)
                Text("استوديو الدكتور حيقون أسامة").font(AppFont.regular(13)).foregroundStyle(Theme.textSecondary)
            }
            Spacer()
            connectionPill
        }
        .padding(.top, 8)
    }

    private var connectionPill: some View {
        Group {
            if !sync.isConfigured {
                Button { tab = .settings } label: { Pill(text: "غير متصل", color: Theme.warning) }
            } else if sync.isSyncing {
                Pill(text: "مزامنة…")
            } else if sync.lastError != nil {
                Button { tab = .settings } label: { Pill(text: "خطأ اتصال", color: Theme.record) }
            } else {
                Pill(text: sync.isOnline ? "متصل" : "بلا إنترنت", color: sync.isOnline ? Theme.success : Theme.warning)
            }
        }
    }

    private var quickActions: some View {
        let columns = [GridItem(.adaptive(minimum: 150), spacing: 12)]
        return LazyVGrid(columns: columns, spacing: 12) {
            action("تسجيل صوتي", "مع قراءة السكريبت", "mic.fill", .audio)
            action("تسجيل فيديو", "أمامية أو خلفية · 4K", "video.fill", .video)
            action("تدريب", "قراءة دون تسجيل", "text.book.closed.fill", .practice)
        }
    }

    private func action(_ title: String, _ sub: String, _ icon: String, _ mode: StudioMode) -> some View {
        Button { pickingFor = mode } label: {
            VStack(alignment: .leading, spacing: 10) {
                Image(systemName: icon)
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundStyle(mode == .video ? Theme.record : Theme.purpleGlow)
                    .frame(width: 44, height: 44)
                    .background((mode == .video ? Theme.record : Theme.purple).opacity(0.15), in: RoundedRectangle(cornerRadius: 12))
                Text(title).font(AppFont.bold(17)).foregroundStyle(Theme.text)
                Text(sub).font(AppFont.regular(12)).foregroundStyle(Theme.textSecondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
        }
        .buttonStyle(.plain)
    }

    private var claudeCard: some View {
        HStack(spacing: 14) {
            Image(systemName: "sparkles").font(.system(size: 26)).foregroundStyle(Color(hex: 0xD97757))
            VStack(alignment: .leading, spacing: 4) {
                Text("مرتبط بـ Claude عبر MCP").font(AppFont.semibold(15))
                Text(sync.isConfigured
                     ? "آخر مزامنة: \(sync.lastSync.map { Format.relative.localizedString(for: $0, relativeTo: .now) } ?? "—") · \(pendingUploads) في انتظار الرفع"
                     : "أدخل عنوان الخادم ومفتاح التطبيق في الإعدادات")
                    .font(AppFont.regular(12)).foregroundStyle(Theme.textSecondary)
            }
            Spacer()
            Button { Task { await sync.syncNow() } } label: {
                Image(systemName: "arrow.triangle.2.circlepath").font(.system(size: 18, weight: .semibold))
            }
            .disabled(!sync.isConfigured || sync.isSyncing)
            .accessibilityLabel("مزامنة الآن")
        }
        .card()
    }

    private var recentScripts: some View {
        VStack(spacing: 10) {
            HStack {
                SectionHeader(title: "أحدث السكريبتات", systemImage: "doc.text")
                Button("الكل") { tab = .scripts }.font(AppFont.medium(14))
            }
            if scripts.isEmpty {
                Text("لا توجد سكريبتات بعد. اكتب سكريبتًا أو اطلب من Claude إرساله.")
                    .font(AppFont.regular(14)).foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity).card()
            }
            ForEach(scripts.prefix(4)) { s in
                NavigationLink { ScriptEditorView(script: s) } label: { ScriptRow(script: s) }.buttonStyle(.plain)
            }
        }
    }

    private var latestReels: some View {
        VStack(spacing: 10) {
            HStack {
                SectionHeader(title: "ريلز من Claude", systemImage: "play.rectangle.on.rectangle")
                Button("الكل") { tab = .projects }.font(AppFont.medium(14))
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 12) {
                    ForEach(reels.prefix(8)) { r in ReelThumb(reel: r) }
                }
            }
        }
    }
}

extension StudioMode: Identifiable { var id: String { rawValue } }

struct ScriptRow: View {
    let script: Script
    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text(script.title).font(AppFont.semibold(16)).foregroundStyle(Theme.text).lineLimit(1)
                    if script.isNewFromClaude { Pill(text: "جديد من Claude", color: Color(hex: 0xD97757)) }
                }
                Text(script.body).font(AppFont.regular(13)).foregroundStyle(Theme.textSecondary).lineLimit(2)
                HStack(spacing: 10) {
                    Label("\(script.wordCount) كلمة", systemImage: "textformat")
                    Label(Format.duration(script.targetDuration ?? script.estimatedSeconds), systemImage: "clock")
                    if !script.takes.isEmpty { Label("\(script.takes.count) محاولة", systemImage: "record.circle") }
                    if let p = script.project { Label(p.title, systemImage: "folder").lineLimit(1) }
                }
                .font(AppFont.regular(11)).foregroundStyle(Theme.textSecondary)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.left").foregroundStyle(Theme.textSecondary)
        }
        .card(padding: 14)
    }
}

struct ScriptPickerView: View {
    let mode: StudioMode
    let onPick: (Script) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<Script> { !$0.deletedLocally }, sort: \Script.updatedAt, order: .reverse) private var scripts: [Script]
    @State private var query = ""

    var body: some View {
        NavigationStack {
            List {
                Button {
                    let s = Script(title: "تسجيل حر \(Date.now.formatted(date: .abbreviated, time: .shortened))", body: "اكتب هنا نص التسجيل…")
                    context.insert(s)
                    try? context.save()
                    onPick(s)
                } label: { Label("تسجيل بسكريبت فارغ", systemImage: "plus.circle.fill").font(AppFont.semibold(15)) }
                .listRowBackground(Theme.card)
                ForEach(scripts.filter { query.isEmpty || $0.title.localizedStandardContains(query) || $0.body.localizedStandardContains(query) }) { s in
                    Button { onPick(s) } label: { ScriptRow(script: s) }
                        .buttonStyle(.plain)
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .searchable(text: $query, prompt: "ابحث في السكريبتات")
            .screenBackground()
            .navigationTitle(mode.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("إغلاق") { dismiss() } } }
        }
    }
}
