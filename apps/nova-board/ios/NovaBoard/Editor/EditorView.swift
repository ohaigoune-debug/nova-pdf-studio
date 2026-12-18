import SwiftData
import SwiftUI
import UniformTypeIdentifiers

struct CanvasHost: UIViewControllerRepresentable {
    let controller: PageCanvasViewController
    func makeUIViewController(context: Context) -> PageCanvasViewController { controller }
    func updateUIViewController(_ vc: PageCanvasViewController, context: Context) {}
}

/// Opens a notebook from the library and owns its EditorModel for as long as the editor is on screen.
struct EditorScreen: View {
    let record: NotebookRecord
    @Environment(\.modelContext) private var ctx
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var tools: ToolState
    @State private var model: EditorModel?
    @State private var failed = false

    var body: some View {
        Group {
            if let model {
                EditorView(model: model, tools: tools) {
                    model.close()
                    dismiss()
                }
            } else if failed {
                VStack(spacing: 16) {
                    Image(systemName: "exclamationmark.triangle").font(.largeTitle)
                    Text(L("تعذّر فتح هذا الدفتر."))
                    Button(L("إغلاق")) { dismiss() }.buttonStyle(.borderedProminent)
                }
            } else {
                ProgressView()
            }
        }
        .onAppear {
            guard model == nil, !failed else { return }
            model = EditorModel(record: record, context: ctx, tools: tools)
            failed = model == nil
        }
    }
}

struct EditorView: View {
    @ObservedObject var model: EditorModel
    @ObservedObject var tools: ToolState
    @ObservedObject private var hub = PresentationHub.shared
    var onClose: () -> Void

    @State private var showPages = false
    @State private var showPresenter = false
    @State private var showBackgrounds = false
    @State private var showRename = false
    @State private var renameText = ""
    @State private var shared: SharedFile?
    @State private var exporting = false
    @State private var importingPDF = false

    var body: some View {
        VStack(spacing: 0) {
            topBar
            Divider()
            HStack(spacing: 0) {
                if showPages {
                    PagesPanel(model: model)
                        .frame(width: 216)
                    Divider()
                }
                ZStack {
                    CanvasHost(controller: model.canvas)
                    PaletteDock(tools: tools)
                    zoomControls
                }
                if showPresenter {
                    Divider()
                    PresenterPanel(model: model, timer: model.timer)
                        .frame(width: 336)
                }
            }
        }
        .background(Color(Brand.panel).ignoresSafeArea())
        .ignoresSafeArea(.keyboard)
        .sheet(isPresented: $showBackgrounds) { BackgroundPicker(model: model) }
        .sheet(item: $shared) { file in ActivityView(items: [file.url]) }
        .fileImporter(isPresented: $importingPDF, allowedContentTypes: [.pdf]) { result in
            if case .success(let url) = result { model.importPDFPages(from: url) }
        }
        .alert(L("اسم الدفتر"), isPresented: $showRename) {
            TextField(L("اسم الدفتر"), text: $renameText)
            Button(L("حفظ")) { model.rename(renameText) }
            Button(L("إلغاء"), role: .cancel) {}
        }
        .alert(L("تنبيه"), isPresented: Binding(get: { model.lastError != nil }, set: { if !$0 { model.lastError = nil } })) {
            Button(L("حسنًا"), role: .cancel) {}
        } message: {
            Text(model.lastError ?? "")
        }
        .overlay {
            if exporting {
                ProgressView(L("جارٍ التصدير…"))
                    .padding(24)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
            }
        }
    }

    // MARK: Top bar

    private var topBar: some View {
        HStack(spacing: 6) {
            barButton("chevron.backward", L("المكتبة"), id: "editor-close", action: onClose)
            Button {
                renameText = model.title
                showRename = true
            } label: {
                Text(model.title).font(.headline).lineLimit(1).frame(maxWidth: 220, alignment: .leading)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("editor-title")

            Spacer(minLength: 4)

            barButton("arrow.uturn.backward", L("تراجع"), id: "undo") { model.canvas.undo() }
                .keyboardShortcut("z", modifiers: .command)
            barButton("arrow.uturn.forward", L("إعادة"), id: "redo") { model.canvas.redo() }
                .keyboardShortcut("z", modifiers: [.command, .shift])

            Divider().frame(height: 22)

            barButton("chevron.up", L("الصفحة السابقة"), id: "page-prev") { model.step(-1) }
                .keyboardShortcut(.upArrow, modifiers: .command)
            Text(verbatim: "\(model.pageIndex + 1) / \(model.pages.count)")
                .font(.subheadline.monospacedDigit())
                .frame(minWidth: 56)
                .accessibilityIdentifier("page-counter")
            barButton("chevron.down", L("الصفحة التالية"), id: "page-next") { model.step(1) }
                .keyboardShortcut(.downArrow, modifiers: .command)

            Menu {
                Button { model.addPage() } label: { Label(L("صفحة جديدة بالخلفية نفسها"), systemImage: "plus.rectangle") }
                Button { model.addBoardPage() } label: { Label(L("سبورة جديدة"), systemImage: "rectangle.fill") }
                Button { importingPDF = true } label: { Label(L("إدراج صفحات من PDF"), systemImage: "doc.richtext") }
            } label: {
                barIcon("plus", L("إضافة صفحة"))
            } primaryAction: {
                model.addPage()
            }
            .accessibilityIdentifier("page-add")

            barButton("rectangle.fill.badge.plus", L("سبورة جديدة"), id: "board-new") { model.addBoardPage() }
                .keyboardShortcut("b", modifiers: .command)

            Divider().frame(height: 22)

            toggleButton("sidebar.squares.leading", L("الصفحات"), id: "toggle-pages", isOn: showPages) {
                withAnimation(.easeInOut(duration: 0.2)) { showPages.toggle() }
            }
            barButton("square.grid.3x3.square", L("الخلفية والقوالب"), id: "open-backgrounds") { showBackgrounds = true }
            toggleButton(hub.outputs > 0 ? "tv.fill" : "tv", L("العرض"), id: "toggle-presenter", isOn: showPresenter) {
                withAnimation(.easeInOut(duration: 0.2)) { showPresenter.toggle() }
            }

            Menu {
                Button { export { model.exportPDF(includeInk: true, completion: $0) } } label: { Label(L("PDF مع الكتابة"), systemImage: "doc.richtext") }
                Button { export { model.exportPDF(includeInk: false, completion: $0) } } label: { Label(L("PDF دون الكتابة"), systemImage: "doc") }
                Button { export { model.exportCurrentPagePNG(completion: $0) } } label: { Label(L("الصفحة الحالية صورةً"), systemImage: "photo") }
            } label: {
                barIcon("square.and.arrow.up", L("تصدير ومشاركة"))
            }
            .accessibilityIdentifier("export-menu")

            Menu {
                Toggle(L("الكتابة بالإصبع"), isOn: Binding(get: { tools.fingerDraws }, set: { tools.setFingerDraws($0) }))
                Picker(L("موضع شريط الأدوات"), selection: $tools.dock) {
                    Text(L("يسار")).tag(ToolbarDock.left)
                    Text(L("يمين")).tag(ToolbarDock.right)
                    Text(L("أسفل")).tag(ToolbarDock.bottom)
                }
            } label: {
                barIcon("gearshape", L("الإعدادات"))
            }
            .accessibilityIdentifier("settings-menu")
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Color(Brand.panel))
    }

    private func export(_ run: (@escaping (URL?) -> Void) -> Void) {
        exporting = true
        run { url in
            exporting = false
            if let url { shared = SharedFile(url: url) } else { model.lastError = L("تعذّر التصدير.") }
        }
    }

    private func barIcon(_ symbol: String, _ title: String) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 17, weight: .medium))
            .frame(width: 38, height: 36)
            .contentShape(Rectangle())
            .accessibilityLabel(title)
    }

    private func barButton(_ symbol: String, _ title: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { barIcon(symbol, title) }
            .buttonStyle(.plain)
            .accessibilityIdentifier(id)
            .help(title)
    }

    private func toggleButton(_ symbol: String, _ title: String, id: String, isOn: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            barIcon(symbol, title)
                .foregroundStyle(isOn ? Color.white : Color.primary)
                .background(isOn ? Brand.blue : Color.clear, in: RoundedRectangle(cornerRadius: 9))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
        .help(title)
    }

    // MARK: Zoom

    private var zoomControls: some View {
        HStack(spacing: 2) {
            Button { model.canvas.zoom(by: 1 / 1.4) } label: { Image(systemName: "minus.magnifyingglass").frame(width: 36, height: 32) }
                .accessibilityLabel(L("تصغير"))
            Button { model.canvas.zoomToFit() } label: { Image(systemName: "arrow.up.left.and.arrow.down.right").frame(width: 36, height: 32) }
                .accessibilityLabel(L("ملاءمة الصفحة"))
                .accessibilityIdentifier("zoom-fit")
            Button { model.canvas.zoom(by: 1.4) } label: { Image(systemName: "plus.magnifyingglass").frame(width: 36, height: 32) }
                .accessibilityLabel(L("تكبير"))
                .accessibilityIdentifier("zoom-in")
        }
        .buttonStyle(.plain)
        .padding(4)
        .background(Color(Brand.panel).opacity(0.94), in: Capsule())
        .shadow(color: .black.opacity(0.15), radius: 6, y: 2)
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: tools.dock == .bottom ? .topTrailing : .bottomTrailing)
    }
}
