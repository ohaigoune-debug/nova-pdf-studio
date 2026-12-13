import SwiftUI
import UIKit

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255,
                  opacity: alpha)
    }

    static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(UIColor { trait in
            let hex = trait.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255,
                           green: CGFloat((hex >> 8) & 0xFF) / 255,
                           blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
}

/// هوية Nova Agent: كحلي ملكي، أزرق عميق، ذهبي، عاجي
enum Theme {
    static let navy = Color(hex: 0x0F2544)
    static let deepBlue = Color(hex: 0x1C3A63)
    static let gold = Color(hex: 0xC29B45)
    static let ivory = Color(hex: 0xF5EEDF)

    static let background = Color.dynamic(light: 0xF5EEDF, dark: 0x0B1C35)
    static let card = Color.dynamic(light: 0xFFFCF6, dark: 0x13294A)
    static let cardStroke = Color.dynamic(light: 0xE6D9BC, dark: 0x23436E)
    static let field = Color.dynamic(light: 0xFFFFFF, dark: 0x0F2544)
    static let text = Color.dynamic(light: 0x0F2544, dark: 0xF5EEDF)
    static let secondaryText = Color.dynamic(light: 0x5B6B82, dark: 0xA9B6C8)
    static let tint = Color.dynamic(light: 0xA9822F, dark: 0xD9B665)

    static let success = Color(hex: 0x16A34A)
    static let warning = Color(hex: 0xD97706)
    static let danger = Color(hex: 0xDC2626)
    static let facebook = Color(hex: 0x1877F2)
    static let instagram = Color(hex: 0xDD2A7B)

    static let goldGradient = LinearGradient(colors: [Color(hex: 0xE6CF95), gold], startPoint: .topLeading, endPoint: .bottomTrailing)
    static let navyGradient = LinearGradient(colors: [navy, Color(hex: 0x0B1C35)], startPoint: .top, endPoint: .bottom)

    static func font(_ size: CGFloat, _ weight: Font.Weight = .regular, relativeTo style: Font.TextStyle = .body) -> Font {
        let name: String
        switch weight {
        case .bold, .heavy, .black: name = "Cairo-Bold"
        case .semibold, .medium: name = "Cairo-SemiBold"
        default: name = "Cairo-Regular"
        }
        if UIFont(name: name, size: size) != nil {
            return .custom(name, size: size, relativeTo: style)
        }
        return .system(size: size, weight: weight)
    }

    static func channelColor(_ channel: String) -> Color {
        switch channel {
        case "facebook": return facebook
        case "instagram": return instagram
        default: return gold
        }
    }

    static func channelIcon(_ channel: String) -> String {
        switch channel {
        case "facebook": return "f.circle.fill"
        case "instagram": return "camera.circle.fill"
        default: return "graduationcap.circle.fill"
        }
    }

    static func channelName(_ channel: String) -> String {
        switch channel {
        case "facebook": return "فيسبوك"
        case "instagram": return "إنستغرام"
        default: return "المنصة"
        }
    }
}

enum Fmt {
    private static let isoFrac: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let isoPlain: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()
    private static let relative: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.locale = Locale(identifier: "ar_DZ")
        f.unitsStyle = .short
        return f
    }()
    private static let time: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ar_DZ")
        f.timeZone = TimeZone(identifier: "Africa/Algiers")
        f.dateFormat = "d MMM، HH:mm"
        return f
    }()

    static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        return isoFrac.date(from: s) ?? isoPlain.date(from: s)
    }

    static func ago(_ s: String?) -> String {
        guard let d = date(s) else { return "" }
        return relative.localizedString(for: d, relativeTo: Date())
    }

    static func stamp(_ s: String?) -> String {
        guard let d = date(s) else { return "" }
        return time.string(from: d)
    }

    static func usd(_ v: Double) -> String {
        String(format: "%.2f $", v)
    }
}
