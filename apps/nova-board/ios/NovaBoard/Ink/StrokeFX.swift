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
                                     opacity: opacity, force: 1, azimuth: 0, altitude: .pi / 2))
        }
        return PKStroke(ink: PKInk(.pen, color: color), path: PKStrokePath(controlPoints: cps, creationDate: Date()))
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
