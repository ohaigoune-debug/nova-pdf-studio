import SwiftUI
import UniformTypeIdentifiers

/// Thumbnail of a page, loaded from its JPEG on disk. `version` changes when the file is rewritten.
struct PageThumb: View {
    let url: URL
    let version: Int
    let aspect: CGFloat
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Color.secondary.opacity(0.12)
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
            }
        }
        .aspectRatio(aspect, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .task(id: "\(url.path)#\(version)") { image = UIImage(contentsOfFile: url.path) }
    }
}

/// Page list: select, reorder by dragging, duplicate, hide, delete and restore.
struct PagesPanel: View {
    @ObservedObject var model: EditorModel

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(L("الصفحات")).font(.headline)
                Text(verbatim: "\(model.pages.count)").font(.subheadline).foregroundStyle(.secondary)
                Spacer()
                Button { model.addPage() } label: { Image(systemName: "plus.circle.fill").font(.title3) }
                    .accessibilityLabel(L("إضافة صفحة"))
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)

            List {
                ForEach(Array(model.pages.enumerated()), id: \.element.id) { index, page in
                    row(index, page)
                        .listRowInsets(EdgeInsets(top: 5, leading: 10, bottom: 5, trailing: 10))
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                }
                .onMove { model.movePages(from: $0, to: $1) }

                if !model.doc.deletedPages.isEmpty {
                    Section(L("محذوفة مؤخرًا")) {
                        ForEach(model.doc.deletedPages) { page in
                            HStack(spacing: 8) {
                                PageThumb(url: model.thumbURL(page), version: 0, aspect: page.size.width / page.size.height)
                                    .frame(width: 64)
                                    .opacity(0.6)
                                Spacer()
                                Button { model.restorePage(page.id) } label: { Image(systemName: "arrow.uturn.backward.circle") }
                                    .accessibilityLabel(L("استعادة الصفحة"))
                                Button(role: .destructive) { model.purgeDeletedPage(page.id) } label: { Image(systemName: "trash") }
                                    .accessibilityLabel(L("حذف نهائي"))
                            }
                            .buttonStyle(.borderless)
                            .listRowBackground(Color.clear)
                        }
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
        }
        .background(Color(Brand.panel))
    }

    private func row(_ index: Int, _ page: BoardPage) -> some View {
        let current = index == model.pageIndex
        return VStack(spacing: 3) {
            PageThumb(url: model.thumbURL(page), version: model.thumbVersion[page.id, default: 0], aspect: page.size.width / page.size.height)
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(current ? Brand.blue : Color.secondary.opacity(0.3), lineWidth: current ? 3 : 1))
                .opacity(page.isHidden ? 0.4 : 1)
                .overlay(alignment: .topTrailing) {
                    if page.isHidden {
                        Image(systemName: "eye.slash.fill").font(.caption).padding(4)
                            .background(.thinMaterial, in: Circle()).padding(4)
                    }
                }
            HStack(spacing: 4) {
                Text(verbatim: "\(index + 1)").font(.caption.monospacedDigit().weight(current ? .bold : .regular))
                if !page.notes.isEmpty { Image(systemName: "note.text").font(.caption2).foregroundStyle(.secondary) }
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { model.go(to: index) }
        .onAppear { model.ensureThumb(page) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("صفحة") + " \(index + 1)")
        .accessibilityIdentifier("page-row-\(index)")
        .accessibilityAddTraits(.isButton)
        .contextMenu {
            Button { model.duplicatePage(page.id) } label: { Label(L("تكرار"), systemImage: "plus.square.on.square") }
            Button { model.toggleHidden(page.id) } label: {
                Label(page.isHidden ? L("إظهار في العرض") : L("إخفاء من العرض"), systemImage: page.isHidden ? "eye" : "eye.slash")
            }
            if model.pages.count > 1 {
                Button(role: .destructive) { model.deletePage(page.id) } label: { Label(L("حذف"), systemImage: "trash") }
            }
        }
    }
}

/// The teacher's presentation controls. Everything here stays on the iPad; the audience only sees the page.
struct PresenterPanel: View {
    @ObservedObject var model: EditorModel
    @ObservedObject var timer: LessonTimer
    @ObservedObject private var hub = PresentationHub.shared
    @Environment(\.openWindow) private var openWindow
    @State private var notes = ""
    @State private var notesPage: UUID?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                status
                preview
                modes
                toggles
                if hub.spotlightOn { spotlightSize }
                if hub.mode == .presenter { regionControls }
                nextPage
                timerRow
                notesEditor
            }
            .padding(14)
        }
        .background(Color(Brand.panel))
        .onAppear { loadNotes() }
        .onChange(of: model.page.id) { _, _ in loadNotes() }
    }

    private func loadNotes() {
        notes = model.page.notes
        notesPage = model.page.id
    }

    private var status: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Circle().fill(hub.outputs > 0 ? Color.green : Color.secondary.opacity(0.5)).frame(width: 10, height: 10)
                if let screen = hub.externalScreen {
                    Text(L("شاشة خارجية متصلة") + " · " + screen).font(.subheadline.weight(.semibold))
                } else if hub.outputs > 0 {
                    Text(L("نافذة الجمهور مفتوحة")).font(.subheadline.weight(.semibold))
                } else {
                    Text(L("لا توجد شاشة خارجية")).font(.subheadline.weight(.semibold))
                }
                Spacer()
            }
            .accessibilityIdentifier("external-status")
            if hub.externalScreen == nil {
                Text(L("صِل الآيباد بالشاشة عبر USB-C أو HDMI أو AirPlay. إن ظهر التطبيق كاملًا على الشاشة بدل العرض المستقل، افتح نافذة الجمهور واسحبها إلى الشاشة الخارجية."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if UIApplication.shared.supportsMultipleScenes {
                    Button {
                        openWindow(id: "audience")
                    } label: {
                        Label(L("افتح نافذة الجمهور"), systemImage: "macwindow.badge.plus")
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("open-audience-window")
                }
            }
        }
    }

    private var preview: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(L("ما يراه الجمهور الآن")).font(.caption).foregroundStyle(.secondary)
            // Same shape as the connected screen, so the preview shows what the audience really gets.
            AudienceRepresentable(isPreview: true)
                .aspectRatio(hub.audienceScreen.width / hub.audienceScreen.height, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.secondary.opacity(0.35), lineWidth: 1))
        }
    }

    private var modes: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("وضع العرض")).font(.subheadline.weight(.semibold))
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible())], spacing: 8) {
                ForEach(PresentationMode.allCases) { mode in
                    let selected = hub.mode == mode
                    Button {
                        if mode == .whiteboard, hub.mode != .whiteboard { model.addBoardPage(fitting: hub.externalSize) }
                        hub.mode = mode
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: mode.symbol)
                            Text(mode.title).font(.subheadline.weight(.medium)).lineLimit(1).minimumScaleFactor(0.7)
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 10)
                        .frame(height: 40)
                        .foregroundStyle(selected ? Color.white : Color.primary)
                        .background(selected ? Brand.blue : Color.secondary.opacity(0.14), in: RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("mode-\(mode.rawValue)")
                }
            }
            Text(hub.mode.detail).font(.caption).foregroundStyle(.secondary)
        }
    }

    private var toggles: some View {
        HStack(spacing: 8) {
            pill(L("إظلام"), "eye.slash", hub.blackout, id: "toggle-blackout") { hub.blackout.toggle() }
                .keyboardShortcut("k", modifiers: .command)
            pill(L("تجميد"), "snowflake", hub.frozen, id: "toggle-freeze") { hub.frozen.toggle() }
                .keyboardShortcut("f", modifiers: [.command, .shift])
            pill(L("تسليط"), "flashlight.on.fill", hub.spotlightOn, id: "toggle-spotlight") { hub.spotlightOn.toggle() }
        }
    }

    private func pill(_ title: String, _ symbol: String, _ on: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 3) {
                Image(systemName: symbol).font(.system(size: 17, weight: .semibold))
                Text(title).font(.caption.weight(.medium)).lineLimit(1).minimumScaleFactor(0.7)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 54)
            .foregroundStyle(on ? Color.white : Color.primary)
            .background(on ? Color.orange : Color.secondary.opacity(0.14), in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityIdentifier(id)
    }

    private var spotlightSize: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(L("حجم دائرة التسليط — اسحب على الصفحة لتحريكها")).font(.caption).foregroundStyle(.secondary)
            Slider(value: $hub.spotlightRadius, in: 80...700)
        }
    }

    private var regionControls: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(L("كادر الجمهور")).font(.subheadline.weight(.semibold))
            HStack {
                Button {
                    hub.customRegion = model.canvas.stack.visiblePageRect
                } label: {
                    Label(L("ثبّت ما أراه الآن"), systemImage: "viewfinder")
                }
                .accessibilityIdentifier("region-lock")
                Button {
                    hub.customRegion = nil
                } label: {
                    Label(L("الصفحة كاملة"), systemImage: "rectangle.expand.vertical")
                }
                .disabled(hub.customRegion == nil)
            }
            .buttonStyle(.bordered)
            .font(.caption)
            Text(L("بعد التثبيت يمكنك التكبير والتحريك على الآيباد للكتابة الدقيقة دون أن يتغير ما يراه الجمهور."))
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var nextPage: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(L("الصفحة التالية")).font(.subheadline.weight(.semibold))
            HStack(alignment: .center, spacing: 10) {
                if let next = model.nextVisiblePage {
                    PageThumb(url: model.thumbURL(next), version: model.thumbVersion[next.id, default: 0], aspect: next.size.width / next.size.height)
                        .frame(width: 150)
                        .onAppear { model.ensureThumb(next) }
                } else {
                    Text(L("هذه آخر صفحة")).font(.caption).foregroundStyle(.secondary).frame(width: 150, height: 60)
                }
                VStack(spacing: 8) {
                    Button { model.step(1) } label: { Label(L("التالي"), systemImage: "chevron.down").frame(maxWidth: .infinity) }
                        .accessibilityIdentifier("presenter-next")
                    Button { model.step(-1) } label: { Label(L("السابق"), systemImage: "chevron.up").frame(maxWidth: .infinity) }
                }
                .buttonStyle(.bordered)
                .font(.caption)
            }
        }
    }

    private var timerRow: some View {
        HStack(spacing: 10) {
            Image(systemName: "timer")
            Text(verbatim: timer.text).font(.title2.monospacedDigit().weight(.semibold)).accessibilityIdentifier("lesson-timer")
            Spacer()
            Button { timer.toggle() } label: { Image(systemName: timer.running ? "pause.fill" : "play.fill").frame(width: 30, height: 26) }
                .accessibilityLabel(timer.running ? L("إيقاف المؤقت") : L("تشغيل المؤقت"))
                .accessibilityIdentifier("timer-toggle")
            Button { timer.reset() } label: { Image(systemName: "arrow.counterclockwise").frame(width: 30, height: 26) }
                .accessibilityLabel(L("تصفير المؤقت"))
        }
        .buttonStyle(.bordered)
        .padding(10)
        .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
    }

    private var notesEditor: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(L("ملاحظاتي لهذه الصفحة")).font(.subheadline.weight(.semibold))
                Spacer()
                Image(systemName: "lock.fill").font(.caption).foregroundStyle(.secondary)
                Text(L("لا تظهر للجمهور")).font(.caption).foregroundStyle(.secondary)
            }
            TextEditor(text: $notes)
                .frame(minHeight: 130)
                .scrollContentBackground(.hidden)
                .padding(6)
                .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
                .accessibilityIdentifier("notes-editor")
                .onChange(of: notes) { _, new in
                    if notesPage == model.page.id { model.setNotes(new) }
                }
        }
    }
}

/// Custom backgrounds the user saved for reuse in any notebook.
enum SavedBackgrounds {
    private static let key = "novaboard.backgrounds.v1"

    static func load() -> [BackgroundSpec] {
        guard let data = UserDefaults.standard.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([BackgroundSpec].self, from: data)) ?? []
    }

    static func save(_ list: [BackgroundSpec]) {
        if let data = try? JSONEncoder().encode(list) { UserDefaults.standard.set(data, forKey: key) }
    }
}

/// Small rendering of a background spec on a 16:9 page.
struct SpecThumb: View {
    let spec: BackgroundSpec
    var size = CGSize(width: 1920, height: 1080)
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Color(hex: spec.paperHex)
            if let image { Image(uiImage: image).resizable().scaledToFill() }
        }
        .aspectRatio(size.width / size.height, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .task(id: spec) {
            let page = BoardPage(width: size.width, height: size.height, background: spec)
            image = PageRenderer.image(page: page, drawing: nil, assets: nil, maxDimension: 420)
        }
    }
}

/// Paper colour, template, line density and spacing for the current page or the whole notebook.
struct BackgroundPicker: View {
    @ObservedObject var model: EditorModel
    @Environment(\.dismiss) private var dismiss
    @State private var spec = BackgroundSpec()
    @State private var saved: [BackgroundSpec] = SavedBackgrounds.load()
    @State private var importing = false
    @State private var customPaper = Color.white
    @State private var loaded = false

    private let columns = [GridItem(.adaptive(minimum: 150), spacing: 12)]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    paperColors
                    templates
                    sliders
                    custom
                    Button {
                        importing = true
                    } label: {
                        Label(L("استعمال صورة أو PDF خلفيةً ثابتة لهذه الصفحة"), systemImage: "photo.on.rectangle")
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("background-import")
                }
                .padding(20)
            }
            .navigationTitle(L("الخلفية والقوالب"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("إلغاء")) { dismiss() } }
                ToolbarItemGroup(placement: .confirmationAction) {
                    Button(L("كل الصفحات")) {
                        model.setBackground(spec, allPages: true)
                        dismiss()
                    }
                    .accessibilityIdentifier("background-apply-all")
                    Button(L("هذه الصفحة")) {
                        model.setBackground(spec, allPages: false)
                        dismiss()
                    }
                    .fontWeight(.semibold)
                    .accessibilityIdentifier("background-apply")
                }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.image, .pdf]) { result in
                if case .success(let url) = result {
                    model.importBackground(from: url)
                    dismiss()
                }
            }
        }
        .onAppear {
            guard !loaded else { return }
            loaded = true
            var s = model.page.background
            if s.kind == .pdf || s.kind == .image { s = model.doc.defaultBackground }
            spec = s
            customPaper = Color(hex: s.paperHex)
        }
    }

    private var paperColors: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("لون الورقة أو السبورة")).font(.headline)
            HStack(spacing: 12) {
                ForEach(PaperColor.all) { color in
                    Button {
                        spec.paperHex = color.hex
                    } label: {
                        VStack(spacing: 4) {
                            RoundedRectangle(cornerRadius: 10)
                                .fill(Color(hex: color.hex))
                                .frame(width: 84, height: 52)
                                .overlay(RoundedRectangle(cornerRadius: 10).stroke(spec.paperHex == color.hex ? Brand.blue : Color.secondary.opacity(0.4), lineWidth: spec.paperHex == color.hex ? 3 : 1))
                            Text(color.title).font(.caption).lineLimit(1)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("paper-\(color.hex)")
                }
                ColorPicker(L("لون آخر"), selection: $customPaper, supportsOpacity: false)
                    .labelsHidden()
                    .onChange(of: customPaper) { _, new in spec.paperHex = UIColor(new).hexString }
            }
        }
    }

    private var templates: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("القالب")).font(.headline)
            LazyVGrid(columns: columns, spacing: 12) {
                ForEach(PaperKind.library) { kind in
                    Button {
                        spec.kind = kind
                    } label: {
                        VStack(spacing: 4) {
                            SpecThumb(spec: variant(kind))
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(spec.kind == kind ? Brand.blue : Color.secondary.opacity(0.35), lineWidth: spec.kind == kind ? 3 : 1))
                            Text(kind.title).font(.caption).lineLimit(1)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("template-\(kind.rawValue)")
                }
            }
        }
    }

    private func variant(_ kind: PaperKind) -> BackgroundSpec {
        var s = spec
        s.kind = kind
        s.asset = nil
        return s
    }

    private var sliders: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(L("وضوح الخطوط")).font(.subheadline)
                Slider(value: $spec.lineIntensity, in: 0...1)
            }
            if spec.kind.usesSpacing {
                HStack {
                    Text(L("المسافة بين الخطوط")).font(.subheadline)
                    Slider(value: $spec.spacing, in: 24...140)
                }
            }
            Toggle(L("اتجاه من اليمين إلى اليسار (الهامش يمينًا)"), isOn: $spec.rtl)
        }
    }

    private var custom: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(L("خلفياتي المحفوظة")).font(.headline)
                Spacer()
                Button {
                    var s = spec
                    s.asset = nil
                    if !saved.contains(s) {
                        saved.insert(s, at: 0)
                        SavedBackgrounds.save(saved)
                    }
                } label: {
                    Label(L("حفظ الإعداد الحالي"), systemImage: "square.and.arrow.down")
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("background-save-custom")
            }
            if saved.isEmpty {
                Text(L("احفظ خلفية بألوانك ومسافاتك لتعيد استعمالها في أي دفتر.")).font(.caption).foregroundStyle(.secondary)
            } else {
                LazyVGrid(columns: columns, spacing: 12) {
                    ForEach(saved, id: \.self) { item in
                        Button {
                            spec = item
                        } label: {
                            SpecThumb(spec: item)
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.secondary.opacity(0.35), lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .contextMenu {
                            Button(role: .destructive) {
                                saved.removeAll { $0 == item }
                                SavedBackgrounds.save(saved)
                            } label: {
                                Label(L("حذف"), systemImage: "trash")
                            }
                        }
                    }
                }
            }
        }
    }
}
