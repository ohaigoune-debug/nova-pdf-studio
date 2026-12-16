import SwiftUI

struct RootView: View {
    @EnvironmentObject var session: Session

    var body: some View {
        Group {
            if !session.isLoggedIn {
                LoginView()
            } else if !session.unlocked {
                LockView()
            } else {
                MainTabs()
            }
        }
        .animation(.easeInOut, value: session.isLoggedIn)
        .animation(.easeInOut, value: session.unlocked)
    }
}

struct MainTabs: View {
    var body: some View {
        TabView {
            DashboardView().tabItem { Label("الرئيسية", systemImage: "house.fill") }
            InboxView().tabItem { Label("المحادثات", systemImage: "bubble.left.and.bubble.right.fill") }
            TeacherView().tabItem { Label("الأستاذ الذكي", systemImage: "graduationcap.fill") }
            ApprovalsView().tabItem { Label("الموافقات", systemImage: "checkmark.shield.fill") }
            SettingsView().tabItem { Label("الإعدادات", systemImage: "gearshape.fill") }
        }
    }
}

struct BrandHeader: View {
    var body: some View {
        VStack(spacing: 10) {
            ZStack {
                Circle().fill(Theme.goldGradient).frame(width: 84, height: 84)
                Image(systemName: "sparkles").font(.system(size: 36, weight: .bold)).foregroundStyle(Theme.navy)
            }
            Text("NOVA AGENT").font(Theme.font(28, .bold)).foregroundStyle(Theme.gold)
            Text("الموظف الرقمي لمنصة مدرسة").font(Theme.font(15)).foregroundStyle(Theme.ivory.opacity(0.85))
        }
    }
}

struct LoginView: View {
    @EnvironmentObject var session: Session
    @State private var password = ""
    @State private var busy = false

    var body: some View {
        ZStack {
            Theme.navyGradient.ignoresSafeArea()
            VStack(spacing: 24) {
                Spacer()
                BrandHeader()
                VStack(spacing: 12) {
                    SecureField("كلمة سر المالك", text: $password)
                        .textContentType(.password)
                        .padding(14)
                        .background(Color.white.opacity(0.95), in: RoundedRectangle(cornerRadius: 12))
                        .foregroundStyle(Theme.navy)
                    if let e = session.error { ErrorBanner(message: e) }
                    Button {
                        busy = true
                        Task {
                            await session.login(password: password)
                            busy = false
                        }
                    } label: {
                        HStack {
                            if busy { ProgressView().tint(Theme.navy) }
                            Text("دخول").font(Theme.font(17, .bold))
                        }
                        .frame(maxWidth: .infinity)
                        .padding(14)
                        .background(Theme.goldGradient, in: RoundedRectangle(cornerRadius: 12))
                        .foregroundStyle(Theme.navy)
                    }
                    .disabled(password.count < 8 || busy)
                }
                .padding(.horizontal, 28)
                Text("كلمة السر نفسها التي تربط بها Claude بالموصل").font(Theme.font(12)).foregroundStyle(Theme.ivory.opacity(0.6))
                Spacer()
            }
        }
    }
}

struct LockView: View {
    @EnvironmentObject var session: Session

    var body: some View {
        ZStack {
            Theme.navyGradient.ignoresSafeArea()
            VStack(spacing: 28) {
                BrandHeader()
                Button {
                    Task { await session.unlock() }
                } label: {
                    Label("فتح ببصمة الوجه", systemImage: "faceid")
                        .font(Theme.font(17, .bold))
                        .padding(.horizontal, 26).padding(.vertical, 14)
                        .background(Theme.goldGradient, in: Capsule())
                        .foregroundStyle(Theme.navy)
                }
                Button("تسجيل الخروج") { session.logout() }
                    .font(Theme.font(14)).foregroundStyle(Theme.ivory.opacity(0.7))
            }
        }
        .task { await session.unlock() }
    }
}
