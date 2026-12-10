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

    /// لون يتبدّل تلقائيًا بين الوضع الفاتح والليلي
    static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(UIColor { trait in
            let hex = trait.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255,
                           green: CGFloat((hex >> 8) & 0xFF) / 255,
                           blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
}

/// الهوية البصرية لـ Nova Social: كحلي، أبيض، بنفسجي
enum Theme {
    static let navy = Color(hex: 0x0F2544)
    static let purple = Color(hex: 0x7C3AED)
    static let lilac = Color(hex: 0xA855F7)
    static let mist = Color(hex: 0xF1F5F9)

    static let background = Color.dynamic(light: 0xF1F5F9, dark: 0x0A1428)
    static let card = Color.dynamic(light: 0xFFFFFF, dark: 0x13213F)
    static let cardStroke = Color.dynamic(light: 0xE2E8F0, dark: 0x1F3158)
    static let field = Color.dynamic(light: 0xF6F7FB, dark: 0x0F1B35)
    static let text = Color.dynamic(light: 0x0F2544, dark: 0xF8FAFC)
    static let secondaryText = Color.dynamic(light: 0x64748B, dark: 0x94A3B8)
    static let tint = Color.dynamic(light: 0x7C3AED, dark: 0xA78BFA)

    static let success = Color(hex: 0x16A34A)
    static let warning = Color(hex: 0xF59E0B)
    static let danger = Color(hex: 0xDC2626)
    static let scheduled = Color(hex: 0x6366F1)

    static let facebook = Color(hex: 0x1877F2)
    static let instagram = LinearGradient(colors: [Color(hex: 0xF58529), Color(hex: 0xDD2A7B), Color(hex: 0x8134AF)],
                                          startPoint: .bottomLeading, endPoint: .topTrailing)

    static let brandGradient = LinearGradient(colors: [purple, lilac], startPoint: .leading, endPoint: .trailing)

    static func color(for status: PostStatus) -> Color {
        switch status {
        case .scheduled: return scheduled
        case .publishing: return warning
        case .published: return success
        case .partial: return warning
        case .failed: return danger
        }
    }

    /// خط Cairo المدمج مع تكبير ديناميكي، والرجوع لخط النظام إن لم يتوفر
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
}

enum Formatters {
    static let locale = Locale(identifier: "ar_DZ")

    static let day: DateFormatter = {
        let f = DateFormatter()
        f.locale = locale
        f.setLocalizedDateFormatFromTemplate("d MMMM yyyy")
        return f
    }()
    static let weekdayDay: DateFormatter = {
        let f = DateFormatter()
        f.locale = locale
        f.setLocalizedDateFormatFromTemplate("EEEE d MMMM")
        return f
    }()
    static let time: DateFormatter = {
        let f = DateFormatter()
        f.locale = locale
        f.dateFormat = "HH:mm"
        return f
    }()
    static let month: DateFormatter = {
        let f = DateFormatter()
        f.locale = locale
        f.setLocalizedDateFormatFromTemplate("MMMM yyyy")
        return f
    }()
    static let relative: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.locale = locale
        f.unitsStyle = .full
        return f
    }()
}
