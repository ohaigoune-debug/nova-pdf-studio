import CoreGraphics
import Foundation

/// How the teacher's camera and the board share the 16:9 broadcast frame.
enum StudioLayout: String, CaseIterable, Identifiable, Codable {
    case cameraLeft, cameraRight, boardOnly, cameraCircle

    var id: String { rawValue }

    var title: String {
        switch self {
        case .cameraLeft: return L("أنا يسارًا + السبورة")
        case .cameraRight: return L("السبورة + أنا يمينًا")
        case .boardOnly: return L("السبورة كاملة")
        case .cameraCircle: return L("أنا في دائرة صغيرة")
        }
    }

    var symbol: String {
        switch self {
        case .cameraLeft: return "rectangle.lefthalf.filled"
        case .cameraRight: return "rectangle.righthalf.filled"
        case .boardOnly: return "rectangle.fill"
        case .cameraCircle: return "person.crop.circle.fill"
        }
    }

    var showsCamera: Bool { self != .boardOnly }
}

/// Where the board and the camera sit inside a broadcast frame. All rectangles are physical: x grows to the right.
struct StudioFrames: Equatable {
    var board: CGRect
    var camera: CGRect?
    /// The camera is a round picture over the board instead of a side pane.
    var circle = false
}

/// Pure geometry shared by the screen (what Zoom shares) and the recorder (what goes into the MP4).
enum StudioGeometry {
    // The frame is 16:9; the camera pane inside it has the shape of a reel (9:16).
    /// Size of a page that fills the board area beside the camera pane, with no bars.
    static let boardPageSize = CGSize(width: 1312, height: 1080)

    /// The largest 16:9 frame that fits `size`, pinned to the top and centred horizontally.
    static func frame(in size: CGSize) -> CGRect {
        guard size.width > 0, size.height > 0 else { return .zero }
        // Multiply before dividing: 450 × 16 ÷ 9 is exactly 800, while 450 × (16 ÷ 9) is not.
        var w = size.width
        var h = (w * 9 / 16).rounded(.down)
        if h > size.height {
            h = size.height
            w = (h * 16 / 9).rounded(.down)
        }
        return CGRect(x: ((size.width - w) / 2).rounded(.down), y: 0, width: w, height: h)
    }

    static func frames(_ layout: StudioLayout, in frame: CGRect) -> StudioFrames {
        let pane = min((frame.height * 9 / 16).rounded(), frame.width / 2)
        switch layout {
        case .cameraLeft:
            return StudioFrames(board: CGRect(x: frame.minX + pane, y: frame.minY, width: frame.width - pane, height: frame.height),
                                camera: CGRect(x: frame.minX, y: frame.minY, width: pane, height: frame.height))
        case .cameraRight:
            return StudioFrames(board: CGRect(x: frame.minX, y: frame.minY, width: frame.width - pane, height: frame.height),
                                camera: CGRect(x: frame.maxX - pane, y: frame.minY, width: pane, height: frame.height))
        case .boardOnly:
            return StudioFrames(board: frame, camera: nil)
        case .cameraCircle:
            let d = (frame.height * 0.27).rounded()
            let m = (frame.height * 0.035).rounded()
            return StudioFrames(board: frame, camera: CGRect(x: frame.minX + m, y: frame.maxY - m - d, width: d, height: d), circle: true)
        }
    }

    /// Scales and centres a picture of `source` size so that it covers `target` completely (centre crop).
    static func fill(_ source: CGSize, into target: CGRect) -> CGRect {
        guard source.width > 0, source.height > 0 else { return target }
        let k = max(target.width / source.width, target.height / source.height)
        let w = source.width * k, h = source.height * k
        return CGRect(x: target.midX - w / 2, y: target.midY - h / 2, width: w, height: h)
    }
}
