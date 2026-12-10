import SwiftUI

struct RootView: View {
    @Environment(AppState.self) private var state

    var body: some View {
        @Bindable var state = state
        ZStack(alignment: .bottom) {
            Group {
                switch state.selectedTab {
                case .posts: NavigationStack { PostsView() }
                case .calendar: NavigationStack { CalendarView() }
                case .designs: NavigationStack { DesignsView() }
                case .settings: NavigationStack { SettingsView() }
                }
            }
            .safeAreaInset(edge: .bottom) { Color.clear.frame(height: 64) }

            TabBar(selected: $state.selectedTab) {
                state.composer = ComposerRequest()
            }
        }
        .ignoresSafeArea(.keyboard)
        .overlay(alignment: .top) {
            if let toast = state.toast {
                Text(toast)
                    .font(Theme.font(15, .semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 18).padding(.vertical, 10)
                    .background(Capsule().fill(Theme.navy.opacity(0.92)))
                    .shadow(color: .black.opacity(0.15), radius: 10, y: 4)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.spring(duration: 0.35), value: state.toast)
        .sheet(item: $state.composer) { req in
            ComposerView(editing: req.editing, initialDate: req.date)
        }
        .alert("تنبيه", isPresented: Binding(get: { state.errorMessage != nil }, set: { if !$0 { state.errorMessage = nil } })) {
            Button("حسنًا", role: .cancel) {}
        } message: {
            Text(state.errorMessage ?? "")
        }
        .task { await state.refreshAll() }
    }
}

/// الشريط السفلي: المنشورات · التقويم · (+) · التصاميم · الإعدادات
struct TabBar: View {
    @Binding var selected: AppTab
    var onCompose: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            item(.posts, "المنشورات", "square.stack.3d.up")
            item(.calendar, "التقويم", "calendar")
            Button(action: onCompose) {
                Image(systemName: "plus")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 58, height: 58)
                    .background(Circle().fill(Theme.brandGradient))
                    .shadow(color: Theme.purple.opacity(0.45), radius: 12, y: 6)
            }
            .accessibilityLabel("منشور جديد")
            .frame(maxWidth: .infinity)
            .offset(y: -14)
            item(.designs, "التصاميم", "paintpalette")
            item(.settings, "الإعدادات", "gearshape")
        }
        .padding(.horizontal, 8)
        .padding(.top, 8)
        .padding(.bottom, 4)
        .background(
            Rectangle()
                .fill(.ultraThinMaterial)
                .overlay(alignment: .top) { Divider() }
                .ignoresSafeArea(edges: .bottom)
        )
    }

    private func item(_ tab: AppTab, _ title: String, _ icon: String) -> some View {
        Button {
            withAnimation(.snappy) { selected = tab }
        } label: {
            VStack(spacing: 3) {
                Image(systemName: selected == tab ? icon + ".fill" : icon)
                    .font(.system(size: 20, weight: .medium))
                    .frame(height: 24)
                Text(title).font(Theme.font(11, .semibold, relativeTo: .caption2))
            }
            .foregroundStyle(selected == tab ? Theme.tint : Theme.secondaryText)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
