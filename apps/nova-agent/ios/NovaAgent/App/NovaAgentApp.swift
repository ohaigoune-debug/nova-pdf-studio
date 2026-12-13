import SwiftUI

@main
struct NovaAgentApp: App {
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
        }
        .onChange(of: phase) { _, newPhase in
            // قفل التطبيق حين يذهب إلى الخلفية: بصمة الوجه عند العودة
            if newPhase == .background { session.unlocked = false }
        }
    }
}
