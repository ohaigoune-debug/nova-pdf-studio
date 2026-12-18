import PhotosUI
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
    @ObservedObject private var studio = LiveStudio.shared
    @Environment(\.layoutDirection) private var direction
    var onClose: () -> Void

    @State private var showPages = false
    @State private var showPresenter = false
    @State private var showBackgrounds = false
    @State private var showRename = false
    @State private var renameText = ""
    @State private var shared: SharedFile?
    @State private var exporting = false
    @State private var importingPDF = false
    @State private var importingImage = false
    @State private var pickingPhoto = false
    @State private var photoItem: PhotosPickerItem?
    @State private var showCamera = false
    @State private var showStickers = false

    var body: some View {
        VStack(spacing: 0) {
            if !studio.isOn {
                topBar
                Divider()
            }
            HStack(spacing: 0) {
                if showPages, !studio.isOn {
                    PagesPanel(model: model)
                        .frame(width: 216)
                    Divider()
                }
                stage
                    .fileImporter(isPresented: $importingImage, allowedContentTypes: [.image]) { result in
                        if case .success(let url) = result { model.insertImage(from: url) }
                    }
                if showPresenter, !studio.isOn {
                    Divider()
                    PresenterPanel(model: model, timer: model.timer)
                        .frame(width: 336)
                }
            }
        }
        .background((studio.isOn ? Color(hex: "#101A30") : Color(Brand.panel)).ignoresSafeArea())
        .ignoresSafeArea(.keyboard)
        .statusBarHidden(studio.isOn)
        .persistentSystemOverlays(studio.isOn ? .hidden : .automatic)
        .onAppear {
            studio.boardView = model.canvas.view
            model.canvas.fillsBounds = studio.isOn
        }
        .onChange(of: studio.isOn) { _, on in model.canvas.fillsBounds = on }
        .alert(L("تنبيه"), isPresented: Binding(get: { studio.message != nil }, set: { if !$0 { studio.message = nil } })) {
            Button(L("حسنًا"), role: .cancel) {}
        } message: {
            Text(studio.message ?? "")
        }
        .sheet(isPresented: $showBackgrounds) { BackgroundPicker(model: model) }
        .sheet(item: $shared) { file in ActivityView(items: [file.url]) }
        .sheet(isPresented: $showStickers) {
            StickerPicker { id in
                showStickers = false
                model.insertSticker(id)
            }
        }
        .photosPicker(isPresented: $pickingPhoto, selection: $photoItem, matching: .images)
        .onChange(of: photoItem) { _, item in
            guard let item else { return }
            Task {
                if let data = try? await item.loadTransferable(type: Data.self) {
                    model.insertImage(data: data)
                } else {
                    model.lastError = L("تعذّر إدراج الصورة.")
                }
                photoItem = nil
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { image in
                showCamera = false
                if let data = image?.jpegData(compressionQuality: 0.92) { model.insertImage(data: data) }
            }
            .ignoresSafeArea()
        }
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

    // MARK: Stage

    /// The page canvas, alone in the normal editor; in broadcast mode, a 16:9 frame at the top of the screen with
    /// the camera beside the board, and a small tool strip under it. Positions are physical (left is left in
    /// every language), so the layout runs left-to-right and each part gets the app's direction back.
    private var stage: some View {
        GeometryReader { geo in
            let live = studio.isOn
            let frame = live
                ? StudioGeometry.frame(in: CGSize(width: geo.size.width, height: max(geo.size.height - Self.stripMinHeight, 1)))
                : CGRect(origin: .zero, size: geo.size)
            let f = live ? StudioGeometry.frames(studio.layout, in: frame) : StudioFrames(board: frame, camera: nil)
            ZStack(alignment: .topLeading) {
                ZStack {
                    CanvasHost(controller: model.canvas)
                    if !live {
                        PaletteDock(tools: tools)
                        zoomControls
                    }
                    if tools.active == .select { elementBar }
                }
                .environment(\.layoutDirection, direction)
                .frame(width: f.board.width, height: f.board.height)
                .offset(x: f.board.minX, y: f.board.minY)

                if live, let cam = f.camera {
                    StudioCameraPane(camera: studio.camera, nameTag: studio.nameTag, circle: f.circle)
                        .environment(\.layoutDirection, direction)
                        .frame(width: cam.width, height: cam.height)
                        .clipShape(f.circle ? AnyShape(Circle()) : AnyShape(Rectangle()))
                        .contentShape(f.circle ? AnyShape(Circle()) : AnyShape(Rectangle()))
                        .overlay {
                            if f.circle { Circle().stroke(Color.white, lineWidth: max(3, cam.width * 0.035)) }
                        }
                        .offset(x: cam.minX, y: cam.minY)
                }
                if live {
                    StudioStrip(studio: studio, camera: studio.camera, model: model, tools: tools) { studio.exit() }
                        .environment(\.layoutDirection, direction)
                        .frame(width: geo.size.width, height: max(geo.size.height - frame.height, 0))
                        .offset(x: 0, y: frame.height)
                }
            }
            .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
            .environment(\.layoutDirection, .leftToRight)
        }
    }

    /// Room kept under the broadcast frame for the tool strip.
    private static let stripMinHeight: CGFloat = 76

    // MARK: Top bar

    private var topBar: some View {
        HStack(spacing: 6) {
            barButton("chevron.backward", L("المكتبة"), id: "editor-close") {
                studio.exit()
                onClose()
            }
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

            Menu {
                Button { pickingPhoto = true } label: { Label(L("صورة من المعرض"), systemImage: "photo.on.rectangle") }
                Button { importingImage = true } label: { Label(L("صورة من الملفات"), systemImage: "folder") }
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button { showCamera = true } label: { Label(L("التقاط صورة بالكاميرا"), systemImage: "camera") }
                }
                Button { showStickers = true } label: { Label(L("ملصقات"), systemImage: "face.smiling") }
            } label: {
                barIcon("photo.badge.plus", L("إدراج صورة أو ملصق"))
            }
            .accessibilityIdentifier("insert-menu")

            Divider().frame(height: 22)

            toggleButton("sidebar.squares.leading", L("الصفحات"), id: "toggle-pages", isOn: showPages) {
                withAnimation(.easeInOut(duration: 0.2)) { showPages.toggle() }
            }
            barButton("square.grid.3x3.square", L("الخلفية والقوالب"), id: "open-backgrounds") { showBackgrounds = true }
            toggleButton(hub.outputs > 0 ? "tv.fill" : "tv", L("العرض"), id: "toggle-presenter", isOn: showPresenter) {
                withAnimation(.easeInOut(duration: 0.2)) { showPresenter.toggle() }
            }
            barButton("dot.radiowaves.left.and.right", L("استوديو البث"), id: "open-studio") { studio.enter() }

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

    // MARK: Images and stickers

    /// Shown while the move tool is active: actions on the selected image or sticker.
    private var elementBar: some View {
        HStack(spacing: 4) {
            if let e = model.selectedElement {
                elementButton("plus.square.on.square", L("تكرار"), id: "element-duplicate") { model.duplicateSelectedElement() }
                elementButton("square.3.layers.3d.top.filled", L("إلى الأمام"), id: "element-front") { model.moveSelectedElement(toFront: true) }
                elementButton("square.3.layers.3d.bottom.filled", L("إلى الخلف"), id: "element-back") { model.moveSelectedElement(toFront: false) }
                elementButton(e.locked ? "lock.fill" : "lock.open", e.locked ? L("فك القفل") : L("قفل الموضع"), id: "element-lock") { model.toggleLockSelectedElement() }
                elementButton("trash", L("حذف"), id: "element-delete") { model.deleteSelectedElement() }
                    .foregroundStyle(.red)
            } else {
                Text(L("اضغط صورة أو ملصقًا لتحديده، ثم اسحبه لتحريكه"))
                    .font(.subheadline)
                    .padding(.horizontal, 10)
            }
            Divider().frame(height: 22)
            Button {
                tools.active = .pen
            } label: {
                Text(L("تم — العودة إلى الكتابة")).font(.subheadline.weight(.semibold)).padding(.horizontal, 10).frame(height: 36)
            }
            .accessibilityIdentifier("element-done")
        }
        .padding(5)
        .background(Color(Brand.panel), in: Capsule())
        .shadow(color: .black.opacity(0.18), radius: 8, y: 2)
        .padding(.top, 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    private func elementButton(_ symbol: String, _ title: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 16, weight: .medium)).frame(width: 40, height: 36)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityIdentifier(id)
    }

    // MARK: Zoom

    private var zoomControls: some View {
        HStack(spacing: 2) {
            Button { model.canvas.zoom(by: 1 / 1.4) } label: { Image(systemName: "minus.magnifyingglass").frame(width: 36, height: 32) }
                .accessibilityLabel(L("تصغير"))
            Button { model.canvas.zoomToFit() } label: { Image(systemName: "arrow.up.left.and.arrow.down.right").frame(width: 36, height: 32) }
                .accessibilityLabel(L("ملاءمة الصفحة"))
                .accessibilityIdentifier("zoom-fit")
            Button { model.canvas.zoomToWidth() } label: { Image(systemName: "arrow.left.and.right").frame(width: 36, height: 32) }
                .accessibilityLabel(L("ملاءمة عرض الصفحة"))
                .accessibilityIdentifier("zoom-width")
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

/// Sticker library: emoji and word badges.
struct StickerPicker: View {
    var onPick: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Text(L("كلمات")).font(.headline)
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
                        ForEach(Array(StickerCatalog.badges.enumerated()), id: \.offset) { index, badge in
                            let id = StickerCatalog.badgeID(text: badge.text, hex: badge.hex)
                            Button { onPick(id) } label: {
                                Image(uiImage: StickerRenderer.image(id)).resizable().scaledToFit().frame(height: 54)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(badge.text)
                            .accessibilityIdentifier("sticker-badge-\(index)")
                        }
                    }
                    Text(L("رموز")).font(.headline)
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 64), spacing: 10)], spacing: 10) {
                        ForEach(Array(StickerCatalog.emojis.enumerated()), id: \.offset) { index, emoji in
                            Button { onPick(StickerCatalog.emojiID(emoji)) } label: {
                                Text(emoji).font(.system(size: 40)).frame(width: 64, height: 64)
                                    .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("sticker-emoji-\(index)")
                        }
                    }
                }
                .padding(20)
            }
            .navigationTitle(L("ملصقات"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("إغلاق")) { dismiss() } }
            }
        }
    }
}

/// Takes one photo with the camera.
struct CameraPicker: UIViewControllerRepresentable {
    var onDone: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onDone: onDone) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ vc: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onDone: (UIImage?) -> Void
        init(onDone: @escaping (UIImage?) -> Void) { self.onDone = onDone }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            onDone(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onDone(nil)
        }
    }
}
