import Foundation

// MARK: - النماذج (تطابق /admin/api في الخادم)

struct DashboardToday: Decodable {
    let messages: Int
    let conversations: Int
    let autoReplies: Int
    let autoResolvedPct: Int
    let avgFirstReplySec: Int
    let needsHuman: Int
    let pendingApprovals: Int
    let aiCostUsd: Double
}

struct DayPoint: Decodable, Identifiable {
    let day: String
    let messages: Int
    var id: String { day }
}

struct PlatformStatus: Decodable {
    let ok: Bool
    let message: String
}

struct EngineBrief: Decodable {
    let primary: String
    let primaryLabel: String
    let paidEnabled: Bool
}

struct Dashboard: Decodable {
    let today: DashboardToday
    let killSwitch: Bool
    let platform: PlatformStatus
    let engines: EngineBrief
    let week: [DayPoint]
}

struct ConversationSummary: Decodable, Identifiable, Hashable {
    let id: String
    let channel: String
    let displayName: String?
    let lastText: String?
    let lastAt: String?
    let needsHuman: Bool
    let needsHumanReason: String?
    let autoReplyPaused: Bool
    let awaitingClaude: Bool
    let status: String

    var title: String { displayName ?? "\(Theme.channelName(channel)) • \(id.prefix(6))" }
}

struct ChatMessage: Decodable, Identifiable {
    let id: String
    let author: String
    let text: String?
    let at: String
    let provider: String?
    /** رسالة صوتية من مركز الاتصال (تُجلب عند الضغط) */
    let hasAudio: Bool?
}

struct ConversationDetail: Decodable {
    let conversation: ConversationSummary
    let messages: [ChatMessage]
}

struct ConversationList: Decodable {
    let conversations: [ConversationSummary]
}

struct Approval: Decodable, Identifiable {
    let id: String
    let action: String
    let actionLabel: String
    let reason: String
    let conversationId: String?
    let status: String
    let createdAt: String
    let decidedAt: String?
}

struct ApprovalList: Decodable {
    let approvals: [Approval]
}

struct Caps: Decodable {
    let dailyUsd: Double
    let monthlyUsd: Double
    let spentTodayUsd: Double
    let spentMonthUsd: Double
}

struct IntentRoute: Decodable, Identifiable {
    let intent: String
    let label: String
    let providerId: String?
    var id: String { intent }
}

struct ProviderView: Decodable, Identifiable {
    let id: String
    let kind: String
    let label: String
    let model: String
    let enabled: Bool
    let paid: Bool
    let paidApproved: Bool
    let hasKey: Bool?
    let status: String
    let circuitOpen: Bool
    let spentTodayUsd: Double
    let spentMonthUsd: Double
    let supervisorOnline: Bool?
}

struct EnginesView: Decodable {
    let primary: String
    let fallback: String?
    let failoverAllowed: Bool
    let paidEnabled: Bool
    let caps: Caps
    let claudeMcpTimeoutMinutes: Int
    let intentRoutes: [IntentRoute]
    let providers: [ProviderView]
}

struct ConnectionTest: Decodable {
    let providerId: String
    let ok: Bool
    let latencyMs: Int?
    let message: String
    let billed: Bool
}

struct KbDocument: Decodable, Identifiable {
    let id: String
    let title: String
    let kind: String
    let status: String
    let chunks: Int
    let updatedAt: String
}

struct KbList: Decodable {
    let documents: [KbDocument]
}

struct LoginResponse: Decodable {
    let token: String
    let expiresAt: String
}

struct OkResponse: Decodable {
    let ok: Bool
}

struct APIError: LocalizedError {
    let message: String
    let status: Int
    var errorDescription: String? { message }
}

// MARK: - العميل

final class APIClient {
    static let baseURL = URL(string: "https://agent.madrasadz.com/admin/api")!
    private let token: String?
    private let session: URLSession

    init(token: String?) {
        self.token = token
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 30
        cfg.waitsForConnectivity = true
        session = URLSession(configuration: cfg)
    }

    /** ملف ثنائي (تسجيل صوتي) */
    func data(_ path: String) async throws -> Data {
        var req = URLRequest(url: APIClient.baseURL.appendingPathComponent(path))
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw APIError(message: "تعذّر الاتصال بالخادم. تحقق من الإنترنت.", status: 0)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            throw APIError(message: (obj?["message"] as? String) ?? "خطأ من الخادم (\(status))", status: status)
        }
        return data
    }

    func request<T: Decodable>(_ method: String, _ path: String, query: [String: String] = [:], body: [String: Any]? = nil, as type: T.Type = T.self) async throws -> T {
        var comps = URLComponents(url: APIClient.baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { comps.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) } }
        var req = URLRequest(url: comps.url!)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw APIError(message: "تعذّر الاتصال بالخادم. تحقق من الإنترنت.", status: 0)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            let msg = (obj?["message"] as? String) ?? (obj?["error"] as? String)
            throw APIError(message: msg ?? "خطأ من الخادم (\(status))", status: status)
        }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError(message: "ردّ غير متوقع من الخادم.", status: status)
        }
    }
}
