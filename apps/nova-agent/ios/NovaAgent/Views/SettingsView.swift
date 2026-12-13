import SwiftUI
import UniformTypeIdentifiers

struct SettingsView: View {
    @EnvironmentObject var session: Session

    var body: some View {
        NavigationStack {
            List {
                Section("الذكاء الاصطناعي") {
                    NavigationLink { EnginesScreen() } label: { Label("محركات الذكاء الاصطناعي", systemImage: "cpu") }
                    NavigationLink { KnowledgeScreen() } label: { Label("قاعدة المعرفة", systemImage: "books.vertical") }
                    NavigationLink { ReportsScreen() } label: { Label("التقارير", systemImage: "chart.bar.doc.horizontal") }
                }
                .listRowBackground(Theme.card)
                Section("الحساب") {
                    Button(role: .destructive) { session.logout() } label: { Label("تسجيل الخروج", systemImage: "rectangle.portrait.and.arrow.right") }
                }
                .listRowBackground(Theme.card)
                Section {
                    Text("Nova Agent 1.0 — الموظف الرقمي لمنصة مدرسة").font(Theme.font(12)).foregroundStyle(Theme.secondaryText)
                }
                .listRowBackground(Color.clear)
            }
            .screenBackground()
            .navigationTitle("الإعدادات")
        }
    }
}

struct EnginesScreen: View {
    @EnvironmentObject var session: Session
    @State private var v: EnginesView?
    @State private var error: String?
    @State private var tests: [String: ConnectionTest] = [:]
    @State private var testing: String?

    var body: some View {
        List {
            if let error { ErrorBanner(message: error).listRowBackground(Color.clear) }
            if let v {
                Section("الاختيار") {
                    Picker("المحرك الرئيسي", selection: binding(v.primary) { save(["primary": $0]) }) {
                        ForEach(v.providers) { p in Text(p.label).tag(p.id) }
                    }
                    Picker("المحرك الاحتياطي", selection: binding(v.fallback ?? "") { save(["fallback": $0.isEmpty ? (NSNull() as Any) : ($0 as Any)]) }) {
                        Text("بلا").tag("")
                        ForEach(v.providers) { p in Text(p.label).tag(p.id) }
                    }
                    Toggle("التحويل التلقائي للاحتياطي", isOn: binding(v.failoverAllowed) { save(["failoverAllowed": $0]) })
                    Stepper("مهلة انتظار Claude: \(v.claudeMcpTimeoutMinutes) د", value: binding(v.claudeMcpTimeoutMinutes) { save(["claudeMcpTimeoutMinutes": $0]) }, in: 5...240, step: 5)
                }
                .listRowBackground(Theme.card)

                Section {
                    Toggle("السماح بالمحركات المدفوعة", isOn: binding(v.paidEnabled) { save(["paidEnabled": $0], sensitive: $0) })
                    HStack { Text("اليوم"); Spacer(); Text("\(Fmt.usd(v.caps.spentTodayUsd)) / \(Fmt.usd(v.caps.dailyUsd))") }
                    HStack { Text("الشهر"); Spacer(); Text("\(Fmt.usd(v.caps.spentMonthUsd)) / \(Fmt.usd(v.caps.monthlyUsd))") }
                    Stepper("السقف اليومي: \(Fmt.usd(v.caps.dailyUsd))", value: binding(v.caps.dailyUsd) { save(["dailyCapUsd": $0]) }, in: 0...100, step: 1)
                    Stepper("السقف الشهري: \(Fmt.usd(v.caps.monthlyUsd))", value: binding(v.caps.monthlyUsd) { save(["monthlyCapUsd": $0]) }, in: 0...2000, step: 10)
                    if v.paidEnabled {
                        Button(role: .destructive) { save(["paidEnabled": false]) } label: { Label("إيقاف المحركات المدفوعة بالكامل", systemImage: "stop.circle") }
                    }
                } header: { Text("الاستهلاك والسقوف") } footer: { Text("لا يعمل أي محرك مدفوع إلا بعد اعتمادك ببصمة الوجه.") }
                .listRowBackground(Theme.card)

                Section("المحركات") {
                    ForEach(v.providers) { p in providerRow(p) }
                }
                .listRowBackground(Theme.card)

                Section("محرك لكل نوع استفسار") {
                    ForEach(v.intentRoutes) { r in
                        Picker(r.label, selection: binding(r.providerId ?? "") { routeChanged(r.intent, $0, v) }) {
                            Text("الرئيسي").tag("")
                            ForEach(v.providers) { p in Text(p.label).tag(p.id) }
                        }
                    }
                }
                .listRowBackground(Theme.card)
            } else if error == nil {
                ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
            }
        }
        .screenBackground()
        .navigationTitle("محركات الذكاء الاصطناعي")
        .refreshable { await load() }
        .task { await load() }
    }

    @ViewBuilder
    private func providerRow(_ p: ProviderView) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(p.label).font(Theme.font(15, .semibold))
                if p.paid { Badge(text: p.paidApproved ? "مدفوع • معتمد" : "مدفوع", color: p.paidApproved ? Theme.success : Theme.warning) }
                Spacer()
                Toggle("", isOn: binding(p.enabled) { save(["providers": [["id": p.id, "enabled": $0] as [String: Any]]]) }).labelsHidden()
            }
            Text(p.status).font(Theme.font(12)).foregroundStyle(p.status == "جاهز" ? Theme.success : Theme.secondaryText)
            if !p.model.isEmpty { Text(p.model).font(Theme.font(11)).foregroundStyle(Theme.secondaryText) }
            if let t = tests[p.id] {
                Text("\(t.ok ? "✓" : "✗") \(t.message)\(t.latencyMs.map { " — \($0) ms" } ?? "")").font(Theme.font(12)).foregroundStyle(t.ok ? Theme.success : Theme.danger)
            }
            HStack {
                Button(testing == p.id ? "جارٍ الاختبار…" : "اختبار الاتصال") { Task { await test(p.id) } }
                    .buttonStyle(.bordered).disabled(testing != nil)
                if p.paid {
                    Button(p.paidApproved ? "سحب الاعتماد" : "اعتماد") {
                        let patch: [String: Any] = p.paidApproved ? ["revokePaid": [p.id]] : ["approvePaid": [p.id]]
                        save(patch, sensitive: !p.paidApproved)
                    }
                    .buttonStyle(.bordered).tint(p.paidApproved ? Theme.danger : Theme.gold)
                }
            }
            .font(Theme.font(13))
        }
        .padding(.vertical, 4)
    }

    private func binding<T>(_ value: T, _ set: @escaping (T) -> Void) -> Binding<T> {
        Binding(get: { value }, set: { set($0) })
    }

    private func routeChanged(_ intent: String, _ providerId: String, _ v: EnginesView) {
        var routes: [String: String] = [:]
        for r in v.intentRoutes { if let id = r.providerId { routes[r.intent] = id } }
        if providerId.isEmpty { routes.removeValue(forKey: intent) } else { routes[intent] = providerId }
        save(["intentRoutes": routes])
    }

    private func save(_ patch: [String: Any], sensitive: Bool = false) {
        Task {
            var body = patch
            if sensitive {
                guard let pw = await session.confirmSensitive("تأكيد تفعيل خدمة مدفوعة") else { return }
                body["password"] = pw
            }
            do {
                v = try await session.api.request("PUT", "engines", body: body)
                error = nil
            } catch {
                self.error = session.handle(error)
                await load()
            }
        }
    }

    private func load() async {
        do {
            v = try await session.api.request("GET", "engines")
            error = nil
        } catch {
            self.error = session.handle(error)
        }
    }

    private func test(_ id: String) async {
        testing = id
        defer { testing = nil }
        do {
            let t: ConnectionTest = try await session.api.request("POST", "engines/\(id)/test")
            tests[id] = t
        } catch {
            self.error = session.handle(error)
        }
    }
}

struct KnowledgeScreen: View {
    @EnvironmentObject var session: Session
    @State private var docs: [KbDocument] = []
    @State private var error: String?
    @State private var adding = false
    @State private var importing = false
    @State private var uploadNote: String?

    var body: some View {
        List {
            if let error { ErrorBanner(message: error).listRowBackground(Color.clear) }
            if let uploadNote { Text(uploadNote).font(Theme.font(13)).foregroundStyle(Theme.success).listRowBackground(Color.clear) }
            if docs.isEmpty && error == nil {
                Text("لا توجد مستندات بعد. أضف سؤالًا متكررًا وجوابه المعتمد.").font(Theme.font(14)).foregroundStyle(Theme.secondaryText).listRowBackground(Color.clear)
            }
            ForEach(docs) { d in
                VStack(alignment: .leading, spacing: 4) {
                    Text(d.title).font(Theme.font(15, .semibold))
                    HStack {
                        Badge(text: d.kind == "faq" ? "سؤال متكرر" : d.kind)
                        Badge(text: d.status == "approved" ? "معتمد" : "مسودة", color: d.status == "approved" ? Theme.success : Theme.warning)
                        Text("\(d.chunks) مقطع").font(Theme.font(11)).foregroundStyle(Theme.secondaryText)
                    }
                }
                .listRowBackground(Theme.card)
                .swipeActions {
                    Button(role: .destructive) { Task { await remove(d.id) } } label: { Label("حذف", systemImage: "trash") }
                }
            }
        }
        .screenBackground()
        .navigationTitle("قاعدة المعرفة")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { adding = true } label: { Label("سؤال متكرر", systemImage: "questionmark.bubble") }
                    Button { importing = true } label: { Label("رفع ملف (PDF، Word، CSV، نص)", systemImage: "doc.badge.plus") }
                } label: { Image(systemName: "plus") }
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: KnowledgeScreen.fileTypes) { result in
            if case .success(let url) = result { Task { await upload(url) } }
        }
        .sheet(isPresented: $adding) { AddFaqSheet { await load() }.environmentObject(session) }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let r: KbList = try await session.api.request("GET", "kb")
            docs = r.documents
            error = nil
        } catch {
            self.error = session.handle(error)
        }
    }

    static let fileTypes: [UTType] = [UTType.pdf, UTType.plainText, UTType.commaSeparatedText] + [UTType(filenameExtension: "docx"), UTType(filenameExtension: "md")].compactMap { $0 }

    private func upload(_ url: URL) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else {
            error = "تعذّر قراءة الملف"
            return
        }
        guard data.count <= 15 * 1024 * 1024 else {
            error = "الملف أكبر من 15 ميغا"
            return
        }
        uploadNote = "جارٍ الرفع…"
        do {
            let _: OkResponse = try await session.api.request("POST", "kb/upload", body: ["fileName": url.lastPathComponent, "base64": data.base64EncodedString()])
            uploadNote = "✓ رُفع «\(url.lastPathComponent)» واعتُمد"
            await load()
        } catch {
            uploadNote = nil
            self.error = session.handle(error)
        }
    }

    private func remove(_ id: String) async {
        do {
            let _: OkResponse = try await session.api.request("DELETE", "kb/\(id)")
            await load()
        } catch {
            self.error = session.handle(error)
        }
    }
}

struct AddFaqSheet: View {
    @EnvironmentObject var session: Session
    @Environment(\.dismiss) private var dismiss
    var onDone: () async -> Void
    @State private var question = ""
    @State private var answer = ""
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("السؤال (بصيغ التلاميذ، سطر لكل صيغة)") {
                    TextField("شحال سعر الدورة؟", text: $question, axis: .vertical).lineLimit(2...6)
                }
                Section("الجواب المعتمد") {
                    TextField("الجواب كما سيصل للتلميذ", text: $answer, axis: .vertical).lineLimit(3...10)
                }
                Section { Text("لا تكتب أسعارًا هنا: الأسعار تُقرأ دائمًا من المنصة الحية.").font(Theme.font(12)).foregroundStyle(Theme.secondaryText) }
                if let error { ErrorBanner(message: error) }
            }
            .navigationTitle("سؤال متكرر جديد")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("إلغاء") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("حفظ") { Task { await save() } }.disabled(question.count < 3 || answer.count < 3)
                }
            }
        }
    }

    private func save() async {
        do {
            let _: OkResponse = try await session.api.request("POST", "kb", body: ["kind": "faq", "title": question.components(separatedBy: "\n").first ?? question, "questions": question, "answer": answer, "status": "approved"])
            await onDone()
            dismiss()
        } catch {
            self.error = session.handle(error)
        }
    }
}
