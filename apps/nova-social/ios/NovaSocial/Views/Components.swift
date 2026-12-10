import SwiftUI

/// شارة المنصة (لون المنصة + رمز)
struct PlatformBadge: View {
    let platform: Platform
    var size: CGFloat = 22

    var body: some View {
        ZStack {
            if platform == .facebook {
                RoundedRectangle(cornerRadius: size * 0.28).fill(Theme.facebook)
                Image(systemName: "hand.thumbsup.fill").font(.system(size: size * 0.5, weight: .semibold)).foregroundStyle(.white)
            } else {
                RoundedRectangle(cornerRadius: size * 0.28).fill(Theme.instagram)
                Image(systemName: "camera.fill").font(.system(size: size * 0.5, weight: .semibold)).foregroundStyle(.white)
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel(platform.title)
    }
}

struct StatusPill: View {
    let status: PostStatus
    var body: some View {
        Text(status.title)
            .font(Theme.font(12, .bold, relativeTo: .caption))
            .foregroundStyle(.white)
            .padding(.horizontal, 10).padding(.vertical, 3)
            .background(Capsule().fill(Theme.color(for: status)))
    }
}

/// صورة مصغّرة من الخادم مع رمز تشغيل للفيديو
struct MediaThumb: View {
    let media: MediaItem?
    var cornerRadius: CGFloat = 14

    var body: some View {
        ZStack {
            Theme.field
            if let s = media?.thumbnailUrl ?? media?.url, let url = URL(string: s) {
                AsyncImage(url: url, transaction: Transaction(animation: .easeIn)) { phase in
                    switch phase {
                    case .success(let img): img.resizable().scaledToFill()
                    case .failure: Image(systemName: "photo").foregroundStyle(Theme.secondaryText)
                    default: ProgressView()
                    }
                }
            } else {
                Image(systemName: "photo").foregroundStyle(Theme.secondaryText)
            }
            if media?.isVideo == true {
                Image(systemName: "play.circle.fill")
                    .font(.system(size: 26))
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(.white, .black.opacity(0.4))
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    }
}

struct CardBackground: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Theme.card))
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(Theme.cardStroke, lineWidth: 0.6))
            .shadow(color: .black.opacity(0.05), radius: 10, y: 4)
    }
}

extension View {
    func card() -> some View { modifier(CardBackground()) }
}

struct PrimaryButtonStyle: ButtonStyle {
    var enabled = true
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.font(17, .bold))
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 54)
            .background(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(enabled ? AnyShapeStyle(Theme.brandGradient) : AnyShapeStyle(Color.gray.opacity(0.4)))
            )
            .shadow(color: Theme.purple.opacity(enabled ? 0.35 : 0), radius: 12, y: 6)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.snappy, value: configuration.isPressed)
    }
}

struct SectionTitle: View {
    let text: String
    var body: some View {
        Text(text)
            .font(Theme.font(16, .bold, relativeTo: .headline))
            .foregroundStyle(Theme.text)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct EmptyStateView: View {
    let icon: String
    let title: String
    let message: String
    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 42, weight: .light))
                .foregroundStyle(Theme.brandGradient)
            Text(title).font(Theme.font(18, .bold)).foregroundStyle(Theme.text)
            Text(message).font(Theme.font(14)).foregroundStyle(Theme.secondaryText).multilineTextAlignment(.center)
        }
        .padding(32)
        .frame(maxWidth: .infinity)
    }
}

struct AvatarView: View {
    let url: String?
    var size: CGFloat = 40
    var body: some View {
        AsyncImage(url: url.flatMap(URL.init(string:))) { img in
            img.resizable().scaledToFill()
        } placeholder: {
            Circle().fill(Theme.field).overlay(Image(systemName: "person.fill").foregroundStyle(Theme.secondaryText))
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
    }
}
