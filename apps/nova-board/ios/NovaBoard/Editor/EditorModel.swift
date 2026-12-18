import Combine
import PencilKit
import SwiftData
import SwiftUI
import UIKit

/// State of one open notebook: pages, the current page's ink, autosave, and the link to the audience displays.
@MainActor
final class EditorModel: ObservableObject {
    let notebookID: UUID
    let tools: ToolState
    let canvas = PageCanvasViewController()
    let hub = PresentationHub.shared

    @Published private(set) var doc: NotebookDocument
    @Published private(set) var pageIndex = 0
    /// Bumped whenever a page thumbnail is rewritten, so views reload it.
    @Published private(set) var thumbVersion: [UUID: Int] = [:]
    @Published var lastError: String?
    /// Image or sticker currently selected with the move tool.
    @Published private(set) var selectedElementID: UUID?

    private let store: DocumentStore
    private weak var record: NotebookRecord?
    private var modelContext: ModelContext?
    private var currentDrawing = PKDrawing()
    private var dirty = false
    private var saveWork: DispatchWorkItem?
    private var manifestWork: DispatchWorkItem?
    let timer = LessonTimer()
    /// File writes only — short, and safe for the main thread to wait on when the editor closes.
    private let io = DispatchQueue(label: "novaboard.io", qos: .userInitiated)
    /// Thumbnails and exports. PencilKit may need the main thread to rasterise ink, so nothing ever waits on this queue.
    private let render = DispatchQueue(label: "novaboard.render", qos: .utility)
    private var bag = Set<AnyCancellable>()
    private var thumbsInFlight = Set<UUID>()

    var page: BoardPage { doc.pages[pageIndex] }
    var pages: [BoardPage] { doc.pages }
    var assetsURL: URL { store.assetsURL(notebookID) }

    init?(record: NotebookRecord, context: ModelContext?, tools: ToolState, store: DocumentStore = .shared) {
        guard var loaded = try? store.load(record.uid) else { return nil }
        if loaded.pages.isEmpty {
            loaded.pages = [BoardPage(format: loaded.format, background: loaded.defaultBackground)]
        }
        self.notebookID = record.uid
        self.tools = tools
        self.store = store
        self.record = record
        self.modelContext = context
        self.doc = loaded

        canvas.onDrawingChanged = { [weak self] d in self?.drawingChanged(d) }
        canvas.onViewport = { [weak self] r in self?.hub.updateViewport(r) }
        canvas.onLive = { [weak self] e in self?.hub.live(e) }
        canvas.onPencilDetected = { [weak self] in self?.tools.pencilDetected() }
        canvas.onPencilDoubleTap = { [weak self] in self?.tools.toggleEraser() }
        canvas.onPencilSqueeze = { [weak self] in self?.tools.cycleFavorite() }
        canvas.onElementsChanged = { [weak self] elements, commit in self?.elementsChanged(elements, commit: commit) }
        canvas.onElementSelected = { [weak self] id in self?.selectedElementID = id }

        tools.objectWillChange
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.applyTool() }
            .store(in: &bag)
        hub.$spotlightOn
            .combineLatest(hub.$spotlightRadius)
            .receive(on: RunLoop.main)
            .sink { [weak self] on, radius in self?.spotlightChanged(on: on, radius: radius) }
            .store(in: &bag)
        NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)
            .sink { [weak self] _ in self?.flush() }
            .store(in: &bag)
        // Outline on the page what the audience's screen shows, when it is not the whole page.
        hub.$audienceTarget
            .combineLatest(hub.$mode)
            .receive(on: RunLoop.main)
            .sink { [weak self] target, mode in
                guard let self else { return }
                self.canvas.audienceFrame = PresentationHub.outline(target: target, pageSize: self.page.size, mode: mode)
            }
            .store(in: &bag)

        record.lastOpenedAt = Date()
        showPage(0)
        applyTool()
    }

    // MARK: Tools

    private func applyTool() {
        // Each pen remembers its own colour: make sure the one just picked is visible on this page.
        if tools.active == .pen, doc.pages.indices.contains(pageIndex) { tools.adaptInk(toDarkPaper: page.background.isDark) }
        canvas.apply(tools.snapshot)
    }

    private func spotlightChanged(on: Bool, radius: CGFloat) {
        canvas.spotlightRadius = radius
        canvas.spotlightVisible = on
        if on {
            canvas.stack.overlay.setSpotlight(center: hub.spotlightCenter, radius: radius)
            if tools.active != .spotlight { tools.active = .spotlight }
        } else if tools.active == .spotlight {
            tools.active = .pen
        }
    }

    // MARK: Ink and autosave

    private func drawingChanged(_ d: PKDrawing) {
        currentDrawing = d
        dirty = true
        hub.updateDrawing(d)
        saveWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.flush() }
        saveWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: work)
    }

    /// Writes the current page's ink (atomically) and refreshes its thumbnail. Cheap to call often.
    func flush() {
        saveWork?.cancel()
        guard dirty else { return }
        dirty = false
        let page = self.page
        let isCover = pageIndex == 0
        let drawing = currentDrawing
        let id = notebookID, store = self.store, assets = assetsURL
        record?.modifiedAt = Date()
        io.async { [weak self] in
            do {
                try store.saveDrawing(drawing.dataRepresentation(), notebook: id, page: page.id)
            } catch {
                DispatchQueue.main.async { self?.lastError = L("تعذّر حفظ الصفحة. تحقق من المساحة المتاحة على الجهاز.") }
            }
        }
        render.async { [weak self] in
            let img = PageRenderer.image(page: page, drawing: drawing, assets: assets, maxDimension: 480)
            if let data = img.jpegData(compressionQuality: 0.8) {
                store.saveThumb(data, notebook: id, page: page.id, isCover: isCover)
            }
            DispatchQueue.main.async { self?.bumpThumb(page.id) }
        }
    }

    private func bumpThumb(_ id: UUID) {
        thumbVersion[id, default: 0] += 1
    }

    private func saveManifest() {
        manifestWork?.cancel()
        let snapshot = doc
        let store = self.store
        record?.pageCount = snapshot.pages.count
        record?.modifiedAt = Date()
        record?.notesIndex = String(snapshot.pages.map(\.notes).joined(separator: "\n").prefix(4000))
        io.async { [weak self] in
            do { try store.save(snapshot) } catch {
                DispatchQueue.main.async { self?.lastError = L("تعذّر حفظ الدفتر. تحقق من المساحة المتاحة على الجهاز.") }
            }
        }
    }

    /// Makes sure a page has a thumbnail (imported PDFs get theirs the first time they are shown).
    func ensureThumb(_ page: BoardPage) {
        let url = store.thumbURL(notebookID, page: page.id)
        guard !thumbsInFlight.contains(page.id), !FileManager.default.fileExists(atPath: url.path) else { return }
        thumbsInFlight.insert(page.id)
        let id = notebookID, store = self.store, assets = assetsURL
        let isCover = doc.pages.first?.id == page.id
        render.async { [weak self] in
            let d = store.loadDrawing(id, page: page.id)
            let img = PageRenderer.image(page: page, drawing: d, assets: assets, maxDimension: 480)
            if let data = img.jpegData(compressionQuality: 0.8) {
                store.saveThumb(data, notebook: id, page: page.id, isCover: isCover)
            }
            DispatchQueue.main.async {
                self?.thumbsInFlight.remove(page.id)
                self?.bumpThumb(page.id)
            }
        }
    }

    func thumbURL(_ page: BoardPage) -> URL { store.thumbURL(notebookID, page: page.id) }

    // MARK: Navigation

    private func showPage(_ index: Int) {
        pageIndex = index.clamped(0, doc.pages.count - 1)
        selectedElementID = nil
        let p = page
        currentDrawing = store.loadDrawing(notebookID, page: p.id)
        canvas.load(page: p, drawing: currentDrawing, assets: assetsURL)
        hub.setContent(page: p, assets: assetsURL, drawing: currentDrawing)
        if hub.spotlightOn { canvas.stack.overlay.setSpotlight(center: hub.spotlightCenter, radius: hub.spotlightRadius) }
        tools.adaptInk(toDarkPaper: p.background.isDark)
        ensureThumb(p)
    }

    func go(to index: Int) {
        guard index != pageIndex, doc.pages.indices.contains(index) else { return }
        flush()
        showPage(index)
    }

    /// Next / previous page, skipping hidden pages.
    func step(_ delta: Int) {
        var i = pageIndex + delta
        while doc.pages.indices.contains(i), doc.pages[i].isHidden { i += delta }
        if doc.pages.indices.contains(i) { go(to: i) }
    }

    var nextVisiblePage: BoardPage? {
        var i = pageIndex + 1
        while doc.pages.indices.contains(i), doc.pages[i].isHidden { i += 1 }
        return doc.pages.indices.contains(i) ? doc.pages[i] : nil
    }

    // MARK: Pages

    /// Inserts a page after the current one and shows it. Works during a presentation: the audience simply follows.
    func addPage(background: BackgroundSpec? = nil) {
        flush()
        let bg = background ?? defaultBackgroundForNewPage()
        let new = BoardPage(width: page.width, height: page.height, background: bg)
        doc.pages.insert(new, at: pageIndex + 1)
        saveManifest()
        showPage(pageIndex + 1)
    }

    /// New board page in the notebook's format — the "quick board" button and whiteboard mode.
    /// With an audience screen, the board takes the shape of that screen and fills it.
    func addBoardPage(fitting screen: CGSize? = nil) {
        flush()
        var bg = BackgroundSpec.board
        if page.background.isDark, page.background.kind != .pdf, page.background.kind != .image { bg.paperHex = page.background.paperHex }
        var new = BoardPage(format: doc.format, background: bg)
        if let screen, screen.width > 0, screen.height > 0 {
            let long: Double = 1920
            let aspect = Double(screen.width / screen.height)
            new = aspect >= 1
                ? BoardPage(width: long, height: (long / aspect).rounded(), background: bg)
                : BoardPage(width: (long * aspect).rounded(), height: long, background: bg)
        }
        doc.pages.insert(new, at: pageIndex + 1)
        saveManifest()
        showPage(pageIndex + 1)
    }

    /// New page sized for the live studio: it fills the board area beside the camera with no bars.
    func addBroadcastPage() {
        flush()
        let new = BoardPage(format: .broadcast, background: defaultBackgroundForNewPage())
        doc.pages.insert(new, at: pageIndex + 1)
        saveManifest()
        showPage(pageIndex + 1)
    }

    private func defaultBackgroundForNewPage() -> BackgroundSpec {
        let b = page.background
        return (b.kind == .pdf || b.kind == .image) ? doc.defaultBackground : b
    }

    func duplicatePage(_ id: UUID) {
        guard let i = doc.pages.firstIndex(where: { $0.id == id }) else { return }
        flush()
        var copy = doc.pages[i]
        copy.id = UUID()
        let source = doc.pages[i].id, target = copy.id, nid = notebookID, store = self.store
        io.sync { store.copyPageFiles(notebook: nid, from: source, to: target) }
        doc.pages.insert(copy, at: i + 1)
        saveManifest()
        showPage(i + 1)
    }

    func deletePage(_ id: UUID) {
        guard doc.pages.count > 1, let i = doc.pages.firstIndex(where: { $0.id == id }) else { return }
        flush()
        var removed = doc.pages.remove(at: i)
        removed.deletedAt = Date()
        doc.deletedPages.insert(removed, at: 0)
        saveManifest()
        let next = pageIndex > i ? pageIndex - 1 : min(pageIndex, doc.pages.count - 1)
        showPage(next)
    }

    func restorePage(_ id: UUID) {
        guard let i = doc.deletedPages.firstIndex(where: { $0.id == id }) else { return }
        flush()
        var p = doc.deletedPages.remove(at: i)
        p.deletedAt = nil
        doc.pages.insert(p, at: pageIndex + 1)
        saveManifest()
        showPage(pageIndex + 1)
    }

    func purgeDeletedPage(_ id: UUID) {
        guard let i = doc.deletedPages.firstIndex(where: { $0.id == id }) else { return }
        let p = doc.deletedPages.remove(at: i)
        let nid = notebookID, store = self.store
        io.async { store.removePageFiles(notebook: nid, page: p.id) }
        saveManifest()
    }

    func movePages(from source: IndexSet, to destination: Int) {
        flush()
        let currentID = page.id
        doc.pages.move(fromOffsets: source, toOffset: destination)
        pageIndex = doc.pages.firstIndex(where: { $0.id == currentID }) ?? 0
        saveManifest()
    }

    func toggleHidden(_ id: UUID) {
        guard let i = doc.pages.firstIndex(where: { $0.id == id }) else { return }
        doc.pages[i].isHidden.toggle()
        saveManifest()
    }

    func setNotes(_ text: String) {
        guard doc.pages[pageIndex].notes != text else { return }
        doc.pages[pageIndex].notes = text
        // Typing: write the manifest at most twice a second.
        manifestWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.saveManifest() }
        manifestWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: work)
    }

    // MARK: Images and stickers

    private func elementsChanged(_ elements: [BoardElement], commit: Bool) {
        doc.pages[pageIndex].elements = elements
        hub.updateElements(elements)
        guard commit else { return }
        saveManifest()
        dirty = true // refresh the thumbnail
        flush()
    }

    private func setElements(_ elements: [BoardElement]) {
        canvas.setElements(elements)
        elementsChanged(elements, commit: true)
    }

    /// Adds an element in the middle of what the teacher is looking at and selects it with the move tool.
    private func addElement(kind: BoardElement.Kind, aspect: CGFloat, asset: String?, sticker: String?, share: CGFloat) {
        let visible = canvas.stack.visiblePageRect.isEmpty ? CGRect(origin: .zero, size: page.size) : canvas.stack.visiblePageRect
        var w = visible.width * share
        var h = w / max(aspect, 0.01)
        if h > visible.height * share {
            h = visible.height * share
            w = h * aspect
        }
        let offset = CGFloat(page.elements.count % 5) * 24 // new elements do not hide each other completely
        let e = BoardElement(kind: kind, x: Double(visible.midX - w / 2 + offset), y: Double(visible.midY - h / 2 + offset),
                             width: Double(w), height: Double(h), asset: asset, sticker: sticker)
        setElements(page.elements + [e])
        tools.active = .select
        canvas.apply(tools.snapshot)
        canvas.selectElement(e.id)
    }

    func insertImage(data: Data) {
        guard let prepared = ImageImport.prepare(data),
              let name = try? store.saveAsset(prepared.data, notebook: notebookID, prefix: "img", ext: prepared.ext) else {
            lastError = L("تعذّر إدراج الصورة.")
            return
        }
        addElement(kind: .image, aspect: prepared.size.width / max(prepared.size.height, 1), asset: name, sticker: nil, share: 0.5)
    }

    func insertImage(from url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else {
            lastError = L("تعذّر إدراج الصورة.")
            return
        }
        insertImage(data: data)
    }

    func insertSticker(_ id: String) {
        let aspect = StickerRenderer.aspect(id)
        addElement(kind: .sticker, aspect: aspect, asset: nil, sticker: id, share: aspect > 1.2 ? 0.22 : 0.12)
    }

    var selectedElement: BoardElement? { page.elements.first { $0.id == selectedElementID } }

    func deleteSelectedElement() {
        guard let id = selectedElementID else { return }
        setElements(page.elements.filter { $0.id != id })
    }

    func duplicateSelectedElement() {
        guard var copy = selectedElement else { return }
        copy.id = UUID()
        copy.x += 36
        copy.y += 36
        copy.locked = false
        setElements(page.elements + [copy])
        canvas.selectElement(copy.id)
    }

    func moveSelectedElement(toFront: Bool) {
        guard let e = selectedElement else { return }
        var rest = page.elements.filter { $0.id != e.id }
        if toFront { rest.append(e) } else { rest.insert(e, at: 0) }
        setElements(rest)
    }

    func toggleLockSelectedElement() {
        guard let id = selectedElementID, let i = page.elements.firstIndex(where: { $0.id == id }) else { return }
        var all = page.elements
        all[i].locked.toggle()
        setElements(all)
    }

    // MARK: Backgrounds

    func setBackground(_ spec: BackgroundSpec, allPages: Bool) {
        if allPages {
            for i in doc.pages.indices where doc.pages[i].background.kind != .pdf { doc.pages[i].background = spec }
            doc.defaultBackground = spec
            for p in doc.pages { try? FileManager.default.removeItem(at: store.thumbURL(notebookID, page: p.id)) }
        } else {
            doc.pages[pageIndex].background = spec
        }
        saveManifest()
        canvas.updateBackground(page: page, assets: assetsURL)
        hub.setContent(page: page, assets: assetsURL, drawing: currentDrawing)
        tools.adaptInk(toDarkPaper: page.background.isDark)
        dirty = true
        flush()
    }

    /// Uses an imported image or the first page of an imported PDF as the fixed background of the current page.
    func importBackground(from url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let isPDF = url.pathExtension.lowercased() == "pdf"
        guard let name = try? store.importAsset(from: url, notebook: notebookID, prefix: isPDF ? "pdf" : "img") else {
            lastError = L("تعذّر استيراد الملف.")
            return
        }
        var spec = page.background
        spec.kind = isPDF ? .pdf : .image
        spec.asset = name
        spec.pdfPage = 0
        setBackground(spec, allPages: false)
    }

    /// Appends the pages of a PDF after the current page.
    func importPDFPages(from url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        flush()
        guard let new = try? store.importPDF(from: url, notebook: notebookID), !new.isEmpty else {
            lastError = L("تعذّر قراءة ملف PDF.")
            return
        }
        doc.pages.insert(contentsOf: new, at: pageIndex + 1)
        saveManifest()
        showPage(pageIndex + 1)
    }

    // MARK: Title, export, closing

    var title: String { doc.title }

    func rename(_ title: String) {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        doc.title = t
        record?.title = t
        saveManifest()
    }

    private func exportURL(_ ext: String) -> URL {
        let safe = doc.title.replacingOccurrences(of: "/", with: "-")
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("exports", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("\(safe.isEmpty ? "NOVA Board" : safe).\(ext)")
    }

    func exportPDF(includeInk: Bool, completion: @escaping (URL?) -> Void) {
        flush()
        let snapshot = doc, store = self.store
        let url = exportURL("pdf")
        io.sync {} // every page's ink is on disk before the export reads it
        render.async {
            let ok = (try? PageRenderer.exportPDF(doc: snapshot, store: store, includeInk: includeInk, includeHidden: false, to: url)) != nil
            DispatchQueue.main.async { completion(ok ? url : nil) }
        }
    }

    func exportCurrentPagePNG(completion: @escaping (URL?) -> Void) {
        flush()
        let p = page, d = currentDrawing, assets = assetsURL
        let url = exportURL("png")
        render.async {
            let ok = (try? PageRenderer.exportPNG(page: p, drawing: d, assets: assets, to: url)) != nil
            DispatchQueue.main.async { completion(ok ? url : nil) }
        }
    }

    /// Flushes everything to disk. Called when the editor closes.
    func close() {
        flush()
        saveManifest()
        io.sync {}
        try? modelContext?.save()
        // The library card reloads its cover when the record changes: touch it once the cover is rewritten.
        let rec = record, ctx = modelContext
        render.async {
            DispatchQueue.main.async {
                rec?.modifiedAt = Date()
                try? ctx?.save()
            }
        }
        hub.clearContent()
        hub.spotlightOn = false
    }
}

/// Lesson stopwatch shown in the presenter panel. Keeps running while the panel is closed.
@MainActor
final class LessonTimer: ObservableObject {
    @Published private(set) var elapsed: TimeInterval = 0
    @Published private(set) var running = false
    private var startedAt: Date?
    private var accumulated: TimeInterval = 0
    private var tick: AnyCancellable?

    func toggle() {
        if running {
            accumulated = current
            startedAt = nil
            running = false
            tick = nil
        } else {
            startedAt = Date()
            running = true
            tick = Timer.publish(every: 0.5, on: .main, in: .common).autoconnect().sink { [weak self] _ in
                guard let self else { return }
                self.elapsed = self.current
            }
        }
        elapsed = current
    }

    func reset() {
        accumulated = 0
        startedAt = running ? Date() : nil
        elapsed = 0
    }

    private var current: TimeInterval {
        accumulated + (startedAt.map { Date().timeIntervalSince($0) } ?? 0)
    }

    var text: String {
        let s = Int(elapsed)
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) : String(format: "%02d:%02d", s / 60, s % 60)
    }
}
