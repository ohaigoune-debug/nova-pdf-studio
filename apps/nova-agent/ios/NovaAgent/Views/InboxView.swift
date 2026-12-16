import SwiftUI

struct InboxView: View {
    @EnvironmentObject var session: Session
    @State private var filter = "all"
    @State private var channel = ""
    @State private var query = ""
    @State private var items: [ConversationSummary] = []
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Picker("القناة", selection: $channel) {
                        Text("الكل").tag("")
                        Text("فيسبوك").tag("facebook")
                        Text("إنستغرام").tag("instagram")
                        Text("المنصة").tag("platform")
                    }
                    .pickerStyle(.segmented)
                    Picker("الحالة", selection: $filter) {
                        Text("الكل").tag("all")
                        Text("تحتاج تدخلًا").tag("human")
                        Text("بانتظار Claude").tag("claude")
                    }
                    .pickerStyle(.segmented)
                }
                .listRowBackground(Color.clear)
                if let error { ErrorBanner(message: error).listRowBackground(Color.clear) }
                if items.isEmpty && error == nil {
                    Text("لا توجد محادثات").font(Theme.font(15)).foregroundStyle(Theme.secondaryText)
                        .frame(maxWidth: .infinity).listRowBackground(Color.clear)
                }
                ForEach(items) { c in
                    NavigationLink(value: c) { ConversationRow(c: c) }
                        .listRowBackground(Theme.card)
                }
            }
            .screenBackground()
            .navigationTitle("المحادثات الموحدة")
            .searchable(text: $query, prompt: "بحث في المحادثات")
            .navigationDestination(for: ConversationSummary.self) { c in ConversationView(summary: c) }
            .refreshable { await load() }
            .task(id: "\(filter)|\(channel)|\(query)") { await load() }
        }
    }

    private func load() async {
        do {
            let r: ConversationList = try await session.api.request("GET", "conversations", query: ["filter": filter, "channel": channel, "q": query])
            items = r.conversations
            error = nil
        } catch {
            self.error = session.handle(error)
        }
    }
}

struct ConversationRow: View {
    let c: ConversationSummary
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: Theme.channelIcon(c.channel))
                .font(.system(size: 26)).foregroundStyle(Theme.channelColor(c.channel))
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(c.title).font(Theme.font(15, .semibold)).foregroundStyle(Theme.text).lineLimit(1)
                    Spacer()
                    Text(Fmt.ago(c.lastAt)).font(Theme.font(11)).foregroundStyle(Theme.secondaryText)
                }
                Text(c.lastText ?? "(مرفق)").font(Theme.font(13)).foregroundStyle(Theme.secondaryText).lineLimit(2)
                HStack(spacing: 6) {
                    if c.needsHuman { Badge(text: "تحتاج تدخلًا", color: Theme.warning) }
                    if c.awaitingClaude { Badge(text: "بانتظار Claude", color: Theme.tint) }
                    if c.autoReplyPaused { Badge(text: "الرد الآلي موقوف", color: Theme.danger) }
                }
            }
        }
        .padding(.vertical, 4)
    }
}

struct ConversationView: View {
    @EnvironmentObject var session: Session
    let summary: ConversationSummary
    @State private var detail: ConversationDetail?
    @State private var reply = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 8) {
                        if let error { ErrorBanner(message: error) }
                        if let r = detail?.conversation.needsHumanReason, detail?.conversation.needsHuman == true {
                            Card { Label("سبب التحويل: \(r)", systemImage: "info.circle").font(Theme.font(13)).foregroundStyle(Theme.warning) }
                        }
                        ForEach(detail?.messages ?? []) { m in
                            Bubble(m: m, conversationId: summary.id).id(m.id)
                        }
                    }
                    .padding(12)
                }
                .onChange(of: detail?.messages.count ?? 0) { _, _ in
                    if let last = detail?.messages.last { proxy.scrollTo(last.id, anchor: .bottom) }
                }
            }
            composer
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle(summary.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await togglePause() }
                } label: {
                    Image(systemName: (detail?.conversation.autoReplyPaused ?? summary.autoReplyPaused) ? "play.circle" : "pause.circle")
                }
                .accessibilityLabel("إيقاف أو استئناف الرد الآلي")
            }
        }
        .task { await load() }
    }

    private var placeholder: String {
        summary.channel == "platform" ? "اكتب ردك (يُكتب في المنصة)…" : "اكتب ردك هنا…"
    }

    private var composer: some View {
        HStack(spacing: 8) {
            TextField(placeholder, text: $reply, axis: .vertical)
                .lineLimit(1...5)
                .padding(10)
                .background(Theme.field, in: RoundedRectangle(cornerRadius: 12))
            Button {
                Task { await send() }
            } label: {
                Image(systemName: "paperplane.fill").font(.system(size: 18, weight: .bold))
                    .padding(12).background(Theme.goldGradient, in: Circle()).foregroundStyle(Theme.navy)
            }
            .disabled(reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy)
        }
        .padding(10)
        .background(Theme.card)
    }

    private func load() async {
        do {
            detail = try await session.api.request("GET", "conversations/\(summary.id)")
            error = nil
        } catch {
            self.error = session.handle(error)
        }
    }

    private func send() async {
        busy = true
        defer { busy = false }
        do {
            let _: OkResponse = try await session.api.request("POST", "conversations/\(summary.id)/reply", body: ["text": reply])
            reply = ""
            await load()
        } catch {
            self.error = session.handle(error)
        }
    }

    private func togglePause() async {
        let paused = !(detail?.conversation.autoReplyPaused ?? summary.autoReplyPaused)
        do {
            let _: OkResponse = try await session.api.request("POST", "conversations/\(summary.id)/pause", body: ["paused": paused])
            await load()
        } catch {
            self.error = session.handle(error)
        }
    }
}

struct Bubble: View {
    let m: ChatMessage
    var conversationId: String = ""
    private var mine: Bool { m.author != "user" }
    var body: some View {
        HStack {
            if mine { Spacer(minLength: 40) }
            VStack(alignment: .leading, spacing: 4) {
                if m.author == "bot" {
                    Text("Nova Agent\(m.provider.map { " • \($0)" } ?? "")").font(Theme.font(11, .semibold)).foregroundStyle(Theme.gold)
                } else if m.author == "staff" {
                    Text("رد يدوي").font(Theme.font(11, .semibold)).foregroundStyle(Theme.gold)
                }
                Text(m.text ?? "(مرفق)").font(Theme.font(15)).foregroundStyle(mine ? Theme.ivory : Theme.text)
                if m.hasAudio == true {
                    VoicemailButton(path: "conversations/\(conversationId)/messages/\(m.id)/audio")
                }
                Text(Fmt.stamp(m.at)).font(Theme.font(10)).foregroundStyle(mine ? Theme.ivory.opacity(0.6) : Theme.secondaryText)
            }
            .padding(10)
            .background(mine ? AnyShapeStyle(Theme.navyGradient) : AnyShapeStyle(Theme.card), in: RoundedRectangle(cornerRadius: 14))
            if !mine { Spacer(minLength: 40) }
        }
    }
}
