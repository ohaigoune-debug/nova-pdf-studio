import SwiftUI

/// The floating tool palette, docked left, right or at the bottom. Drag its handle to move it.
struct PaletteDock: View {
    @ObservedObject var tools: ToolState
    @Environment(\.layoutDirection) private var layoutDirection
    @State private var drag: CGSize = .zero

    var body: some View {
        GeometryReader { geo in
            let vertical = tools.dock != .bottom
            let stackLayout = vertical ? AnyLayout(VStackLayout(spacing: 2)) : AnyLayout(HStackLayout(spacing: 2))
            stackLayout {
                handle(vertical: vertical, in: geo.size)
                ToolPalette(tools: tools, vertical: vertical)
            }
            .padding(5)
            .background(Color(Brand.panel), in: RoundedRectangle(cornerRadius: 18))
            .shadow(color: .black.opacity(0.18), radius: 8, y: 2)
            .offset(drag)
            .padding(10)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: alignment)
        }
        .coordinateSpace(name: "dock")
    }

    /// The dock is a physical side; SwiftUI alignments are leading/trailing.
    private var alignment: Alignment {
        let rtl = layoutDirection == .rightToLeft
        switch tools.dock {
        case .left: return rtl ? .trailing : .leading
        case .right: return rtl ? .leading : .trailing
        case .bottom: return .bottom
        }
    }

    private func handle(vertical: Bool, in size: CGSize) -> some View {
        Capsule()
            .fill(Color.secondary.opacity(0.45))
            .frame(width: vertical ? 26 : 5, height: vertical ? 5 : 26)
            .padding(8)
            .contentShape(Rectangle())
            .accessibilityLabel(L("اسحب لتحريك شريط الأدوات"))
            .gesture(
                DragGesture(minimumDistance: 4, coordinateSpace: .named("dock"))
                    .onChanged { drag = $0.translation }
                    .onEnded { value in
                        let p = value.location
                        // Gesture coordinates are physical: x grows to the right in every language.
                        let dock: ToolbarDock
                        if p.y > size.height * 0.8 {
                            dock = .bottom
                        } else {
                            dock = p.x < size.width / 2 ? .left : .right
                        }
                        withAnimation(.spring(duration: 0.3)) {
                            tools.dock = dock
                            drag = .zero
                        }
                    }
            )
    }
}

struct ToolPalette: View {
    @ObservedObject var tools: ToolState
    var vertical: Bool
    @State private var settingsKind: PenKind?
    @State private var showColors = false
    @State private var showEraser = false
    @State private var showAllPens = false

    var body: some View {
        let stackLayout = vertical ? AnyLayout(VStackLayout(spacing: 3)) : AnyLayout(HStackLayout(spacing: 3))
        let count = CGFloat(PenKind.allCases.count + tools.favorites.count)
        stackLayout {
            allPensButton
            ScrollView(vertical ? .vertical : .horizontal, showsIndicators: false) {
                stackLayout {
                    ForEach(tools.favorites) { fav in favoriteButton(fav) }
                    ForEach(PenKind.allCases) { kind in penButton(kind) }
                }
            }
            .frame(width: vertical ? 42 : nil, height: vertical ? nil : 42)
            .frame(maxWidth: vertical ? nil : count * 43, maxHeight: vertical ? count * 43 : nil)

            separator
            colorButton
            toolButton(.eraserPartial, "eraser", L("ممحاة جزئية"))
            toolButton(.eraserStroke, "eraser.line.dashed", L("ممحاة الخط الكامل"))
            toolButton(.lasso, "lasso", L("تحديد وتحريك"))
            toolButton(.select, "arrow.up.and.down.and.arrow.left.and.right", L("تحريك الصور والملصقات"))
        }
    }

    /// Every pen with its name — the palette itself only shows icons.
    private var allPensButton: some View {
        Button {
            showAllPens = true
        } label: {
            Image(systemName: "square.grid.2x2.fill")
                .font(.system(size: 16, weight: .semibold))
                .frame(width: 40, height: 34)
                .foregroundStyle(Brand.blue)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L("كل الأقلام"))
        .accessibilityIdentifier("all-pens")
        .popover(isPresented: $showAllPens) {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    Text(L("كل الأقلام")).font(.headline)
                    LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible())], spacing: 8) {
                        ForEach(PenKind.allCases) { kind in
                            let selected = tools.active == .pen && tools.pen.kind == kind
                            Button {
                                tools.select(kind)
                                showAllPens = false
                            } label: {
                                HStack(spacing: 8) {
                                    Image(systemName: kind.symbol).frame(width: 24)
                                    Text(kind.title).font(.subheadline).lineLimit(1).minimumScaleFactor(0.7)
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 10)
                                .frame(height: 42)
                                .foregroundStyle(selected ? Color.white : Color.primary)
                                .background(selected ? Brand.blue : Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("allpens-\(kind.rawValue)")
                        }
                    }
                }
                .padding(16)
            }
            .frame(width: 400, height: 470)
        }
    }

    private var separator: some View {
        Rectangle()
            .fill(Color.secondary.opacity(0.25))
            .frame(width: vertical ? 26 : 1, height: vertical ? 1 : 26)
            .padding(2)
    }

    private func penButton(_ kind: PenKind) -> some View {
        let selected = tools.active == .pen && tools.pen.kind == kind
        return Button {
            if selected { settingsKind = kind } else { tools.select(kind) }
        } label: {
            Image(systemName: kind.symbol)
                .font(.system(size: 17, weight: .semibold))
                .frame(width: 40, height: 40)
                .foregroundStyle(selected ? Color.white : Color.primary)
                .background(selected ? Brand.blue : Color.clear, in: RoundedRectangle(cornerRadius: 11))
                .overlay(alignment: .bottom) {
                    if selected {
                        Capsule().fill(Color(tools.pen.uiColor)).frame(width: 20, height: 4)
                            .overlay(Capsule().stroke(Color.white.opacity(0.8), lineWidth: 0.5))
                            .padding(.bottom, 3)
                    }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(kind.title)
        .accessibilityIdentifier("pen-\(kind.rawValue)")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .popover(isPresented: Binding(get: { settingsKind == kind }, set: { if !$0 { settingsKind = nil } })) {
            PenSettingsView(tools: tools)
        }
    }

    private func favoriteButton(_ fav: PenPreset) -> some View {
        Button {
            tools.useFavorite(fav)
        } label: {
            ZStack {
                Circle().fill(Color(fav.uiColor)).frame(width: 30, height: 30)
                    .overlay(Circle().stroke(Color.secondary.opacity(0.5), lineWidth: 1))
                Image(systemName: fav.kind.symbol)
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(fav.uiColor.luminance > 0.6 ? Color.black : Color.white)
            }
            .frame(width: 40, height: 40)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L("قلم مفضل") + " — " + fav.kind.title)
        .contextMenu {
            Button(role: .destructive) { tools.removeFavorite(fav.id) } label: { Label(L("إزالة من المفضلة"), systemImage: "star.slash") }
        }
    }

    private var colorButton: some View {
        Button {
            showColors = true
        } label: {
            Circle()
                .fill(Color(tools.pen.uiColor))
                .frame(width: 26, height: 26)
                .overlay(Circle().stroke(Color.secondary.opacity(0.6), lineWidth: 1.5))
                .frame(width: 40, height: 40)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L("اللون"))
        .accessibilityIdentifier("color-button")
        .popover(isPresented: $showColors) { ColorGrid(tools: tools) }
    }

    private func toolButton(_ tool: ActiveTool, _ symbol: String, _ title: String) -> some View {
        let selected = tools.active == tool
        return Button {
            if selected, tool == .eraserPartial { showEraser = true } else { tools.active = tool }
        } label: {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .semibold))
                .frame(width: 40, height: 40)
                .foregroundStyle(selected ? Color.white : Color.primary)
                .background(selected ? Brand.blue : Color.clear, in: RoundedRectangle(cornerRadius: 11))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityIdentifier("tool-\(tool.rawValue)")
        .popover(isPresented: tool == .eraserPartial ? $showEraser : .constant(false)) {
            VStack(alignment: .leading, spacing: 10) {
                Text(L("حجم الممحاة")).font(.headline)
                Slider(value: $tools.eraserWidth, in: 6...120)
            }
            .padding(18)
            .frame(width: 280)
        }
    }
}

/// Settings of the current pen. Only the controls that the pen really supports are shown.
struct PenSettingsView: View {
    @ObservedObject var tools: ToolState

    var body: some View {
        let kind = tools.pen.kind
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Image(systemName: kind.symbol)
                Text(kind.title).font(.headline)
                Spacer()
                Button {
                    tools.addFavorite()
                } label: {
                    Label(L("إلى المفضلة"), systemImage: "star")
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("pen-add-favorite")
            }

            StrokeSample(pen: tools.pen)
                .frame(height: 54)
                .background(tools.pen.uiColor.luminance > 0.6 ? Color(hex: "#14161A") : Color.white, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.secondary.opacity(0.3), lineWidth: 1))

            row(L("السماكة"), value: String(format: "%.0f", tools.pen.width)) {
                Slider(value: $tools.pen.width, in: kind.widthRange)
            }
            if kind.supportsOpacity {
                row(L("الشفافية"), value: String(format: "%.0f%%", tools.pen.opacity * 100)) {
                    Slider(value: $tools.pen.opacity, in: 0.1...1)
                }
            }
            if kind == .calligraphy {
                row(L("زاوية القَطّة"), value: String(format: "%.0f°", tools.pen.nibAngle)) {
                    Slider(value: $tools.pen.nibAngle, in: 0...90)
                }
            }
            if kind.supportsSmoothing {
                row(L("تنعيم الخط"), value: String(format: "%.0f%%", tools.pen.smoothing * 100)) {
                    Slider(value: $tools.pen.smoothing, in: 0...1)
                }
            }
            if kind == .fading {
                row(L("مدة البقاء"), value: String(format: "%.0f s", tools.pen.lifetime)) {
                    Slider(value: $tools.pen.lifetime, in: 1...15)
                }
            }
            if kind.supportsPressureToggle {
                Toggle(L("حساسية الضغط"), isOn: $tools.pen.pressure)
            }
            if kind.supportsTiltToggle {
                Toggle(L("حساسية ميل القلم"), isOn: $tools.pen.tilt)
            }
            if !kind.isCustom {
                Text(L("الضغط وميل القلم يعملان تلقائيًا مع Apple Pencil في هذا القلم."))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(18)
        .frame(width: 340)
    }

    private func row<C: View>(_ title: String, value: String, @ViewBuilder control: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(title).font(.subheadline)
                Spacer()
                Text(verbatim: value).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
            }
            control()
        }
    }
}

/// A sample stroke drawn with the pen's real width profile.
struct StrokeSample: View {
    var pen: PenPreset

    var body: some View {
        Canvas { ctx, size in
            var samples: [InkSample] = []
            let n = 60
            for i in 0...n {
                let t = CGFloat(i) / CGFloat(n)
                let x = 16 + t * (size.width - 32)
                let y = size.height / 2 + sin(t * .pi * 2) * size.height * 0.26
                samples.append(InkSample(p: CGPoint(x: x, y: y), force: 0.3 + 0.9 * sin(t * .pi), altitude: .pi / 2, time: Double(i) * 0.01))
            }
            let pts = samples.map(\.p)
            let k = min(1, (size.height * 0.5) / CGFloat(max(pen.width, 1)))
            var scaled = pen
            scaled.width = pen.width * Double(k)
            let color = Color(pen.uiColor)
            let w = CGFloat(scaled.width)
            switch pen.kind {
            case .calligraphy:
                ctx.fill(Path(StrokeGeometry.outline(pts, widths: StrokeGeometry.calligraphyWidths(samples, pen: scaled))), with: .color(color.opacity(pen.opacity)))
            case .brush:
                ctx.fill(Path(StrokeGeometry.outline(pts, widths: StrokeGeometry.brushWidths(samples, pen: scaled))), with: .color(color.opacity(pen.opacity)))
            case .neon:
                let line = Path(StrokeGeometry.centerLine(pts))
                ctx.stroke(line, with: .color(color.opacity(0.12)), style: StrokeStyle(lineWidth: w * 3.4, lineCap: .round))
                ctx.stroke(line, with: .color(color.opacity(0.25)), style: StrokeStyle(lineWidth: w * 2, lineCap: .round))
                ctx.stroke(line, with: .color(Color(pen.uiColor.mixed(with: .white, 0.7))), style: StrokeStyle(lineWidth: w * 0.8, lineCap: .round))
            case .highlighter:
                ctx.stroke(Path(StrokeGeometry.centerLine(pts)), with: .color(color.opacity(pen.opacity * 0.42)), style: StrokeStyle(lineWidth: w, lineCap: .round))
            case .wavy, .dashed, .dotted, .arrow:
                let flat = pts.map { CGPoint(x: $0.x, y: size.height / 2) }
                for line in StrokeFX.polylines(pen.kind, points: flat, width: w) where !line.isEmpty {
                    var path = Path()
                    path.addLines(line)
                    ctx.stroke(path, with: .color(color.opacity(pen.opacity)), style: StrokeStyle(lineWidth: w, lineCap: .round, lineJoin: .round))
                }
            default:
                ctx.stroke(Path(StrokeGeometry.centerLine(pts)), with: .color(color.opacity(pen.kind.supportsOpacity ? pen.opacity : 1)),
                           style: StrokeStyle(lineWidth: w, lineCap: .round, lineJoin: .round))
            }
        }
    }
}

struct ColorGrid: View {
    @ObservedObject var tools: ToolState
    @State private var custom = Color.blue

    private let columns = Array(repeating: GridItem(.fixed(40), spacing: 8), count: 5)

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(L("اللون")).font(.headline)
            LazyVGrid(columns: columns, spacing: 8) {
                ForEach(ToolState.palette + tools.customColors, id: \.self) { hex in
                    Button {
                        tools.setColor(hex)
                    } label: {
                        Circle()
                            .fill(Color(hex: hex))
                            .frame(width: 36, height: 36)
                            .overlay(Circle().stroke(Color.secondary.opacity(0.5), lineWidth: 1))
                            .overlay {
                                if tools.pen.colorHex.uppercased() == hex.uppercased() {
                                    Circle().stroke(Brand.blue, lineWidth: 3).frame(width: 44, height: 44)
                                }
                            }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(hex)
                    .accessibilityIdentifier("color-\(hex)")
                }
            }
            ColorPicker(L("لون مخصص"), selection: $custom, supportsOpacity: false)
                .onChange(of: custom) { _, new in
                    let hex = UIColor(new).hexString
                    tools.setColor(hex)
                    if !ToolState.palette.contains(hex), !tools.customColors.contains(hex) {
                        tools.customColors = Array(([hex] + tools.customColors).prefix(10))
                    }
                }
        }
        .padding(18)
        .frame(width: 280)
    }
}
