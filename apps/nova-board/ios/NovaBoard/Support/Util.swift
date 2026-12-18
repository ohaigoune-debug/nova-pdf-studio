import SwiftUI
import UIKit

/// Localized string lookup. Keys are the Arabic source strings; `scripts/make_strings.py` generates en/fr.
func L(_ key: String) -> String { NSLocalizedString(key, comment: "") }

extension UIColor {
    convenience init(hex: String) {
        var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("#") { s.removeFirst() }
        var v: UInt64 = 0
        Scanner(string: s).scanHexInt64(&v)
        if s.count == 8 {
            self.init(red: CGFloat((v >> 24) & 0xFF) / 255, green: CGFloat((v >> 16) & 0xFF) / 255,
                      blue: CGFloat((v >> 8) & 0xFF) / 255, alpha: CGFloat(v & 0xFF) / 255)
        } else {
            self.init(red: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255,
                      blue: CGFloat(v & 0xFF) / 255, alpha: 1)
        }
    }

    var rgba: (r: CGFloat, g: CGFloat, b: CGFloat, a: CGFloat) {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        if !getRed(&r, green: &g, blue: &b, alpha: &a) {
            var w: CGFloat = 0
            getWhite(&w, alpha: &a)
            r = w; g = w; b = w
        }
        return (r, g, b, a)
    }

    var hexString: String {
        let c = rgba
        func byte(_ x: CGFloat) -> Int { Int((min(max(x, 0), 1) * 255).rounded()) }
        return String(format: "#%02X%02X%02X", byte(c.r), byte(c.g), byte(c.b))
    }

    var luminance: CGFloat {
        let c = rgba
        return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
    }

    func mixed(with other: UIColor, _ t: CGFloat) -> UIColor {
        let a = rgba, b = other.rgba
        return UIColor(red: a.r + (b.r - a.r) * t, green: a.g + (b.g - a.g) * t, blue: a.b + (b.b - a.b) * t, alpha: a.a + (b.a - a.a) * t)
    }
}

extension Color {
    init(hex: String) { self.init(UIColor(hex: hex)) }
}

enum Brand {
    static let blueHex = "#1C50F9"
    static let navyHex = "#0A152B"
    static let blue = Color(hex: blueHex)
    static let navy = Color(hex: navyHex)
    static let uiBlue = UIColor(hex: blueHex)

    /// Area around the page in the editor.
    static let workspace = UIColor { tc in
        tc.userInterfaceStyle == .dark ? UIColor(hex: "#070D1A") : UIColor(hex: "#E6ECF7")
    }
    /// Floating panels and bars.
    static let panel = UIColor { tc in
        tc.userInterfaceStyle == .dark ? UIColor(hex: "#101A30") : UIColor(hex: "#FFFFFF")
    }
}

extension CGPoint {
    func distance(to o: CGPoint) -> CGFloat { hypot(x - o.x, y - o.y) }
}

extension CGSize {
    func scaled(_ k: CGFloat) -> CGSize { CGSize(width: width * k, height: height * k) }
}

extension Comparable {
    func clamped(_ lo: Self, _ hi: Self) -> Self { min(max(self, lo), hi) }
}

/// Wraps UIActivityViewController (Share Sheet).
struct ActivityView: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }
    func updateUIViewController(_ vc: UIActivityViewController, context: Context) {}
}

struct SharedFile: Identifiable {
    let id = UUID()
    let url: URL
}
