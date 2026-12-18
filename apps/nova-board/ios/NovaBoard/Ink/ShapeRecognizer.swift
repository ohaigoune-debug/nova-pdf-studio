import CoreGraphics
import Foundation

enum RecognizedShape: Equatable {
    case line(CGPoint, CGPoint)
    case rectangle(CGRect)
    case ellipse(CGRect)
    case triangle(CGPoint, CGPoint, CGPoint)
    /// Straight segments through these vertices (closed when first == last).
    case polyline([CGPoint])
}

/// Turns a hand-drawn stroke into a precise geometric shape. Pure geometry, no UIKit.
enum ShapeRecognizer {
    static func recognize(_ pts: [CGPoint]) -> RecognizedShape? {
        guard pts.count >= 2, let first = pts.first, let last = pts.last else { return nil }
        let length = pathLength(pts)
        guard length > 14 else { return nil }
        let box = bounds(pts)
        let diag = hypot(box.width, box.height)
        let gap = first.distance(to: last)

        if gap > 0.22 * length {
            // Open stroke: a straight line, or a few straight segments.
            let dev = pts.map { distance($0, toSegment: first, last) }.max() ?? 0
            if dev < max(7, 0.07 * gap) {
                let (a, b) = snapLine(first, last)
                return .line(a, b)
            }
            let simple = rdp(pts, epsilon: max(9, 0.05 * diag))
            if simple.count >= 3 && simple.count <= 6 { return .polyline(simple) }
            return nil
        }

        // Closed stroke.
        let cx = box.midX, cy = box.midY
        let hw = max(box.width / 2, 1), hh = max(box.height / 2, 1)
        let radii = pts.map { hypot(($0.x - cx) / hw, ($0.y - cy) / hh) }
        let mean = radii.reduce(0, +) / CGFloat(radii.count)
        let variance = radii.map { ($0 - mean) * ($0 - mean) }.reduce(0, +) / CGFloat(radii.count)
        let spread = mean > 0 ? sqrt(variance) / mean : 1
        if spread < 0.085 { return .ellipse(box) }

        var corners = rdp(pts + [first], epsilon: max(10, 0.07 * diag))
        if corners.count > 1, let f = corners.first, let l = corners.last, f.distance(to: l) < 0.15 * diag { corners.removeLast() }
        corners = mergeClose(corners, minDistance: 0.12 * diag)

        if corners.count == 3 { return .triangle(corners[0], corners[1], corners[2]) }
        if corners.count == 4 || corners.count == 5 {
            let area = abs(polygonArea(corners))
            if area > 0.78 * box.width * box.height { return .rectangle(box) }
            return .polyline(corners + [corners[0]])
        }
        if corners.count >= 6 && spread < 0.16 { return .ellipse(box) }
        if corners.count >= 3 && corners.count <= 8 { return .polyline(corners + [corners[0]]) }
        return nil
    }

    // MARK: Geometry helpers

    static func pathLength(_ pts: [CGPoint]) -> CGFloat {
        var l: CGFloat = 0
        for i in 1..<pts.count { l += pts[i].distance(to: pts[i - 1]) }
        return l
    }

    static func bounds(_ pts: [CGPoint]) -> CGRect {
        var minX = CGFloat.greatestFiniteMagnitude, minY = CGFloat.greatestFiniteMagnitude
        var maxX = -CGFloat.greatestFiniteMagnitude, maxY = -CGFloat.greatestFiniteMagnitude
        for p in pts {
            minX = min(minX, p.x); maxX = max(maxX, p.x)
            minY = min(minY, p.y); maxY = max(maxY, p.y)
        }
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    static func distance(_ p: CGPoint, toSegment a: CGPoint, _ b: CGPoint) -> CGFloat {
        let dx = b.x - a.x, dy = b.y - a.y
        let len2 = dx * dx + dy * dy
        if len2 < 0.0001 { return p.distance(to: a) }
        let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / len2).clamped(0, 1)
        return p.distance(to: CGPoint(x: a.x + t * dx, y: a.y + t * dy))
    }

    /// Ramer–Douglas–Peucker simplification.
    static func rdp(_ pts: [CGPoint], epsilon: CGFloat) -> [CGPoint] {
        guard pts.count > 2, let a = pts.first, let b = pts.last else { return pts }
        var maxD: CGFloat = 0
        var index = 0
        for i in 1..<(pts.count - 1) {
            let d = distance(pts[i], toSegment: a, b)
            if d > maxD { maxD = d; index = i }
        }
        if maxD <= epsilon { return [a, b] }
        let left = rdp(Array(pts[0...index]), epsilon: epsilon)
        let right = rdp(Array(pts[index...]), epsilon: epsilon)
        return Array(left.dropLast()) + right
    }

    static func mergeClose(_ pts: [CGPoint], minDistance: CGFloat) -> [CGPoint] {
        var out: [CGPoint] = []
        for p in pts {
            if let l = out.last, l.distance(to: p) < minDistance { continue }
            out.append(p)
        }
        if out.count > 1, let f = out.first, let l = out.last, f.distance(to: l) < minDistance { out.removeLast() }
        return out
    }

    static func polygonArea(_ pts: [CGPoint]) -> CGFloat {
        guard pts.count >= 3 else { return 0 }
        var s: CGFloat = 0
        for i in 0..<pts.count {
            let a = pts[i], b = pts[(i + 1) % pts.count]
            s += a.x * b.y - b.x * a.y
        }
        return s / 2
    }

    /// Lines within 4° of horizontal or vertical become exactly horizontal or vertical.
    static func snapLine(_ a: CGPoint, _ b: CGPoint) -> (CGPoint, CGPoint) {
        let dx = abs(b.x - a.x), dy = abs(b.y - a.y)
        let limit = tan(4 * CGFloat.pi / 180)
        if dx > 0, dy / dx < limit { return (CGPoint(x: a.x, y: (a.y + b.y) / 2), CGPoint(x: b.x, y: (a.y + b.y) / 2)) }
        if dy > 0, dx / dy < limit { return (CGPoint(x: (a.x + b.x) / 2, y: a.y), CGPoint(x: (a.x + b.x) / 2, y: b.y)) }
        return (a, b)
    }

    // MARK: Shape → points

    /// Dense points along the shape outline, one array per stroke to draw.
    static func outlines(_ shape: RecognizedShape, step: CGFloat = 4) -> [[CGPoint]] {
        switch shape {
        case .line(let a, let b):
            return [segment(a, b, step: step)]
        case .rectangle(let r):
            let c = [CGPoint(x: r.minX, y: r.minY), CGPoint(x: r.maxX, y: r.minY), CGPoint(x: r.maxX, y: r.maxY), CGPoint(x: r.minX, y: r.maxY)]
            return (0..<4).map { segment(c[$0], c[($0 + 1) % 4], step: step) }
        case .triangle(let a, let b, let c):
            return [segment(a, b, step: step), segment(b, c, step: step), segment(c, a, step: step)]
        case .ellipse(let r):
            let n = max(48, Int((r.width + r.height) * 1.6 / step))
            var pts: [CGPoint] = []
            for i in 0...n {
                let t = CGFloat(i) / CGFloat(n) * 2 * .pi
                pts.append(CGPoint(x: r.midX + cos(t) * r.width / 2, y: r.midY + sin(t) * r.height / 2))
            }
            return [pts]
        case .polyline(let v):
            guard v.count >= 2 else { return [] }
            return (0..<(v.count - 1)).map { segment(v[$0], v[$0 + 1], step: step) }
        }
    }

    static func segment(_ a: CGPoint, _ b: CGPoint, step: CGFloat) -> [CGPoint] {
        let n = max(2, Int(a.distance(to: b) / step))
        return (0...n).map { i in
            let t = CGFloat(i) / CGFloat(n)
            return CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
        }
    }
}
