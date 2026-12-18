import CoreGraphics
import Foundation
import PencilKit

enum StoreError: Error {
    case unreadablePDF
    case missingNotebook
}

/// File-based storage for notebook contents. Every write is atomic, so a crash or forced quit
/// leaves either the previous or the new version of a file — never a half-written one.
///
///   Notebooks/<notebook-id>/notebook.json      manifest (pages, backgrounds, notes)
///   Notebooks/<notebook-id>/pages/<page>.ink   PencilKit drawing of one page
///   Notebooks/<notebook-id>/thumbs/<page>.jpg  thumbnail
///   Notebooks/<notebook-id>/assets/…           imported PDFs and images
final class DocumentStore {
    static let shared: DocumentStore = {
        if ProcessInfo.processInfo.arguments.contains("-uitest") {
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("uitest-\(ProcessInfo.processInfo.processIdentifier)", isDirectory: true)
            return DocumentStore(root: tmp)
        }
        return DocumentStore()
    }()

    let root: URL

    init(root: URL? = nil) {
        if let root {
            self.root = root
        } else {
            let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            self.root = base.appendingPathComponent("Notebooks", isDirectory: true)
        }
        try? FileManager.default.createDirectory(at: self.root, withIntermediateDirectories: true)
    }

    // MARK: Paths

    func folder(_ id: UUID) -> URL { root.appendingPathComponent(id.uuidString, isDirectory: true) }
    func manifestURL(_ id: UUID) -> URL { folder(id).appendingPathComponent("notebook.json") }
    func assetsURL(_ id: UUID) -> URL { folder(id).appendingPathComponent("assets", isDirectory: true) }
    func drawingURL(_ id: UUID, page: UUID) -> URL { folder(id).appendingPathComponent("pages/\(page.uuidString).ink") }
    func thumbURL(_ id: UUID, page: UUID) -> URL { folder(id).appendingPathComponent("thumbs/\(page.uuidString).jpg") }
    func coverURL(_ id: UUID) -> URL { folder(id).appendingPathComponent("cover.jpg") }

    private func ensureFolders(_ id: UUID) throws {
        let fm = FileManager.default
        for sub in ["pages", "thumbs", "assets"] {
            try fm.createDirectory(at: folder(id).appendingPathComponent(sub, isDirectory: true), withIntermediateDirectories: true)
        }
    }

    // MARK: Manifest

    @discardableResult
    func create(id: UUID = UUID(), title: String, format: PageFormat, background: BackgroundSpec, pageCount: Int = 1) throws -> NotebookDocument {
        try ensureFolders(id)
        let pages = (0..<max(1, pageCount)).map { _ in BoardPage(format: format, background: background) }
        let doc = NotebookDocument(id: id, title: title, format: format, defaultBackground: background, pages: pages)
        try save(doc)
        return doc
    }

    func load(_ id: UUID) throws -> NotebookDocument {
        let url = manifestURL(id)
        guard FileManager.default.fileExists(atPath: url.path) else { throw StoreError.missingNotebook }
        return try JSONDecoder().decode(NotebookDocument.self, from: Data(contentsOf: url))
    }

    func save(_ doc: NotebookDocument) throws {
        try ensureFolders(doc.id)
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        try enc.encode(doc).write(to: manifestURL(doc.id), options: .atomic)
    }

    /// Notebook ids present on disk (used to rebuild the library index after a lost database).
    func allNotebookIDs() -> [UUID] {
        let items = (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
        return items.compactMap { UUID(uuidString: $0) }.filter { FileManager.default.fileExists(atPath: manifestURL($0).path) }
    }

    // MARK: Ink

    func loadDrawing(_ id: UUID, page: UUID) -> PKDrawing {
        guard let data = try? Data(contentsOf: drawingURL(id, page: page)), let d = try? PKDrawing(data: data) else { return PKDrawing() }
        return d
    }

    func saveDrawing(_ data: Data, notebook id: UUID, page: UUID) throws {
        try ensureFolders(id)
        try data.write(to: drawingURL(id, page: page), options: .atomic)
    }

    func saveThumb(_ jpeg: Data, notebook id: UUID, page: UUID, isCover: Bool) {
        try? jpeg.write(to: thumbURL(id, page: page), options: .atomic)
        if isCover { try? jpeg.write(to: coverURL(id), options: .atomic) }
    }

    func copyPageFiles(notebook id: UUID, from: UUID, to: UUID) {
        let fm = FileManager.default
        try? fm.copyItem(at: drawingURL(id, page: from), to: drawingURL(id, page: to))
        try? fm.copyItem(at: thumbURL(id, page: from), to: thumbURL(id, page: to))
    }

    func removePageFiles(notebook id: UUID, page: UUID) {
        try? FileManager.default.removeItem(at: drawingURL(id, page: page))
        try? FileManager.default.removeItem(at: thumbURL(id, page: page))
    }

    // MARK: Whole notebooks

    func delete(_ id: UUID) {
        try? FileManager.default.removeItem(at: folder(id))
    }

    func duplicate(_ id: UUID, title: String) throws -> NotebookDocument {
        let newID = UUID()
        try FileManager.default.copyItem(at: folder(id), to: folder(newID))
        var doc = try load(newID)
        doc.id = newID
        doc.title = title
        try save(doc)
        return doc
    }

    // MARK: Imports

    /// Copies a file into the notebook's assets and returns its stored name.
    func importAsset(from src: URL, notebook id: UUID, prefix: String) throws -> String {
        try ensureFolders(id)
        let ext = src.pathExtension.isEmpty ? "bin" : src.pathExtension.lowercased()
        let name = "\(prefix)-\(UUID().uuidString.prefix(8)).\(ext)"
        try FileManager.default.copyItem(at: src, to: assetsURL(id).appendingPathComponent(name))
        return name
    }

    /// Writes data as a new asset of the notebook and returns its stored name.
    func saveAsset(_ data: Data, notebook id: UUID, prefix: String, ext: String) throws -> String {
        try ensureFolders(id)
        let name = "\(prefix)-\(UUID().uuidString.prefix(8)).\(ext)"
        try data.write(to: assetsURL(id).appendingPathComponent(name), options: .atomic)
        return name
    }

    /// Copies a PDF into the notebook and returns one page per PDF page, each using that page as a fixed background.
    func importPDF(from src: URL, notebook id: UUID) throws -> [BoardPage] {
        let name = try importAsset(from: src, notebook: id, prefix: "pdf")
        let url = assetsURL(id).appendingPathComponent(name)
        guard let pdf = CGPDFDocument(url as CFURL), pdf.numberOfPages > 0 else {
            try? FileManager.default.removeItem(at: url)
            throw StoreError.unreadablePDF
        }
        var pages: [BoardPage] = []
        pages.reserveCapacity(pdf.numberOfPages)
        for i in 0..<pdf.numberOfPages {
            let natural = pdf.page(at: i + 1).map { PDFGeometry.naturalSize($0) } ?? CGSize(width: 595, height: 842)
            let size = PDFGeometry.pageSize(forNatural: natural)
            pages.append(BoardPage(width: size.width, height: size.height,
                                   background: BackgroundSpec(kind: .pdf, paperHex: "#FFFFFF", asset: name, pdfPage: i)))
        }
        return pages
    }
}

enum PDFGeometry {
    /// Displayed size of a PDF page (crop box, rotation applied).
    static func naturalSize(_ page: CGPDFPage) -> CGSize {
        let box = page.getBoxRect(.cropBox)
        let rot = ((Int(page.rotationAngle) % 360) + 360) % 360
        let s = (rot == 90 || rot == 270) ? CGSize(width: box.height, height: box.width) : box.size
        return CGSize(width: max(s.width, 1), height: max(s.height, 1))
    }

    /// Board page size for a PDF page: the long side is brought to the same scale as the built-in formats,
    /// so pens keep the same apparent thickness on imported documents.
    static func pageSize(forNatural n: CGSize) -> CGSize {
        let long = max(n.width, n.height)
        let target: CGFloat = n.width >= n.height ? 1920 : 1754
        let k = target / long
        return CGSize(width: (n.width * k).rounded(), height: (n.height * k).rounded())
    }
}
