import SwiftUI

enum Theme {
    static let background = Color(hex: 0x0B0B14)
    static let card = Color(hex: 0x191827)
    static let cardRaised = Color(hex: 0x22203A)
    static let stroke = Color.white.opacity(0.08)
    static let purple = Color(hex: 0x8B5CF6)
    static let purpleGlow = Color(hex: 0xA78BFA)
    static let text = Color(hex: 0xF8FAFC)
    static let textSecondary = Color(hex: 0xA6A3BF)
    static let record = Color(hex: 0xFF3B30)
    static let success = Color(hex: 0x34D399)
    static let warning = Color(hex: 0xFBBF24)
    static let highlight = Color(hex: 0xFFD84D)
}

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255,
                  opacity: alpha)
    }

    /// "#RRGGBB" ↔ Color for persisted settings.
    init?(hexString: String) {
        var s = hexString.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
        self.init(hex: v)
    }

    var hexString: String {
        let ui = UIColor(self)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        ui.getRed(&r, green: &g, blue: &b, alpha: &a)
        return String(format: "#%02X%02X%02X", Int(round(r * 255)), Int(round(g * 255)), Int(round(b * 255)))
    }
}

enum AppFont {
    static func regular(_ size: CGFloat) -> Font { .custom("IBMPlexSansArabic", size: size) }
    static func medium(_ size: CGFloat) -> Font { .custom("IBMPlexSansArabic-Medm", size: size) }
    static func semibold(_ size: CGFloat) -> Font { .custom("IBMPlexSansArabic-SmBld", size: size) }
    static func bold(_ size: CGFloat) -> Font { .custom("IBMPlexSansArabic-Bold", size: size) }

    static func uiFont(_ size: CGFloat, weight: UIFont.Weight = .semibold) -> UIFont {
        let name: String
        switch weight {
        case .bold, .heavy, .black: name = "IBMPlexSansArabic-Bold"
        case .semibold: name = "IBMPlexSansArabic-SmBld"
        case .medium: name = "IBMPlexSansArabic-Medm"
        default: name = "IBMPlexSansArabic"
        }
        return UIFont(name: name, size: size) ?? .systemFont(ofSize: size, weight: weight)
    }
}

struct CardBackground: ViewModifier {
    var padding: CGFloat = 16
    func body(content: Content) -> some View {
        content
            .padding(padding)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(Theme.stroke, lineWidth: 1))
    }
}

extension View {
    func card(padding: CGFloat = 16) -> some View { modifier(CardBackground(padding: padding)) }

    func screenBackground() -> some View {
        background(
            ZStack {
                Theme.background
                RadialGradient(colors: [Theme.purple.opacity(0.22), .clear], center: .topTrailing, startRadius: 10, endRadius: 520)
            }
            .ignoresSafeArea()
        )
    }
}

struct PrimaryButtonStyle: ButtonStyle {
    var color: Color = Theme.purple
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(AppFont.semibold(16))
            .foregroundStyle(.white)
            .padding(.vertical, 14)
            .frame(maxWidth: .infinity)
            .background(color.opacity(configuration.isPressed ? 0.75 : 1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .shadow(color: color.opacity(0.35), radius: configuration.isPressed ? 4 : 12, y: 4)
    }
}

struct SecondaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(AppFont.medium(15))
            .foregroundStyle(Theme.text)
            .padding(.vertical, 12)
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity)
            .background(Theme.cardRaised.opacity(configuration.isPressed ? 0.7 : 1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.stroke))
    }
}

struct SectionHeader: View {
    let title: String
    var systemImage: String? = nil
    var body: some View {
        HStack(spacing: 8) {
            if let systemImage { Image(systemName: systemImage).foregroundStyle(Theme.purpleGlow) }
            Text(title).font(AppFont.bold(18)).foregroundStyle(Theme.text)
            Spacer()
        }
    }
}

struct Pill: View {
    let text: String
    var color: Color = Theme.purpleGlow
    var body: some View {
        Text(text)
            .font(AppFont.medium(12))
            .padding(.horizontal, 10).padding(.vertical, 4)
            .foregroundStyle(color)
            .background(color.opacity(0.15), in: Capsule())
    }
}

enum Format {
    static func duration(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds >= 0 else { return "0:00" }
        let s = Int(seconds.rounded())
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }

    static func timer(_ seconds: Double) -> String {
        let s = Int(max(0, seconds))
        return String(format: "%02d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60)
    }

    static func bytes(_ n: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: n, countStyle: .file)
    }

    static let relative: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.locale = Locale(identifier: "ar")
        f.unitsStyle = .short
        return f
    }()
}
