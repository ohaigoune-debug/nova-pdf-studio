import SwiftUI
import UIKit
import UserNotifications

@main
struct NovaAgentApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var session = Session()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(session)
                .environment(\.layoutDirection, .rightToLeft)
                .environment(\.locale, Locale(identifier: "ar_DZ"))
                .tint(Theme.tint)
                .font(Theme.font(16))
                .onChange(of: session.unlocked) { _, unlocked in
                    if unlocked { PushManager.shared.requestAuthorization(token: session.token) }
                }
        }
        .onChange(of: phase) { _, newPhase in
            // قفل التطبيق حين يذهب إلى الخلفية: بصمة الوجه عند العودة
            if newPhase == .background { session.unlocked = false }
            if newPhase == .active { UNUserNotificationCenter.current().setBadgeCount(0) }
        }
    }
}

/// إشعارات آبل: طلب الإذن، ثم إرسال رمز الجهاز إلى الخادم (طلبات الموافقة والمحادثات التي تحتاج تدخلًا)
@MainActor
final class PushManager {
    static let shared = PushManager()
    private var sessionToken: String?

    private var environment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    func requestAuthorization(token: String?) {
        sessionToken = token
        Task {
            let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
            if granted { UIApplication.shared.registerForRemoteNotifications() }
        }
    }

    func didRegister(_ deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        guard let token = sessionToken ?? Keychain.get("token") else { return }
        let env = environment
        Task {
            let _: OkResponse? = try? await APIClient(token: token).request("POST", "devices", body: ["apnsToken": hex, "env": env])
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in PushManager.shared.didRegister(deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    /// إظهار الإشعار حتى والتطبيق مفتوح
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }
}
