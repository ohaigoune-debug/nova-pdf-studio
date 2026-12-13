import SwiftUI

struct TeleprompterSettingsView: View {
    @Binding var settings: PrompterSettings
    var script: Script?
    /// Measured text height (points) when opened from the studio; used to show the resulting speed.
    var contentHeight: CGFloat = 0
    @Environment(\.dismiss) private var dismiss
    @State private var savedDefault = false

    private let durations: [Double] = [30, 60, 90, 180]

    var body: some View {
        Form {
            Section {
                Toggle("تحديد مدة القراءة", isOn: $settings.useTargetDuration)
                if settings.useTargetDuration {
                    Picker("المدة", selection: $settings.targetDuration) {
                        ForEach(durations, id: \.self) { Text("\(Int($0)) ث").tag($0) }
                        if !durations.contains(settings.targetDuration) { Text("\(Int(settings.targetDuration)) ث").tag(settings.targetDuration) }
                    }
                    .pickerStyle(.segmented)
                    Stepper("مدة مخصصة: \(Format.duration(settings.targetDuration))", value: $settings.targetDuration, in: 10...1800, step: 5)
                    if contentHeight > 0 {
                        Text("السرعة المحسوبة: \(Int(TeleprompterEngine.speed(forContentHeight: contentHeight, duration: settings.targetDuration))) نقطة/ث")
                            .font(AppFont.regular(13)).foregroundStyle(Theme.textSecondary)
                    }
                } else {
                    sliderRow("سرعة الصعود", value: $settings.speed, range: 5...300, step: 1, format: { "\(Int($0))" })
                }
                if let script {
                    Text("\(script.wordCount) كلمة · المدة التقديرية \(Format.duration(script.estimatedSeconds))")
                        .font(AppFont.regular(13)).foregroundStyle(Theme.textSecondary)
                }
            } header: { header("الحركة", "speedometer") }

            Section {
                Picker("العد التنازلي", selection: $settings.countdown) {
                    Text("بدون").tag(0); Text("3 ث").tag(3); Text("5 ث").tag(5); Text("10 ث").tag(10)
                }
                .pickerStyle(.segmented)
            } header: { header("زمن الظهور", "timer") }

            Section {
                HStack {
                    Text("حجم الخط")
                    Spacer()
                    Button("A-") { settings.fontSize = max(16, settings.fontSize - 2) }.buttonStyle(.bordered)
                    Text("\(Int(settings.fontSize))").monospacedDigit().frame(minWidth: 30)
                    Button("A+") { settings.fontSize = min(96, settings.fontSize + 2) }.buttonStyle(.bordered)
                }
                ColorPicker("لون النص", selection: colorBinding(\.textColorHex, fallback: Theme.text), supportsOpacity: false)
                ColorPicker("لون السطر الحالي", selection: colorBinding(\.highlightColorHex, fallback: Theme.highlight), supportsOpacity: false)
                sliderRow("تباعد الأسطر", value: $settings.lineSpacing, range: 0...40, step: 1, format: { "\(Int($0))" })
                sliderRow("شفافية الخلفية", value: $settings.backgroundOpacity, range: 0...1, step: 0.05, format: { "\(Int($0 * 100))٪" })
                Toggle("تمييز السطر الجاري قراءته", isOn: $settings.highlightCurrentLine)
            } header: { header("المظهر", "textformat.size") }

            Section {
                sliderRow("عرض النص", value: $settings.textWidth, range: 0.4...1, step: 0.02, format: { "\(Int($0 * 100))٪" })
                Picker("محاذاة النص", selection: $settings.alignment) {
                    Image(systemName: "text.alignright").tag(0)
                    Image(systemName: "text.aligncenter").tag(1)
                    Image(systemName: "text.alignleft").tag(2)
                }
                .pickerStyle(.segmented)
                sliderRow("موضع سطر القراءة", value: $settings.readingLine, range: 0.05...0.7, step: 0.01, format: { "\(Int($0 * 100))٪" })
                Toggle("النص قريب من عدسة الكاميرا (أعلى الشاشة)", isOn: $settings.panelAtTop)
                sliderRow("ارتفاع لوحة النص (فيديو)", value: $settings.panelHeight, range: 0.25...0.9, step: 0.01, format: { "\(Int($0 * 100))٪" })
                Toggle(isOn: $settings.safeMargin) {
                    VStack(alignment: .leading) {
                        Text("هامش وأمان")
                        Text("إبقاء النص داخل منطقة آمنة").font(AppFont.regular(12)).foregroundStyle(Theme.textSecondary)
                    }
                }
            } header: { header("موضع النص", "rectangle.and.text.magnifyingglass") }

            Section {
                Toggle("عكس النص (لأجهزة Teleprompter الخارجية)", isOn: $settings.mirrored)
                Toggle(isOn: $settings.smartScroll) {
                    VStack(alignment: .leading) {
                        Text("التمرير الذكي (تجريبي)")
                        Text("يتابع صوتك ويحرك النص حسب الكلمات المقروءة — في وضع التدريب").font(AppFont.regular(12)).foregroundStyle(Theme.textSecondary)
                    }
                }
            } header: { header("متقدم", "wand.and.stars") }

            Section {
                Button(savedDefault ? "حُفظت كإعدادات افتراضية ✓" : "حفظ كإعدادات افتراضية لكل السكريبتات") {
                    PrompterSettings.globalDefault = settings
                    savedDefault = true
                }
                Button("استعادة الافتراضي", role: .destructive) { settings = PrompterSettings.globalDefault }
            }
        }
        .font(AppFont.regular(15))
        .scrollContentBackground(.hidden)
        .screenBackground()
        .navigationTitle("التحكم في السكريبت")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("تم") { dismiss() } } }
    }

    private func header(_ t: String, _ icon: String) -> some View {
        Label(t, systemImage: icon).font(AppFont.semibold(13)).foregroundStyle(Theme.purpleGlow)
    }

    private func sliderRow(_ title: String, value: Binding<Double>, range: ClosedRange<Double>, step: Double, format: @escaping (Double) -> String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title)
                Spacer()
                Text(format(value.wrappedValue)).font(AppFont.medium(13)).monospacedDigit()
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Theme.cardRaised, in: RoundedRectangle(cornerRadius: 8))
            }
            Slider(value: value, in: range, step: step)
        }
    }

    private func colorBinding(_ key: WritableKeyPath<PrompterSettings, String>, fallback: Color) -> Binding<Color> {
        Binding(
            get: { Color(hexString: settings[keyPath: key]) ?? fallback },
            set: { settings[keyPath: key] = $0.hexString }
        )
    }
}
