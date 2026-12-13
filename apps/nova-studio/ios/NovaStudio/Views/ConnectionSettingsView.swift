import SwiftUI
import AVFoundation

struct ConnectionSettingsView: View {
    @State private var sync = SyncService.shared
    @State private var url = SyncService.shared.serverURL
    @State private var token = SyncService.shared.token
    @State private var testResult: String?
    @State private var testing = false
    @State private var copied = false
    @State private var inputs: [AVAudioSessionPortDescription] = []
    @AppStorage("video.quality") private var qualityRaw = VideoQuality.hd1080.rawValue
    @AppStorage("audio.format") private var audioFormatRaw = AudioFormatChoice.wav.rawValue
    @AppStorage("audio.preferredInput") private var preferredInput = ""
    @State private var uploadAll = SyncService.shared.uploadAllTakes

    var body: some View {
        Form {
            Section {
                TextField("https://studio.madrasadz.com", text: $url)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .environment(\.layoutDirection, .leftToRight)
                SecureField("مفتاح التطبيق (APP_TOKEN)", text: $token)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .environment(\.layoutDirection, .leftToRight)
                Button {
                    sync.serverURL = url
                    sync.token = token
                    Task {
                        testing = true
                        defer { testing = false }
                        switch await sync.testConnection() {
                        case .success(let s): testResult = s; await sync.syncNow()
                        case .failure(let e): testResult = "✗ " + e.localizedDescription
                        }
                    }
                } label: {
                    HStack { Text("حفظ واختبار الاتصال"); Spacer(); if testing { ProgressView() } }
                }
                .disabled(url.isEmpty || token.isEmpty)
                if let testResult { Text(testResult).font(AppFont.medium(13)).foregroundStyle(testResult.hasPrefix("✗") ? Theme.record : Theme.success) }
                if !url.isEmpty, !url.lowercased().hasPrefix("https://") {
                    Text("يجب أن يبدأ العنوان بـ https://").font(AppFont.regular(12)).foregroundStyle(Theme.warning)
                }
            } header: { header("الخادم", "server.rack") }

            Section {
                HStack {
                    Text("آخر مزامنة")
                    Spacer()
                    Text(sync.lastSync.map { Format.relative.localizedString(for: $0, relativeTo: .now) } ?? "—").foregroundStyle(Theme.textSecondary)
                }
                if let e = sync.lastError { Text(e).font(AppFont.regular(12)).foregroundStyle(Theme.record) }
                Button("مزامنة الآن") { Task { await sync.syncNow() } }.disabled(!sync.isConfigured || sync.isSyncing)
                Toggle("رفع كل المحاولات (وليس المعتمدة فقط)", isOn: $uploadAll)
                    .onChange(of: uploadAll) { _, v in sync.uploadAllTakes = v }
            } header: { header("المزامنة", "arrow.triangle.2.circlepath") }

            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text("رابط موصل Claude (Custom connector):").font(AppFont.medium(13))
                    HStack {
                        Text(sync.mcpURL.isEmpty ? "أدخل عنوان الخادم أولًا" : sync.mcpURL)
                            .font(.system(size: 13, design: .monospaced)).textSelection(.enabled)
                            .environment(\.layoutDirection, .leftToRight)
                        Spacer()
                        if !sync.mcpURL.isEmpty {
                            Button(copied ? "نُسخ ✓" : "نسخ") { UIPasteboard.general.string = sync.mcpURL; copied = true }
                        }
                    }
                }
                Text("في Claude: الإعدادات ← Connectors ← Add custom connector ← الصق الرابط ← Connect، ثم اكتب كلمة مرور المالك في صفحة Nova Studio. بعدها يستطيع Claude إرسال السكريبتات واسترجاع تسجيلاتك المعتمدة وإعادة الريلز إلى هذا التطبيق.")
                    .font(AppFont.regular(12)).foregroundStyle(Theme.textSecondary)
            } header: { header("Claude و MCP", "sparkles") }

            Section {
                Picker("جودة الفيديو", selection: $qualityRaw) {
                    ForEach(VideoQuality.allCases) { Text($0.rawValue).tag($0.rawValue) }
                }
                .pickerStyle(.segmented)
                Text("تُستعمل 4K إن كانت الكاميرا تدعمها، وإلا 1080p تلقائيًا.").font(AppFont.regular(12)).foregroundStyle(Theme.textSecondary)
                Picker("صيغة الصوت", selection: $audioFormatRaw) {
                    ForEach(AudioFormatChoice.allCases) { Text($0.label).tag($0.rawValue) }
                }
                Picker("الميكروفون", selection: $preferredInput) {
                    Text("تلقائي").tag("")
                    ForEach(inputs, id: \.uid) { Text($0.portName).tag($0.uid) }
                }
                .onChange(of: preferredInput) { _, uid in AudioSessionManager.select(inputs.first { $0.uid == uid }) }
                HStack { Text("معدل العينة الحالي"); Spacer(); Text("\(Int(AudioSessionManager.sampleRate / 1000)) kHz").foregroundStyle(Theme.textSecondary) }
            } header: { header("التسجيل", "mic") }

            Section {
                Link("سياسة الخصوصية", destination: URL(string: (sync.serverURL.isEmpty ? "https://studio.madrasadz.com" : sync.serverURL) + "/privacy")!)
                HStack { Text("الإصدار"); Spacer(); Text(appVersion).foregroundStyle(Theme.textSecondary) }
            } header: { header("حول", "info.circle") }
        }
        .font(AppFont.regular(15))
        .scrollContentBackground(.hidden)
        .screenBackground()
        .navigationTitle("الإعدادات والاتصال")
        .task {
            try? AVAudioSession.sharedInstance().setCategory(.playAndRecord, options: [.allowBluetooth])
            inputs = AudioSessionManager.inputs
        }
    }

    private var appVersion: String {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        let b = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "?"
        return "\(v) (\(b))"
    }

    private func header(_ t: String, _ icon: String) -> some View {
        Label(t, systemImage: icon).font(AppFont.semibold(13)).foregroundStyle(Theme.purpleGlow)
    }
}
