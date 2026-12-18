import Combine
import PencilKit
import UIKit

enum PresentationMode: String, CaseIterable, Identifiable {
    /// The audience sees exactly the part of the page the teacher is looking at (zoom and scroll included).
    case mirror
    /// The whole page, without any tool. The teacher's zoom does not move the audience's picture.
    case clean
    /// Like clean, plus a frame the teacher can lock on a region, with notes / next page / timer on the iPad.
    case presenter
    /// A fresh board page for live teaching, shown whole.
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
        case .mirror: return L("الجمهور يرى الجزء نفسه الذي تراه، مع تكبيرك وتحريكك، دون الأدوات.")
        case .clean: return L("الصفحة كاملة دون أدوات. تكبيرك على الآيباد لا يغيّر ما يراه الجمهور.")
        case .presenter: return L("كادر مستقل للجمهور يمكنك تثبيته على جزء من الصفحة، مع ملاحظاتك والمؤقت عندك.")
        case .whiteboard: return L("تفتح سبورة جديدة فورًا وتعرضها كاملة للجمهور.")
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

    private(set) var content: AudienceContent?
    private(set) var drawing = PKDrawing()
    private(set) var teacherViewport = CGRect.zero
    private(set) var spotlightCenter = CGPoint.zero

    let changes = PassthroughSubject<Change, Never>()

    // MARK: Fed by the editor

    func setContent(page: BoardPage, assets: URL?, drawing: PKDrawing) {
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
        if mode == .mirror { changes.send(.layout) }
    }

    func live(_ e: LiveInkEvent) {
        if case .spotlight(let p) = e {
            spotlightCenter = p
            changes.send(.state)
            return
        }
        changes.send(.live(e))
    }

    // MARK: Outputs

    func outputAttached() { outputs += 1 }
    func outputDetached() { outputs = max(0, outputs - 1) }
    func externalScreenChanged(_ description: String?) { externalScreen = description }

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

    var currentTarget: CGRect {
        guard let c = content else { return .zero }
        return Self.targetRect(mode: mode, pageSize: c.page.size, teacherViewport: teacherViewport, customRegion: customRegion)
    }
}
