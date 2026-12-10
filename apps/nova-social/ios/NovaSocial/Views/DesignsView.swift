import SwiftUI

/// صندوق التصاميم: صور يرسمها ChatGPT ويراجعها Claude، والمالك يعتمد أو يرفض
struct DesignsView: View {
    @Environment(AppState.self) private var state
    @State private var filter: DesignStatus? = .pending
    @State private var designs: [Design] = []
    @State private var loading = false
    @State private var selected: Design?

    private let columns = [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                filterBar
                if designs.isEmpty && !loading {
                    VStack(spacing: 10) {
                        Image(systemName: "paintpalette")
                            .font(.system(size: 44, weight: .light))
                            .foregroundStyle(Theme.brandGradient)
                        Text(filter == .pending ? "لا توجد تصاميم بانتظار المراجعة" : "لا توجد تصاميم هنا")
                            .font(Theme.font(15, .semibold)).foregroundStyle(Theme.text)
                        Text("التصاميم التي يرسمها ChatGPT أو تُستورد من Drive تظهر هنا، ويراجعها Claude قبل الجدولة.")
                            .font(Theme.font(13)).foregroundStyle(Theme.secondaryText)
                            .multilineTextAlignment(.center)
                    }
                    .padding(.top, 60).padding(.horizontal, 24)
                }
                LazyVGrid(columns: columns, spacing: 12) {
                    ForEach(designs) { d in
                        Button { selected = d } label: { DesignCard(design: d) }
                            .buttonStyle(.plain)
                    }
                }
            }
            .padding(16)
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle("التصاميم")
        .refreshable { await load() }
        .task(id: filter) { await load() }
        .overlay { if loading && designs.isEmpty { ProgressView() } }
        .sheet(item: $selected) { d in
            DesignDetailView(design: d) { updated in
                if let updated, let i = designs.firstIndex(where: { $0.id == updated.id }) {
                    if filter == nil || filter == updated.status { designs[i] = updated } else { designs.remove(at: i) }
                } else if updated == nil {
                    designs.removeAll { $0.id == d.id }
                }
            }
        }
    }

    private var filterBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip("بانتظار المراجعة", .pending)
                chip("معتمدة", .approved)
                chip("مُجدولة", .used)
                chip("مرفوضة", .rejected)
                chip("الكل", nil)
            }
        }
    }

    private func chip(_ title: String, _ value: DesignStatus?) -> some View {
        Button { withAnimation(.snappy) { filter = value } } label: {
            Text(title).font(Theme.font(13, .semibold))
                .padding(.horizontal, 14).padding(.vertical, 7)
                .background(Capsule().fill(filter == value ? Theme.tint : Theme.tint.opacity(0.12)))
                .foregroundStyle(filter == value ? .white : Theme.tint)
        }
        .buttonStyle(.plain)
    }

    private func load() async {
        guard let client = state.client else { return }
        loading = true
        defer { loading = false }
        do { designs = try await client.designs(status: filter?.rawValue ?? "all") }
        catch { state.errorMessage = error.localizedDescription }
    }
}

struct DesignCard: View {
    let design: Design

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            MediaThumb(media: design.media)
                .aspectRatio(4.0 / 5.0, contentMode: .fit)
            Text(design.name)
                .font(Theme.font(13, .bold)).foregroundStyle(Theme.text)
                .lineLimit(1)
            HStack(spacing: 6) {
                DesignStatusPill(status: design.status)
                Spacer()
                Text(design.sourceTitle).font(Theme.font(11, .semibold)).foregroundStyle(Theme.secondaryText)
            }
        }
        .padding(8)
        .card()
    }
}

struct DesignStatusPill: View {
    let status: DesignStatus

    private var color: Color {
        switch status {
        case .pending: return Theme.warning
        case .approved: return Theme.success
        case .rejected: return Theme.danger
        case .used: return Theme.tint
        }
    }

    var body: some View {
        Text(status.title)
            .font(Theme.font(11, .bold))
            .foregroundStyle(color)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(color.opacity(0.14)))
    }
}

struct DesignDetailView: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    let design: Design
    /// تُستدعى بالتصميم المحدَّث، أو بـ nil عند الحذف
    var onChange: (Design?) -> Void

    @State private var note = ""
    @State private var busy = false
    @State private var confirmDelete = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let s = design.media?.url ?? design.media?.thumbnailUrl, let url = URL(string: s) {
                        AsyncImage(url: url) { phase in
                            switch phase {
                            case .success(let img): img.resizable().scaledToFit()
                            case .failure: Image(systemName: "photo").font(.largeTitle).foregroundStyle(Theme.secondaryText)
                            default: ProgressView().frame(height: 300)
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                    }
                    HStack {
                        Text(design.name).font(Theme.font(17, .bold)).foregroundStyle(Theme.text)
                        Spacer()
                        DesignStatusPill(status: design.status)
                    }
                    if let n = design.note, !n.isEmpty {
                        Label(n, systemImage: "text.bubble")
                            .font(Theme.font(14)).foregroundStyle(Theme.secondaryText)
                    }
                    if let m = design.media, let w = m.width, let h = m.height {
                        Text("\(design.sourceTitle) · \(w)×\(h)")
                            .font(Theme.font(12, .semibold)).foregroundStyle(Theme.secondaryText)
                            .environment(\.layoutDirection, .leftToRight)
                    }
                    TextField("ملاحظة (سبب الرفض أو تعليمات للرسّام)", text: $note, axis: .vertical)
                        .font(Theme.font(15))
                        .lineLimit(2...5)
                        .padding(12)
                        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.card))
                    HStack(spacing: 10) {
                        Button { update("approved") } label: {
                            Label("اعتماد", systemImage: "checkmark.seal.fill").frame(maxWidth: .infinity)
                        }
                        .buttonStyle(PrimaryButtonStyle(enabled: !busy))
                        Button { update("rejected") } label: {
                            Label("رفض", systemImage: "xmark.circle.fill").frame(maxWidth: .infinity)
                                .font(Theme.font(16, .bold))
                                .padding(.vertical, 14)
                                .foregroundStyle(Theme.danger)
                                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.danger.opacity(0.12)))
                        }
                        .buttonStyle(.plain)
                    }
                    .disabled(busy || design.status == .used)
                    Button(role: .destructive) { confirmDelete = true } label: {
                        Label("حذف التصميم", systemImage: "trash").font(Theme.font(14, .semibold))
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 6)
                }
                .padding(16)
            }
            .background(Theme.background.ignoresSafeArea())
            .navigationTitle("مراجعة التصميم")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("إغلاق") { dismiss() } } }
            .confirmationDialog("حذف هذا التصميم نهائيًا من الخادم؟", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("حذف", role: .destructive) { remove() }
            }
        }
    }

    private func update(_ status: String) {
        guard let client = state.client else { return }
        busy = true
        Task {
            do {
                let d = try await client.updateDesign(design.id, DesignUpdate(status: status, note: note.isEmpty ? nil : note))
                await MainActor.run {
                    onChange(d)
                    state.show(status == "approved" ? "اعتُمد التصميم ✓" : "رُفض التصميم")
                    dismiss()
                }
            } catch {
                await MainActor.run { state.errorMessage = error.localizedDescription; busy = false }
            }
        }
    }

    private func remove() {
        guard let client = state.client else { return }
        busy = true
        Task {
            do {
                try await client.deleteDesign(design.id)
                await MainActor.run { onChange(nil); dismiss() }
            } catch {
                await MainActor.run { state.errorMessage = error.localizedDescription; busy = false }
            }
        }
    }
}
