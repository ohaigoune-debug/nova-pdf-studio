import Foundation
import SwiftData

enum ProjectStatus: String, CaseIterable, Codable {
    case draft, scripting, recording, editing, review, published, archived

    var label: String {
        switch self {
        case .draft: "مسودة"
        case .scripting: "كتابة"
        case .recording: "تسجيل"
        case .editing: "مونتاج"
        case .review: "مراجعة"
        case .published: "منشور"
        case .archived: "مؤرشف"
        }
    }
}

@Model
final class Project {
    @Attribute(.unique) var id: UUID
    var title: String
    var detail: String
    var statusRaw: String
    var createdAt: Date
    var updatedAt: Date
    var needsPush: Bool
    @Relationship(deleteRule: .nullify, inverse: \Script.project) var scripts: [Script] = []

    init(id: UUID = UUID(), title: String, detail: String = "", status: ProjectStatus = .draft, needsPush: Bool = true) {
        self.id = id
        self.title = title
        self.detail = detail
        self.statusRaw = status.rawValue
        self.createdAt = .now
        self.updatedAt = .now
        self.needsPush = needsPush
    }

    var status: ProjectStatus {
        get { ProjectStatus(rawValue: statusRaw) ?? .draft }
        set { statusRaw = newValue.rawValue }
    }
}

@Model
final class Script {
    @Attribute(.unique) var id: UUID
    var title: String
    var body: String
    var notes: String
    var targetDuration: Double?
    /// "app" or "claude"
    var source: String
    var version: Int
    var createdAt: Date
    var updatedAt: Date
    var project: Project?
    var prompterData: Data?
    /// Local edits not yet pushed to the server.
    var dirty: Bool
    var deletedLocally: Bool
    var isNewFromClaude: Bool
    @Relationship(deleteRule: .cascade, inverse: \Take.script) var takes: [Take] = []

    init(id: UUID = UUID(), title: String, body: String, notes: String = "", targetDuration: Double? = nil,
         source: String = "app", project: Project? = nil) {
        self.id = id
        self.title = title
        self.body = body
        self.notes = notes
        self.targetDuration = targetDuration
        self.source = source
        self.version = 1
        self.createdAt = .now
        self.updatedAt = .now
        self.project = project
        self.dirty = source == "app"
        self.deletedLocally = false
        self.isNewFromClaude = source == "claude"
    }

    var prompter: PrompterSettings {
        get {
            if let prompterData, let s = try? JSONDecoder().decode(PrompterSettings.self, from: prompterData) { return s }
            var s = PrompterSettings.defaults
            if let targetDuration { s.targetDuration = targetDuration; s.useTargetDuration = true }
            return s
        }
        set { prompterData = try? JSONEncoder().encode(newValue) }
    }

    var wordCount: Int { TextStats.wordCount(body) }
    var estimatedSeconds: Double { TextStats.estimatedSeconds(body) }
    var paragraphs: [String] { TextStats.paragraphs(body) }
    var sortedTakes: [Take] { takes.sorted { $0.takeNumber < $1.takeNumber } }
    var nextTakeNumber: Int { (takes.map(\.takeNumber).max() ?? 0) + 1 }
}

enum UploadState: String, Codable {
    case local, queued, uploading, uploaded, failed

    var label: String {
        switch self {
        case .local: "على الجهاز"
        case .queued: "في الانتظار"
        case .uploading: "يُرفع…"
        case .uploaded: "مرفوع ✓"
        case .failed: "فشل الرفع"
        }
    }
}

@Model
final class Take {
    @Attribute(.unique) var id: UUID
    var script: Script?
    var takeNumber: Int
    /// "audio" or "video"
    var kind: String
    /// wav, m4a, mov
    var format: String
    /// File name inside Documents/Recordings
    var fileName: String
    var duration: Double
    var sizeBytes: Int64
    var approved: Bool
    var createdAt: Date
    var clippingEvents: Int
    var peakDb: Double
    var label: String
    var parentId: UUID?
    var uploadStateRaw: String
    var uploadId: String?
    var uploadedBytes: Int64
    var uploadError: String?
    var deviceInfo: String

    init(id: UUID = UUID(), script: Script?, takeNumber: Int, kind: String, format: String, fileName: String,
         duration: Double, sizeBytes: Int64, label: String = "", parentId: UUID? = nil, deviceInfo: String = "") {
        self.id = id
        self.script = script
        self.takeNumber = takeNumber
        self.kind = kind
        self.format = format
        self.fileName = fileName
        self.duration = duration
        self.sizeBytes = sizeBytes
        self.approved = false
        self.createdAt = .now
        self.clippingEvents = 0
        self.peakDb = -160
        self.label = label
        self.parentId = parentId
        self.uploadStateRaw = UploadState.local.rawValue
        self.uploadedBytes = 0
        self.deviceInfo = deviceInfo
    }

    var uploadState: UploadState {
        get { UploadState(rawValue: uploadStateRaw) ?? .local }
        set { uploadStateRaw = newValue.rawValue }
    }

    var url: URL { FileStore.recordings.appendingPathComponent(fileName) }
    var isVideo: Bool { kind == "video" }
    var displayName: String { label.isEmpty ? "Take \(takeNumber)" : "Take \(takeNumber) · \(label)" }
}

@Model
final class Reel {
    @Attribute(.unique) var id: UUID
    var projectId: UUID?
    var title: String
    var caption: String
    var remoteURL: String?
    var remoteURLExpires: Date?
    var localFileName: String?
    var createdAt: Date
    var seen: Bool

    init(id: UUID, projectId: UUID?, title: String, caption: String, createdAt: Date) {
        self.id = id
        self.projectId = projectId
        self.title = title
        self.caption = caption
        self.createdAt = createdAt
        self.seen = false
    }

    var localURL: URL? { localFileName.map { FileStore.reels.appendingPathComponent($0) } }
}

/// Teleprompter look & motion, saved per script (and as the global default).
struct PrompterSettings: Codable, Equatable {
    var fontSize: Double = 34
    var textColorHex: String = "#F8FAFC"
    var highlightColorHex: String = "#FFD84D"
    var lineSpacing: Double = 12
    var backgroundOpacity: Double = 0.55
    /// Fraction of the screen width used by the text.
    var textWidth: Double = 0.9
    /// 0 = leading, 1 = centre, 2 = trailing
    var alignment: Int = 0
    /// Vertical position of the reading line (0 = top / near the camera, 1 = bottom).
    var readingLine: Double = 0.22
    /// Height of the text panel as a fraction of the screen (video mode).
    var panelHeight: Double = 0.55
    /// Panel anchored at top (near the lens) when true.
    var panelAtTop: Bool = true
    /// Points per second.
    var speed: Double = 45
    var useTargetDuration: Bool = false
    var targetDuration: Double = 60
    var countdown: Int = 3
    var mirrored: Bool = false
    var highlightCurrentLine: Bool = true
    var safeMargin: Bool = true
    var smartScroll: Bool = false

    static let defaults = PrompterSettings()

    static var globalDefault: PrompterSettings {
        get {
            guard let d = UserDefaults.standard.data(forKey: "prompter.default"),
                  let s = try? JSONDecoder().decode(PrompterSettings.self, from: d) else { return .defaults }
            return s
        }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: "prompter.default") }
    }
}

enum TextStats {
    /// Natural Arabic reading pace for estimates (words per minute).
    static let wordsPerMinute = 130.0

    static func wordCount(_ s: String) -> Int {
        s.split(whereSeparator: { $0.isWhitespace || $0.isNewline })
            .filter { $0.contains(where: { $0.isLetter || $0.isNumber }) }
            .count
    }

    static func estimatedSeconds(_ s: String, wpm: Double = wordsPerMinute) -> Double {
        (Double(wordCount(s)) / wpm * 60).rounded()
    }

    static func paragraphs(_ s: String) -> [String] {
        s.replacingOccurrences(of: "\r\n", with: "\n")
            .components(separatedBy: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
    }

    /// Imports TXT/Markdown: strips Markdown syntax that should not be read aloud.
    static func cleanImported(_ s: String) -> String {
        var lines: [String] = []
        for raw in s.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n") {
            var l = raw
            if l.hasPrefix("```") { continue }
            while l.hasPrefix("#") { l.removeFirst() }
            if l.hasPrefix("> ") { l.removeFirst(2) }
            if l.hasPrefix("- ") || l.hasPrefix("* ") { l.removeFirst(2) }
            l = l.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "__", with: "")
                 .replacingOccurrences(of: "`", with: "")
            // [text](url) → text
            if let re = try? NSRegularExpression(pattern: "\\[([^\\]]+)\\]\\([^)]*\\)") {
                l = re.stringByReplacingMatches(in: l, range: NSRange(l.startIndex..., in: l), withTemplate: "$1")
            }
            lines.append(l.trimmingCharacters(in: .whitespaces))
        }
        return lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

enum FileStore {
    static let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    static let recordings = ensure(documents.appendingPathComponent("Recordings", isDirectory: true))
    static let reels = ensure(documents.appendingPathComponent("Reels", isDirectory: true))
    static let inProgress = ensure(documents.appendingPathComponent("InProgress", isDirectory: true))

    private static func ensure(_ url: URL) -> URL {
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    static func size(of url: URL) -> Int64 {
        ((try? FileManager.default.attributesOfItem(atPath: url.path)[.size]) as? NSNumber)?.int64Value ?? 0
    }
}
