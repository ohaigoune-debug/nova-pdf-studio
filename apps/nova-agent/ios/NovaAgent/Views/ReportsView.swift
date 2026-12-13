import SwiftUI

struct Report: Decodable {
    let conversations: Int
    let autoResolvedPct: Int
    let topQuestions: [String]
    let techIssues: [String]
    let topCourses: [String]
    let stuck: Int
    let aiCostUsd: Double
    let kbSuggestions: [String]

    func text(title: String) -> String {
        var s = "Nova Agent — \(title)\n"
        s += "المحادثات: \(conversations)\nنسبة الحل الآلي: \(autoResolvedPct)%\nالحالات العالقة: \(stuck)\nتكلفة الذكاء الاصطناعي: \(Fmt.usd(aiCostUsd))\n"
        if !topQuestions.isEmpty { s += "\nأكثر الأسئلة تكرارًا:\n" + topQuestions.map { "• \($0)" }.joined(separator: "\n") + "\n" }
        if !techIssues.isEmpty { s += "\nأسباب التحويل:\n" + techIssues.map { "• \($0)" }.joined(separator: "\n") + "\n" }
        if !kbSuggestions.isEmpty { s += "\nاقتراحات لقاعدة المعرفة:\n" + kbSuggestions.map { "• \($0)" }.joined(separator: "\n") }
        return s
    }
}

struct ReportsScreen: View {
    @EnvironmentObject var session: Session
    @State private var kind = "daily"
    @State private var report: Report?
    @State private var error: String?

    private var title: String { kind == "daily" ? "التقرير اليومي" : "التقرير الأسبوعي" }

    var body: some View {
        List {
            Picker("", selection: $kind) {
                Text("يومي").tag("daily")
                Text("أسبوعي").tag("weekly")
            }
            .pickerStyle(.segmented)
            .listRowBackground(Color.clear)
            if let error { ErrorBanner(message: error).listRowBackground(Color.clear) }
            if let r = report {
                Section("الملخص") {
                    row("المحادثات", "\(r.conversations)")
                    row("نسبة الحل الآلي", "\(r.autoResolvedPct)%")
                    row("الحالات العالقة", "\(r.stuck)")
                    row("تكلفة الذكاء الاصطناعي", Fmt.usd(r.aiCostUsd))
                }
                .listRowBackground(Theme.card)
                listSection("أكثر الأسئلة تكرارًا", r.topQuestions)
                listSection("أسباب التحويل والمشكلات", r.techIssues)
                listSection("اقتراحات لقاعدة المعرفة", r.kbSuggestions)
            }
        }
        .screenBackground()
        .navigationTitle("التقارير")
        .toolbar {
            if let r = report {
                ToolbarItem(placement: .topBarTrailing) {
                    ShareLink(item: r.text(title: title)) { Image(systemName: "square.and.arrow.up") }
                }
            }
        }
        .refreshable { await load() }
        .task(id: kind) { await load() }
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack { Text(k).foregroundStyle(Theme.secondaryText); Spacer(); Text(v).font(Theme.font(15, .semibold)) }
    }

    @ViewBuilder
    private func listSection(_ title: String, _ items: [String]) -> some View {
        Section(title) {
            if items.isEmpty {
                Text("لا شيء").foregroundStyle(Theme.secondaryText)
            } else {
                ForEach(items, id: \.self) { Text($0).font(Theme.font(14)) }
            }
        }
        .listRowBackground(Theme.card)
    }

    private func load() async {
        do {
            report = try await session.api.request("GET", "reports/\(kind)")
            error = nil
        } catch {
            self.error = session.handle(error)
        }
    }
}
