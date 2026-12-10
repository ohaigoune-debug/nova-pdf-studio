import SwiftUI

/// الاتصال الأول بالخادم الخاص (عنوان + مفتاح دخول)
struct OnboardingView: View {
    @Environment(AppState.self) private var state
    @State private var url = "https://social.madrasadz.com"
    @State private var token = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(hex: 0x0F2544), Color(hex: 0x1E1150)], startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
            ScrollView {
                VStack(spacing: 26) {
                    Image("Logo")
                        .resizable().scaledToFit()
                        .frame(width: 120, height: 120)
                        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
                        .shadow(color: Theme.purple.opacity(0.5), radius: 24, y: 10)
                        .padding(.top, 50)
                    VStack(spacing: 6) {
                        (Text("Nova ").foregroundStyle(.white) + Text("Social").foregroundStyle(Theme.lilac))
                            .font(.system(size: 38, weight: .bold, design: .rounded))
                            .environment(\.layoutDirection, .leftToRight)
                        Text("جدولة ونشر منشوراتك بسهولة\nعلى فيسبوك وإنستغرام")
                            .font(Theme.font(16, .semibold))
                            .foregroundStyle(.white.opacity(0.8))
                            .multilineTextAlignment(.center)
                    }

                    VStack(spacing: 14) {
                        field("عنوان الخادم", systemImage: "server.rack") {
                            TextField("https://…", text: $url)
                                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                                .environment(\.layoutDirection, .leftToRight)
                        }
                        field("مفتاح الدخول", systemImage: "key.fill") {
                            SecureField("الصق المفتاح هنا", text: $token)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                        if let error {
                            Label(error, systemImage: "exclamationmark.triangle.fill")
                                .font(Theme.font(13, .semibold)).foregroundStyle(Color(hex: 0xFCA5A5))
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        Button(action: connect) {
                            HStack { if busy { ProgressView().tint(.white) }; Text("اتصال") }
                        }
                        .buttonStyle(PrimaryButtonStyle(enabled: !busy && !token.isEmpty))
                        .disabled(busy || token.isEmpty)
                    }
                    .padding(20)
                    .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(.white.opacity(0.08)))
                    .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).stroke(.white.opacity(0.12)))

                    Text("المفتاح يُحفظ في سلسلة مفاتيح الآيفون فقط.")
                        .font(Theme.font(12)).foregroundStyle(.white.opacity(0.55))
                }
                .padding(.horizontal, 22)
            }
        }
        .preferredColorScheme(.dark)
    }

    private func field<Content: View>(_ title: String, systemImage: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title, systemImage: systemImage).font(Theme.font(13, .semibold)).foregroundStyle(.white.opacity(0.75))
            content()
                .font(Theme.font(15))
                .foregroundStyle(.white)
                .padding(.horizontal, 14).frame(height: 50)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(.white.opacity(0.1)))
        }
    }

    private func connect() {
        busy = true; error = nil
        Task {
            do { try await state.configure(url: url, token: token) }
            catch { self.error = error.localizedDescription }
            busy = false
        }
    }
}
