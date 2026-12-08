import Foundation

/// Mirrors of the server's iOS JSON API v1 (platform/ios/docs/IOS-API-V1.md).
/// Decoding is tolerant: unknown fields are ignored, unknown enum strings fall back
/// to a safe value and unknown list entries are skipped, so a newer server never
/// breaks an older app. The server decides access; these types grant nothing.
public enum IOSAPI {
    public static let supportedVersion = 1

    public struct ErrorBody: Decodable, Equatable, Sendable {
        public let code: String
        public let message: String?
        public let reason: String?
    }

    /// `{"ok":true,"data":…}` or `{"ok":false,"error":…}`.
    public struct Envelope<T: Decodable>: Decodable {
        public let ok: Bool
        public let data: T?
        public let error: ErrorBody?
    }

    public struct Capabilities: Decodable, Equatable, Sendable {
        public let apiVersion: Int
        public let features: [String]
        public let minAppBuild: Int

        public init(apiVersion: Int, features: [String], minAppBuild: Int) {
            self.apiVersion = apiVersion
            self.features = features
            self.minAppBuild = minAppBuild
        }

        /// Native learning screens need the home and course endpoints of a version
        /// this build understands, and a server that still accepts this build.
        public func supportsNativeLearning(appBuild: Int) -> Bool {
            apiVersion >= IOSAPI.supportedVersion && features.contains("home") && features.contains("course") && appBuild >= minAppBuild
        }
    }
}

/// Skips entries this build cannot decode instead of failing the whole list.
struct LossyArray<Element: Decodable>: Decodable {
    let values: [Element]
    /// Consumes one entry of any JSON shape without reading it.
    private struct Skip: Decodable { init(from decoder: Decoder) throws {} }

    init(from decoder: Decoder) throws {
        var container = try decoder.unkeyedContainer()
        var values: [Element] = []
        while !container.isAtEnd {
            if let value = try? container.decode(Element.self) { values.append(value); continue }
            if (try? container.decode(Skip.self)) != nil { continue }
            if (try? container.decodeNil()) == true { continue }
            break // Never loop on an entry that cannot be consumed.
        }
        self.values = values
    }
}

extension KeyedDecodingContainer {
    func lossyArray<T: Decodable>(_ type: T.Type, forKey key: Key) -> [T] {
        ((try? decodeIfPresent(LossyArray<T>.self, forKey: key)) ?? nil)?.values ?? []
    }
}

public struct NativeHome: Decodable, Equatable, Sendable {
    public struct Account: Decodable, Equatable, Sendable { public let id: String }

    public struct Course: Decodable, Equatable, Identifiable, Sendable {
        public enum Status: String, Sendable { case active = "ACTIVE", ended = "ENDED" }
        public let slug: String
        public let title: String
        public let teacherName: String?
        public let season: String?
        public let status: Status
        public let accessEndsOn: String?
        public let termsAccepted: Bool
        public var id: String { slug }

        private enum CodingKeys: String, CodingKey { case slug, title, teacherName, season, status, accessEndsOn, termsAccepted }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            slug = try c.decode(String.self, forKey: .slug)
            title = try c.decode(String.self, forKey: .title)
            teacherName = try c.decodeIfPresent(String.self, forKey: .teacherName)
            season = try c.decodeIfPresent(String.self, forKey: .season)
            status = Status(rawValue: (try? c.decode(String.self, forKey: .status)) ?? "") ?? .ended
            accessEndsOn = try c.decodeIfPresent(String.self, forKey: .accessEndsOn)
            termsAccepted = (try? c.decode(Bool.self, forKey: .termsAccepted)) ?? true
        }
    }

    public struct LessonLink: Decodable, Equatable, Identifiable, Sendable {
        public let slug: String
        public let label: String
        public let type: String
        public let summary: String?
        public var id: String { slug }
    }

    public enum FreeEntry: Decodable, Equatable, Identifiable, Sendable {
        case group(heading: String, detail: String?, items: [LessonLink])
        case single(LessonLink)

        public var id: String {
            switch self {
            case .group(let heading, _, let items): return "group:" + heading + ":" + (items.first?.slug ?? "")
            case .single(let link): return "single:" + link.slug
            }
        }

        private enum CodingKeys: String, CodingKey { case kind, heading, detail, items }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            switch try c.decode(String.self, forKey: .kind) {
            case "group":
                let items = c.lossyArray(LessonLink.self, forKey: .items)
                guard !items.isEmpty else { throw DecodingError.dataCorruptedError(forKey: .items, in: c, debugDescription: "empty group") }
                self = .group(heading: try c.decode(String.self, forKey: .heading), detail: try c.decodeIfPresent(String.self, forKey: .detail), items: items)
            case "single":
                self = .single(try LessonLink(from: decoder))
            default:
                throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown kind")
            }
        }
    }

    public struct Tool: Decodable, Equatable, Identifiable, Sendable {
        public let id: String
        public let webPath: String
    }

    public let account: Account?
    public let courses: [Course]
    public let freeLessons: [FreeEntry]
    public let tools: [Tool]

    private enum CodingKeys: String, CodingKey { case account, courses, freeLessons, tools }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        account = try c.decodeIfPresent(Account.self, forKey: .account)
        courses = c.lossyArray(Course.self, forKey: .courses)
        freeLessons = c.lossyArray(FreeEntry.self, forKey: .freeLessons)
        tools = c.lossyArray(Tool.self, forKey: .tools)
    }
}

public struct NativeCourse: Decodable, Equatable, Sendable {
    public enum SectionKind: String, CaseIterable, Sendable {
        case lessons, videos, homework, tests, files
    }

    public struct Info: Decodable, Equatable, Sendable {
        public let slug: String
        public let title: String
        public let teacherName: String?
        public let season: String?
        public let description: String?
        public let accessEndsOn: String?
        /// The course's group: its virtual classroom («القسم الافتراضي»), Build 16.
        public let groupId: String?
    }

    public struct Item: Decodable, Equatable, Identifiable, Sendable {
        public let slug: String
        public let title: String
        public let displayTitle: String
        public let session: Int?
        public let type: String
        public let videoProvider: String?
        public let publishedAt: String?
        /// Build 18: QCM exercises from the Madrasa bank under this lesson (counted in «تمارين QCM»).
        public let practiceCount: Int
        public var id: String { slug }
        /// الفيديو أصله من نوع المحتوى أو من مزوّد فيديو مرتبط بالدرس
        public var hasVideo: Bool { type.uppercased() == "VIDEO" || !(videoProvider ?? "").isEmpty }

        private enum CodingKeys: String, CodingKey { case slug, title, displayTitle, session, type, videoProvider, publishedAt, practiceCount }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            slug = try c.decode(String.self, forKey: .slug)
            title = try c.decode(String.self, forKey: .title)
            let display = (try? c.decodeIfPresent(String.self, forKey: .displayTitle)) ?? nil
            displayTitle = (display?.isEmpty == false ? display : nil) ?? title
            session = (try? c.decodeIfPresent(Int.self, forKey: .session)) ?? nil
            type = (try? c.decode(String.self, forKey: .type)) ?? "LESSON"
            videoProvider = (try? c.decodeIfPresent(String.self, forKey: .videoProvider)) ?? nil
            publishedAt = (try? c.decodeIfPresent(String.self, forKey: .publishedAt)) ?? nil
            practiceCount = max(0, ((try? c.decodeIfPresent(Int.self, forKey: .practiceCount)) ?? nil) ?? 0)
        }
    }

    public struct Section: Decodable, Equatable, Identifiable, Sendable {
        public let kind: SectionKind
        public let items: [Item]
        public var id: String { kind.rawValue }

        private enum CodingKeys: String, CodingKey { case id, items }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            kind = SectionKind(rawValue: (try? c.decode(String.self, forKey: .id)) ?? "") ?? .files
            items = c.lossyArray(Item.self, forKey: .items)
        }
    }

    public struct Upcoming: Decodable, Equatable, Sendable {
        public let title: String
        public let startsAt: String?
        public let durationMinutes: Int?
        /// Build 18 (21 Nov 2026): the session id for `POST /api/v1/ios/live/{id}/join`, and the
        /// join window (15 minutes before the start). Older servers omit them: no join button.
        public let id: String?
        public let provider: String?
        public let joinOpensAt: String?
        public let joinClosesAt: String?
        /// "SCHEDULED" or "LIVE" (the teacher started it). Build 18.
        public let status: String?

        public init(title: String, startsAt: String?, durationMinutes: Int?, id: String? = nil, provider: String? = nil, joinOpensAt: String? = nil, joinClosesAt: String? = nil, status: String? = nil) {
            self.title = title
            self.startsAt = startsAt
            self.durationMinutes = durationMinutes
            self.id = id
            self.provider = provider
            self.joinOpensAt = joinOpensAt
            self.joinClosesAt = joinClosesAt
            self.status = status
        }

        public var startDate: Date? { startsAt.flatMap(IOSAPI.parseISODate) }

        /// Running now: the teacher started it, or its start time passed while the window is open.
        public func isLive(at now: Date) -> Bool {
            guard joinState(at: now) == .open else { return false }
            if status == "LIVE" { return true }
            return startDate.map { now >= $0 } ?? false
        }

        /// Where the student stands for this session at `now`.
        public func joinState(at now: Date) -> LiveJoinState {
            guard id != nil, let opens = joinOpensAt.flatMap(IOSAPI.parseISODate), let closes = joinClosesAt.flatMap(IOSAPI.parseISODate) else { return .unavailable }
            if now < opens { return .opensAt(opens) }
            if now > closes { return .closed }
            return .open
        }
    }

    /// Pending course terms, accepted in the app (`POST /api/v1/ios/courses/{slug}/terms`).
    public struct Terms: Decodable, Equatable, Sendable {
        public let text: String
        public let version: Int
    }

    public let needsTerms: Bool
    public let terms: Terms?
    public let course: Info
    public let sections: [Section]
    public let upcoming: [Upcoming]
    public let webPath: String

    private enum CodingKeys: String, CodingKey { case needsTerms, terms, course, sections, upcoming, webPath }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        needsTerms = (try? c.decode(Bool.self, forKey: .needsTerms)) ?? false
        terms = (try? c.decodeIfPresent(Terms.self, forKey: .terms)) ?? nil
        course = try c.decode(Info.self, forKey: .course)
        // An unknown section id maps to files; merge so each kind appears once.
        var merged: [SectionKind: [Item]] = [:]
        for section in c.lossyArray(Section.self, forKey: .sections) where !section.items.isEmpty {
            merged[section.kind, default: []].append(contentsOf: section.items)
        }
        sections = SectionKind.allCases.compactMap { kind in merged[kind].map { Section(kind: kind, items: $0) } }
        upcoming = c.lossyArray(Upcoming.self, forKey: .upcoming)
        webPath = try c.decode(String.self, forKey: .webPath)
    }

    public var itemCount: Int { sections.reduce(0) { $0 + $1.items.count } }

    /// The content sections behind a door, with the website's grouping (server/lib/course-doors.ts):
    /// lessons + videos → recorded, homework + tests → practice, files → files.
    public func sections(for door: CourseDoor) -> [Section] {
        sections.filter { door.sectionKinds.contains($0.kind) }
    }

    /// Recorded lessons with Madrasa-bank exercises under them, in the recorded order (Build 18).
    public var practiceLessons: [Item] {
        sections(for: .recorded).flatMap(\.items).filter { $0.practiceCount > 0 }
    }

    /// Items behind a door; «تمارين QCM» also counts the bank exercises under lessons, as on the website.
    public func count(for door: CourseDoor) -> Int {
        let items = sections(for: door).reduce(0) { $0 + $1.items.count }
        return door == .practice ? items + practiceLessons.reduce(0) { $0 + $1.practiceCount } : items
    }

    /// The live door's card: the running session, else the next one whose window has not closed.
    public func nextLive(at now: Date) -> Upcoming? {
        let open = upcoming.filter { $0.joinState(at: now) != .closed }
        return open.first { $0.isLive(at: now) } ?? open.first
    }
}

/// The five doors of a course page (owner's decision, 13 and 21 Nov 2026), always shown in this order
/// even when empty, so tiles never move from one course to another.
public enum CourseDoor: String, CaseIterable, Identifiable, Sendable {
    case live, recorded, files, practice, forum
    public var id: String { rawValue }

    public var sectionKinds: [NativeCourse.SectionKind] {
        switch self {
        case .recorded: return [.lessons, .videos]
        case .files: return [.files]
        case .practice: return [.homework, .tests]
        case .live, .forum: return []
        }
    }
}

public enum LiveJoinState: Equatable, Sendable {
    /// The server sent no session id or window (older server): show the date only.
    case unavailable
    case opensAt(Date)
    case open
    case closed
}

extension IOSAPI {
    /// ISO 8601 with or without fractional seconds, as the server sends it.
    public static func parseISODate(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: value) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: value)
    }
}

extension NativeCourse.Section {
    init(kind: NativeCourse.SectionKind, items: [NativeCourse.Item]) {
        self.kind = kind
        self.items = items
    }
}

/// `GET /api/v1/ios/lessons/{slug}`: the lesson and, for a signed-in student, the
/// code shown in the native watermark. Unknown or malformed media opens the web page.
public struct NativeLesson: Decodable, Equatable, Sendable {
    /// `GET /api/v1/ios/media/{contentId}/player`: a signed Bunny embed link (two hours)
    /// and the watermark lines drawn above the frame.
    public struct Player: Decodable, Equatable, Sendable {
        public let provider: String
        public let url: URL
        public let expires: Int
        public let watermark: [String]
    }

    public enum Media: Equatable, Sendable {
        case none
        case youtube(id: String, contentID: UUID?)
        case pdf(contentID: UUID, allowDownload: Bool)
        /// Private video. `provider` "BUNNY" plays from a signed link
        /// (`/api/v1/ios/media/{contentId}/player`); other providers are not played in the app.
        case video(contentID: UUID?, provider: String?)
        /// An https link the teacher attached, opened in Safari.
        case link(URL)
        /// Anything this build does not show natively.
        case external
    }

    public struct Viewer: Equatable, Sendable {
        public let name: String?
        /// First 8 hex characters of the account id, as in the web watermark.
        public let code: String
    }

    public let slug: String
    public let title: String
    public let summary: String?
    public let type: String
    public let bodyMarkdown: String?
    public let media: Media
    /// Every part of the lesson in order (video, PDF, link). A course lesson can hold a
    /// video and a PDF together; an older server sends only `media`, used as the one part.
    public let parts: [Media]
    public let webPath: String
    public let viewer: Viewer?
    /// «تدرّب على هذا الدرس» (Build 18): Madrasa-bank exercises under a course lesson, for its subscribers.
    public let practice: [Practice]

    /// One exercise under the lesson: a PLAY lesson's card game, or a bac/devoir set, opened natively
    /// with `?practice={linkId}` (the course subscription, not the PLAY trial).
    public struct Practice: Decodable, Equatable, Identifiable, Sendable {
        public enum Kind: String, Sendable { case lesson = "LESSON", examSet = "EXAM_SET" }
        public let linkId: String
        public let kind: Kind
        public let refId: String
        public let title: String
        public let subtitle: String?
        public let bestPct: Int?
        public let bestLabel: String?
        public var id: String { linkId }

        private enum CodingKeys: String, CodingKey { case linkId, kind, refId, title, subtitle, bestPct, bestLabel }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            linkId = try c.decode(String.self, forKey: .linkId)
            guard let kind = Kind(rawValue: try c.decode(String.self, forKey: .kind)) else {
                throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown practice kind")
            }
            self.kind = kind
            refId = try c.decode(String.self, forKey: .refId)
            title = try c.decode(String.self, forKey: .title)
            subtitle = ((try? c.decodeIfPresent(String.self, forKey: .subtitle)) ?? nil).flatMap { $0.isEmpty ? nil : $0 }
            bestPct = ((try? c.decodeIfPresent(Int.self, forKey: .bestPct)) ?? nil).map { min(100, max(0, $0)) }
            bestLabel = ((try? c.decodeIfPresent(String.self, forKey: .bestLabel)) ?? nil).flatMap { $0.isEmpty ? nil : $0 }
        }
    }

    private enum Keys: String, CodingKey { case lesson, viewer, practice }
    private enum LessonKeys: String, CodingKey { case slug, title, summary, type, bodyMarkdown, media, parts, webPath }
    private enum MediaKeys: String, CodingKey { case kind, youtubeId, contentId, allowDownload, provider, url }
    private enum ViewerKeys: String, CodingKey { case name, code }

    public init(from decoder: Decoder) throws {
        let root = try decoder.container(keyedBy: Keys.self)
        let c = try root.nestedContainer(keyedBy: LessonKeys.self, forKey: .lesson)
        slug = try c.decode(String.self, forKey: .slug)
        title = try c.decode(String.self, forKey: .title)
        summary = ((try? c.decodeIfPresent(String.self, forKey: .summary)) ?? nil).flatMap { $0.isEmpty ? nil : $0 }
        type = (try? c.decode(String.self, forKey: .type)) ?? "LESSON"
        bodyMarkdown = ((try? c.decodeIfPresent(String.self, forKey: .bodyMarkdown)) ?? nil).flatMap { $0.isEmpty ? nil : $0 }
        webPath = try c.decode(String.self, forKey: .webPath)
        media = Self.media(from: try? c.nestedContainer(keyedBy: MediaKeys.self, forKey: .media))
        if var list = try? c.nestedUnkeyedContainer(forKey: .parts) {
            var decoded: [Media] = []
            while !list.isAtEnd {
                guard let part = try? list.nestedContainer(keyedBy: MediaKeys.self) else { break }
                let value = Self.media(from: part)
                if value != .none, !decoded.contains(value) { decoded.append(value) }
            }
            parts = decoded
        } else {
            parts = media == .none ? [] : [media]
        }
        if let v = try? root.nestedContainer(keyedBy: ViewerKeys.self, forKey: .viewer),
           let code = (try? v.decode(String.self, forKey: .code))?.lowercased(),
           code.count == 8, code.allSatisfy({ $0.isHexDigit }) {
            let name = ((try? v.decodeIfPresent(String.self, forKey: .name)) ?? nil)?.trimmingCharacters(in: .whitespacesAndNewlines)
            viewer = Viewer(name: name?.isEmpty == false ? String(name!.prefix(80)) : nil, code: code)
        } else {
            viewer = nil
        }
        practice = root.lossyArray(Practice.self, forKey: .practice)
    }

    private static func media(from m: KeyedDecodingContainer<MediaKeys>?) -> Media {
        guard let m, let kind = try? m.decode(String.self, forKey: .kind) else { return .external }
        let content = ((try? m.decodeIfPresent(String.self, forKey: .contentId)) ?? nil).flatMap(UUID.init(uuidString:))
        switch kind {
        case "none": return .none
        case "youtube":
            guard let id = try? m.decode(String.self, forKey: .youtubeId), isYouTubeID(id) else { return .external }
            return .youtube(id: id, contentID: content)
        case "pdf":
            guard let content else { return .external }
            return .pdf(contentID: content, allowDownload: (try? m.decode(Bool.self, forKey: .allowDownload)) ?? false)
        case "external":
            if let raw = (try? m.decodeIfPresent(String.self, forKey: .url)) ?? nil, let url = URL(string: raw), url.scheme == "https" { return .link(url) }
            return .external
        case "video": return .video(contentID: content, provider: ((try? m.decodeIfPresent(String.self, forKey: .provider)) ?? nil)?.uppercased())
        default: return .external
        }
    }

    /// YouTube ids are exactly 11 characters of [A-Za-z0-9_-].
    public static func isYouTubeID(_ value: String) -> Bool {
        value.count == 11 && value.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) && $0.isASCII || $0 == "_" || $0 == "-" }
    }
}
