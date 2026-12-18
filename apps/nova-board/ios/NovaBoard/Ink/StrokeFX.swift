import CoreGraphics
import PencilKit
import UIKit

/// One sampled point of a stroke, in page coordinates.
struct InkSample {
    var p: CGPoint
    var force: CGFloat = 0
    var altitude: CGFloat = .pi / 2
    var time: TimeInterval = 0
}

/// Width profiles shared by the live preview and the committed stroke, so both look the same.
enum StrokeGeometry {
    static func smooth(_ values: [CGFloat], amount: Double) -> [CGFloat] {
        let k = Int((amount.clamped(0, 1) * 7).rounded())
        guard k > 0, values.count > 2 else { return values }
        var out = values
        for i in values.indices {
            let lo = max(0, i - k), hi = min(values.count - 1, i + k)
            var s: CGFloat = 0
            for j in lo...hi { s += values[j] }
            out[i] = s / CGFloat(hi - lo + 1)
        }
        return out
    }

    static func smooth(_ pts: [CGPoint], amount: Double) -> [CGPoint] {
        let k = Int((amount.clamped(0, 1) * 3).rounded())
        guard k > 0, pts.count > 4 else { return pts }
        var out = pts
        for i in 1..<(pts.count - 1) {
            let lo = max(0, i - k), hi = min(pts.count - 1, i + k)
            var sx: CGFloat = 0, sy: CGFloat = 0
            for j in lo...hi { sx += pts[j].x; sy += pts[j].y }
            let n = CGFloat(hi - lo + 1)
            out[i] = CGPoint(x: sx / n, y: sy / n)
        }
        return out
    }

    /// Flat nib: thick across the nib, thin along it.
    static func calligraphyWidths(_ s: [InkSample], pen: PenPreset) -> [CGFloat] {
        guard !s.isEmpty else { return [] }
        let w = CGFloat(pen.width)
        let nib = -CGFloat(pen.nibAngle) * .pi / 180 // screen coordinates: y grows downwards
        var out: [CGFloat] = []
        var lastDir: CGFloat = nib + .pi / 2
        for i in s.indices {
            let a = s[max(0, i - 2)].p, b = s[min(s.count - 1, i + 2)].p
            if a.distance(to: b) > 0.5 { lastDir = atan2(b.y - a.y, b.x - a.x) }
            var v = w * (0.16 + 0.84 * abs(sin(lastDir - nib)))
            if pen.pressure, hasForce(s) { v *= 0.55 + 0.75 * normalizedForce(s[i].force) }
            out.append(v)
        }
        return smooth(out, amount: max(0.25, pen.smoothing))
    }

    /// Brush: pressure (or speed, with a finger) and pencil tilt drive the width; both ends taper.
    static func brushWidths(_ s: [InkSample], pen: PenPreset) -> [CGFloat] {
        guard !s.isEmpty else { return [] }
        let w = CGFloat(pen.width)
        let force = pen.pressure && hasForce(s)
        var out: [CGFloat] = []
        for i in s.indices {
            var f: CGFloat
            if force {
                f = 0.25 + 1.05 * normalizedForce(s[i].force)
            } else if pen.pressure, i > 0 {
                let dt = max(s[i].time - s[i - 1].time, 0.001)
                let speed = s[i].p.distance(to: s[i - 1].p) / CGFloat(dt)
                f = 0.4 + 0.8 / (1 + speed / 900)
            } else {
                f = 1
            }
            if pen.tilt, s[i].altitude < .pi / 2 - 0.05 { f *= 1 + 0.7 * (1 - s[i].altitude / (.pi / 2)) }
            out.append(w * f)
        }
        out = smooth(out, amount: max(0.35, pen.smoothing))
        let n = out.count
        let taper = max(2, min(n / 2, Int(Double(n) * 0.14) + 2))
        for i in 0..<taper where n > 3 {
            let t = 0.2 + 0.8 * CGFloat(i) / CGFloat(taper)
            out[i] *= t
            out[n - 1 - i] *= t
        }
        return out
    }

    private static func hasForce(_ s: [InkSample]) -> Bool {
        guard let lo = s.map(\.force).min(), let hi = s.map(\.force).max() else { return false }
        return hi - lo > 0.04
    }

    private static func normalizedForce(_ f: CGFloat) -> CGFloat { (f / 1.6).clamped(0, 1) }

    /// Filled outline of a variable-width stroke: one quad per segment plus a disc per point.
    static func outline(_ pts: [CGPoint], widths: [CGFloat]) -> CGPath {
        let path = CGMutablePath()
        guard !pts.isEmpty, widths.count == pts.count else { return path }
        for i in pts.indices {
            let r = max(widths[i] / 2, 0.3)
            path.addEllipse(in: CGRect(x: pts[i].x - r, y: pts[i].y - r, width: r * 2, height: r * 2))
            guard i > 0 else { continue }
            let a = pts[i - 1], b = pts[i]
            let d = a.distance(to: b)
            guard d > 0.01 else { continue }
            let nx = -(b.y - a.y) / d, ny = (b.x - a.x) / d
            let ra = max(widths[i - 1] / 2, 0.3)
            path.move(to: CGPoint(x: a.x + nx * ra, y: a.y + ny * ra))
            path.addLine(to: CGPoint(x: b.x + nx * r, y: b.y + ny * r))
            path.addLine(to: CGPoint(x: b.x - nx * r, y: b.y - ny * r))
            path.addLine(to: CGPoint(x: a.x - nx * ra, y: a.y - ny * ra))
            path.closeSubpath()
        }
        return path
    }

    /// Smooth centre line through the points (quadratic segments through midpoints).
    static func centerLine(_ pts: [CGPoint]) -> CGPath {
        let path = CGMutablePath()
        guard let first = pts.first else { return path }
        path.move(to: first)
        if pts.count == 1 {
            path.addLine(to: CGPoint(x: first.x + 0.1, y: first.y))
            return path
        }
        for i in 1..<pts.count {
            let mid = CGPoint(x: (pts[i - 1].x + pts[i].x) / 2, y: (pts[i - 1].y + pts[i].y) / 2)
            path.addQuadCurve(to: mid, control: pts[i - 1])
        }
        if let last = pts.last { path.addLine(to: last) }
        return path
    }
}

/// Converts PencilKit's tracking stroke into the final strokes of NOVA Board's own pens.
/// Results are ordinary PencilKit strokes, so the erasers, the lasso and undo keep working on them.
enum StrokeFX {
    static func isGhost(_ s: PKStroke) -> Bool { s.ink.color.cgColor.alpha < 0.05 }

    static func withoutGhosts(_ d: PKDrawing) -> PKDrawing {
        guard d.strokes.contains(where: isGhost) else { return d }
        return PKDrawing(strokes: d.strokes.filter { !isGhost($0) })
    }

    static func samples(_ s: PKStroke, step: CGFloat = 2.5) -> [InkSample] {
        var out: [InkSample] = []
        let t = s.transform
        for p in s.path.interpolatedPoints(by: .distance(step)) {
            out.append(InkSample(p: p.location.applying(t), force: p.force, altitude: p.altitude, time: p.timeOffset))
        }
        if out.isEmpty, let f = s.path.first {
            out.append(InkSample(p: f.location.applying(t), force: f.force, altitude: f.altitude, time: f.timeOffset))
        }
        return out
    }

    static func makeStroke(_ pts: [CGPoint], widths: [CGFloat], color: UIColor, opacity: CGFloat) -> PKStroke? {
        guard !pts.isEmpty, pts.count == widths.count else { return nil }
        // Repeat both ends so the B-spline reaches them.
        var p = pts, w = widths
        p.insert(pts[0], at: 0); w.insert(widths[0], at: 0)
        p.append(pts[pts.count - 1]); w.append(widths[widths.count - 1])
        var cps: [PKStrokePoint] = []
        cps.reserveCapacity(p.count)
        for i in p.indices {
            let size = max(w[i], 0.6)
            cps.append(PKStrokePoint(location: p[i], timeOffset: TimeInterval(i) * 0.004, size: CGSize(width: size, height: size),
                                     opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2))
        }
        // Transparency goes into the ink colour: PencilKit's pen ink does not render per-point opacity.
        let ink = PKInk(.pen, color: color.withAlphaComponent(max(opacity, 0.06) * color.cgColor.alpha))
        return PKStroke(ink: ink, path: PKStrokePath(controlPoints: cps, creationDate: Date()))
    }

    // MARK: Line-style pens (highlighter, wavy, dashed, dotted, arrow)

    /// How strong the highlighter is at full opacity: see-through on paper and on a blackboard alike.
    static let highlighterAlpha: CGFloat = 0.42

    /// A stroke drawn almost straight becomes exactly straight (neat underlines and highlights).
    static func straightened(_ pts: [CGPoint]) -> [CGPoint] {
        guard pts.count >= 2, let a = pts.first, let b = pts.last else { return pts }
        let chord = a.distance(to: b)
        let length = ShapeRecognizer.pathLength(pts)
        guard chord > 24, chord > 0.9 * length else { return pts }
        let dev = pts.map { ShapeRecognizer.distance($0, toSegment: a, b) }.max() ?? 0
        guard dev < max(7, 0.05 * chord) else { return pts }
        let (sa, sb) = ShapeRecognizer.snapLine(a, b)
        return ShapeRecognizer.segment(sa, sb, step: 3)
    }

    /// Points every `step` along the path.
    static func resampled(_ pts: [CGPoint], step: CGFloat) -> [CGPoint] {
        guard pts.count >= 2, step > 0 else { return pts }
        var out = [pts[0]]
        var carry: CGFloat = 0
        for i in 1..<pts.count {
            let a = pts[i - 1], b = pts[i]
            let d = a.distance(to: b)
            guard d > 0.0001 else { continue }
            var t = step - carry
            while t <= d {
                out.append(CGPoint(x: a.x + (b.x - a.x) * t / d, y: a.y + (b.y - a.y) * t / d))
                t += step
            }
            carry = d - (t - step)
        }
        if let last = pts.last, let l = out.last, l.distance(to: last) > 0.5 { out.append(last) }
        return out
    }

    /// The pieces to draw for a line-style pen. Shared by the live preview and the committed ink.
    static func polylines(_ kind: PenKind, points raw: [CGPoint], width w: CGFloat) -> [[CGPoint]] {
        guard !raw.isEmpty else { return [] }
        let base = straightened(StrokeGeometry.smooth(raw, amount: 0.5))
        switch kind {
        case .highlighter:
            return [base]

        case .wavy:
            let pts = resampled(base, step: 3)
            guard pts.count >= 3 else { return [base] }
            let amplitude = max(5, w * 1.5), wavelength = max(26, w * 7)
            let total = CGFloat(pts.count - 1) * 3
            var out: [CGPoint] = []
            for i in pts.indices {
                let a = pts[max(0, i - 1)], b = pts[min(pts.count - 1, i + 1)]
                let d = max(a.distance(to: b), 0.0001)
                let nx = -(b.y - a.y) / d, ny = (b.x - a.x) / d
                let s = CGFloat(i) * 3
                let envelope = min(1, s / (wavelength / 2), (total - s) / (wavelength / 2))
                let off = amplitude * sin(2 * .pi * s / wavelength) * max(0, envelope)
                out.append(CGPoint(x: pts[i].x + nx * off, y: pts[i].y + ny * off))
            }
            return [out]

        case .dashed:
            let pts = resampled(base, step: 2)
            let dash = max(14, w * 4), period = dash + max(10, w * 2.6)
            var out: [[CGPoint]] = []
            var current: [CGPoint] = []
            for i in pts.indices {
                let s = CGFloat(i) * 2
                if s.truncatingRemainder(dividingBy: period) < dash {
                    current.append(pts[i])
                } else if !current.isEmpty {
                    if current.count >= 2 { out.append(current) }
                    current = []
                }
            }
            if current.count >= 2 { out.append(current) }
            return out.isEmpty ? [base] : out

        case .dotted:
            let gap = max(10, w * 2.6)
            return resampled(base, step: gap).map { [$0, CGPoint(x: $0.x + 0.4, y: $0.y)] }

        case .arrow:
            guard base.count >= 2, let tip = base.last else { return [base] }
            let head = max(20, w * 4.5)
            // Direction of the last stretch of the stroke.
            var back = base[base.count - 2]
            for p in base.reversed() where p.distance(to: tip) >= min(head, ShapeRecognizer.pathLength(base) * 0.5) {
                back = p
                break
            }
            let angle = atan2(tip.y - back.y, tip.x - back.x)
            let spread: CGFloat = 0.48
            let l = CGPoint(x: tip.x - cos(angle - spread) * head, y: tip.y - sin(angle - spread) * head)
            let r = CGPoint(x: tip.x - cos(angle + spread) * head, y: tip.y - sin(angle + spread) * head)
            return [base, ShapeRecognizer.segment(l, tip, step: 3), ShapeRecognizer.segment(r, tip, step: 3)]

        default:
            return [base]
        }
    }

    static func uniform(_ pts: [CGPoint], width: CGFloat, color: UIColor, opacity: CGFloat) -> PKStroke? {
        makeStroke(pts, widths: Array(repeating: width, count: pts.count), color: color, opacity: opacity)
    }

    /// The strokes that replace a tracking stroke for the given pen. Empty for laser / fading ink.
    static func transform(_ ghost: PKStroke, pen: PenPreset) -> [PKStroke] {
        let color = pen.uiColor
        let opacity = CGFloat(pen.opacity.clamped(0.05, 1))
        var s = samples(ghost)
        guard !s.isEmpty else { return [] }
        if pen.kind.supportsSmoothing {
            let sm = StrokeGeometry.smooth(s.map(\.p), amount: pen.smoothing)
            for i in s.indices { s[i].p = sm[i] }
        }
        let pts = s.map(\.p)
        switch pen.kind {
        case .calligraphy:
            return [makeStroke(pts, widths: StrokeGeometry.calligraphyWidths(s, pen: pen), color: color, opacity: opacity)].compactMap { $0 }
        case .brush:
            return [makeStroke(pts, widths: StrokeGeometry.brushWidths(s, pen: pen), color: color, opacity: opacity)].compactMap { $0 }
        case .neon:
            let w = CGFloat(pen.width)
            return [
                uniform(pts, width: w * 3.4, color: color, opacity: 0.10),
                uniform(pts, width: w * 2.0, color: color, opacity: 0.22),
                uniform(pts, width: w * 0.8, color: color.mixed(with: .white, 0.7), opacity: 1)
            ].compactMap { $0 }
        case .highlighter:
            return polylines(.highlighter, points: pts, width: CGFloat(pen.width))
                .compactMap { uniform($0, width: CGFloat(pen.width), color: color, opacity: opacity * highlighterAlpha) }
        case .wavy, .dashed, .dotted, .arrow:
            return polylines(pen.kind, points: pts, width: CGFloat(pen.width))
                .compactMap { uniform($0, width: CGFloat(pen.width), color: color, opacity: opacity) }
        case .geometric:
            let w = CGFloat(pen.width)
            if let shape = ShapeRecognizer.recognize(pts) {
                return ShapeRecognizer.outlines(shape).compactMap { uniform($0, width: w, color: color, opacity: opacity) }
            }
            return [uniform(StrokeGeometry.smooth(pts, amount: 0.6), width: w, color: color, opacity: opacity)].compactMap { $0 }
        default:
            return []
        }
    }
}
