import ImageIO
import UIKit

/// Built-in stickers: emoji and coloured word badges for teaching.
enum StickerCatalog {
    static let emojis: [String] = [
        "✅", "❌", "⭐️", "❗️", "❓", "💡", "📌", "🎯", "👉", "👈", "👆", "👇",
        "➡️", "⬅️", "⬆️", "⬇️", "🔴", "🟢", "🔵", "🟡", "✏️", "📖", "📝", "🧠",
        "🏆", "👏", "👍", "⏰", "🔔", "⚠️", "1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "🔑"
    ]

    static var badges: [(text: String, hex: String)] {
        [
            (L("مهم"), "#E0483A"), (L("تذكّر"), "#1C50F9"), (L("قاعدة"), "#0A152B"), (L("مثال"), "#1E9E5A"),
            (L("ملاحظة"), "#C29B45"), (L("تمرين"), "#8E44EC"), (L("واجب"), "#FF7A00"), (L("ممتاز"), "#1E9E5A"),
            (L("انتبه"), "#E0483A"), (L("خلاصة"), "#0F2544"), (L("سؤال"), "#1C50F9"), (L("الحل"), "#1E9E5A")
        ]
    }

    static func emojiID(_ e: String) -> String { "e:" + e }
    static func badgeID(text: String, hex: String) -> String { "b:\(hex):\(text)" }
}

/// Renders a sticker identifier into an image (cached). Safe to call from any thread.
enum StickerRenderer {
    private static let cache = NSCache<NSString, UIImage>()
    private static let height: CGFloat = 256

    private static func badgeParts(_ id: String) -> (text: String, color: UIColor)? {
        guard id.hasPrefix("b:") else { return nil }
        let rest = id.dropFirst(2)
        guard let sep = rest.firstIndex(of: ":") else { return nil }
        return (String(rest[rest.index(after: sep)...]), UIColor(hex: String(rest[..<sep])))
    }

    private static let badgeFont = UIFont.systemFont(ofSize: 132, weight: .heavy)

    /// Width divided by height.
    static func aspect(_ id: String) -> CGFloat {
        guard let badge = badgeParts(id) else { return 1 }
        let w = (badge.text as NSString).size(withAttributes: [.font: badgeFont]).width
        return max(1.4, (w + 150) / height)
    }

    static func image(_ id: String) -> UIImage {
        if let hit = cache.object(forKey: id as NSString) { return hit }
        let size = CGSize(width: (height * aspect(id)).rounded(), height: height)
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = false
        let img = UIGraphicsImageRenderer(size: size, format: fmt).image { _ in
            if let badge = badgeParts(id) {
                let r = CGRect(origin: .zero, size: size).insetBy(dx: 8, dy: 22)
                let path = UIBezierPath(roundedRect: r, cornerRadius: r.height / 2)
                badge.color.setFill()
                path.fill()
                UIColor.white.withAlphaComponent(0.9).setStroke()
                path.lineWidth = 8
                path.stroke()
                let attrs: [NSAttributedString.Key: Any] = [.font: badgeFont, .foregroundColor: UIColor.white]
                let ts = (badge.text as NSString).size(withAttributes: attrs)
                (badge.text as NSString).draw(at: CGPoint(x: (size.width - ts.width) / 2, y: (size.height - ts.height) / 2), withAttributes: attrs)
            } else {
                let emoji = id.hasPrefix("e:") ? String(id.dropFirst(2)) : id
                let attrs: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 196)]
                let ts = (emoji as NSString).size(withAttributes: attrs)
                (emoji as NSString).draw(at: CGPoint(x: (size.width - ts.width) / 2, y: (size.height - ts.height) / 2), withAttributes: attrs)
            }
        }
        cache.setObject(img, forKey: id as NSString)
        return img
    }
}

/// Imported pictures: decoded once, bounded in size, re-encoded for storage.
enum ImageImport {
    /// Returns data ready to store (PNG when the picture has transparency, JPEG otherwise) and its pixel size.
    static func prepare(_ data: Data, maxPixel: CGFloat = 2560) -> (data: Data, ext: String, size: CGSize)? {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
        let image = UIImage(cgImage: cg)
        let size = CGSize(width: cg.width, height: cg.height)
        let hasAlpha: Bool
        switch cg.alphaInfo {
        case .none, .noneSkipFirst, .noneSkipLast: hasAlpha = false
        default: hasAlpha = true
        }
        if hasAlpha, let png = image.pngData() { return (png, "png", size) }
        if let jpg = image.jpegData(compressionQuality: 0.9) { return (jpg, "jpg", size) }
        return nil
    }
}

/// Draws a page's elements into a top-left-origin context (thumbnails, PDF and image export).
enum ElementPainter {
    static func image(for e: BoardElement, assets: URL?) -> UIImage? {
        switch e.kind {
        case .sticker:
            return e.sticker.map(StickerRenderer.image)
        case .image:
            guard let name = e.asset, let assets, let cg = AssetCache.shared.image(at: assets.appendingPathComponent(name)) else { return nil }
            return UIImage(cgImage: cg)
        }
    }

    static func draw(_ elements: [BoardElement], assets: URL?, in ctx: CGContext) {
        guard !elements.isEmpty else { return }
        UIGraphicsPushContext(ctx)
        defer { UIGraphicsPopContext() }
        for e in elements {
            guard let img = image(for: e, assets: assets) else { continue }
            ctx.saveGState()
            ctx.translateBy(x: e.center.x, y: e.center.y)
            ctx.rotate(by: CGFloat(e.rotation))
            img.draw(in: CGRect(x: -e.width / 2, y: -e.height / 2, width: e.width, height: e.height))
            ctx.restoreGState()
        }
    }
}

/// The images and stickers of a page, as views in page coordinates. Sits under the ink; when the
/// "move" tool is active it comes to the front and lets the teacher select, move, resize and rotate.
final class ElementsView: UIView, UIGestureRecognizerDelegate {
    var assets: URL?
    private(set) var elements: [BoardElement] = []
    private(set) var selectedID: UUID?
    /// Called on every change; `commit` is true when a gesture ends (time to save).
    var onChange: (([BoardElement], Bool) -> Void)?
    var onSelect: ((UUID?) -> Void)?

    var zoomScale: CGFloat = 1 {
        didSet { if abs(oldValue - zoomScale) > 0.0001 { layoutSelection() } }
    }

    var isEditing = false {
        didSet {
            isUserInteractionEnabled = isEditing
            if !isEditing { select(nil) }
        }
    }

    private var views: [UUID: UIImageView] = [:]
    private let border = CAShapeLayer()
    private let resizeHandle = UIView()
    private let rotateHandle = UIView()
    private let pan = UIPanGestureRecognizer()
    private let tap = UITapGestureRecognizer()

    private enum Drag { case move, resize, rotate }
    private var drag: Drag?
    private var start = BoardElement(kind: .sticker, x: 0, y: 0, width: 1, height: 1)
    private var startPoint = CGPoint.zero

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        isUserInteractionEnabled = false
        border.fillColor = nil
        border.strokeColor = Brand.uiBlue.cgColor
        border.isHidden = true
        layer.addSublayer(border)
        for h in [resizeHandle, rotateHandle] {
            h.backgroundColor = .white
            h.layer.borderColor = Brand.uiBlue.cgColor
            h.isHidden = true
            h.isUserInteractionEnabled = false
            addSubview(h)
        }
        rotateHandle.backgroundColor = Brand.uiBlue
        pan.addTarget(self, action: #selector(onPan(_:)))
        pan.delegate = self
        pan.maximumNumberOfTouches = 1
        addGestureRecognizer(pan)
        tap.addTarget(self, action: #selector(onTap(_:)))
        addGestureRecognizer(tap)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    // MARK: Content

    func set(_ new: [BoardElement]) {
        elements = new
        let ids = Set(new.map(\.id))
        for (id, v) in views where !ids.contains(id) {
            v.removeFromSuperview()
            views[id] = nil
        }
        for e in new {
            let v: UIImageView
            if let existing = views[e.id] {
                v = existing
            } else {
                v = UIImageView()
                v.contentMode = .scaleToFill
                v.isUserInteractionEnabled = false
                v.image = ElementPainter.image(for: e, assets: assets)
                views[e.id] = v
                addSubview(v)
            }
            place(v, e)
        }
        // Array order is the stacking order; handles stay on top.
        for e in new { if let v = views[e.id] { bringSubviewToFront(v) } }
        bringSubviewToFront(resizeHandle)
        bringSubviewToFront(rotateHandle)
        if let id = selectedID, !ids.contains(id) { select(nil) }
        layoutSelection()
    }

    private func place(_ v: UIView, _ e: BoardElement) {
        v.transform = .identity
        v.bounds = CGRect(x: 0, y: 0, width: e.width, height: e.height)
        v.center = e.center
        v.transform = CGAffineTransform(rotationAngle: CGFloat(e.rotation))
    }

    func select(_ id: UUID?) {
        guard id != selectedID else { return }
        selectedID = id
        layoutSelection()
        onSelect?(id)
    }

    private var selected: BoardElement? { elements.first { $0.id == selectedID } }

    // MARK: Selection frame and handles (constant size on screen)

    private func layoutSelection() {
        guard let e = selected, let v = views[e.id] else {
            border.isHidden = true
            resizeHandle.isHidden = true
            rotateHandle.isHidden = true
            return
        }
        let k = 1 / max(zoomScale, 0.05)
        let corners = [CGPoint(x: 0, y: 0), CGPoint(x: e.width, y: 0), CGPoint(x: e.width, y: e.height), CGPoint(x: 0, y: e.height)]
            .map { v.convert($0, to: self) }
        let path = CGMutablePath()
        path.addLines(between: corners)
        path.closeSubpath()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        border.path = path
        border.lineWidth = 2.5 * k
        border.lineDashPattern = e.locked ? [NSNumber(value: Double(8 * k)), NSNumber(value: Double(6 * k))] : nil
        border.isHidden = false
        CATransaction.commit()
        let s = 30 * k
        for h in [resizeHandle, rotateHandle] {
            h.bounds = CGRect(x: 0, y: 0, width: s, height: s)
            h.layer.cornerRadius = s / 2
            h.layer.borderWidth = 3 * k
            h.isHidden = e.locked
        }
        resizeHandle.center = corners[2]
        rotateHandle.center = v.convert(CGPoint(x: e.width / 2, y: -44 * k), to: self)
    }

    // MARK: Gestures

    private func element(at p: CGPoint) -> BoardElement? {
        elements.reversed().first { e in
            guard let v = views[e.id] else { return false }
            return v.bounds.insetBy(dx: -6, dy: -6).contains(v.convert(p, from: self))
        }
    }

    private func handle(at p: CGPoint) -> Drag? {
        guard let e = selected, !e.locked else { return nil }
        let reach = 34 / max(zoomScale, 0.05)
        if p.distance(to: resizeHandle.center) < reach { return .resize }
        if p.distance(to: rotateHandle.center) < reach { return .rotate }
        return nil
    }

    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        guard g === pan else { return true }
        let p = pan.location(in: self)
        // Dragging empty page stays a scroll.
        return handle(at: p) != nil || element(at: p) != nil
    }

    @objc private func onTap(_ g: UITapGestureRecognizer) {
        select(element(at: g.location(in: self))?.id)
    }

    @objc private func onPan(_ g: UIPanGestureRecognizer) {
        let p = g.location(in: self)
        switch g.state {
        case .began:
            let first = CGPoint(x: p.x - g.translation(in: self).x, y: p.y - g.translation(in: self).y)
            if let h = handle(at: first) {
                drag = h
            } else if let e = element(at: first) {
                select(e.id)
                drag = e.locked ? nil : .move
            } else {
                drag = nil
            }
            if let e = selected { start = e }
            startPoint = first
            fallthrough
        case .changed:
            guard let drag, let i = elements.firstIndex(where: { $0.id == selectedID }) else { return }
            var e = start
            let c = start.center
            switch drag {
            case .move:
                e.x = start.x + Double(p.x - startPoint.x)
                e.y = start.y + Double(p.y - startPoint.y)
            case .resize:
                let k = max(0.05, c.distance(to: p) / max(c.distance(to: startPoint), 1))
                let w = max(24, start.width * Double(k))
                let h = w * start.height / max(start.width, 1)
                e.width = w
                e.height = h
                e.x = Double(c.x) - w / 2
                e.y = Double(c.y) - h / 2
            case .rotate:
                let a0 = atan2(startPoint.y - c.y, startPoint.x - c.x), a1 = atan2(p.y - c.y, p.x - c.x)
                var r = start.rotation + Double(a1 - a0)
                // Snap to quarter turns.
                let quarter = Double.pi / 2
                let nearest = (r / quarter).rounded() * quarter
                if abs(r - nearest) < 0.06 { r = nearest }
                e.rotation = r
            }
            elements[i] = e
            if let v = views[e.id] { place(v, e) }
            layoutSelection()
            onChange?(elements, false)
        case .ended, .cancelled, .failed:
            if drag != nil { onChange?(elements, true) }
            drag = nil
        default:
            break
        }
    }
}
