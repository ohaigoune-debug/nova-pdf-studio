import Foundation
import SwiftData
import UIKit

/// Library index (SwiftData). Page contents live in files — see DocumentStore.
/// Every property has a default and nothing is unique-constrained, so the schema is CloudKit-ready.
@Model
final class NotebookRecord {
    var uid: UUID = UUID()
    var title: String = ""
    var folderID: UUID? = nil
    var isFavorite: Bool = false
    var tags: String = ""
    var notesIndex: String = ""
    var createdAt: Date = Date()
    var modifiedAt: Date = Date()
    var lastOpenedAt: Date? = nil
    var trashedAt: Date? = nil
    var pageCount: Int = 1
    var formatID: String = "16:9"

    init(uid: UUID, title: String, folderID: UUID?, pageCount: Int, formatID: String) {
        self.uid = uid
        self.title = title
        self.folderID = folderID
        self.pageCount = pageCount
        self.formatID = formatID
    }
}

@Model
final class FolderRecord {
    var uid: UUID = UUID()
    var name: String = ""
    var parentID: UUID? = nil
    var createdAt: Date = Date()

    init(name: String, parentID: UUID?) {
        self.name = name
        self.parentID = parentID
    }
}

@MainActor
enum Library {
    static var store: DocumentStore { DocumentStore.shared }

    @discardableResult
    static func createNotebook(_ ctx: ModelContext, title: String, format: PageFormat, background: BackgroundSpec, folder: UUID?) -> NotebookRecord? {
        guard let doc = try? store.create(title: title, format: format, background: background) else { return nil }
        let rec = NotebookRecord(uid: doc.id, title: title, folderID: folder, pageCount: doc.pages.count, formatID: format.id)
        ctx.insert(rec)
        try? ctx.save()
        writeCover(doc)
        return rec
    }

    /// Creates a notebook whose pages are the pages of the PDF at `url` (security-scoped URLs are handled).
    @discardableResult
    static func importPDF(_ ctx: ModelContext, url: URL, folder: UUID?) -> NotebookRecord? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let title = url.deletingPathExtension().lastPathComponent
        let id = UUID()
        do {
            var doc = try store.create(id: id, title: title, format: .a4, background: .paper)
            let pages = try store.importPDF(from: url, notebook: id)
            doc.pages = pages
            if let first = pages.first {
                doc.format = PageFormat(id: "custom", width: first.width, height: first.height)
            }
            try store.save(doc)
            let rec = NotebookRecord(uid: id, title: title, folderID: folder, pageCount: pages.count, formatID: "PDF")
            ctx.insert(rec)
            try? ctx.save()
            writeCover(doc)
            return rec
        } catch {
            store.delete(id)
            return nil
        }
    }

    static func duplicate(_ ctx: ModelContext, _ rec: NotebookRecord) {
        let title = rec.title + " — " + L("نسخة")
        guard let doc = try? store.duplicate(rec.uid, title: title) else { return }
        let copy = NotebookRecord(uid: doc.id, title: title, folderID: rec.folderID, pageCount: doc.pages.count, formatID: rec.formatID)
        copy.tags = rec.tags
        copy.notesIndex = rec.notesIndex
        ctx.insert(copy)
        try? ctx.save()
    }

    static func rename(_ ctx: ModelContext, _ rec: NotebookRecord, to title: String) {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        rec.title = t
        if var doc = try? store.load(rec.uid) {
            doc.title = t
            try? store.save(doc)
        }
        try? ctx.save()
    }

    static func deletePermanently(_ ctx: ModelContext, _ rec: NotebookRecord) {
        store.delete(rec.uid)
        ctx.delete(rec)
        try? ctx.save()
    }

    static func deleteFolder(_ ctx: ModelContext, _ folder: FolderRecord, all folders: [FolderRecord], notebooks: [NotebookRecord]) {
        // Contents move up to the parent; nothing is deleted with a folder.
        for n in notebooks where n.folderID == folder.uid { n.folderID = folder.parentID }
        for f in folders where f.parentID == folder.uid { f.parentID = folder.parentID }
        ctx.delete(folder)
        try? ctx.save()
    }

    /// Adds index records for notebooks found on disk that the database does not know (recovery).
    static func reconcile(_ ctx: ModelContext, known: [NotebookRecord]) {
        let knownIDs = Set(known.map(\.uid))
        var added = false
        for id in store.allNotebookIDs() where !knownIDs.contains(id) {
            guard let doc = try? store.load(id) else { continue }
            let rec = NotebookRecord(uid: id, title: doc.title.isEmpty ? L("دفتر مسترجع") : doc.title, folderID: nil,
                                     pageCount: doc.pages.count, formatID: doc.format.id)
            ctx.insert(rec)
            added = true
        }
        if added { try? ctx.save() }
    }

    static func writeCover(_ doc: NotebookDocument) {
        guard let first = doc.pages.first else { return }
        let assets = store.assetsURL(doc.id)
        let id = doc.id
        DispatchQueue.global(qos: .utility).async {
            let img = PageRenderer.image(page: first, drawing: nil, assets: assets, maxDimension: 640)
            if let data = img.jpegData(compressionQuality: 0.8) {
                DocumentStore.shared.saveThumb(data, notebook: id, page: first.id, isCover: true)
            }
        }
    }
}
