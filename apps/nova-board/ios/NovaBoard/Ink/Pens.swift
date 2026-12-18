import Combine
import Foundation
import PencilKit
import UIKit

enum PenKind: String, Codable, CaseIterable, Identifiable {
    case ballpoint, fountain, pencil, calligraphy, bold, brush, highlighter, wavy, dashed, dotted, arrow, neon, geometric, fading, laser

    var id: String { rawValue }

    var title: String {
        switch self {
        case .ballpoint: return L("حبر جاف")
        case .fountain: return L("حبر سائل")
        case .pencil: return L("قلم رصاص")
        case .calligraphy: return L("قلم الخط العربي")
        case .bold: return L("قلم توضيح (ماركر)")
        case .brush: return L("فرشاة")
        case .highlighter: return L("قلم تحديد شفاف")
        case .wavy: return L("خط متعرج")
        case .dashed: return L("خط متقطع")
        case .dotted: return L("خط منقط")
        case .arrow: return L("سهم")
        case .neon: return L("نيون")
        case .geometric: return L("رسم هندسي")
        case .fading: return L("كتابة متلاشية")
        case .laser: return L("ليزر")
        }
    }

    var symbol: String {
        switch self {
        case .ballpoint: return "pencil.tip"
        case .fountain: return "pencil.tip.crop.circle"
        case .pencil: return "pencil"
        case .calligraphy: return "signature"
        case .bold: return "bold"
        case .brush: return "paintbrush.pointed"
        case .highlighter: return "highlighter"
        case .wavy: return "scribble.variable"
        case .dashed: return "square.dashed"
        case .dotted: return "ellipsis"
        case .arrow: return "arrow.up.right"
        case .neon: return "sparkles"
        case .geometric: return "triangle"
        case .fading: return "hourglass"
        case .laser: return "smallcircle.filled.circle"
        }
    }

    /// Drawn by NOVA Board's own stroke pipeline (PencilKit only tracks the touch with invisible ink).
    var isCustom: Bool {
        switch self {
        case .calligraphy, .brush, .highlighter, .wavy, .dashed, .dotted, .arrow, .neon, .geometric, .fading, .laser: return true
        default: return false
        }
    }

    /// Nothing is stored on the page.
    var isEphemeral: Bool { self == .fading || self == .laser }

    var widthRange: ClosedRange<Double> {
        switch self {
        case .ballpoint, .pencil, .geometric, .wavy, .dashed, .dotted, .arrow: return 1...24
        case .fountain: return 2...30
        case .calligraphy, .brush: return 6...70
        case .bold: return 6...60
        case .highlighter: return 12...90
        case .neon: return 3...30
        case .fading: return 3...30
        case .laser: return 6...30
        }
    }

    var supportsOpacity: Bool { !(self == .neon || self == .laser || self == .fading) }
    var supportsPressureToggle: Bool { self == .calligraphy || self == .brush }
    var supportsTiltToggle: Bool { self == .brush }
    var supportsSmoothing: Bool { self == .calligraphy || self == .brush }
}

struct PenPreset: Codable, Identifiable, Equatable {
    var id: UUID = UUID()
    var kind: PenKind
    var colorHex: String
    var width: Double
    var opacity: Double = 1
    /// 0…1, custom pens only.
    var smoothing: Double = 0.5
    var pressure: Bool = true
    var tilt: Bool = true
    /// Calligraphy nib angle in degrees (0 = flat, 90 = upright).
    var nibAngle: Double = 55
    /// Seconds before fading ink disappears.
    var lifetime: Double = 4

    static func standard(_ kind: PenKind) -> PenPreset {
        switch kind {
        case .ballpoint: return PenPreset(kind: kind, colorHex: "#111111", width: 5)
        case .fountain: return PenPreset(kind: kind, colorHex: "#0A152B", width: 8)
        case .pencil: return PenPreset(kind: kind, colorHex: "#333333", width: 6)
        case .calligraphy: return PenPreset(kind: kind, colorHex: "#111111", width: 24)
        case .bold: return PenPreset(kind: kind, colorHex: "#1C50F9", width: 18)
        case .brush: return PenPreset(kind: kind, colorHex: "#111111", width: 22)
        case .highlighter: return PenPreset(kind: kind, colorHex: "#FFD84D", width: 40, opacity: 0.9)
        case .wavy: return PenPreset(kind: kind, colorHex: "#E0483A", width: 5)
        case .dashed: return PenPreset(kind: kind, colorHex: "#1C50F9", width: 5)
        case .dotted: return PenPreset(kind: kind, colorHex: "#1C50F9", width: 6)
        case .arrow: return PenPreset(kind: kind, colorHex: "#E0483A", width: 6)
        case .neon: return PenPreset(kind: kind, colorHex: "#00E5FF", width: 10)
        case .geometric: return PenPreset(kind: kind, colorHex: "#1C50F9", width: 5)
        case .fading: return PenPreset(kind: kind, colorHex: "#FF7A00", width: 9)
        case .laser: return PenPreset(kind: kind, colorHex: "#FF2D2D", width: 14)
        }
    }

    var uiColor: UIColor { UIColor(hex: colorHex) }
}

enum ActiveTool: String, Codable, Equatable {
    case pen, eraserPartial, eraserStroke, lasso, spotlight
    /// Move, resize and rotate images and stickers.
    case select
}

/// Physical side of the screen the tool palette is docked to.
enum ToolbarDock: String, Codable, CaseIterable {
    case left, right, bottom
}

/// What the canvas needs to know about the current tool.
struct ToolSnapshot: Equatable {
    var active: ActiveTool = .pen
    var pen: PenPreset = .standard(.ballpoint)
    var eraserWidth: Double = 28
    var fingerDraws: Bool = true
}

/// Current tool, per-pen settings, favourites and toolbar placement. Persisted in UserDefaults.
@MainActor
final class ToolState: ObservableObject {
    static let palette: [String] = ["#111111", "#FFFFFF", "#1C50F9", "#0A152B", "#E0483A", "#1E9E5A", "#FF7A00", "#FFD84D", "#8E44EC", "#C29B45"]

    @Published var active: ActiveTool = .pen { didSet { persist() } }
    @Published var pen: PenPreset = .standard(.ballpoint) {
        didSet {
            perKind[pen.kind.rawValue] = pen
            persist()
        }
    }
    @Published var favorites: [PenPreset] = [] { didSet { persist() } }
    @Published var eraserWidth: Double = 28 { didSet { persist() } }
    /// Draw with a finger. Switched off automatically the first time an Apple Pencil touches the page.
    @Published var fingerDraws: Bool = true { didSet { persist() } }
    @Published var dock: ToolbarDock = .left { didSet { persist() } }
    @Published var customColors: [String] = [] { didSet { persist() } }

    private var perKind: [String: PenPreset] = [:]
    private var fingerChosenByUser = false
    private var loading = false
    private let defaults: UserDefaults
    private let key = "novaboard.tools.v1"

    private struct Saved: Codable {
        var active: ActiveTool
        var pen: PenPreset
        var favorites: [PenPreset]
        var eraserWidth: Double
        var fingerDraws: Bool
        var fingerChosenByUser: Bool
        var dock: ToolbarDock
        var perKind: [String: PenPreset]
        var customColors: [String]
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        loading = true
        if let data = defaults.data(forKey: key), let s = try? JSONDecoder().decode(Saved.self, from: data) {
            perKind = s.perKind
            active = (s.active == .spotlight || s.active == .select) ? .pen : s.active
            pen = s.pen
            favorites = s.favorites
            eraserWidth = s.eraserWidth
            fingerDraws = s.fingerDraws
            fingerChosenByUser = s.fingerChosenByUser
            dock = s.dock
            customColors = s.customColors
        }
        loading = false
        if ProcessInfo.processInfo.arguments.contains("-uitest") { fingerDraws = true }
    }

    var snapshot: ToolSnapshot {
        ToolSnapshot(active: active, pen: pen, eraserWidth: eraserWidth, fingerDraws: fingerDraws)
    }

    func select(_ kind: PenKind) {
        pen = perKind[kind.rawValue] ?? .standard(kind)
        active = .pen
    }

    func setColor(_ hex: String) {
        var p = pen
        p.colorHex = hex
        pen = p
        if active != .pen { active = .pen }
    }

    func setFingerDraws(_ on: Bool) {
        fingerChosenByUser = true
        fingerDraws = on
    }

    /// Called when an Apple Pencil is seen: keep fingers for scrolling unless the user decided otherwise.
    func pencilDetected() {
        guard !fingerChosenByUser, fingerDraws else { return }
        fingerChosenByUser = true
        fingerDraws = false
    }

    func addFavorite() {
        var p = pen
        p.id = UUID()
        if !favorites.contains(where: { $0.kind == p.kind && $0.colorHex == p.colorHex && $0.width == p.width }) {
            favorites.append(p)
        }
    }

    func removeFavorite(_ id: UUID) {
        favorites.removeAll { $0.id == id }
    }

    func useFavorite(_ p: PenPreset) {
        pen = p
        active = .pen
    }

    /// Apple Pencil double-tap: switch between the pen and the stroke eraser.
    func toggleEraser() {
        active = (active == .pen) ? .eraserStroke : .pen
    }

    /// Apple Pencil Pro squeeze: next favourite pen.
    func cycleFavorite() {
        guard !favorites.isEmpty else { return }
        let i = favorites.firstIndex(where: { $0.kind == pen.kind && $0.colorHex == pen.colorHex && $0.width == pen.width }) ?? -1
        useFavorite(favorites[(i + 1) % favorites.count])
    }

    /// Black ink on a blackboard (or white on paper) would be invisible: swap it.
    func adaptInk(toDarkPaper dark: Bool) {
        let lum = pen.uiColor.luminance
        if dark && lum < 0.2 { setColorKeepingTool("#FFFFFF") }
        if !dark && lum > 0.93 { setColorKeepingTool("#111111") }
    }

    private func setColorKeepingTool(_ hex: String) {
        var p = pen
        p.colorHex = hex
        pen = p
    }

    private func persist() {
        guard !loading else { return }
        let s = Saved(active: active, pen: pen, favorites: favorites, eraserWidth: eraserWidth, fingerDraws: fingerDraws,
                      fingerChosenByUser: fingerChosenByUser, dock: dock, perKind: perKind, customColors: customColors)
        if let data = try? JSONEncoder().encode(s) { defaults.set(data, forKey: key) }
    }
}

enum InkFactory {
    /// Almost invisible ink: PencilKit follows the touch (palm rejection, latency, scrolling rules)
    /// while NOVA Board draws the real stroke itself.
    static let ghostColor = UIColor(white: 0.5, alpha: 0.012)

    static func clampedWidth(_ w: Double, _ type: PKInkingTool.InkType) -> CGFloat {
        let r = type.validWidthRange
        return CGFloat(w).clamped(r.lowerBound, r.upperBound)
    }

    static func ghostTool() -> PKTool {
        PKInkingTool(.pen, color: ghostColor, width: clampedWidth(3, .pen))
    }

    static func pkTool(for pen: PenPreset) -> PKTool {
        let color = pen.uiColor.withAlphaComponent(CGFloat(pen.opacity.clamped(0.05, 1)))
        switch pen.kind {
        case .ballpoint: return PKInkingTool(.pen, color: color, width: clampedWidth(pen.width, .pen))
        case .fountain: return PKInkingTool(.fountainPen, color: color, width: clampedWidth(pen.width, .fountainPen))
        case .pencil: return PKInkingTool(.pencil, color: color, width: clampedWidth(pen.width, .pencil))
        case .bold: return PKInkingTool(.monoline, color: color, width: clampedWidth(pen.width, .monoline))
        case .calligraphy, .brush, .highlighter, .wavy, .dashed, .dotted, .arrow, .neon, .geometric, .fading, .laser: return ghostTool()
        }
    }

    static func eraser(partial: Bool, width: Double) -> PKTool {
        if partial {
            let r = PKEraserTool.EraserType.bitmap.validWidthRange
            return PKEraserTool(.bitmap, width: CGFloat(width).clamped(r.lowerBound, r.upperBound))
        }
        return PKEraserTool(.vector)
    }
}
