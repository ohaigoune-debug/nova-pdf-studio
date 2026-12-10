import SwiftUI

/// تقويم شهري للمنشورات — الأسبوع يبدأ يوم السبت
struct CalendarView: View {
    @Environment(AppState.self) private var state
    @State private var month = Calendar.current.dateInterval(of: .month, for: Date())!.start
    @State private var selected = Calendar.current.startOfDay(for: Date())

    private var cal: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.locale = Formatters.locale
        c.timeZone = .current
        c.firstWeekday = 7 // السبت
        return c
    }

    private var postsByDay: [Date: [Post]] {
        Dictionary(grouping: state.posts) { cal.startOfDay(for: $0.publishAt) }
    }

    private var days: [Date?] {
        guard let range = cal.range(of: .day, in: .month, for: month) else { return [] }
        let weekday = cal.component(.weekday, from: month)
        let leading = (weekday - cal.firstWeekday + 7) % 7
        var result: [Date?] = Array(repeating: nil, count: leading)
        for d in range { result.append(cal.date(byAdding: .day, value: d - 1, to: month)) }
        while result.count % 7 != 0 { result.append(nil) }
        return result
    }

    private var weekdaySymbols: [String] {
        let s = cal.shortWeekdaySymbols // يبدأ بالأحد
        let start = cal.firstWeekday - 1
        return Array(s[start...] + s[..<start])
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                VStack(spacing: 12) {
                    header
                    HStack(spacing: 0) {
                        ForEach(weekdaySymbols, id: \.self) { s in
                            Text(s).font(Theme.font(11, .semibold)).foregroundStyle(Theme.secondaryText)
                                .frame(maxWidth: .infinity)
                        }
                    }
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 6) {
                        ForEach(Array(days.enumerated()), id: \.offset) { _, day in
                            if let day { dayCell(day) } else { Color.clear.frame(height: 44) }
                        }
                    }
                }
                .padding(16)
                .card()
                .gesture(DragGesture(minimumDistance: 30).onEnded { v in
                    // في RTL: السحب نحو اليمين = الشهر التالي
                    if v.translation.width > 40 { shift(1) } else if v.translation.width < -40 { shift(-1) }
                })

                dayList
            }
            .padding(16)
            .padding(.bottom, 24)
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle("التقويم")
        .navigationBarTitleDisplayMode(.large)
        .navigationDestination(for: Post.self) { PostDetailView(postId: $0.id) }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("اليوم") {
                    withAnimation(.snappy) {
                        month = cal.dateInterval(of: .month, for: Date())!.start
                        selected = cal.startOfDay(for: Date())
                    }
                }
            }
        }
        .refreshable { await state.refreshAll() }
    }

    private var header: some View {
        HStack {
            Button { shift(-1) } label: { Image(systemName: "chevron.backward").font(.system(size: 17, weight: .semibold)) }
            Spacer()
            Text(Formatters.month.string(from: month)).font(Theme.font(18, .bold)).foregroundStyle(Theme.text)
            Spacer()
            Button { shift(1) } label: { Image(systemName: "chevron.forward").font(.system(size: 17, weight: .semibold)) }
        }
        .foregroundStyle(Theme.tint)
    }

    private func shift(_ n: Int) {
        withAnimation(.snappy) { month = cal.date(byAdding: .month, value: n, to: month)! }
    }

    private func dayCell(_ day: Date) -> some View {
        let isSelected = cal.isDate(day, inSameDayAs: selected)
        let isToday = cal.isDateInToday(day)
        let items = postsByDay[cal.startOfDay(for: day)] ?? []
        return Button {
            withAnimation(.snappy) { selected = cal.startOfDay(for: day) }
        } label: {
            VStack(spacing: 3) {
                Text("\(cal.component(.day, from: day))")
                    .font(Theme.font(15, isSelected || isToday ? .bold : .regular))
                    .foregroundStyle(isSelected ? .white : isToday ? Theme.tint : Theme.text)
                    .frame(width: 36, height: 32)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(isSelected ? AnyShapeStyle(Theme.brandGradient) : AnyShapeStyle(Color.clear)))
                HStack(spacing: 3) {
                    ForEach(Array(items.prefix(3).enumerated()), id: \.offset) { _, p in
                        Circle().fill(Theme.color(for: p.status)).frame(width: 5, height: 5)
                    }
                }
                .frame(height: 5)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.plain)
    }

    private var dayList: some View {
        let items = (postsByDay[selected] ?? []).sorted { $0.publishAt < $1.publishAt }
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(cal.isDateInToday(selected) ? "منشورات هذا اليوم" : Formatters.weekdayDay.string(from: selected))
                    .font(Theme.font(16, .bold)).foregroundStyle(Theme.text)
                Spacer()
                if selected >= cal.startOfDay(for: Date()) {
                    Button { state.composer = ComposerRequest(date: selected) } label: {
                        Label("إضافة", systemImage: "plus.circle.fill").font(Theme.font(14, .semibold))
                    }
                }
            }
            if items.isEmpty {
                Text("لا توجد منشورات في هذا اليوم.")
                    .font(Theme.font(14)).foregroundStyle(Theme.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 24)
            }
            ForEach(items) { p in
                NavigationLink(value: p) {
                    HStack(spacing: 12) {
                        Text(Formatters.time.string(from: p.publishAt))
                            .font(Theme.font(17, .bold)).foregroundStyle(Theme.text)
                            .environment(\.layoutDirection, .leftToRight)
                        VStack(alignment: .leading, spacing: 4) {
                            StatusPill(status: p.status)
                            Text(p.caption.isEmpty ? "بدون وصف" : p.caption)
                                .font(Theme.font(13)).foregroundStyle(Theme.secondaryText).lineLimit(1)
                        }
                        Spacer()
                        ForEach(p.platforms, id: \.self) { PlatformBadge(platform: $0, size: 20) }
                        MediaThumb(media: p.media, cornerRadius: 10).frame(width: 56, height: 56)
                    }
                    .padding(10)
                    .card()
                }
                .buttonStyle(.plain)
            }
        }
    }
}
