import SwiftUI

// MARK: - النماذج (تطابق /admin/api/teacher في الخادم)

struct TeacherAnswer: Decodable, Hashable {
    let id: String
    let text: String
    let state: String
    let author: String
    let basis: String?
    let confidence: String?
    let error: String?
}

struct TeacherQuestion: Decodable, Identifiable, Hashable {
    let id: String
    let question: String
    let hasImage: Bool
    let askedAt: String
    let lesson: String
    let course: String?
    let level: String?
    let stream: String?
    let status: String
    let flagReason: String?
    let flagNote: String?
    let answer: TeacherAnswer?
}

struct TeacherQuestionList: Decodable {
    let questions: [TeacherQuestion]
}

struct TeacherStats: Decodable {
    let waiting: Int
    let drafts: Int
    let answered: Int
    let needsTeacher: Int
}

struct TeacherSettings: Decodable {
    let autoPublish: Bool
    let approveOnAnswer: Bool
    let paused: Bool
    let teachingGuide: String
    let syncMinutes: Int
}

struct TeacherSummary: Decodable {
    let enabled: Bool
    let stats: TeacherStats
    let settings: TeacherSettings
}

struct TeacherSettingsResponse: Decodable {
    let ok: Bool
    let settings: TeacherSettings
}

// MARK: - تبويب «أستاذ نوفا الذكي»

struct TeacherView: View {
    @EnvironmentObject var session: Session
    @State private var filter = "drafts"
    @State private var summary: TeacherSummary?
    @State private var items: [TeacherQuestion] = []
    @State private var error: String?
    @State private var notice: String?
    @State private var showSettings = false

    var body: some View {
        NavigationStack {
            List {
                if let s = summary {
                    if !s.enabled {
                        ErrorBanner(message: "أستاذ نوفا الذكي غير مفعّل على الخادم (مفتاح بوابة الأستاذ غير مضبوط).").listRowBackground(Color.clear)
                    }
                    HStack(spacing: 10) {
                        StatTile(title: "مسودات", value: "\(s.stats.drafts)", icon: "doc.text")
                        StatTile(title: "تنتظر", value: "\(s.stats.waiting)", icon: "hourglass")
                        StatTile(title: "لك", value: "\(s.stats.needsTeacher)", icon: "person.fill.questionmark")
                    }
                    .listRowBackground(Color.clear)
                    if s.settings.paused {
                        Badge(text: "موقوف مؤقتًا", color: Theme.warning).listRowBackground(Color.clear)
                    }
                }
                Picker("", selection: $filter) {
                    Text("مسودات").tag("drafts")
                    Text("تنتظر").tag("waiting")
                    Text("لك").tag("needs")
                    Text("منشورة").tag("answered")
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                if let error { ErrorBanner(message: error).listRowBackground(Color.clear) }
                if let notice {
                    Text(notice).font(Theme.font(13)).foregroundStyle(Theme.success).listRowBackground(Color.clear)
                }
                if items.isEmpty {
                    Text("لا شيء هنا الآن").font(Theme.font(15)).foregroundStyle(Theme.secondaryText)
                        .frame(maxWidth: .infinity).listRowBackground(Color.clear)
                }
                ForEach(items) { q in
                    NavigationLink(value: q) { TeacherRow(q: q) }
                        .listRowBackground(Theme.card)
                }
            }
            .screenBackground()
            .navigationTitle("أستاذ نوفا الذكي")
            .navigationDestination(for: TeacherQuestion.self) { q in
                TeacherQuestionView(q: q) { msg in
                    notice = msg
                    Task { await load() }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { showSettings = true } label: { Image(systemName: "slider.horizontal.3") }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { Task { await sync() } } label: { Image(systemName: "arrow.triangle.2.circlepath") }
                }
            }
            .sheet(isPresented: $showSettings) {
                TeacherSettingsView(initial: summary?.settings) { Task { await load() } }
            }
            .refreshable { await load() }
            .task(id: filter) { await load() }
        }
    }

    private func load() async {
        do {
            summary = try await session.api.request("GET", "teacher")
            let r: TeacherQuestionList = try await session.api.request("GET", "teacher/questions", query: ["filter": filter])
            items = r.questions
            error = nil
        } catch {
            self.error = session.handle(error)
        }
    }

    private func sync() async {
        do {
            let _: OkResponse = try await session.api.request("POST", "teacher/sync")
            notice = "تم جلب التعليقات الجديدة"
            await load()
        } catch {
            self.error = session.handle(error)
        }
    }
}

struct TeacherRow: View {
    let q: TeacherQuestion

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(q.lesson).font(Theme.font(12, .semibold)).foregroundStyle(Theme.tint).lineLimit(1)
                Spacer()
                Text(Fmt.ago(q.askedAt)).font(Theme.font(11)).foregroundStyle(Theme.secondaryText)
            }
            Text(q.question).font(Theme.font(15)).foregroundStyle(Theme.text).lineLimit(3)
            HStack(spacing: 6) {
                if q.hasImage { Image(systemName: "photo").foregroundStyle(Theme.secondaryText) }
                if let r = q.flagReason { Badge(text: r, color: Theme.warning) }
                if q.answer?.state == "draft" { Badge(text: "مسودة جاهزة", color: Theme.tint) }
                if q.answer?.state == "failed" { Badge(text: "فشل النشر", color: Theme.danger) }
            }
        }
        .padding(.vertical, 4)
    }
}

struct TeacherQuestionView: View {
    @EnvironmentObject var session: Session
    @Environment(\.dismiss) private var dismiss
    let q: TeacherQuestion
    let done: (String) -> Void
    @State private var text = ""
    @State private var busy = false
    @State private var error: String?

    private var hasDraft: Bool { q.answer.map { $0.state == "draft" || $0.state == "failed" } ?? false }
    private var canAnswer: Bool { !["answered", "closed"].contains(q.status) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Card {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(q.lesson).font(Theme.font(13, .semibold)).foregroundStyle(Theme.tint)
                        Text([q.course, q.level, q.stream].compactMap { $0 }.joined(separator: " · ")).font(Theme.font(12)).foregroundStyle(Theme.secondaryText)
                        Text(q.question).font(Theme.font(16)).foregroundStyle(Theme.text)
                        if q.hasImage { Label("أرفق التلميذ صورة (يراها Claude)", systemImage: "photo").font(Theme.font(12)).foregroundStyle(Theme.secondaryText) }
                        if let r = q.flagReason { Badge(text: r, color: Theme.warning) }
                        if let n = q.flagNote { Text(n).font(Theme.font(13)).foregroundStyle(Theme.secondaryText) }
                    }
                }
                if let a = q.answer, a.state == "published" {
                    SectionTitle(text: a.author == "TEACHER" ? "ردّك المنشور" : "ردّ الأستاذ الذكي المنشور")
                    Card { Text(a.text).font(Theme.font(15)).foregroundStyle(Theme.text) }
                }
                if canAnswer {
                    SectionTitle(text: hasDraft ? "مسودة الأستاذ الذكي — عدّلها إن شئت" : "اكتب ردّك")
                    if let b = q.answer?.basis, hasDraft {
                        Text("المصدر: \(b)").font(Theme.font(12)).foregroundStyle(Theme.secondaryText)
                    }
                    TextEditor(text: $text)
                        .font(Theme.font(15))
                        .frame(minHeight: 180)
                        .padding(8)
                        .background(Theme.field, in: RoundedRectangle(cornerRadius: 12))
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.cardStroke))
                    if let error { ErrorBanner(message: error) }
                    Button {
                        Task { await submit() }
                    } label: {
                        HStack {
                            if busy { ProgressView() }
                            Text(hasDraft ? "اعتماد ونشر" : "نشر ردّي").font(Theme.font(16, .bold))
                        }
                        .frame(maxWidth: .infinity).padding(12)
                    }
                    .buttonStyle(.borderedProminent).tint(Theme.success)
                    .disabled(busy || text.trimmingCharacters(in: .whitespacesAndNewlines).count < 15)
                    Button(role: .destructive) {
                        Task { await ignore() }
                    } label: { Text("تجاهل السؤال").frame(maxWidth: .infinity) }
                    .buttonStyle(.bordered)
                    .disabled(busy)
                }
            }
            .padding()
        }
        .screenBackground()
        .navigationTitle("سؤال تلميذ")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { if text.isEmpty, hasDraft { text = q.answer?.text ?? "" } }
    }

    private func submit() async {
        busy = true
        defer { busy = false }
        do {
            let path = hasDraft ? "teacher/questions/\(q.id)/publish" : "teacher/questions/\(q.id)/answer"
            let _: OkResponse = try await session.api.request("POST", path, body: ["text": text])
            done(hasDraft ? "نُشر الرد تحت تعليق التلميذ ✓" : "نُشر ردّك تحت تعليق التلميذ ✓")
            dismiss()
        } catch {
            self.error = session.handle(error)
        }
    }

    private func ignore() async {
        busy = true
        defer { busy = false }
        do {
            let _: OkResponse = try await session.api.request("POST", "teacher/questions/\(q.id)/ignore")
            done("تُجوهل السؤال")
            dismiss()
        } catch {
            self.error = session.handle(error)
        }
    }
}

struct TeacherSettingsView: View {
    @EnvironmentObject var session: Session
    @Environment(\.dismiss) private var dismiss
    let initial: TeacherSettings?
    let saved: () -> Void
    @State private var autoPublish = false
    @State private var paused = false
    @State private var guide = ""
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("النشر التلقائي", isOn: $autoPublish)
                    Text("مطفأ: كل إجابة تبقى مسودة حتى تعتمدها. التفعيل يتطلب بصمة الوجه.").font(Theme.font(12)).foregroundStyle(Theme.secondaryText)
                    Toggle("إيقاف مؤقت", isOn: $paused)
                }
                Section("تعليماتك للأستاذ الذكي") {
                    TextEditor(text: $guide).frame(minHeight: 160).font(Theme.font(14))
                }
                if let error { Section { ErrorBanner(message: error) } }
            }
            .navigationTitle("إعدادات الأستاذ الذكي")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("إلغاء") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("حفظ") { Task { await save() } } }
            }
            .onAppear {
                autoPublish = initial?.autoPublish ?? false
                paused = initial?.paused ?? false
                guide = initial?.teachingGuide ?? ""
            }
        }
    }

    private func save() async {
        var body: [String: Any] = ["autoPublish": autoPublish, "paused": paused, "teachingGuide": guide]
        if autoPublish && !(initial?.autoPublish ?? false) {
            guard let pw = await session.confirmSensitive("تفعيل النشر التلقائي لأجوبة الأستاذ الذكي") else { return }
            body["password"] = pw
        }
        do {
            let _: TeacherSettingsResponse = try await session.api.request("PUT", "teacher/settings", body: body)
            saved()
            dismiss()
        } catch {
            self.error = session.handle(error)
        }
    }
}
