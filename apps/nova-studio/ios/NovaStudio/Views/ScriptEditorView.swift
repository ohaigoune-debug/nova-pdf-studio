import SwiftUI
import SwiftData

struct ScriptEditorView: View {
    @Bindable var script: Script
    @Environment(\.modelContext) private var context
    @Query(sort: \Project.title) private var projects: [Project]
    @State private var launch: StudioLaunch?
    @State private var showPrompterSettings = false
    @State private var prompter = PrompterSettings.defaults
    @FocusState private var bodyFocused: Bool

    private let durations: [Double?] = [nil, 30, 60, 90, 180]

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                titleCard
                recordButtons
                editorCard
                takesSection
            }
            .padding()
            .frame(maxWidth: 900)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
        .navigationTitle("محرر السكريبت")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { showPrompterSettings = true } label: { Image(systemName: "slider.horizontal.3") }
                    .accessibilityLabel("إعدادات Teleprompter")
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("تم") { bodyFocused = false }
            }
        }
        .onAppear {
            prompter = script.prompter
            if script.isNewFromClaude { script.isNewFromClaude = false; try? context.save() }
        }
        .onDisappear { Task { await SyncService.shared.syncNow() } }
        .sheet(isPresented: $showPrompterSettings) {
            NavigationStack { TeleprompterSettingsView(settings: $prompter, script: script) }
        }
        .onChange(of: prompter) { _, v in script.prompter = v; try? context.save() }
        .fullScreenCover(item: $launch) { l in RecordingStudioView(script: l.script, mode: l.mode) }
    }

    private func touch() {
        script.dirty = true
        script.updatedAt = .now
    }

    private var titleCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("عنوان السكريبت", text: $script.title)
                .font(AppFont.bold(22))
                .onChange(of: script.title) { _, _ in touch() }
            HStack(spacing: 10) {
                Menu {
                    Button("بدون مشروع") { script.project = nil; touch() }
                    ForEach(projects) { p in Button(p.title) { script.project = p; touch() } }
                } label: {
                    Label(script.project?.title ?? "بدون مشروع", systemImage: "folder").font(AppFont.medium(13))
                        .padding(.horizontal, 10).padding(.vertical, 6).background(Theme.cardRaised, in: Capsule())
                }
                Menu {
                    ForEach(durations, id: \.self) { d in
                        Button(d.map { "\(Int($0)) ثانية" } ?? "بدون مدة محددة") {
                            script.targetDuration = d
                            var p = prompter
                            p.useTargetDuration = d != nil
                            if let d { p.targetDuration = d }
                            prompter = p
                            touch()
                        }
                    }
                } label: {
                    Label(script.targetDuration.map { "الهدف \(Int($0)) ث" } ?? "مدة القراءة", systemImage: "timer").font(AppFont.medium(13))
                        .padding(.horizontal, 10).padding(.vertical, 6).background(Theme.cardRaised, in: Capsule())
                }
                Spacer()
                if script.source == "claude" { Pill(text: "من Claude", color: Color(hex: 0xD97757)) }
            }
            HStack(spacing: 16) {
                stat("\(script.wordCount)", "كلمة")
                stat(Format.duration(script.estimatedSeconds), "مدة تقديرية")
                stat("\(script.paragraphs.count)", "فقرة")
                stat("\(script.takes.count)", "محاولة")
            }
        }
        .card()
    }

    private func stat(_ v: String, _ l: String) -> some View {
        VStack(spacing: 2) {
            Text(v).font(AppFont.bold(17)).monospacedDigit()
            Text(l).font(AppFont.regular(11)).foregroundStyle(Theme.textSecondary)
        }
        .frame(maxWidth: .infinity)
    }

    private var recordButtons: some View {
        HStack(spacing: 10) {
            Button { launch = StudioLaunch(script: script, mode: .audio) } label: { Label("تسجيل صوتي", systemImage: "mic.fill") }
                .buttonStyle(PrimaryButtonStyle())
            Button { launch = StudioLaunch(script: script, mode: .video) } label: { Label("فيديو", systemImage: "video.fill") }
                .buttonStyle(PrimaryButtonStyle(color: Theme.record))
            Button { launch = StudioLaunch(script: script, mode: .practice) } label: { Label("تدريب", systemImage: "text.book.closed") }
                .buttonStyle(SecondaryButtonStyle())
        }
        .disabled(script.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    private var editorCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "نص السكريبت", systemImage: "text.alignright")
            Text("افصل بين الفقرات بسطر فارغ؛ كل فقرة يمكن الرجوع إليها أثناء التسجيل.")
                .font(AppFont.regular(12)).foregroundStyle(Theme.textSecondary)
            TextEditor(text: $script.body)
                .focused($bodyFocused)
                .font(AppFont.medium(18))
                .lineSpacing(8)
                .frame(minHeight: 320)
                .scrollContentBackground(.hidden)
                .padding(8)
                .background(Theme.background.opacity(0.6), in: RoundedRectangle(cornerRadius: 14))
                .onChange(of: script.body) { _, _ in touch() }
            SectionHeader(title: "ملاحظات الأداء", systemImage: "theatermasks")
            TextField("نبرة، حركات، ملاحظات من Claude… (لا تظهر في Teleprompter)", text: $script.notes, axis: .vertical)
                .font(AppFont.regular(15))
                .lineLimit(2...6)
                .padding(10)
                .background(Theme.background.opacity(0.6), in: RoundedRectangle(cornerRadius: 12))
                .onChange(of: script.notes) { _, _ in touch() }
        }
        .card()
    }

    private var takesSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: "المحاولات", systemImage: "record.circle")
            if script.takes.isEmpty {
                Text("لم تُسجَّل أي محاولة بعد.").font(AppFont.regular(14)).foregroundStyle(Theme.textSecondary)
            }
            ForEach(script.sortedTakes) { t in
                NavigationLink { TakeReviewView(take: t) } label: { TakeRow(take: t) }.buttonStyle(.plain)
            }
        }
        .card()
    }
}

struct TakeRow: View {
    let take: Take
    @State private var sync = SyncService.shared

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: take.isVideo ? "video.fill" : "waveform")
                .frame(width: 40, height: 40)
                .background((take.isVideo ? Theme.record : Theme.purple).opacity(0.18), in: RoundedRectangle(cornerRadius: 10))
                .foregroundStyle(take.isVideo ? Theme.record : Theme.purpleGlow)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(take.displayName).font(AppFont.semibold(15))
                    if take.approved { Pill(text: "معتمدة", color: Theme.success) }
                    if take.clippingEvents > 0 { Pill(text: "تشبّع", color: Theme.warning) }
                }
                HStack(spacing: 8) {
                    Text(Format.duration(take.duration))
                    Text(take.format.uppercased())
                    Text(Format.bytes(take.sizeBytes))
                    if let p = sync.uploadProgress[take.id] {
                        ProgressView(value: p).frame(width: 60)
                    } else {
                        Text(take.uploadState.label).foregroundStyle(take.uploadState == .failed ? Theme.record : Theme.textSecondary)
                    }
                }
                .font(AppFont.regular(12)).foregroundStyle(Theme.textSecondary)
            }
            Spacer()
            Image(systemName: "chevron.left").foregroundStyle(Theme.textSecondary)
        }
        .padding(10)
        .background(Theme.cardRaised.opacity(0.6), in: RoundedRectangle(cornerRadius: 14))
    }
}
