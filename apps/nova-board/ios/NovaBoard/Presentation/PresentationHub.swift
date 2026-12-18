import Combine
import PencilKit
import UIKit

enum PresentationMode: String, CaseIterable, Identifiable {
    /// The audience sees the part of the page the teacher is looking at (zoom and scroll included),
    /// extended to the shape of the screen so that it fills it.
    case mirror
    /// The page without any tool. A page that fits the screen is shown whole; a tall page (A4 on a projector)
    /// is shown at the full width of the screen and follows where the teacher writes.
    case clean
    /// The whole page, or a frame the teacher locks on a region, with notes / next page / timer on the iPad.
    case presenter
    /// A fresh board page for live teaching, in the shape of the audience's screen.
    case whiteboard

    var id: String { rawValue }

    var title: String {
        switch self {
        case .mirror: return L("مطابق")
        case .clean: return L("عرض نظيف")
        case .presenter: return L("وضع المقدِّم")
        case .whiteboard: return L("سبورة")
        }
    }

    var detail: String {
        switch self {
        case .mirror: return L("الجمهور يرى ما تراه بتكبيرك وتحريكك، ممتدًّا ليملأ الشاشة، دون الأدوات.")
        case .clean: return L("الصفحة بعرض الشاشة كاملًا دون أدوات. الصفحة الطويلة تتبع موضع كتابتك، وتكبيرك لا يغيّر حجمها عند الجمهور.")
        case .presenter: return L("الصفحة كاملة، أو كادر تثبّته على جزء منها، مع ملاحظاتك والمؤقت عندك.")
        case .whiteboard: return L("تفتح سبورة جديدة بمقاس الشاشة وتعرضها كاملة للجمهور.")
        }
    }

    var symbol: String {
        switch self {
        case .mirror: return "rectangle.on.rectangle"
        case .clean: return "rectangle"
        case .presenter: return "person.crop.rectangle"
        case .whiteboard: return "rectangle.inset.filled.and.person.filled"
        }
    }
}

struct AudienceContent {
    var page: BoardPage
    var assets: URL?
}

/// Single source of truth for everything the audience displays show. The editor pushes the page,
/// its ink and the live pen into it; every audience view (external screen scene, audience window,
/// in-app preview) renders from it. It survives screens being unplugged and plugged back in.
@MainActor
final class PresentationHub: ObservableObject {
    static let shared = PresentationHub()

    enum Change {
        case content
        case drawing
        case elements
        case layout
        case state
        case live(LiveInkEvent)
    }

    @Published var mode: PresentationMode = .clean { didSet { changes.send(.layout) } }
    @Published var blackout = false { didSet { changes.send(.state) } }
    @Published var frozen = false { didSet { changes.send(.state) } }
    @Published var spotlightOn = false { didSet { changes.send(.state) } }
    @Published var spotlightRadius: CGFloat = 220 { didSet { changes.send(.state) } }
    /// Region of the page shown to the audience in presenter mode (nil = whole page).
    @Published var customRegion: CGRect? = nil { didSet { changes.send(.layout) } }
    /// Number of real audience outputs currently showing (external screens and audience windows).
    @Published private(set) var outputs = 0
    @Published private(set) var externalScreen: String? = nil
    /// Pixel size of the external screen, when one is connected.
    @Published private(set) var externalSize: CGSize? = nil

    /// Part of the page an audience screen is showing right now (a real screen if there is one, else the
    /// preview in the presenter panel). Nil when nothing is showing.
    @Published private(set) var audienceTarget: CGRect? = nil
    private var reportedTargets: [ObjectIdentifier: (rect: CGRect, preview: Bool)] = [:]

    private(set) var content: AudienceContent?
    private(set) var drawing = PKDrawing()
    private(set) var teacherViewport = CGRect.zero
    /// Where the lesson is happening on the page: the teacher's zoomed view, or the place of the pen.
    /// A tall page shown at full width keeps this area on the audience's screen.
    private(set) var focus = CGRect.zero
    private(set) var spotlightCenter = CGPoint.zero

    let changes = PassthroughSubject<Change, Never>()

    // MARK: Fed by the editor

    func setContent(page: BoardPage, assets: URL?, drawing: PKDrawing) {
        // A new page starts at its top; the same page (new background, new elements) keeps its place.
        if content?.page.id != page.id { focus = CGRect(x: 0, y: 0, width: page.size.width, height: 1) }
        content = AudienceContent(page: page, assets: assets)
        self.drawing = StrokeFX.withoutGhosts(drawing)
        spotlightCenter = CGPoint(x: page.size.width / 2, y: page.size.height / 2)
        if let r = customRegion, !CGRect(origin: .zero, size: page.size).contains(r) { customRegion = nil }
        changes.send(.content)
    }

    func clearContent() {
        content = nil
        drawing = PKDrawing()
        changes.send(.content)
    }

    func updateDrawing(_ d: PKDrawing) {
        drawing = StrokeFX.withoutGhosts(d)
        changes.send(.drawing)
    }

    func updateElements(_ elements: [BoardElement]) {
        guard content != nil else { return }
        content?.page.elements = elements
        changes.send(.elements)
    }

    func updateViewport(_ r: CGRect) {
        guard r != teacherViewport else { return }
        teacherViewport = r
        if mode == .mirror {
            changes.send(.layout)
            return
        }
        // Zoomed in on a tall page: what the teacher looks at is where the lesson is.
        guard followsFocus, let c = content else { return }
        let page = CGRect(origin: .zero, size: c.page.size)
        let v = r.intersection(page)
        if !v.isNull, v.height >= 8, v.height < page.height * 0.9, v != focus {
            focus = v
            changes.send(.layout)
        }
    }

    func live(_ e: LiveInkEvent) {
        switch e {
        case .spotlight(let p):
            spotlightCenter = p
            changes.send(.state)
            return
        case .append(let samples):
            if let p = samples.last?.p { focusOn(p) }
        case .laser(let p, _, _):
            if let p { focusOn(p) }
        default:
            break
        }
        changes.send(.live(e))
    }

    /// The pen (or the laser) is here: a tall page shown at full width scrolls to keep it on screen.
    private func focusOn(_ p: CGPoint) {
        guard followsFocus, mode != .mirror else { return }
        let f = CGRect(x: p.x - Self.penMargin, y: p.y - Self.penMargin, width: 2 * Self.penMargin, height: 2 * Self.penMargin)
        guard abs(f.midY - focus.midY) > 1 || abs(f.height - focus.height) > 1 else { return }
        focus = f
        changes.send(.layout)
    }

    /// Room kept around the pen, in page points, so that there is space to go on writing.
    static let penMargin: CGFloat = 110

    /// Shape of the audience's screen as far as the hub knows it (the connected screen, else 16:9).
    var audienceScreen: CGSize { externalSize ?? CGSize(width: 1920, height: 1080) }

    /// True when the current page is shown at full width instead of whole in the current mode.
    private var followsFocus: Bool {
        guard let c = content, mode == .clean || mode == .whiteboard else { return false }
        return Self.fillsWidth(pageSize: c.page.size, screen: audienceScreen)
    }

    // MARK: Outputs

    /// Each audience view tells the hub what it shows, so the teacher's page can outline it.
    func reportTarget(_ rect: CGRect?, from source: AnyObject, isPreview: Bool) {
        let key = ObjectIdentifier(source)
        if let rect { reportedTargets[key] = (rect, isPreview) } else { reportedTargets[key] = nil }
        let pick = reportedTargets.values.first { !$0.preview } ?? reportedTargets.values.first
        if pick?.rect != audienceTarget { audienceTarget = pick?.rect }
    }

    /// What to outline on the teacher's page: nothing when the audience sees the whole page anyway,
    /// and nothing in mirror mode, where the audience simply follows the teacher's own view.
    nonisolated static func outline(target: CGRect?, pageSize: CGSize, mode: PresentationMode) -> CGRect? {
        guard let target, mode != .mirror, target.width > 8, target.height > 8 else { return nil }
        let covered = (target.width * target.height) / max(pageSize.width * pageSize.height, 1)
        return covered > 0.97 ? nil : target
    }

    func outputAttached() { outputs += 1 }
    func outputDetached() { outputs = max(0, outputs - 1) }
    func externalScreenChanged(_ description: String?, size: CGSize? = nil) {
        externalScreen = description
        externalSize = (size?.width ?? 0) > 0 && (size?.height ?? 0) > 0 ? size : nil
        changes.send(.layout)
    }

    // MARK: Geometry (pure — unit tested)

    /// Part of the page the audience should see.
    nonisolated static func targetRect(mode: PresentationMode, pageSize: CGSize, teacherViewport: CGRect, customRegion: CGRect?) -> CGRect {
        let page = CGRect(origin: .zero, size: pageSize)
        switch mode {
        case .mirror:
            let r = teacherViewport.intersection(page)
            return (r.isNull || r.width < 8 || r.height < 8) ? page : r
        case .presenter:
            guard let c = customRegion else { return page }
            let r = c.intersection(page)
            return (r.isNull || r.width < 8 || r.height < 8) ? page : r
        case .clean, .whiteboard:
            return page
        }
    }

    /// Scale and letter-boxed frame that fit `target` inside a screen of `screen` points.
    nonisolated static func layout(target: CGRect, screen: CGSize) -> (scale: CGFloat, frame: CGRect) {
        guard target.width > 0, target.height > 0, screen.width > 0, screen.height > 0 else { return (1, .zero) }
        let scale = min(screen.width / target.width, screen.height / target.height)
        let size = CGSize(width: target.width * scale, height: target.height * scale)
        return (scale, CGRect(x: (screen.width - size.width) / 2, y: (screen.height - size.height) / 2, width: size.width, height: size.height))
    }

    /// A page this much narrower than the screen would be a strip in the middle if shown whole
    /// (an A4 or 9:16 page on a projector): it is shown at the full width of the screen instead.
    nonisolated static func fillsWidth(pageSize: CGSize, screen: CGSize) -> Bool {
        guard pageSize.width > 0, pageSize.height > 0, screen.width > 0, screen.height > 0 else { return false }
        return (pageSize.width / pageSize.height) < (screen.width / screen.height) * 0.6
    }

    /// Full-width band of the page in the shape of the screen. It moves as little as possible:
    /// only when `focus` (the teacher's zoomed view, or the pen) would leave it.
    nonisolated static func widthBand(pageSize: CGSize, screen: CGSize, focus: CGRect, previous: CGRect?) -> CGRect {
        guard pageSize.width > 0, pageSize.height > 0, screen.width > 0, screen.height > 0 else { return CGRect(origin: .zero, size: pageSize) }
        let h = min(pageSize.height, pageSize.width * screen.height / screen.width)
        let f = focus.intersection(CGRect(origin: .zero, size: pageSize))
        var y = previous?.minY ?? 0
        if f.isNull {
            // Nothing to follow: stay where we are.
        } else if f.height >= h {
            y = f.midY - h / 2
        } else {
            y = min(y, f.minY)
            y = max(y, f.maxY - h)
        }
        return CGRect(x: 0, y: y.clamped(0, pageSize.height - h), width: pageSize.width, height: h)
    }

    /// Grows `rect` around its centre to the shape of the screen, as far as the page allows: more of the page
    /// is shown around what the teacher sees, so the picture fills the screen instead of leaving bars.
    nonisolated static func expanded(_ rect: CGRect, toShapeOf screen: CGSize, pageSize: CGSize) -> CGRect {
        guard rect.width > 0, rect.height > 0, screen.width > 0, screen.height > 0 else { return rect }
        let aspect = screen.width / screen.height
        var out = rect
        if rect.width / rect.height < aspect {
            let w = min(rect.height * aspect, pageSize.width)
            if w > rect.width + 0.5 {
                out.size.width = w
                out.origin.x = (rect.midX - w / 2).clamped(0, pageSize.width - w)
            }
        } else {
            let h = min(rect.width / aspect, pageSize.height)
            if h > rect.height + 0.5 {
                out.size.height = h
                out.origin.y = (rect.midY - h / 2).clamped(0, pageSize.height - h)
            }
        }
        return out
    }

    /// Part of the page shown on an audience screen of the given size. `previous` is what that screen showed
    /// last for this page, so that a full-width band only moves when it has to.
    nonisolated static func audienceRect(mode: PresentationMode, pageSize: CGSize, teacherViewport: CGRect, customRegion: CGRect?,
                                         focus: CGRect, screen: CGSize, previous: CGRect?) -> CGRect {
        let base = targetRect(mode: mode, pageSize: pageSize, teacherViewport: teacherViewport, customRegion: customRegion)
        switch mode {
        case .mirror:
            return expanded(base, toShapeOf: screen, pageSize: pageSize)
        case .clean, .whiteboard:
            return fillsWidth(pageSize: pageSize, screen: screen) ? widthBand(pageSize: pageSize, screen: screen, focus: focus, previous: previous) : base
        case .presenter:
            return base
        }
    }

    var currentTarget: CGRect {
        guard let c = content else { return .zero }
        return Self.targetRect(mode: mode, pageSize: c.page.size, teacherViewport: teacherViewport, customRegion: customRegion)
    }

    /// What an audience screen of `screen` points shows now.
    func target(screen: CGSize, previous: CGRect?) -> CGRect {
        guard let c = content else { return .zero }
        return Self.audienceRect(mode: mode, pageSize: c.page.size, teacherViewport: teacherViewport, customRegion: customRegion,
                                 focus: focus, screen: screen, previous: previous)
    }
}
