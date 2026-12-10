import SwiftUI
import UIKit
import UserNotifications

@main
struct NovaSocialApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var state = AppState.shared
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            Group {
                if state.isConfigured {
                    RootView()
                } else {
                    OnboardingView()
                }
            }
            .environment(state)
            .environment(\.layoutDirection, .rightToLeft)
            .environment(\.locale, Formatters.locale)
            .preferredColorScheme(state.appearance.scheme)
            .tint(Theme.tint)
            .onChange(of: scenePhase) { _, phase in
                if phase == .active, state.isConfigured {
                    Task { await state.refreshAll() }
                    UNUserNotificationCenter.current().setBadgeCount(0)
                }
            }
        }
    }
}

/// إشعارات آبل: تسجيل الجهاز وإرسال رمزه إلى الخادم
@MainActor
final class PushManager {
    static let shared = PushManager()
    private(set) var deviceToken: String? = UserDefaults.standard.string(forKey: "apnsToken")

    var environment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    func requestAuthorization() {
        Task {
            let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
            if granted { UIApplication.shared.registerForRemoteNotifications() }
        }
    }

    func didRegister(_ token: Data) {
        let hex = token.map { String(format: "%02x", $0) }.joined()
        deviceToken = hex
        UserDefaults.standard.set(hex, forKey: "apnsToken")
        Task { await syncTokenIfNeeded(force: true) }
    }

    func syncTokenIfNeeded(force: Bool = false) async {
        guard let token = deviceToken, let client = AppState.shared.client else { return }
        let key = "apnsSynced-\(client.baseURL.absoluteString)"
        if !force, UserDefaults.standard.string(forKey: key) == token { return }
        do {
            try await client.registerDevice(token: token, env: environment)
            UserDefaults.standard.set(token, forKey: key)
        } catch { /* يُعاد عند الفتح القادم */ }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Task { @MainActor in PushManager.shared.requestAuthorization() }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in PushManager.shared.didRegister(deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        print("APNs registration failed:", error.localizedDescription)
    }

    // إظهار الإشعار حتى والتطبيق مفتوح، مع تحديث القائمة
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        await AppState.shared.refreshPosts()
        return [.banner, .sound, .list]
    }

    // فتح المنشور عند الضغط على الإشعار
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let postId = response.notification.request.content.userInfo["postId"] as? String
        await MainActor.run {
            AppState.shared.selectedTab = .posts
            AppState.shared.openPostId = postId
        }
        await AppState.shared.refreshPosts()
    }
}
