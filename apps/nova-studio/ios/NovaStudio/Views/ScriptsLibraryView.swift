import SwiftUI
import SwiftData
import UniformTypeIdentifiers

struct ScriptsLibraryView: View {
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<Script> { !$0.deletedLocally }, sort: \Script.updatedAt, order: .reverse) private var scripts: [Script]
    @Query(sort: \Project.updatedAt, order: .reverse) private var projects: [Project]
    @State private var query = ""
    @State private var folder: UUID?? = .none   // nil = all, .some(nil) = no project
    @State private var importing = false
    @State private var newProjectName = ""
    @State private var askingProject = false
    @State private var openScript: Script?
    @State private var importError: String?

    private var filtered: [Script] {
        scripts.filter { s in
            let inFolder: Bool
            switch folder {
            case .none: inFolder = true
            case .some(.none): inFolder = s.project == nil
            case .some(.some(let id)): inFolder = s.project?.id == id
            }
            return inFolder && (query.isEmpty || s.title.localizedStandardContains(query) || s.body.localizedStandardContains(query))
        }
    }

    var body: some View {
        List {
            Section {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        chip("الكل", selected: folder == .none) { folder = .none }
                        chip("بدون مشروع", selected: folder == .some(.none)) { folder = .some(.none) }
                        ForEach(projects) { p in
                            chip("\(p.title) (\(p.scripts.filter { !$0.deletedLocally }.count))", selected: folder == .some(.some(p.id))) { folder = .some(.some(p.id)) }
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))

            if filtered.isEmpty {
                ContentUnavailableView("لا توجد سكريبتات", systemImage: "doc.text", description: Text("أنشئ سكريبتًا أو استورد ملف TXT / Markdown، أو اطلب من Claude إرساله."))
                    .listRowBackground(Color.clear)
            }
            ForEach(filtered) { s in
                NavigationLink(value: s) { ScriptRow(script: s) }
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 5, leading: 16, bottom: 5, trailing: 16))
                    .swipeActions {
                        Button(role: .destructive) { delete(s) } label: { Label("حذف", systemImage: "trash") }
                    }
                    .contextMenu {
                        Menu("نقل إلى مشروع") {
                            Button("بدون مشروع") { move(s, to: nil) }
                            ForEach(projects) { p in Button(p.title) { move(s, to: p) } }
                        }
                        Button("نسخ السكريبت") { duplicate(s) }
                        Button("حذف", role: .destructive) { delete(s) }
                    }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .screenBackground()
        .navigationTitle("السكريبتات")
        .navigationDestination(for: Script.self) { ScriptEditorView(script: $0) }
        .navigationDestination(item: $openScript) { ScriptEditorView(script: $0) }
        .searchable(text: $query, prompt: "ابحث بالعنوان أو النص")
        .refreshable { await SyncService.shared.syncNow() }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button { newScript() } label: { Label("سكريبت جديد", systemImage: "square.and.pencil") }
                    Button { importing = true } label: { Label("استيراد TXT / Markdown", systemImage: "square.and.arrow.down") }
                    Button { askingProject = true } label: { Label("مشروع / مجلد جديد", systemImage: "folder.badge.plus") }
                } label: {
                    Image(systemName: "plus").font(.system(size: 16, weight: .bold))
                        .frame(width: 34, height: 34).background(Theme.purple, in: RoundedRectangle(cornerRadius: 10)).foregroundStyle(.white)
                }
                .accessibilityLabel("إضافة")
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.plainText, .utf8PlainText, UTType(filenameExtension: "md") ?? .plainText, UTType(filenameExtension: "markdown") ?? .plainText], allowsMultipleSelection: true) { result in
            importFiles(result)
        }
        .alert("مشروع جديد", isPresented: $askingProject) {
            TextField("اسم المشروع", text: $newProjectName)
            Button("إنشاء") {
                let name = newProjectName.trimmingCharacters(in: .whitespaces)
                guard !name.isEmpty else { return }
                let p = Project(title: name)
                context.insert(p)
                try? context.save()
                folder = .some(.some(p.id))
                newProjectName = ""
                Task { await SyncService.shared.syncNow() }
            }
            Button("إلغاء", role: .cancel) { newProjectName = "" }
        }
        .alert("تعذّر الاستيراد", isPresented: Binding(get: { importError != nil }, set: { if !$0 { importError = nil } })) {
            Button("حسنًا", role: .cancel) {}
        } message: { Text(importError ?? "") }
    }

    private func chip(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(AppFont.medium(13)).lineLimit(1)
                .padding(.horizontal, 14).padding(.vertical, 8)
                .background(selected ? Theme.purple : Theme.card, in: Capsule())
                .overlay(Capsule().stroke(Theme.stroke))
                .foregroundStyle(selected ? .white : Theme.text)
        }
        .buttonStyle(.plain)
    }

    private var selectedProject: Project? {
        if case .some(.some(let id)) = folder { return projects.first { $0.id == id } }
        return nil
    }

    private func newScript() {
        let s = Script(title: "سكريبت جديد", body: "", project: selectedProject)
        context.insert(s)
        try? context.save()
        openScript = s
    }

    private func importFiles(_ result: Result<[URL], Error>) {
        switch result {
        case .failure(let e): importError = e.localizedDescription
        case .success(let urls):
            var last: Script?
            for url in urls {
                let access = url.startAccessingSecurityScopedResource()
                defer { if access { url.stopAccessingSecurityScopedResource() } }
                guard let data = try? Data(contentsOf: url) else { importError = "تعذّرت قراءة \(url.lastPathComponent)"; continue }
                let raw = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .windowsCP1256) ?? ""
                let text = url.pathExtension.lowercased().hasPrefix("m") ? TextStats.cleanImported(raw) : raw.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { importError = "الملف \(url.lastPathComponent) فارغ"; continue }
                let s = Script(title: url.deletingPathExtension().lastPathComponent, body: text, project: selectedProject)
                context.insert(s)
                last = s
            }
            try? context.save()
            Task { await SyncService.shared.syncNow() }
            if urls.count == 1, let last { openScript = last }
        }
    }

    private func delete(_ s: Script) {
        s.deletedLocally = true
        s.dirty = true
        try? context.save()
        Task { await SyncService.shared.syncNow() }
    }

    private func move(_ s: Script, to p: Project?) {
        s.project = p
        s.dirty = true
        s.updatedAt = .now
        try? context.save()
    }

    private func duplicate(_ s: Script) {
        let c = Script(title: s.title + " (نسخة)", body: s.body, notes: s.notes, targetDuration: s.targetDuration, project: s.project)
        c.prompterData = s.prompterData
        context.insert(c)
        try? context.save()
    }
}

extension String.Encoding {
    static let windowsCP1256 = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(CFStringEncodings.windowsArabic.rawValue)))
}
