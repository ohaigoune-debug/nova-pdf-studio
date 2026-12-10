import Foundation
import SwiftUI
import Observation

enum AppTab: Hashable { case posts, calendar, designs, settings }

enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    var title: String {
        switch self { case .system: return "تلقائي"; case .light: return "فاتح"; case .dark: return "ليلي" }
    }
    var scheme: ColorScheme? {
        switch self { case .system: return nil; case .light: return .light; case .dark: return .dark }
    }
}

/// حالة التطبيق المشتركة بين الشاشات
@MainActor
@Observable
final class AppState {
    static let shared = AppState()

    var client: APIClient?
    var posts: [Post] = []
    var accounts: [Account] = []
    var status: ServerStatus?
    var isLoading = false
    var errorMessage: String?
    var toast: String?
    var selectedTab: AppTab = .posts
    var composer: ComposerRequest?
    var openPostId: String?
    var appearance: Appearance = Appearance(rawValue: UserDefaults.standard.string(forKey: "appearance") ?? "") ?? .system {
        didSet { UserDefaults.standard.set(appearance.rawValue, forKey: "appearance") }
    }

    var serverURL: String { UserDefaults.standard.string(forKey: "serverURL") ?? "" }

    init() {
        if let url = UserDefaults.standard.string(forKey: "serverURL").flatMap(URL.init(string:)),
           let token = Keychain.get("adminToken") {
            client = APIClient(baseURL: url, token: token)
        }
    }

    var isConfigured: Bool { client != nil }

    func configure(url: String, token: String) async throws {
        var clean = url.trimmingCharacters(in: .whitespacesAndNewlines)
        if !clean.lowercased().hasPrefix("http") { clean = "https://" + clean }
        while clean.hasSuffix("/") { clean.removeLast() }
        guard let u = URL(string: clean) else { throw APIError(message: "عنوان الخادم غير صالح", status: 0) }
        let c = APIClient(baseURL: u, token: token.trimmingCharacters(in: .whitespacesAndNewlines))
        status = try await c.status()
        UserDefaults.standard.set(clean, forKey: "serverURL")
        Keychain.set(token.trimmingCharacters(in: .whitespacesAndNewlines), for: "adminToken")
        client = c
        await refreshAll()
        await PushManager.shared.syncTokenIfNeeded()
    }

    func signOut() {
        Keychain.set(nil, for: "adminToken")
        client = nil
        posts = []; accounts = []; status = nil
    }

    func refreshAll() async {
        guard let client else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            async let p = client.posts()
            async let a = client.accounts()
            async let s = client.status()
            (posts, accounts, status) = try await (p, a, s)
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func refreshPosts() async {
        guard let client else { return }
        do { posts = try await client.posts() } catch { errorMessage = error.localizedDescription }
    }

    func refreshAccounts() async {
        guard let client else { return }
        do {
            accounts = try await client.accounts()
            status = try await client.status()
        } catch { errorMessage = error.localizedDescription }
    }

    func upsert(_ post: Post) {
        if let i = posts.firstIndex(where: { $0.id == post.id }) { posts[i] = post } else { posts.insert(post, at: 0) }
    }

    func delete(_ post: Post) async {
        guard let client else { return }
        do {
            try await client.deletePost(post.id)
            posts.removeAll { $0.id == post.id }
            show("حُذف المنشور")
        } catch { errorMessage = error.localizedDescription }
    }

    func retry(_ post: Post) async {
        guard let client else { return }
        do {
            upsert(try await client.retryPost(post.id))
            show("تُعاد محاولة النشر…")
        } catch { errorMessage = error.localizedDescription }
    }

    func show(_ message: String) {
        toast = message
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            if toast == message { toast = nil }
        }
    }

    var activeAccounts: [Account] { accounts.filter { $0.enabled } }
}

struct ComposerRequest: Identifiable {
    let id = UUID()
    var editing: Post?
    var date: Date?
}
