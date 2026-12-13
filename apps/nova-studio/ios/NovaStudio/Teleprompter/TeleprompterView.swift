import SwiftUI

private struct ParagraphTopKey: PreferenceKey {
    static var defaultValue: [Int: CGFloat] = [:]
    static func reduce(value: inout [Int: CGFloat], nextValue: () -> [Int: CGFloat]) {
        value.merge(nextValue(), uniquingKeysWith: { $1 })
    }
}

private struct ContentHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// Scrolling Arabic text. It is a SwiftUI overlay above the camera preview, so it never ends up in the recorded file.
struct TeleprompterView: View {
    let paragraphs: [String]
    let settings: PrompterSettings
    @Bindable var engine: TeleprompterEngine
    /// Draw a translucent panel behind the text (video mode). Audio mode uses a black screen.
    var showsPanel = true

    private var textColor: Color { Color(hexString: settings.textColorHex) ?? Theme.text }
    private var highlightColor: Color { Color(hexString: settings.highlightColorHex) ?? Theme.highlight }
    private var alignment: TextAlignment { [.leading, .center, .trailing][min(2, max(0, settings.alignment))] }
    private var frameAlignment: Alignment { [.leading, .center, .trailing][min(2, max(0, settings.alignment))] }

    var body: some View {
        GeometryReader { geo in
            let readingY = geo.size.height * settings.readingLine
            let band = CGFloat(settings.fontSize) * 1.45 + CGFloat(settings.lineSpacing)
            let width = geo.size.width * settings.textWidth - (settings.safeMargin ? 24 : 0)

            ZStack(alignment: .top) {
                if showsPanel {
                    Color.black.opacity(settings.backgroundOpacity)
                }
                if settings.highlightCurrentLine {
                    RoundedRectangle(cornerRadius: 10)
                        .fill(Theme.purple.opacity(0.16))
                        .frame(height: band)
                        .offset(y: readingY - band / 2)
                        .padding(.horizontal, 8)
                }

                ZStack(alignment: .top) {
                    textColumn(color: textColor, width: width, measure: true)
                    if settings.highlightCurrentLine {
                        // Same text in the highlight colour, visible only inside the reading band.
                        textColumn(color: highlightColor, width: width, measure: false)
                            .mask(alignment: .top) {
                                Rectangle().frame(height: band).offset(y: readingY - band / 2 - (readingY - engine.offset - band * 0.32))
                            }
                    }
                }
                .offset(y: readingY - engine.offset - band * 0.32)
                .frame(width: geo.size.width, alignment: .top)

                // Reading-line markers on both edges.
                HStack {
                    Image(systemName: "arrowtriangle.left.fill")
                    Spacer()
                    Image(systemName: "arrowtriangle.right.fill")
                }
                .font(.system(size: 10))
                .foregroundStyle(Theme.purpleGlow.opacity(0.8))
                .padding(.horizontal, 2)
                .offset(y: readingY - 5)
            }
            .frame(width: geo.size.width, height: geo.size.height, alignment: .top)
            .clipped()
            .mask(fadeMask(height: geo.size.height))
            .scaleEffect(x: settings.mirrored ? -1 : 1, y: 1)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 4).onChanged { v in
                engine.drag(by: v.translation.height - lastDrag)
                lastDrag = v.translation.height
            }.onEnded { _ in lastDrag = 0 })
            .onPreferenceChange(ParagraphTopKey.self) { engine.paragraphTops = $0 }
            .onPreferenceChange(ContentHeightKey.self) { engine.contentHeight = $0 }
        }
        .environment(\.layoutDirection, .rightToLeft)
    }

    @State private var lastDrag: CGFloat = 0

    private func textColumn(color: Color, width: CGFloat, measure: Bool) -> some View {
        VStack(alignment: .leading, spacing: CGFloat(settings.fontSize) * 0.9) {
            ForEach(Array(paragraphs.enumerated()), id: \.offset) { i, p in
                Text(p)
                    .font(.custom("IBMPlexSansArabic-SmBld", size: settings.fontSize))
                    .lineSpacing(settings.lineSpacing)
                    .multilineTextAlignment(alignment)
                    .foregroundStyle(color)
                    .fixedSize(horizontal: false, vertical: true)   // wrap lines, never truncate
                    .frame(width: max(100, width), alignment: frameAlignment)
                    .background {
                        if measure {
                            GeometryReader { g in
                                Color.clear.preference(key: ParagraphTopKey.self, value: [i: g.frame(in: .named("prompter-content")).minY])
                            }
                        }
                    }
            }
            // Room after the last line so it can reach the reading line.
            Color.clear.frame(height: 1)
        }
        .fixedSize(horizontal: false, vertical: true)
        .coordinateSpace(name: "prompter-content")
        .background {
            if measure {
                GeometryReader { g in Color.clear.preference(key: ContentHeightKey.self, value: g.size.height) }
            }
        }
        .shadow(color: .black.opacity(showsPanel ? 0.6 : 0), radius: 3, y: 1)
    }

    private func fadeMask(height: CGFloat) -> some View {
        LinearGradient(stops: [
            .init(color: .black.opacity(0.25), location: 0),
            .init(color: .black, location: 0.08),
            .init(color: .black, location: 0.82),
            .init(color: .black.opacity(0.15), location: 1),
        ], startPoint: .top, endPoint: .bottom)
    }
}

/// Compact live controls shown while recording (speed, pause scroll, previous paragraph…).
struct TeleprompterLiveControls: View {
    @Bindable var engine: TeleprompterEngine
    var onSettings: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            iconButton("backward.end.fill", label: "الفقرة السابقة") { engine.previousParagraph() }
            iconButton("minus", label: "أبطأ") { engine.adjustSpeed(by: 0.9) }
            Button { engine.toggle() } label: {
                Image(systemName: engine.isScrolling ? "pause.fill" : "play.fill")
                    .font(.system(size: 16, weight: .bold))
                    .frame(width: 42, height: 42)
                    .background(Theme.purple, in: Circle())
                    .foregroundStyle(.white)
            }
            .accessibilityLabel(engine.isScrolling ? "إيقاف حركة النص" : "تشغيل حركة النص")
            iconButton("plus", label: "أسرع") { engine.adjustSpeed(by: 1.1) }
            iconButton("forward.end.fill", label: "الفقرة التالية") { engine.nextParagraph() }
            Text(String(format: "%.0f", engine.speed))
                .font(AppFont.medium(12))
                .foregroundStyle(Theme.textSecondary)
                .frame(minWidth: 28)
            iconButton("slider.horizontal.3", label: "إعدادات العرض", action: onSettings)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(.ultraThinMaterial.opacity(0.9), in: Capsule())
        .environment(\.colorScheme, .dark)
    }

    private func iconButton(_ name: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: name)
                .font(.system(size: 14, weight: .semibold))
                .frame(width: 34, height: 34)
                .foregroundStyle(Theme.text)
        }
        .accessibilityLabel(label)
    }
}
