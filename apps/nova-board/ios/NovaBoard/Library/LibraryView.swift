import SwiftData
import SwiftUI
import UniformTypeIdentifiers

enum LibrarySection: Hashable {
    case all, recent, favorites, trash
    case folder(UUID)
}

struct LibraryView: View {
    @Environment(\.modelContext) private var ctx
    @EnvironmentObject private var tools: ToolState
    @Query(sort: \NotebookRecord.modifiedAt, order: .reverse) private var notebooks: [NotebookRecord]
    @Query(sort: \FolderRecord.name) private var folders: [FolderRecord]

    @State private var section: LibrarySection? = .all
    @State private var search = ""
    @State private var opened: NotebookRecord?
    @State private var showNew = false
    @State private var importing = false
    @State private var newFolderParent: UUID?
    @State private var showNewFolder = false
    @State private var folderName = ""
    @State private var renaming: NotebookRecord?
    @State private var renameText = ""
    @State private var tagging: NotebookRecord?
    @State private var tagText = ""
    @State private var importFailed = false
    @State private var prepared = false
    @State private var pendingOpen: NotebookRecord?

    private var current: LibrarySection { section ?? .all }
    private var currentFolder: UUID? {
        if case .folder(let id) = current { return id }
        return nil
    }

    var body: some View {
        NavigationSplitView {
            sidebar
        } detail: {
            detail
        }
        .background(ExternalDisplayHost().frame(width: 1, height: 1).allowsHitTesting(false))
        .fullScreenCover(item: $opened) { rec in
            EditorScreen(record: rec)
                .environmentObject(tools)
        }
        .sheet(isPresented: $showNew, onDismiss: {
            // Open the new notebook only once the sheet is gone (two presentations cannot overlap).
            if let rec = pendingOpen {
                pendingOpen = nil
                opened = rec
            }
        }) {
            NewNotebookSheet { title, format, background in
                pendingOpen = Library.createNotebook(ctx, title: title, format: format, background: background, folder: currentFolder)
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.pdf]) { result in
            if case .success(let url) = result {
                if let rec = Library.importPDF(ctx, url: url, folder: currentFolder) { openSoon(rec) } else { importFailed = true }
            }
        }
        .alert(L("مجلد جديد"), isPresented: $showNewFolder) {
            TextField(L("اسم المجلد"), text: $folderName)
            Button(L("إنشاء")) {
                let name = folderName.trimmingCharacters(in: .whitespacesAndNewlines)
                if !name.isEmpty {
                    ctx.insert(FolderRecord(name: name, parentID: newFolderParent))
                    try? ctx.save()
                }
                folderName = ""
            }
            Button(L("إلغاء"), role: .cancel) { folderName = "" }
        }
        .alert(L("اسم الدفتر"), isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField(L("اسم الدفتر"), text: $renameText)
            Button(L("حفظ")) { if let r = renaming { Library.rename(ctx, r, to: renameText) } }
            Button(L("إلغاء"), role: .cancel) {}
        }
        .alert(L("التصنيفات"), isPresented: Binding(get: { tagging != nil }, set: { if !$0 { tagging = nil } })) {
            TextField(L("مثال: بلاغة، ثالثة ثانوي"), text: $tagText)
            Button(L("حفظ")) {
                tagging?.tags = tagText.trimmingCharacters(in: .whitespacesAndNewlines)
                try? ctx.save()
            }
            Button(L("إلغاء"), role: .cancel) {}
        } message: {
            Text(L("افصل بين التصنيفات بفاصلة."))
        }
        .alert(L("تعذّر استيراد ملف PDF."), isPresented: $importFailed) {
            Button(L("حسنًا"), role: .cancel) {}
        }
        .onOpenURL { url in
            guard url.pathExtension.lowercased() == "pdf" else { return }
            if let rec = Library.importPDF(ctx, url: url, folder: nil) { openSoon(rec) } else { importFailed = true }
        }
        .onAppear {
            guard !prepared else { return }
            prepared = true
            Library.reconcile(ctx, known: notebooks)
            if ProcessInfo.processInfo.arguments.contains("-uitest"), notebooks.isEmpty { DemoContent.seed(ctx) }
        }
    }

    /// Opens a notebook after the file picker has finished closing.
    private func openSoon(_ rec: NotebookRecord) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { opened = rec }
    }

    // MARK: Sidebar

    private var sidebar: some View {
        List(selection: $section) {
            Section {
                Label(L("كل الدفاتر"), systemImage: "books.vertical").tag(LibrarySection.all)
                Label(L("الأخيرة"), systemImage: "clock").tag(LibrarySection.recent)
                Label(L("المفضلة"), systemImage: "star").tag(LibrarySection.favorites)
            }
            Section(L("المجلدات")) {
                ForEach(folderTree, id: \.folder.uid) { item in
                    Label(item.folder.name, systemImage: "folder")
                        .padding(.leading, CGFloat(item.depth) * 14)
                        .tag(LibrarySection.folder(item.folder.uid))
                        .contextMenu {
                            Button {
                                newFolderParent = item.folder.uid
                                showNewFolder = true
                            } label: {
                                Label(L("مجلد فرعي"), systemImage: "folder.badge.plus")
                            }
                            Button(role: .destructive) {
                                if current == .folder(item.folder.uid) { section = .all }
                                Library.deleteFolder(ctx, item.folder, all: folders, notebooks: notebooks)
                            } label: {
                                Label(L("حذف المجلد (تبقى محتوياته)"), systemImage: "trash")
                            }
                        }
                }
                Button {
                    newFolderParent = nil
                    showNewFolder = true
                } label: {
                    Label(L("مجلد جديد"), systemImage: "folder.badge.plus")
                }
                .accessibilityIdentifier("folder-new")
            }
            Section {
                Label(L("سلة المحذوفات"), systemImage: "trash").tag(LibrarySection.trash)
            }
        }
        .navigationTitle("NOVA Board")
    }

    private struct FolderItem {
        var folder: FolderRecord
        var depth: Int
    }

    private var folderTree: [FolderItem] {
        var out: [FolderItem] = []
        func add(_ parent: UUID?, _ depth: Int) {
            guard depth < 6 else { return }
            for f in folders where f.parentID == parent {
                out.append(FolderItem(folder: f, depth: depth))
                add(f.uid, depth + 1)
            }
        }
        add(nil, 0)
        return out
    }

    // MARK: Detail

    private var visible: [NotebookRecord] {
        let q = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return notebooks.filter { n in
            switch current {
            case .trash: if n.trashedAt == nil { return false }
            case .all: if n.trashedAt != nil { return false }
            case .recent: if n.trashedAt != nil || n.lastOpenedAt == nil { return false }
            case .favorites: if n.trashedAt != nil || !n.isFavorite { return false }
            case .folder(let id): if n.trashedAt != nil || n.folderID != id { return false }
            }
            if q.isEmpty { return true }
            return n.title.lowercased().contains(q) || n.tags.lowercased().contains(q) || n.notesIndex.lowercased().contains(q)
        }
        .sorted { a, b in
            if current == .recent { return (a.lastOpenedAt ?? .distantPast) > (b.lastOpenedAt ?? .distantPast) }
            return a.modifiedAt > b.modifiedAt
        }
    }

    private var sectionTitle: String {
        switch current {
        case .all: return L("كل الدفاتر")
        case .recent: return L("الأخيرة")
        case .favorites: return L("المفضلة")
        case .trash: return L("سلة المحذوفات")
        case .folder(let id): return folders.first { $0.uid == id }?.name ?? L("مجلد")
        }
    }

    private var detail: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if current != .trash { quickActions }
                if visible.isEmpty {
                    ContentUnavailableView(
                        current == .trash ? L("السلة فارغة") : (search.isEmpty ? L("لا توجد دفاتر هنا بعد") : L("لا نتائج")),
                        systemImage: current == .trash ? "trash" : "square.and.pencil",
                        description: Text(current == .trash ? "" : L("أنشئ سبورة أو دفترًا جديدًا، أو استورد ملف PDF لتكتب عليه."))
                    )
                    .padding(.top, 60)
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 230), spacing: 18)], spacing: 22) {
                        ForEach(Array(visible.enumerated()), id: \.element.uid) { index, rec in
                            NotebookCard(record: rec)
                                .onTapGesture { if rec.trashedAt == nil { opened = rec } }
                                .accessibilityIdentifier("notebook-card-\(index)")
                                .contextMenu { menu(rec) }
                        }
                    }
                }
            }
            .padding(22)
        }
        .background(Color(Brand.workspace))
        .navigationTitle(sectionTitle)
        .searchable(text: $search, prompt: L("ابحث في العناوين والتصنيفات والملاحظات"))
        .toolbar {
            if current == .trash {
                ToolbarItem(placement: .primaryAction) {
                    Button(role: .destructive) {
                        for n in notebooks where n.trashedAt != nil { Library.deletePermanently(ctx, n) }
                    } label: {
                        Label(L("إفراغ السلة"), systemImage: "trash.slash")
                    }
                    .disabled(visible.isEmpty)
                }
            } else {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button { importing = true } label: { Label(L("استيراد PDF"), systemImage: "square.and.arrow.down") }
                        .accessibilityIdentifier("library-import")
                    Button { showNew = true } label: { Label(L("دفتر جديد"), systemImage: "plus") }
                        .keyboardShortcut("n", modifiers: .command)
                        .accessibilityIdentifier("library-new")
                }
            }
        }
    }

    private var quickActions: some View {
        HStack(spacing: 14) {
            quick(L("سبورة جديدة"), L("ابدأ الدرس فورًا"), "rectangle.inset.filled.and.person.filled", Brand.blue, id: "quick-board") {
                let title = L("سبورة") + " " + Date().formatted(date: .abbreviated, time: .shortened)
                if let rec = Library.createNotebook(ctx, title: title, format: .wide, background: .board, folder: currentFolder) { opened = rec }
            }
            quick(L("دفتر جديد"), L("اختر المقاس والقالب"), "square.and.pencil", Brand.navy, id: "quick-notebook") { showNew = true }
            quick(L("استيراد PDF"), L("اكتب فوق ملفاتك"), "doc.richtext", Color(hex: "#C29B45"), id: "quick-import") { importing = true }
        }
    }

    private func quick(_ title: String, _ subtitle: String, _ symbol: String, _ color: Color, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.system(size: 24, weight: .semibold))
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.headline)
                    Text(subtitle).font(.caption).opacity(0.85)
                }
                Spacer(minLength: 0)
            }
            .foregroundStyle(.white)
            .padding(16)
            .frame(maxWidth: .infinity)
            .background(color, in: RoundedRectangle(cornerRadius: 16))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }

    @ViewBuilder
    private func menu(_ rec: NotebookRecord) -> some View {
        if rec.trashedAt != nil {
            Button {
                rec.trashedAt = nil
                try? ctx.save()
            } label: {
                Label(L("استعادة"), systemImage: "arrow.uturn.backward")
            }
            Button(role: .destructive) { Library.deletePermanently(ctx, rec) } label: { Label(L("حذف نهائي"), systemImage: "trash") }
        } else {
            Button {
                renameText = rec.title
                renaming = rec
            } label: {
                Label(L("إعادة التسمية"), systemImage: "pencil")
            }
            Button {
                rec.isFavorite.toggle()
                try? ctx.save()
            } label: {
                Label(rec.isFavorite ? L("إزالة من المفضلة") : L("إضافة إلى المفضلة"), systemImage: rec.isFavorite ? "star.slash" : "star")
            }
            Button {
                tagText = rec.tags
                tagging = rec
            } label: {
                Label(L("التصنيفات"), systemImage: "tag")
            }
            Menu {
                Button(L("بلا مجلد")) {
                    rec.folderID = nil
                    try? ctx.save()
                }
                ForEach(folderTree, id: \.folder.uid) { item in
                    Button(String(repeating: "  ", count: item.depth) + item.folder.name) {
                        rec.folderID = item.folder.uid
                        try? ctx.save()
                    }
                }
            } label: {
                Label(L("نقل إلى مجلد"), systemImage: "folder")
            }
            Button { Library.duplicate(ctx, rec) } label: { Label(L("تكرار"), systemImage: "plus.square.on.square") }
            Button(role: .destructive) {
                rec.trashedAt = Date()
                try? ctx.save()
            } label: {
                Label(L("نقل إلى السلة"), systemImage: "trash")
            }
        }
    }
}

struct NotebookCard: View {
    let record: NotebookRecord
    @State private var cover: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ZStack {
                Color.secondary.opacity(0.15)
                if let cover {
                    Image(uiImage: cover).resizable().scaledToFill()
                } else {
                    Image(systemName: "square.and.pencil").font(.largeTitle).foregroundStyle(.secondary)
                }
            }
            .frame(height: 140)
            .frame(maxWidth: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.secondary.opacity(0.25), lineWidth: 1))
            .overlay(alignment: .topTrailing) {
                if record.isFavorite {
                    Image(systemName: "star.fill").foregroundStyle(.yellow).padding(8)
                }
            }
            .shadow(color: .black.opacity(0.08), radius: 6, y: 3)

            Text(record.title).font(.headline).lineLimit(1)
            HStack(spacing: 6) {
                Text(verbatim: "\(record.pageCount)")
                Image(systemName: "doc.on.doc").font(.caption2)
                Text(verbatim: "·")
                Text(record.modifiedAt.formatted(date: .abbreviated, time: .shortened))
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            if !record.tags.isEmpty {
                Text(record.tags).font(.caption2).lineLimit(1).foregroundStyle(Brand.blue)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .task(id: record.modifiedAt) {
            cover = UIImage(contentsOfFile: DocumentStore.shared.coverURL(record.uid).path)
        }
    }
}

/// Title, page format and starting template of a new notebook.
struct NewNotebookSheet: View {
    var onCreate: (String, PageFormat, BackgroundSpec) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.layoutDirection) private var layoutDirection
    @State private var title = ""
    @State private var format = PageFormat.wide
    @State private var customWidth = 1920.0
    @State private var customHeight = 1080.0
    @State private var useCustom = false
    @State private var spec = BackgroundSpec()

    var body: some View {
        NavigationStack {
            Form {
                Section(L("العنوان")) {
                    TextField(L("مثال: البلاغة — الحصة 3"), text: $title)
                        .accessibilityIdentifier("new-title")
                }
                Section(L("مقاس الصفحة")) {
                    Picker(L("المقاس"), selection: $format) {
                        ForEach(PageFormat.presets) { f in Text(f.title).tag(f) }
                    }
                    .pickerStyle(.segmented)
                    .disabled(useCustom)
                    Toggle(L("مقاس مخصص"), isOn: $useCustom)
                    if useCustom {
                        HStack {
                            Text(L("العرض"))
                            TextField("1920", value: $customWidth, format: .number).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                            Text(L("الارتفاع"))
                            TextField("1080", value: $customHeight, format: .number).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                        }
                    }
                }
                Section(L("الخلفية")) {
                    Picker(L("اللون"), selection: $spec.paperHex) {
                        ForEach(PaperColor.all) { c in Text(c.title).tag(c.hex) }
                    }
                    Picker(L("القالب"), selection: $spec.kind) {
                        ForEach(PaperKind.library) { k in Text(k.title).tag(k) }
                    }
                    SpecThumb(spec: spec, size: (useCustom ? PageFormat.custom(width: customWidth, height: customHeight) : format).size)
                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.secondary.opacity(0.4), lineWidth: 1))
                        .frame(maxHeight: 220)
                        .frame(maxWidth: .infinity)
                }
            }
            .navigationTitle(L("دفتر جديد"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("إلغاء")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("إنشاء")) {
                        let f = useCustom ? PageFormat.custom(width: customWidth, height: customHeight) : format
                        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
                        onCreate(t.isEmpty ? L("دفتر بلا عنوان") : t, f, spec)
                        dismiss()
                    }
                    .accessibilityIdentifier("new-create")
                }
            }
        }
        .onAppear { spec.rtl = layoutDirection == .rightToLeft }
    }
}
