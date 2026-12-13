import SwiftUI
import SwiftData
import CoreText

@main
struct NovaStudioApp: App {
    let container: ModelContainer
    @Environment(\.scenePhase) private var scenePhase

    init() {
        Self.registerFonts()
        Self.styleUIKit()
        let uiTest = ProcessInfo.processInfo.arguments.contains("-uitest")
        do {
            let config = ModelConfiguration(isStoredInMemoryOnly: uiTest)
            container = try ModelContainer(for: Project.self, Script.self, Take.self, Reel.self, configurations: config)
        } catch {
            fatalError("SwiftData container: \(error)")
        }
        if uiTest { DemoData.seed(container.mainContext) }
        SyncService.shared.attach(container)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(\.layoutDirection, .rightToLeft)
                .environment(\.locale, Locale(identifier: "ar"))
                .preferredColorScheme(.dark)
                .tint(Theme.purpleGlow)
                .task {
                    let recovered = RecoveryService.recover(in: container.mainContext)
                    if recovered > 0 { UserDefaults.standard.set(recovered, forKey: "recovery.count") }
                    await SyncService.shared.syncNow()
                }
        }
        .modelContainer(container)
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await SyncService.shared.syncNow() } }
        }
    }

    /// Fonts are bundled (IBM Plex Sans Arabic, SIL OFL) and registered at launch.
    static func registerFonts() {
        for name in ["IBMPlexSansArabic-Regular", "IBMPlexSansArabic-Medium", "IBMPlexSansArabic-SemiBold", "IBMPlexSansArabic-Bold"] {
            if let url = Bundle.main.url(forResource: name, withExtension: "ttf") {
                CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
            }
        }
    }

    static func styleUIKit() {
        let nav = UINavigationBarAppearance()
        nav.configureWithTransparentBackground()
        nav.titleTextAttributes = [.font: AppFont.uiFont(17, weight: .semibold), .foregroundColor: UIColor(Theme.text)]
        nav.largeTitleTextAttributes = [.font: AppFont.uiFont(32, weight: .bold), .foregroundColor: UIColor(Theme.text)]
        UINavigationBar.appearance().standardAppearance = nav
        UINavigationBar.appearance().scrollEdgeAppearance = nav
        let tab = UITabBarAppearance()
        tab.configureWithDefaultBackground()
        tab.backgroundColor = UIColor(Theme.background).withAlphaComponent(0.92)
        let item = UITabBarItemAppearance()
        item.normal.titleTextAttributes = [.font: AppFont.uiFont(11, weight: .medium)]
        item.selected.titleTextAttributes = [.font: AppFont.uiFont(11, weight: .semibold)]
        tab.stackedLayoutAppearance = item
        tab.inlineLayoutAppearance = item
        tab.compactInlineLayoutAppearance = item
        UITabBar.appearance().standardAppearance = tab
        UITabBar.appearance().scrollEdgeAppearance = tab
        UISegmentedControl.appearance().setTitleTextAttributes([.font: AppFont.uiFont(13, weight: .medium)], for: .normal)
    }
}

enum AppTab: Hashable { case home, scripts, recordings, projects, settings }

struct RootView: View {
    @State private var tab: AppTab = .home
    @State private var sync = SyncService.shared

    var body: some View {
        TabView(selection: $tab) {
            NavigationStack { HomeView(tab: $tab) }
                .tabItem { Label("الرئيسية", systemImage: "house.fill") }.tag(AppTab.home)
            NavigationStack { ScriptsLibraryView() }
                .tabItem { Label("السكريبتات", systemImage: "text.alignright") }.tag(AppTab.scripts)
                .badge(sync.newScriptsFromClaude)
            NavigationStack { RecordingsLibraryView() }
                .tabItem { Label("التسجيلات", systemImage: "waveform") }.tag(AppTab.recordings)
            NavigationStack { ProjectsView() }
                .tabItem { Label("المشاريع", systemImage: "film.stack") }.tag(AppTab.projects)
            NavigationStack { ConnectionSettingsView() }
                .tabItem { Label("الإعدادات", systemImage: "gearshape.fill") }.tag(AppTab.settings)
        }
        .onChange(of: tab) { _, t in if t == .scripts { sync.newScriptsFromClaude = 0 } }
    }
}
