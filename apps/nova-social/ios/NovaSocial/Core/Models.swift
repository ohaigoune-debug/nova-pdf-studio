import Foundation

enum Platform: String, Codable, CaseIterable, Hashable {
    case facebook, instagram

    var title: String { self == .facebook ? "فيسبوك" : "إنستغرام" }
}

struct Account: Codable, Identifiable, Hashable {
    let id: String
    let platform: Platform
    let name: String
    let username: String?
    let pictureUrl: String?
    let pageId: String
    let status: String
    var enabled: Bool

    var needsReconnect: Bool { status != "ok" }
    var displayName: String {
        if platform == .instagram, let u = username, !u.isEmpty { return "@\(u)" }
        return name
    }
}

struct MediaItem: Codable, Hashable {
    let id: String
    let kind: String
    let url: String?
    let thumbnailUrl: String?
    let width: Int?
    let height: Int?
    let duration: Double?
    let size: Int?

    var isVideo: Bool { kind == "video" }
}

enum PostStatus: String, Codable, Hashable {
    case scheduled, publishing, published, partial, failed

    var title: String {
        switch self {
        case .scheduled: return "مجدول"
        case .publishing: return "قيد النشر"
        case .published: return "منشور"
        case .partial: return "نُشر جزئيًا"
        case .failed: return "فشل"
        }
    }
    var isEditable: Bool { self == .scheduled || self == .failed }
    var canRetry: Bool { self == .failed || self == .partial }
}

struct PostTarget: Codable, Identifiable, Hashable {
    let id: String
    let accountId: String
    let platform: Platform
    let accountName: String
    let status: String
    let permalink: String?
    let error: String?
    let attempts: Int

    var statusTitle: String {
        switch status {
        case "published": return "تم النشر"
        case "failed": return "فشل"
        case "processing": return "يعالج الفيديو…"
        case "sending": return "يُرسل…"
        default: return "بانتظار الموعد"
        }
    }
}

struct Post: Codable, Identifiable, Hashable {
    let id: String
    let caption: String
    let status: PostStatus
    let publishAt: Date
    let createdAt: Date
    let finishedAt: Date?
    let media: MediaItem?
    let targets: [PostTarget]

    var platforms: [Platform] {
        Array(Set(targets.map(\.platform))).sorted { $0.rawValue < $1.rawValue }
    }
}

struct ServerStatus: Codable {
    let serverTime: String
    let metaConnected: Bool
    let metaUserName: String?
    let pushEnabled: Bool
    let accountsNeedingReconnect: Int
}

struct ConnectResponse: Codable { let url: String; let callbackScheme: String }
struct UploadInit: Codable { let uploadId: String; let chunkSize: Int }
struct UploadProgress: Codable { let received: Int }
struct OkResponse: Codable { let ok: Bool? }

struct PostInput: Encodable {
    var caption: String
    var mediaId: String
    var accountIds: [String]
    var publishAt: Date
    var publishNow: Bool
}
