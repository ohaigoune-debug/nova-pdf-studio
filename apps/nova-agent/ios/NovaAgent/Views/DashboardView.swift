import Charts
import SwiftUI

struct DashboardView: View {
    @EnvironmentObject var session: Session
    @State private var data: Dashboard?
    @State private var error: String?
    @State private var busy = false

    private let cols = [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let error { ErrorBanner(message: error) }
                    if let d = data {
                        killSwitchCard(d)
                        LazyVGrid(columns: cols, spacing: 12) {
                            StatTile(title: "رسائل اليوم", value: "\(d.today.messages)", icon: "envelope.fill")
                            StatTile(title: "محادثات اليوم", value: "\(d.today.conversations)", icon: "bubble.left.and.bubble.right.fill")
                            StatTile(title: "ردود آلية", value: "\(d.today.autoReplies)", icon: "cpu.fill")
                            StatTile(title: "نسبة الحل الآلي", value: "\(d.today.autoResolvedPct)%", icon: "checkmark.seal.fill", accent: Theme.success)
                            StatTile(title: "متوسط زمن الرد", value: d.today.avgFirstReplySec > 0 ? "\(d.today.avgFirstReplySec) ث" : "—", icon: "timer")
                            StatTile(title: "تحتاج تدخلًا", value: "\(d.today.needsHuman)", icon: "person.fill.questionmark", accent: d.today.needsHuman > 0 ? Theme.warning : Theme.gold)
                            StatTile(title: "طلبات الموافقة", value: "\(d.today.pendingApprovals)", icon: "checkmark.shield.fill", accent: d.today.pendingApprovals > 0 ? Theme.warning : Theme.gold)
                            StatTile(title: "تكلفة الذكاء اليوم", value: Fmt.usd(d.today.aiCostUsd), icon: "dollarsign.circle.fill")
                        }
                        Card {
                            SectionTitle(text: "الرسائل — آخر 7 أيام")
                            Chart(d.week) { p in
                                BarMark(x: .value("اليوم", p.day), y: .value("الرسائل", p.messages))
                                    .foregroundStyle(Theme.goldGradient)
                                    .cornerRadius(4)
                            }
                            .frame(height: 160)
                        }
                        Card {
                            SectionTitle(text: "حالة الخدمات")
                            statusRow("المحرك الرئيسي", d.engines.primaryLabel, ok: true)
                            statusRow("المحركات المدفوعة", d.engines.paidEnabled ? "مفعّلة" : "موقوفة", ok: !d.engines.paidEnabled)
                            statusRow("الاتصال بمنصة مدرسة", d.platform.message, ok: d.platform.ok)
                        }
                    } else if error == nil {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
                    }
                }
                .padding(16)
            }
            .screenBackground()
            .navigationTitle("لوحة التحكم")
            .refreshable { await load() }
            .task { await load() }
        }
    }

    private func statusRow(_ title: String, _ value: String, ok: Bool) -> some View {
        HStack {
            Circle().fill(ok ? Theme.success : Theme.warning).frame(width: 9, height: 9)
            Text(title).font(Theme.font(14)).foregroundStyle(Theme.secondaryText)
            Spacer()
            Text(value).font(Theme.font(14, .semibold)).foregroundStyle(Theme.text).multilineTextAlignment(.trailing)
        }
    }

    private func killSwitchCard(_ d: Dashboard) -> some View {
        Card {
            HStack {
                Image(systemName: d.killSwitch ? "pause.circle.fill" : "play.circle.fill")
                    .font(.system(size: 30)).foregroundStyle(d.killSwitch ? Theme.danger : Theme.success)
                VStack(alignment: .leading, spacing: 2) {
                    Text(d.killSwitch ? "الرد الآلي متوقف" : "الرد الآلي يعمل").font(Theme.font(17, .bold)).foregroundStyle(Theme.text)
                    Text(d.killSwitch ? "لا يرد الروبوت على أي رسالة" : "الرسائل تُعالج تلقائيًا").font(Theme.font(13)).foregroundStyle(Theme.secondaryText)
                }
                Spacer()
                Button(d.killSwitch ? "تشغيل" : "إيقاف فوري") {
                    Task { await toggleKill(!d.killSwitch) }
                }
                .buttonStyle(.borderedProminent)
                .tint(d.killSwitch ? Theme.success : Theme.danger)
                .disabled(busy)
            }
        }
    }

    private func load() async {
        do {
            data = try await session.api.request("GET", "dashboard")
            error = nil
        } catch {
            self.error = session.handle(error)
        }
    }

    private func toggleKill(_ on: Bool) async {
        busy = true
        defer { busy = false }
        do {
            let _: OkResponse = try await session.api.request("POST", "killswitch", body: ["on": on])
            await load()
        } catch {
            self.error = session.handle(error)
        }
    }
}
