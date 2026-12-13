import SwiftUI

struct ApprovalsView: View {
    @EnvironmentObject var session: Session
    @State private var tab = "PENDING"
    @State private var items: [Approval] = []
    @State private var error: String?
    @State private var notice: String?

    var body: some View {
        NavigationStack {
            List {
                Picker("", selection: $tab) {
                    Text("قيد المراجعة").tag("PENDING")
                    Text("المنجزة").tag("DONE")
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                if let error { ErrorBanner(message: error).listRowBackground(Color.clear) }
                if let notice {
                    Text(notice).font(Theme.font(13)).foregroundStyle(Theme.success).listRowBackground(Color.clear)
                }
                if items.isEmpty {
                    Text(tab == "PENDING" ? "لا توجد طلبات معلّقة" : "لا شيء بعد").font(Theme.font(15)).foregroundStyle(Theme.secondaryText)
                        .frame(maxWidth: .infinity).listRowBackground(Color.clear)
                }
                ForEach(items) { a in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text(a.actionLabel).font(Theme.font(16, .bold)).foregroundStyle(Theme.text)
                            Spacer()
                            Text(Fmt.ago(a.createdAt)).font(Theme.font(11)).foregroundStyle(Theme.secondaryText)
                        }
                        Text(a.reason).font(Theme.font(14)).foregroundStyle(Theme.secondaryText)
                        if a.status == "PENDING" {
                            HStack {
                                Button {
                                    Task { await decide(a, "APPROVED") }
                                } label: { Label("موافقة", systemImage: "checkmark").frame(maxWidth: .infinity) }
                                .buttonStyle(.borderedProminent).tint(Theme.success)
                                Button {
                                    Task { await decide(a, "REJECTED") }
                                } label: { Label("رفض", systemImage: "xmark").frame(maxWidth: .infinity) }
                                .buttonStyle(.bordered).tint(Theme.danger)
                            }
                        } else {
                            Badge(text: a.status == "APPROVED" ? "موافَق عليه" : a.status == "REJECTED" ? "مرفوض" : a.status,
                                  color: a.status == "REJECTED" ? Theme.danger : Theme.success)
                        }
                    }
                    .padding(.vertical, 6)
                    .listRowBackground(Theme.card)
                }
            }
            .screenBackground()
            .navigationTitle("طلبات الموافقة")
            .refreshable { await load() }
            .task(id: tab) { await load() }
        }
    }

    private func load() async {
        do {
            let r: ApprovalList = try await session.api.request("GET", "approvals", query: ["status": tab])
            items = r.approvals
            error = nil
        } catch {
            self.error = session.handle(error)
        }
    }

    private func decide(_ a: Approval, _ decision: String) async {
        guard let password = await session.confirmSensitive(decision == "APPROVED" ? "تأكيد الموافقة على: \(a.actionLabel)" : "تأكيد الرفض") else { return }
        do {
            let _: OkResponse = try await session.api.request("POST", "approvals/\(a.id)/decide", body: ["decision": decision, "password": password])
            notice = decision == "APPROVED" ? "سُجّلت الموافقة. نفّذ العملية من لوحة منصة مدرسة." : "سُجّل الرفض."
            await load()
        } catch {
            self.error = session.handle(error)
        }
    }
}
