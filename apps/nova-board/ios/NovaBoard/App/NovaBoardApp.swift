import SwiftData
import SwiftUI
import UIKit

@main
struct NovaBoardApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var tools = ToolState()
    private let container: ModelContainer

    init() {
        let uiTest = ProcessInfo.processInfo.arguments.contains("-uitest")
        if let c = try? ModelContainer(for: NotebookRecord.self, FolderRecord.self,
                                       configurations: ModelConfiguration(isStoredInMemoryOnly: uiTest)) {
            container = c
        } else {
            // The index could not be opened: start with an empty one. Notebook files on disk are untouched
            // and are re-indexed by Library.reconcile when the library appears.
            let url = URL.applicationSupportDirectory.appendingPathComponent("library-recovered-\(Int(Date().timeIntervalSince1970)).store")
            if let c = try? ModelContainer(for: NotebookRecord.self, FolderRecord.self, configurations: ModelConfiguration(url: url)) {
                container = c
            } else {
                container = try! ModelContainer(for: NotebookRecord.self, FolderRecord.self,
                                                configurations: ModelConfiguration(isStoredInMemoryOnly: true))
            }
        }
    }

    var body: some Scene {
        WindowGroup {
            LibraryView()
                .environmentObject(tools)
                .tint(Brand.blue)
        }
        .modelContainer(container)

        // Audience picture as a window, for setups where iPadOS extends the desktop to the external display.
        WindowGroup(L("شاشة الجمهور"), id: "audience") {
            AudienceWindowView()
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        if connectingSceneSession.role == .windowExternalDisplayNonInteractive {
            // A real second picture on the external screen instead of mirroring the iPad.
            config.delegateClass = ExternalDisplaySceneDelegate.self
        }
        return config
    }
}
