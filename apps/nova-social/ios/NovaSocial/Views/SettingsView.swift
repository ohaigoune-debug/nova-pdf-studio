import SwiftUI
import UIKit
import AuthenticationServices
import UserNotifications

struct SettingsView: View {
    @Environment(AppState.self) private var state
    @Environment(\.webAuthenticationSession) private var webAuth
    @State private var connecting = false
    @State private var notifStatus: UNAuthorizationStatus = .notDetermined
    @State private var confirmDisconnect = false
    @State private var confirmSignOut = false

    var body: some View {
        @Bindable var state = state
        List {
            Section {
                if state.accounts.isEmpty {
                    Text("لا توجد حسابات مرتبطة بعد. اضغط الزر أدناه وسجّل الدخول بحساب فيسبوك الذي يدير صفحاتك.")
                        .font(Theme.font(14)).foregroundStyle(Theme.secondaryText)
                }
                ForEach(state.accounts) { account in
                    AccountRow(account: account)
                }
                Button(action: connect) {
                    HStack {
                        if connecting { ProgressView() } else { Image(systemName: "link.badge.plus") }
                        Text(state.accounts.isEmpty ? "ربط فيسبوك وإنستغرام" : "إعادة الربط / إضافة صفحات")
                            .font(Theme.font(15, .bold))
                    }
                }
                .disabled(connecting)
            } header: {
                Text("الحسابات المرتبطة").font(Theme.font(13, .semibold))
            } footer: {
                Text("حساب إنستغرام يجب أن يكون احترافيًا (أعمال أو صانع محتوى) ومربوطًا بصفحة فيسبوك. أوقف أي حساب لإخفائه من شاشة النشر.")
                    .font(Theme.font(12))
            }

            Section {
                HStack {
                    Label("إشعارات الهاتف", systemImage: "bell.badge")
                    Spacer()
                    Text(notifText).foregroundStyle(Theme.secondaryText)
                }
                HStack {
                    Label("إشعارات الخادم", systemImage: "server.rack")
                    Spacer()
                    Text(state.status?.pushEnabled == true ? "مفعّلة" : "غير مُعدّة").foregroundStyle(Theme.secondaryText)
                }
                if notifStatus == .denied {
                    Button("فتح إعدادات الإشعارات") {
                        if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
                    }
                } else {
                    Button("إرسال إشعار تجريبي") {
                        Task {
                            await PushManager.shared.syncTokenIfNeeded(force: true)
                            do { try await state.client?.testPush(); state.show("أُرسل الإشعار ✓") }
                            catch { state.errorMessage = error.localizedDescription }
                        }
                    }
                }
            } header: {
                Text("الإشعارات").font(Theme.font(13, .semibold))
            } footer: {
                Text("يصلك إشعار عند نجاح النشر أو فشله.").font(Theme.font(12))
            }

            Section {
                Picker(selection: $state.appearance) {
                    ForEach(Appearance.allCases) { Text($0.title).tag($0) }
                } label: {
                    Label("المظهر", systemImage: "circle.lefthalf.filled")
                }
                .pickerStyle(.menu)
            } header: {
                Text("المظهر").font(Theme.font(13, .semibold))
            }

            Section {
                LabeledContent("الخادم", value: URL(string: state.serverURL)?.host() ?? state.serverURL)
                if let name = state.status?.metaUserName {
                    LabeledContent("حساب Meta", value: name)
                }
                if !state.accounts.isEmpty {
                    Button("فصل كل الحسابات", role: .destructive) { confirmDisconnect = true }
                }
                Button("تغيير الخادم / الخروج", role: .destructive) { confirmSignOut = true }
            } header: {
                Text("متقدم").font(Theme.font(13, .semibold))
            } footer: {
                Text("Nova Social \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") (\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""))")
                    .font(Theme.font(12))
                    .frame(maxWidth: .infinity)
                    .padding(.top, 12)
            }
        }
        .font(Theme.font(15))
        .scrollContentBackground(.hidden)
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle("الإعدادات")
        .refreshable { await state.refreshAccounts() }
        .task { await refreshNotifStatus() }
        .confirmationDialog("فصل كل الحسابات؟", isPresented: $confirmDisconnect, titleVisibility: .visible) {
            Button("فصل", role: .destructive) {
                Task {
                    do { try await state.client?.disconnectMeta(); await state.refreshAccounts() }
                    catch { state.errorMessage = error.localizedDescription }
                }
            }
        } message: { Text("ستفشل المنشورات المجدولة حتى تعيد الربط.") }
        .confirmationDialog("الخروج من الخادم؟", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("خروج", role: .destructive) { state.signOut() }
        } message: { Text("المنشورات المجدولة تبقى على الخادم وتُنشر في موعدها.") }
    }

    private var notifText: String {
        switch notifStatus {
        case .authorized, .provisional, .ephemeral: return "مسموحة"
        case .denied: return "مرفوضة"
        default: return "لم تُطلب"
        }
    }

    private func refreshNotifStatus() async {
        notifStatus = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    private func connect() {
        guard let client = state.client else { return }
        connecting = true
        Task {
            defer { connecting = false }
            do {
                let r = try await client.connectMeta()
                guard let url = URL(string: r.url) else { return }
                let callback = try await webAuth.authenticate(using: url, callbackURLScheme: r.callbackScheme)
                let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
                func value(_ k: String) -> String? { items.first { $0.name == k }?.value }
                if let e = value("error") {
                    state.errorMessage = e
                } else {
                    state.show("تم ربط \(value("pages") ?? "0") صفحة و\(value("instagram") ?? "0") حساب إنستغرام ✓")
                }
                await state.refreshAccounts()
            } catch let e as ASWebAuthenticationSessionError where e.code == .canceledLogin {
                // ألغى المستخدم
            } catch {
                state.errorMessage = error.localizedDescription
            }
        }
    }
}

struct AccountRow: View {
    @Environment(AppState.self) private var state
    let account: Account

    var body: some View {
        HStack(spacing: 12) {
            ZStack(alignment: .bottomTrailing) {
                AvatarView(url: account.pictureUrl, size: 44)
                PlatformBadge(platform: account.platform, size: 18)
                    .overlay(RoundedRectangle(cornerRadius: 5).stroke(Theme.card, lineWidth: 2))
                    .offset(x: 4, y: 4)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(account.displayName).font(Theme.font(15, .bold)).foregroundStyle(Theme.text).lineLimit(1)
                if account.needsReconnect {
                    Label("يحتاج إعادة ربط", systemImage: "exclamationmark.triangle.fill")
                        .font(Theme.font(12, .semibold)).foregroundStyle(Theme.warning)
                } else {
                    Text(account.platform == .facebook ? "صفحة فيسبوك" : "حساب إنستغرام احترافي")
                        .font(Theme.font(12)).foregroundStyle(Theme.secondaryText)
                }
            }
            Spacer()
            Toggle("", isOn: Binding(
                get: { account.enabled },
                set: { on in
                    Task {
                        guard let client = state.client else { return }
                        do {
                            let updated = try await client.setAccount(account.id, enabled: on)
                            if let i = state.accounts.firstIndex(where: { $0.id == updated.id }) { state.accounts[i] = updated }
                        } catch { state.errorMessage = error.localizedDescription }
                    }
                }
            ))
            .labelsHidden()
            .tint(Theme.purple)
        }
        .padding(.vertical, 4)
    }
}
