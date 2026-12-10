import Foundation

enum Platform: String, Codable, CaseIterable, Hashable {
    case facebook, instagram

    var title: String { self == .facebook ? "فيسبوك" : "إنستغرام" }
}

enum PostFormat: String, Codable, CaseIterable, Hashable {
    case feed, story

    var title: String { self == .feed ? "منشور / ريل" : "ستوري" }
    var icon: String { self == .feed ? "square.grid.2x2" : "circle.dashed.inset.filled" }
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
    var format: PostFormat = .feed
    var source: String? = nil

    var isStory: Bool { format == .story }
    var fromClaude: Bool { source == "claude" }

    enum CodingKeys: String, CodingKey {
        case id, caption, status, publishAt, createdAt, finishedAt, media, targets, format, source
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        caption = try c.decode(String.self, forKey: .caption)
        status = try c.decode(PostStatus.self, forKey: .status)
        publishAt = try c.decode(Date.self, forKey: .publishAt)
        createdAt = try c.decode(Date.self, forKey: .createdAt)
        finishedAt = try c.decodeIfPresent(Date.self, forKey: .finishedAt)
        media = try c.decodeIfPresent(MediaItem.self, forKey: .media)
        targets = try c.decode([PostTarget].self, forKey: .targets)
        format = (try? c.decodeIfPresent(PostFormat.self, forKey: .format)) ?? .feed
        source = try c.decodeIfPresent(String.self, forKey: .source)
    }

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
    var format: PostFormat = .feed
}

// MARK: - صندوق التصاميم

enum DesignStatus: String, Codable, CaseIterable, Hashable {
    case pending, approved, rejected, used

    var title: String {
        switch self {
        case .pending: return "بانتظار المراجعة"
        case .approved: return "معتمد"
        case .rejected: return "مرفوض"
        case .used: return "مُجدول"
        }
    }
}

struct Design: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let source: String
    let status: DesignStatus
    let note: String?
    let createdAt: Date
    let media: MediaItem?

    var sourceTitle: String {
        switch source {
        case "chatgpt": return "ChatGPT"
        case "drive": return "Drive"
        case "claude": return "Claude"
        default: return "التطبيق"
        }
    }
}

struct DesignUpdate: Encodable {
    var status: String?
    var note: String?
}
