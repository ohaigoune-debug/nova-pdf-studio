import SwiftUI
import UIKit
import PhotosUI

/// إنشاء منشور جديد أو تعديل منشور مجدول
struct ComposerView: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss

    let editing: Post?
    let initialDate: Date?

    @State private var caption = ""
    @State private var format: PostFormat = .feed
    @State private var selectedAccounts: Set<String> = []
    @State private var publishAt = Date().addingTimeInterval(3600)
    @State private var publishNow = false

    @State private var pickerItem: PhotosPickerItem?
    @State private var preview: UIImage?
    @State private var isVideo = false
    @State private var videoDuration: Double?
    @State private var uploadedMedia: MediaItem?
    @State private var uploadProgress: Double?
    @State private var uploadTask: Task<Void, Never>?
    @State private var mediaError: String?
    @State private var isSaving = false
    @State private var formError: String?
    @FocusState private var captionFocused: Bool

    private let captionLimit = 2200

    init(editing: Post?, initialDate: Date?) {
        self.editing = editing
        self.initialDate = initialDate
    }

    private var hasInstagram: Bool { selectedAccounts.contains { $0.hasPrefix("ig:") } }
    private var isUploading: Bool { uploadProgress != nil && uploadedMedia == nil }
    private let storyMaxSeconds = 60.0
    private var storyTooLong: Bool {
        guard format == .story else { return false }
        let d = uploadedMedia?.isVideo == true ? (uploadedMedia?.duration ?? videoDuration ?? 0) : (isVideo ? videoDuration ?? 0 : 0)
        return d > storyMaxSeconds + 0.5
    }
    private var canSubmit: Bool {
        !storyTooLong && uploadedMedia != nil && !selectedAccounts.isEmpty && !isSaving && caption.count <= captionLimit
            && (publishNow || publishAt > Date().addingTimeInterval(30))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    formatSection
                    mediaSection
                    if format == .feed {
                        captionSection
                    } else {
                        Label("الستوري تُنشر بلا وصف. الفيديو حتى 60 ثانية، ويُفضَّل عموديًا 9:16.", systemImage: "info.circle")
                            .font(Theme.font(13, .semibold)).foregroundStyle(Theme.secondaryText)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if storyTooLong {
                            Label("هذا الفيديو أطول من 60 ثانية — لا يصلح ستوري", systemImage: "exclamationmark.triangle.fill")
                                .font(Theme.font(13, .semibold)).foregroundStyle(Theme.danger)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    platformsSection
                    timeSection
                    if let formError {
                        Label(formError, systemImage: "exclamationmark.triangle.fill")
                            .font(Theme.font(13, .semibold))
                            .foregroundStyle(Theme.danger)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    Button(action: submit) {
                        HStack(spacing: 10) {
                            if isSaving { ProgressView().tint(.white) }
                            Image(systemName: publishNow ? "paperplane.fill" : "paperplane")
                                .scaleEffect(x: -1) // اتجاه الطائرة مع RTL
                            Text(submitTitle)
                        }
                    }
                    .buttonStyle(PrimaryButtonStyle(enabled: canSubmit))
                    .disabled(!canSubmit)
                }
                .padding(16)
                .padding(.bottom, 30)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.background.ignoresSafeArea())
            .navigationTitle(editing == nil ? "منشور جديد" : "تعديل المنشور")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("إلغاء") { uploadTask?.cancel(); dismiss() }
                }
                ToolbarItem(placement: .keyboard) {
                    HStack { Spacer(); Button("تم") { captionFocused = false } }
                }
            }
        }
        .interactiveDismissDisabled(isUploading || isSaving)
        .onAppear(perform: load)
        .onChange(of: pickerItem) { _, item in if let item { startUpload(item) } }
    }

    private var submitTitle: String {
        if isUploading { return "جارٍ رفع الملف…" }
        if editing != nil { return publishNow ? "حفظ ونشر الآن" : "حفظ التعديلات" }
        if format == .story { return publishNow ? "انشر الستوري الآن" : "جدولة الستوري" }
        return publishNow ? "انشر الآن" : "جدولة المنشور"
    }

    // MARK: - النوع

    private var formatSection: some View {
        Picker("نوع المنشور", selection: $format.animation(.snappy)) {
            ForEach(PostFormat.allCases, id: \.self) { f in
                Label(f.title, systemImage: f.icon).tag(f)
            }
        }
        .pickerStyle(.segmented)
    }

    // MARK: - الوسائط

    private var mediaSection: some View {
        VStack(spacing: 10) {
            ZStack(alignment: .topLeading) {
                PhotosPicker(selection: $pickerItem, matching: .any(of: [.images, .videos]), preferredItemEncoding: .compatible) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Theme.card)
                        if let preview {
                            Image(uiImage: preview).resizable().scaledToFill()
                        } else if let m = uploadedMedia {
                            MediaThumb(media: m, cornerRadius: 0)
                        } else {
                            VStack(spacing: 10) {
                                Image(systemName: "photo.badge.plus")
                                    .font(.system(size: 40, weight: .light))
                                    .foregroundStyle(Theme.brandGradient)
                                Text("اختر صورة أو فيديو أو ريل")
                                    .font(Theme.font(15, .semibold)).foregroundStyle(Theme.text)
                                Text("الفيديو يُنشر ريلز على إنستغرام")
                                    .font(Theme.font(12)).foregroundStyle(Theme.secondaryText)
                            }
                        }
                    }
                    .frame(height: 260)
                    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .stroke(style: StrokeStyle(lineWidth: 1.2, dash: preview == nil && uploadedMedia == nil ? [6] : []))
                        .foregroundStyle(Theme.cardStroke))
                }
                .buttonStyle(.plain)
                .disabled(isUploading)

                if isVideo || uploadedMedia?.isVideo == true {
                    let d = videoDuration ?? uploadedMedia?.duration ?? 0
                    Label(durationText(d), systemImage: "play.fill")
                        .font(Theme.font(12, .bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(Capsule().fill(.black.opacity(0.55)))
                        .padding(12)
                }
            }

            if let p = uploadProgress, uploadedMedia == nil {
                VStack(alignment: .leading, spacing: 4) {
                    ProgressView(value: p).tint(Theme.purple)
                    Text(p < 0.05 ? "تجهيز الملف…" : p >= 0.95 ? "يُعالَج على الخادم…" : "رفع \(Int(p * 100))٪")
                        .font(Theme.font(12, .semibold)).foregroundStyle(Theme.secondaryText)
                }
            } else if uploadedMedia != nil {
                Label("الملف جاهز على الخادم", systemImage: "checkmark.circle.fill")
                    .font(Theme.font(12, .semibold)).foregroundStyle(Theme.success)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let mediaError {
                Label(mediaError, systemImage: "xmark.octagon.fill")
                    .font(Theme.font(12, .semibold)).foregroundStyle(Theme.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func durationText(_ d: Double) -> String {
        let s = Int(d.rounded())
        return String(format: "%02d:%02d", s / 60, s % 60)
    }

    private func startUpload(_ item: PhotosPickerItem) {
        uploadTask?.cancel()
        uploadedMedia = nil
        mediaError = nil
        preview = nil
        uploadProgress = 0.01
        uploadTask = Task {
            do {
                let prepared = try await MediaProcessor.prepare(item)
                await MainActor.run {
                    preview = prepared.preview
                    isVideo = prepared.isVideo
                    videoDuration = prepared.duration
                    uploadProgress = 0.05
                }
                guard let client = state.client else { return }
                let media = try await client.upload(fileURL: prepared.fileURL, filename: prepared.filename, mimeType: prepared.mimeType) { p in
                    Task { @MainActor in uploadProgress = max(0.05, p) }
                }
                try? FileManager.default.removeItem(at: prepared.fileURL)
                if Task.isCancelled { return }
                await MainActor.run { uploadedMedia = media; uploadProgress = 1 }
            } catch {
                if Task.isCancelled { return }
                await MainActor.run {
                    mediaError = error.localizedDescription
                    uploadProgress = nil
                }
            }
        }
    }

    // MARK: - الوصف

    private var captionSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionTitle(text: "وصف المنشور")
            ZStack(alignment: .topLeading) {
                if caption.isEmpty {
                    Text("اكتب وصف المنشور هنا…")
                        .font(Theme.font(15)).foregroundStyle(Theme.secondaryText.opacity(0.7))
                        .padding(.horizontal, 14).padding(.vertical, 12)
                }
                TextEditor(text: $caption)
                    .font(Theme.font(15))
                    .foregroundStyle(Theme.text)
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: 130)
                    .padding(.horizontal, 9).padding(.vertical, 4)
                    .focused($captionFocused)
            }
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.card))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.cardStroke, lineWidth: 0.6))
            HStack {
                let tags = caption.split(whereSeparator: { $0.isWhitespace }).filter { $0.hasPrefix("#") }.count
                if tags > 0 {
                    Text("\(tags)/30 وسم").foregroundStyle(tags > 30 ? Theme.danger : Theme.secondaryText)
                }
                Spacer()
                Text("\(caption.count) / \(captionLimit)")
                    .foregroundStyle(caption.count > captionLimit ? Theme.danger : Theme.secondaryText)
                    .environment(\.layoutDirection, .leftToRight)
            }
            .font(Theme.font(12, .semibold))
        }
    }

    // MARK: - المنصات

    private var platformsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionTitle(text: "النشر على")
            VStack(spacing: 0) {
                if state.activeAccounts.isEmpty {
                    Button { dismiss(); state.selectedTab = .settings } label: {
                        Label("لا توجد حسابات مرتبطة — اربطها من الإعدادات", systemImage: "link")
                            .font(Theme.font(14, .semibold))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(14)
                    }
                }
                ForEach(state.activeAccounts) { account in
                    Toggle(isOn: Binding(
                        get: { selectedAccounts.contains(account.id) },
                        set: { on in if on { selectedAccounts.insert(account.id) } else { selectedAccounts.remove(account.id) } }
                    )) {
                        HStack(spacing: 12) {
                            PlatformBadge(platform: account.platform, size: 30)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(account.platform.title).font(Theme.font(15, .bold)).foregroundStyle(Theme.text)
                                Text(account.displayName).font(Theme.font(12)).foregroundStyle(Theme.secondaryText)
                            }
                            if account.needsReconnect {
                                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.warning)
                            }
                        }
                    }
                    .tint(Theme.purple)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    if account.id != state.activeAccounts.last?.id { Divider().padding(.leading, 56) }
                }
            }
            .card()
        }
    }

    // MARK: - الموعد

    private var timeSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionTitle(text: "موعد النشر")
            VStack(spacing: 0) {
                Toggle(isOn: $publishNow.animation(.snappy)) {
                    Label("انشر فورًا", systemImage: "bolt.fill").font(Theme.font(15, .semibold)).foregroundStyle(Theme.text)
                }
                .tint(Theme.purple)
                .padding(.horizontal, 14).padding(.vertical, 10)
                if !publishNow {
                    Divider()
                    DatePicker(selection: $publishAt, in: Date()..., displayedComponents: .date) {
                        Label("التاريخ", systemImage: "calendar").font(Theme.font(15, .semibold)).foregroundStyle(Theme.text)
                    }
                    .padding(.horizontal, 14).padding(.vertical, 8)
                    Divider()
                    DatePicker(selection: $publishAt, displayedComponents: .hourAndMinute) {
                        Label("الساعة", systemImage: "clock").font(Theme.font(15, .semibold)).foregroundStyle(Theme.text)
                    }
                    .padding(.horizontal, 14).padding(.vertical, 8)
                    Divider()
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            quick("بعد ساعة") { Date().addingTimeInterval(3600) }
                            quick("اليوم 20:00") { at(hour: 20, dayOffset: 0) }
                            quick("غدًا 08:00") { at(hour: 8, dayOffset: 1) }
                            quick("غدًا 20:00") { at(hour: 20, dayOffset: 1) }
                        }
                        .padding(.horizontal, 14).padding(.vertical, 10)
                    }
                }
            }
            .card()
            if !publishNow {
                Text("يُنشر \(Formatters.relative.localizedString(for: publishAt, relativeTo: Date())) — حتى لو كان الهاتف مغلقًا.")
                    .font(Theme.font(12)).foregroundStyle(Theme.secondaryText)
            }
        }
    }

    private func quick(_ title: String, _ date: @escaping () -> Date) -> some View {
        Button { withAnimation(.snappy) { publishAt = date() } } label: {
            Text(title).font(Theme.font(13, .semibold))
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(Capsule().fill(Theme.tint.opacity(0.12)))
        }
        .buttonStyle(.plain)
        .foregroundStyle(Theme.tint)
    }

    private func at(hour: Int, dayOffset: Int) -> Date {
        let cal = Calendar.current
        let day = cal.date(byAdding: .day, value: dayOffset, to: Date())!
        let d = cal.date(bySettingHour: hour, minute: 0, second: 0, of: day)!
        return d > Date() ? d : cal.date(byAdding: .day, value: 1, to: d)!
    }

    // MARK: - التحميل والحفظ

    private func load() {
        if let p = editing {
            caption = p.caption
            format = p.format
            selectedAccounts = Set(p.targets.map(\.accountId))
            publishAt = max(p.publishAt, Date().addingTimeInterval(300))
            uploadedMedia = p.media?.url != nil ? p.media : nil
            if uploadedMedia == nil { mediaError = "الملف الأصلي لم يعد على الخادم — اختر الملف من جديد" }
        } else {
            selectedAccounts = Set(state.activeAccounts.filter { !$0.needsReconnect }.map(\.id))
            if let d = initialDate {
                let cal = Calendar.current
                let candidate = cal.date(bySettingHour: 20, minute: 0, second: 0, of: d) ?? d
                publishAt = candidate > Date() ? candidate : Date().addingTimeInterval(3600)
            } else {
                let next = Calendar.current.nextDate(after: Date().addingTimeInterval(3000), matching: DateComponents(minute: 0), matchingPolicy: .nextTime)
                publishAt = next ?? Date().addingTimeInterval(3600)
            }
        }
    }

    private func submit() {
        guard let client = state.client, let media = uploadedMedia else { return }
        if format == .feed && hasInstagram && caption.split(whereSeparator: { $0.isWhitespace }).filter({ $0.hasPrefix("#") }).count > 30 {
            formError = "إنستغرام يسمح بـ 30 وسمًا على الأكثر"
            return
        }
        isSaving = true
        formError = nil
        let input = PostInput(caption: format == .story ? "" : caption, mediaId: media.id, accountIds: Array(selectedAccounts),
                              publishAt: publishAt, publishNow: publishNow, format: format)
        Task {
            do {
                let saved = editing == nil ? try await client.createPost(input) : try await client.updatePost(editing!.id, input)
                await MainActor.run {
                    state.upsert(saved)
                    state.show(publishNow ? "جارٍ النشر الآن…" : "تمت الجدولة ✓")
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    dismiss()
                }
            } catch {
                await MainActor.run { formError = error.localizedDescription; isSaving = false }
            }
        }
    }
}
