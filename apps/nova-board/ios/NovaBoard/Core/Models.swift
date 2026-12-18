import CoreGraphics
import Foundation

/// Logical page size in points. Ink widths are expressed in the same space.
struct PageFormat: Codable, Hashable, Identifiable {
    var id: String
    var width: Double
    var height: Double

    var size: CGSize { CGSize(width: width, height: height) }

    static let wide = PageFormat(id: "16:9", width: 1920, height: 1080)
    static let classic = PageFormat(id: "4:3", width: 1600, height: 1200)
    static let vertical = PageFormat(id: "9:16", width: 1080, height: 1920)
    static let square = PageFormat(id: "1:1", width: 1440, height: 1440)
    static let a4 = PageFormat(id: "A4", width: 1240, height: 1754)
    static let a4Landscape = PageFormat(id: "A4-L", width: 1754, height: 1240)
    /// Fills the board area beside the camera pane in the live studio (16:9 frame minus a 9:16 pane).
    static let broadcast = PageFormat(id: "broadcast", width: 1312, height: 1080)
    static let presets: [PageFormat] = [.wide, .classic, .vertical, .square, .a4, .a4Landscape, .broadcast]

    static func custom(width: Double, height: Double) -> PageFormat {
        PageFormat(id: "custom", width: width.clamped(400, 6000), height: height.clamped(400, 6000))
    }

    var title: String {
        switch id {
        case "A4": return "A4"
        case "A4-L": return L("A4 أفقي")
        case "custom": return L("مخصص")
        case "broadcast": return L("بث مباشر (بجانب الكاميرا)")
        default: return id
        }
    }
}

enum PaperKind: String, Codable, CaseIterable, Identifiable {
    case blank, ruled, grid, dotted, isometric, graph, cornell, math, arabic, mindmap, table, lecture, slide, filming
    case pdf, image

    var id: String { rawValue }

    /// Kinds the user can pick from the template library (pdf/image come from imports).
    static let library: [PaperKind] = [.blank, .ruled, .grid, .dotted, .isometric, .graph, .cornell, .math, .arabic, .mindmap, .table, .lecture, .slide, .filming]

    var title: String {
        switch self {
        case .blank: return L("فارغة")
        case .ruled: return L("مسطرة")
        case .grid: return L("مربعات")
        case .dotted: return L("منقطة")
        case .isometric: return L("هندسية")
        case .graph: return L("ورق ميليمتري")
        case .cornell: return L("Cornell")
        case .math: return L("رياضيات (معلم)")
        case .arabic: return L("كتابة عربية")
        case .mindmap: return L("خريطة ذهنية")
        case .table: return L("جدول مقارنة")
        case .lecture: return L("محاضرة")
        case .slide: return L("عرض تعليمي")
        case .filming: return L("تصوير الدروس")
        case .pdf: return "PDF"
        case .image: return L("صورة")
        }
    }

    var usesSpacing: Bool {
        switch self {
        case .ruled, .grid, .dotted, .isometric, .graph, .math, .arabic, .lecture, .cornell: return true
        default: return false
        }
    }
}

struct PaperColor: Identifiable, Hashable {
    var id: String { hex }
    var hex: String
    var title: String

    static let all: [PaperColor] = [
        PaperColor(hex: "#FFFFFF", title: L("ورقة بيضاء")),
        PaperColor(hex: "#FBF5E6", title: L("ورقة عاجية")),
        PaperColor(hex: "#14161A", title: L("سبورة سوداء")),
        PaperColor(hex: "#1E4D3B", title: L("سبورة خضراء")),
        PaperColor(hex: "#0F2544", title: L("أزرق داكن"))
    ]
}

struct BackgroundSpec: Codable, Equatable, Hashable {
    var kind: PaperKind = .blank
    var paperHex: String = "#FFFFFF"
    /// 0…1 — how visible the guide lines are.
    var lineIntensity: Double = 0.5
    /// Distance between lines / dots, in page points.
    var spacing: Double = 54
    /// Right-to-left layouts (margin and cue column on the right).
    var rtl: Bool = true
    /// File name inside the notebook's assets folder (pdf / image kinds).
    var asset: String? = nil
    var pdfPage: Int = 0

    static let board = BackgroundSpec(kind: .blank, paperHex: "#14161A")
    static let paper = BackgroundSpec(kind: .blank, paperHex: "#FFFFFF")

    var isDark: Bool { kind != .pdf && UIColorLuminance.of(hex: paperHex) < 0.45 }
}

/// Small helper so Models.swift stays free of UIKit colour types.
enum UIColorLuminance {
    static func of(hex: String) -> Double {
        var s = hex
        if s.hasPrefix("#") { s.removeFirst() }
        var v: UInt64 = 0
        Scanner(string: s).scanHexInt64(&v)
        let r = Double((v >> 16) & 0xFF) / 255, g = Double((v >> 8) & 0xFF) / 255, b = Double(v & 0xFF) / 255
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
}

/// An image or a sticker placed on a page (under the ink, so the teacher can write over it).
struct BoardElement: Codable, Identifiable, Equatable {
    enum Kind: String, Codable { case image, sticker }

    var id: UUID = UUID()
    var kind: Kind
    /// Unrotated frame, in page coordinates.
    var x: Double
    var y: Double
    var width: Double
    var height: Double
    /// Radians, around the centre.
    var rotation: Double = 0
    /// Image file name inside the notebook's assets folder.
    var asset: String? = nil
    /// Sticker identifier (see StickerCatalog).
    var sticker: String? = nil
    var locked: Bool = false

    var frame: CGRect { CGRect(x: x, y: y, width: width, height: height) }
    var center: CGPoint { CGPoint(x: x + width / 2, y: y + height / 2) }
}

struct BoardPage: Codable, Identifiable, Equatable {
    var id: UUID = UUID()
    var width: Double
    var height: Double
    var background: BackgroundSpec
    /// Private teacher notes — never sent to the audience display.
    var notes: String = ""
    var isHidden: Bool = false
    var deletedAt: Date? = nil
    var elements: [BoardElement] = []

    var size: CGSize { CGSize(width: width, height: height) }

    enum CodingKeys: String, CodingKey { case id, width, height, background, notes, isHidden, deletedAt, elements }

    /// Tolerant decoding: notebooks saved by earlier builds have no `elements`.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(UUID.self, forKey: .id)
        width = try c.decode(Double.self, forKey: .width)
        height = try c.decode(Double.self, forKey: .height)
        background = try c.decode(BackgroundSpec.self, forKey: .background)
        notes = try c.decodeIfPresent(String.self, forKey: .notes) ?? ""
        isHidden = try c.decodeIfPresent(Bool.self, forKey: .isHidden) ?? false
        deletedAt = try c.decodeIfPresent(Date.self, forKey: .deletedAt)
        elements = try c.decodeIfPresent([BoardElement].self, forKey: .elements) ?? []
    }

    init(format: PageFormat, background: BackgroundSpec) {
        self.width = format.width
        self.height = format.height
        self.background = background
    }

    init(width: Double, height: Double, background: BackgroundSpec) {
        self.width = width
        self.height = height
        self.background = background
    }
}

/// On-disk manifest of one notebook (`notebook.json`). Ink lives in one file per page next to it.
struct NotebookDocument: Codable {
    var version: Int = 1
    var id: UUID
    var title: String
    var format: PageFormat
    var defaultBackground: BackgroundSpec
    var pages: [BoardPage]
    var deletedPages: [BoardPage] = []
}
