import SwiftUI
import QuartzCore
import Observation

/// Drives the teleprompter scroll with a display link (60–120 Hz) — independent from recording.
@MainActor
@Observable
final class TeleprompterEngine {
    /// Distance scrolled (points). 0 = first line sits on the reading line.
    var offset: CGFloat = 0
    /// Scroll speed in points per second.
    var speed: CGFloat = 45
    private(set) var isScrolling = false
    private(set) var finished = false
    var contentHeight: CGFloat = 0 { didSet { if useTargetDuration { applyTargetDuration() } } }
    var paragraphTops: [Int: CGFloat] = [:]
    var useTargetDuration = false
    var targetDuration: Double = 60
    /// Elapsed scroll time (only while scrolling).
    private(set) var scrollTime: Double = 0

    @ObservationIgnored private var link: CADisplayLink?
    @ObservationIgnored private var proxy: DisplayLinkProxy?
    @ObservationIgnored private var lastTimestamp: CFTimeInterval = 0
    @ObservationIgnored private var smartTarget: CGFloat?

    init(settings: PrompterSettings = .defaults) {
        apply(settings)
    }

    func apply(_ s: PrompterSettings) {
        speed = s.speed
        useTargetDuration = s.useTargetDuration
        targetDuration = s.targetDuration
        if useTargetDuration { applyTargetDuration() }
    }

    /// Speed so that the whole text passes the reading line in `targetDuration`.
    func applyTargetDuration() {
        guard contentHeight > 0, targetDuration > 0 else { return }
        speed = Self.speed(forContentHeight: contentHeight, duration: targetDuration)
    }

    nonisolated static func speed(forContentHeight h: CGFloat, duration: Double) -> CGFloat {
        guard duration > 0 else { return 0 }
        return max(1, h / CGFloat(duration))
    }

    /// Remaining reading time at the current speed.
    var remainingSeconds: Double {
        guard speed > 0 else { return .infinity }
        return Double(max(0, contentHeight - offset) / speed)
    }

    var progress: Double { contentHeight > 0 ? Double(min(1, offset / contentHeight)) : 0 }

    var currentParagraph: Int {
        let sorted = paragraphTops.sorted { $0.key < $1.key }
        var current = 0
        for (i, top) in sorted where top <= offset + 4 { current = i }
        return current
    }

    func start() {
        if finished { reset() }
        guard !isScrolling else { return }
        isScrolling = true
        lastTimestamp = 0
        let p = DisplayLinkProxy { [weak self] ts in MainActor.assumeIsolated { self?.tick(ts) } }
        let l = CADisplayLink(target: p, selector: #selector(DisplayLinkProxy.fire(_:)))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        l.add(to: .main, forMode: .common)
        link = l
        proxy = p
    }

    func pause() {
        isScrolling = false
        link?.invalidate()
        link = nil
        proxy = nil
    }

    func toggle() { isScrolling ? pause() : start() }

    func reset() {
        pause()
        offset = 0
        scrollTime = 0
        finished = false
        smartTarget = nil
    }

    func adjustSpeed(by factor: CGFloat) {
        useTargetDuration = false
        speed = min(400, max(5, speed * factor))
    }

    func jump(toParagraph index: Int) {
        guard let top = paragraphTops[index] else { return }
        finished = false
        withAnimation(.easeInOut(duration: 0.35)) { offset = max(0, top) }
    }

    func previousParagraph() {
        let cur = currentParagraph
        let top = paragraphTops[cur] ?? 0
        // If we are well inside the current paragraph, go back to its start; otherwise to the previous one.
        jump(toParagraph: offset - top > 30 ? cur : max(0, cur - 1))
    }

    func nextParagraph() {
        jump(toParagraph: min(paragraphTops.count - 1, currentParagraph + 1))
    }

    /// Manual drag (finger) while paused or scrolling.
    func drag(by delta: CGFloat) {
        offset = min(max(0, offset - delta), contentHeight)
        finished = false
    }

    /// Smart Scroll: move towards a target offset given by speech recognition.
    func follow(toOffset target: CGFloat) {
        smartTarget = max(offset, min(target, contentHeight))
        if !isScrolling { start() }
    }

    private func tick(_ ts: CFTimeInterval) {
        defer { lastTimestamp = ts }
        guard lastTimestamp > 0 else { return }
        let dt = min(0.1, ts - lastTimestamp)
        if let t = smartTarget {
            // Ease towards the spoken position; never jump backwards.
            let step = (t - offset) * CGFloat(min(1, dt * 4))
            offset += max(0, step)
        } else {
            offset += speed * CGFloat(dt)
            scrollTime += dt
        }
        if offset >= contentHeight, contentHeight > 0 {
            offset = contentHeight
            finished = true
            pause()
        }
    }
}

/// CADisplayLink needs an NSObject target; this avoids a retain cycle with the engine.
final class DisplayLinkProxy: NSObject {
    let handler: (CFTimeInterval) -> Void
    init(_ handler: @escaping (CFTimeInterval) -> Void) { self.handler = handler }
    @objc func fire(_ link: CADisplayLink) { handler(link.targetTimestamp) }
}
