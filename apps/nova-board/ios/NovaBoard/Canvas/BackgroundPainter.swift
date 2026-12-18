import CoreGraphics
import ImageIO
import PencilKit
import UIKit

/// Shared, thread-safe caches for imported PDFs and background images.
final class AssetCache {
    static let shared = AssetCache()
    private var pdfs: [String: CGPDFDocument] = [:]
    private var images: [String: CGImage] = [:]
    private let lock = NSLock()
    /// PDF pages are drawn one at a time (tiles are rendered on several threads).
    let pdfDrawLock = NSLock()

    func pdf(at url: URL) -> CGPDFDocument? {
        lock.lock(); defer { lock.unlock() }
        if let d = pdfs[url.path] { return d }
        guard let d = CGPDFDocument(url as CFURL) else { return nil }
        if pdfs.count >= 4 { pdfs.removeAll() }
        pdfs[url.path] = d
        return d
    }

    func image(at url: URL) -> CGImage? {
        lock.lock(); defer { lock.unlock() }
        if let i = images[url.path] { return i }
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 3840
        ]
        guard let img = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
        if images.count >= 16 { images.removeAll() }
        images[url.path] = img
        return img
    }
}

/// Draws page backgrounds (paper colours, guide lines, templates, imported PDF pages and images).
/// Pure Core Graphics in a top-left-origin context — used by the screen tiles, thumbnails and PDF export.
enum BackgroundPainter {
    static func draw(_ spec: BackgroundSpec, size: CGSize, assets: URL?, in ctx: CGContext) {
        let paper = UIColor(hex: spec.kind == .pdf ? "#FFFFFF" : spec.paperHex)
        ctx.setFillColor(paper.cgColor)
        ctx.fill(CGRect(origin: .zero, size: size))

        let dark = paper.luminance < 0.45
        let k = CGFloat(spec.lineIntensity.clamped(0, 1))
        let line = dark ? UIColor(white: 1, alpha: 0.08 + 0.42 * k) : UIColor(red: 0.16, green: 0.30, blue: 0.58, alpha: 0.10 + 0.5 * k)
        let strong = dark ? UIColor(white: 1, alpha: 0.22 + 0.5 * k) : UIColor(red: 0.11, green: 0.31, blue: 0.98, alpha: 0.28 + 0.55 * k)
        let sp = CGFloat(max(14, spec.spacing))
        let w = size.width, h = size.height
        let unit = min(w, h) / 1080 // templates scale with the page

        switch spec.kind {
        case .blank:
            break

        case .ruled:
            var y = sp * 1.5
            while y < h - sp * 0.5 { hLine(ctx, y, 0, w, line, 1.5); y += sp }
            let mx = spec.rtl ? w - 120 * unit : 120 * unit
            vLine(ctx, mx, 0, h, UIColor(red: 0.88, green: 0.28, blue: 0.23, alpha: 0.25 + 0.45 * k), 2)

        case .grid:
            grid(ctx, size, sp, line, 1.2)

        case .dotted:
            ctx.setFillColor(strong.cgColor)
            var y = sp
            while y < h {
                var x = sp
                while x < w {
                    ctx.fillEllipse(in: CGRect(x: x - 2.2, y: y - 2.2, width: 4.4, height: 4.4))
                    x += sp
                }
                y += sp
            }

        case .isometric:
            // Vertical lines plus two families at ±30°.
            let dx = sp * cos(.pi / 6)
            var x: CGFloat = 0
            while x <= w { vLine(ctx, x, 0, h, line, 1); x += dx }
            let slope = tan(CGFloat.pi / 6)
            var c = -w * slope
            while c < h + w * slope {
                segment(ctx, CGPoint(x: 0, y: c), CGPoint(x: w, y: c + w * slope), line, 1)
                segment(ctx, CGPoint(x: 0, y: c + w * slope), CGPoint(x: w, y: c), line, 1)
                c += sp
            }

        case .graph:
            grid(ctx, size, sp / 5, line.withAlphaComponent(line.cgColor.alpha * 0.55), 0.8)
            grid(ctx, size, sp, strong.withAlphaComponent(strong.cgColor.alpha * 0.7), 1.4)

        case .math:
            grid(ctx, size, sp, line, 1.1)
            let cx = (w / 2 / sp).rounded() * sp, cy = (h / 2 / sp).rounded() * sp
            hLine(ctx, cy, 0, w, strong, 3)
            vLine(ctx, cx, 0, h, strong, 3)
            arrow(ctx, CGPoint(x: w - 6, y: cy), CGPoint(x: 1, y: 0), 16 * unit, strong)
            arrow(ctx, CGPoint(x: cx, y: 6), CGPoint(x: 0, y: -1), 16 * unit, strong)
            var x = cx.truncatingRemainder(dividingBy: sp)
            while x < w { vLine(ctx, x, cy - 7, cy + 7, strong, 2); x += sp }
            var y = cy.truncatingRemainder(dividingBy: sp)
            while y < h { hLine(ctx, y, cx - 7, cx + 7, strong, 2); y += sp }

        case .arabic:
            // Three guides per writing line: ascender (dashed), baseline (solid), descender (dashed).
            let rowH = sp * 2.6
            var top = sp
            while top + sp * 1.9 < h {
                hLine(ctx, top, 0, w, line, 1, dash: [10, 10])
                hLine(ctx, top + sp, 0, w, strong, 2.2)
                hLine(ctx, top + sp * 1.55, 0, w, line, 1, dash: [10, 10])
                top += rowH
            }
            let mx = spec.rtl ? w - 110 * unit : 110 * unit
            vLine(ctx, mx, 0, h, UIColor(red: 0.88, green: 0.28, blue: 0.23, alpha: 0.25 + 0.45 * k), 2)

        case .cornell:
            let header = 150 * unit, summary = h * 0.2, cue = w * 0.28
            hLine(ctx, header, 0, w, strong, 2.5)
            hLine(ctx, h - summary, 0, w, strong, 2.5)
            let cx = spec.rtl ? w - cue : cue
            vLine(ctx, cx, header, h - summary, strong, 2.5)
            var y = header + sp
            while y < h - summary - 4 {
                if spec.rtl { hLine(ctx, y, 0, cx, line, 1.2) } else { hLine(ctx, y, cx, w, line, 1.2) }
                y += sp
            }

        case .mindmap:
            let c = CGPoint(x: w / 2, y: h / 2)
            let rw = 230 * unit, rh = 100 * unit
            let branches = 6
            for i in 0..<branches {
                let a = CGFloat(i) / CGFloat(branches) * 2 * .pi + .pi / 6
                let end = CGPoint(x: c.x + cos(a) * w * 0.33, y: c.y + sin(a) * h * 0.34)
                ctx.setStrokeColor(line.cgColor)
                ctx.setLineWidth(3)
                ctx.setLineDash(phase: 0, lengths: [])
                ctx.move(to: CGPoint(x: c.x + cos(a) * rw * 0.8, y: c.y + sin(a) * rh * 0.8))
                ctx.addQuadCurve(to: end, control: CGPoint(x: (c.x + end.x) / 2, y: end.y))
                ctx.strokePath()
                roundedRect(ctx, CGRect(x: end.x - 110 * unit, y: end.y - 38 * unit, width: 220 * unit, height: 76 * unit), 22 * unit, line, 2)
            }
            roundedRect(ctx, CGRect(x: c.x - rw, y: c.y - rh, width: rw * 2, height: rh * 2), rh, strong, 3.5)

        case .table:
            let m = 70 * unit, head = 120 * unit, title = 110 * unit
            let frame = CGRect(x: m, y: m + title, width: w - 2 * m, height: h - 2 * m - title)
            roundedRect(ctx, frame, 14 * unit, strong, 3)
            hLine(ctx, frame.minY + head, frame.minX, frame.maxX, strong, 3)
            vLine(ctx, frame.midX, frame.minY, frame.maxY, strong, 3)
            hLine(ctx, m + title * 0.75, m, w - m, line, 2)
            var y = frame.minY + head + (frame.height - head) / 5
            while y < frame.maxY - 4 { hLine(ctx, y, frame.minX, frame.maxX, line, 1.2); y += (frame.height - head) / 5 }

        case .lecture:
            let head = 170 * unit
            ctx.setFillColor(strong.withAlphaComponent(dark ? 0.10 : 0.07).cgColor)
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: head))
            hLine(ctx, head, 0, w, strong, 3)
            let side = spec.rtl ? w - 16 * unit : 0
            ctx.setFillColor(strong.cgColor)
            ctx.fill(CGRect(x: side, y: 0, width: 16 * unit, height: head))
            var y = head + sp * 1.4
            while y < h - sp * 0.5 { hLine(ctx, y, 60 * unit, w - 60 * unit, line, 1.3); y += sp }

        case .slide:
            let m = 80 * unit
            let barX = spec.rtl ? w - m - 10 * unit : m
            ctx.setFillColor(strong.cgColor)
            ctx.fill(CGRect(x: barX, y: m, width: 10 * unit, height: 120 * unit))
            hLine(ctx, m + 150 * unit, m, w - m, line, 2)
            roundedRect(ctx, CGRect(x: m, y: m + 190 * unit, width: w - 2 * m, height: h - 2 * m - 190 * unit), 18 * unit, line, 1.5, dash: [14, 12])

        case .filming:
            // Action-safe (95 %), title-safe (90 %), thirds, lower third and a presenter box.
            let action = CGRect(x: w * 0.025, y: h * 0.025, width: w * 0.95, height: h * 0.95)
            let titleSafe = CGRect(x: w * 0.05, y: h * 0.05, width: w * 0.9, height: h * 0.9)
            roundedRect(ctx, action, 0, line, 1.5, dash: [18, 12])
            roundedRect(ctx, titleSafe, 0, strong, 2, dash: [6, 10])
            for i in 1...2 {
                vLine(ctx, w * CGFloat(i) / 3, 0, h, line, 1, dash: [4, 14])
                hLine(ctx, h * CGFloat(i) / 3, 0, w, line, 1, dash: [4, 14])
            }
            hLine(ctx, h * 0.82, titleSafe.minX, titleSafe.maxX, strong, 2)
            let pw = w * 0.2, ph = pw * 9 / 16
            let px = spec.rtl ? titleSafe.minX : titleSafe.maxX - pw
            roundedRect(ctx, CGRect(x: px, y: titleSafe.maxY - ph - h * 0.2, width: pw, height: ph), 14 * unit, strong, 2, dash: [10, 8])
            let cm = 26 * unit
            for (x, y, sx, sy) in [(action.minX, action.minY, 1.0, 1.0), (action.maxX, action.minY, -1.0, 1.0),
                                   (action.minX, action.maxY, 1.0, -1.0), (action.maxX, action.maxY, -1.0, -1.0)] {
                segment(ctx, CGPoint(x: x, y: y), CGPoint(x: x + cm * CGFloat(sx), y: y), strong, 3)
                segment(ctx, CGPoint(x: x, y: y), CGPoint(x: x, y: y + cm * CGFloat(sy)), strong, 3)
            }

        case .pdf:
            if let name = spec.asset, let assets, let doc = AssetCache.shared.pdf(at: assets.appendingPathComponent(name)),
               let page = doc.page(at: spec.pdfPage + 1) {
                drawPDF(page, size: size, in: ctx)
            }

        case .image:
            if let name = spec.asset, let assets, let img = AssetCache.shared.image(at: assets.appendingPathComponent(name)) {
                let iw = CGFloat(img.width), ih = CGFloat(img.height)
                let s = max(w / iw, h / ih)
                let r = CGRect(x: (w - iw * s) / 2, y: (h - ih * s) / 2, width: iw * s, height: ih * s)
                ctx.saveGState()
                ctx.clip(to: CGRect(origin: .zero, size: size))
                ctx.translateBy(x: 0, y: r.minY + r.maxY)
                ctx.scaleBy(x: 1, y: -1)
                ctx.draw(img, in: r)
                ctx.restoreGState()
            }
        }
    }

    /// Draws a PDF page (crop box, rotation applied) so that it fills `size` in a top-left-origin context.
    static func drawPDF(_ page: CGPDFPage, size: CGSize, in ctx: CGContext) {
        let box = page.getBoxRect(.cropBox)
        let rot = ((Int(page.rotationAngle) % 360) + 360) % 360
        let natural = PDFGeometry.naturalSize(page)
        ctx.saveGState()
        ctx.translateBy(x: 0, y: size.height)
        ctx.scaleBy(x: size.width / natural.width, y: -size.height / natural.height)
        switch rot {
        case 90:
            ctx.translateBy(x: 0, y: natural.height)
            ctx.rotate(by: -.pi / 2)
        case 180:
            ctx.translateBy(x: natural.width, y: natural.height)
            ctx.rotate(by: .pi)
        case 270:
            ctx.translateBy(x: natural.width, y: 0)
            ctx.rotate(by: .pi / 2)
        default:
            break
        }
        ctx.translateBy(x: -box.minX, y: -box.minY)
        ctx.clip(to: box)
        ctx.interpolationQuality = .high
        AssetCache.shared.pdfDrawLock.lock()
        ctx.drawPDFPage(page)
        AssetCache.shared.pdfDrawLock.unlock()
        ctx.restoreGState()
    }

    // MARK: Primitives

    private static func stroke(_ ctx: CGContext, _ color: UIColor, _ width: CGFloat, _ dash: [CGFloat]) {
        ctx.setStrokeColor(color.cgColor)
        ctx.setLineWidth(width)
        ctx.setLineDash(phase: 0, lengths: dash)
        ctx.strokePath()
    }

    private static func hLine(_ ctx: CGContext, _ y: CGFloat, _ x0: CGFloat, _ x1: CGFloat, _ color: UIColor, _ width: CGFloat, dash: [CGFloat] = []) {
        ctx.move(to: CGPoint(x: x0, y: y))
        ctx.addLine(to: CGPoint(x: x1, y: y))
        stroke(ctx, color, width, dash)
    }

    private static func vLine(_ ctx: CGContext, _ x: CGFloat, _ y0: CGFloat, _ y1: CGFloat, _ color: UIColor, _ width: CGFloat, dash: [CGFloat] = []) {
        ctx.move(to: CGPoint(x: x, y: y0))
        ctx.addLine(to: CGPoint(x: x, y: y1))
        stroke(ctx, color, width, dash)
    }

    private static func segment(_ ctx: CGContext, _ a: CGPoint, _ b: CGPoint, _ color: UIColor, _ width: CGFloat) {
        ctx.move(to: a)
        ctx.addLine(to: b)
        stroke(ctx, color, width, [])
    }

    private static func grid(_ ctx: CGContext, _ size: CGSize, _ sp: CGFloat, _ color: UIColor, _ width: CGFloat) {
        var x = sp
        while x < size.width { ctx.move(to: CGPoint(x: x, y: 0)); ctx.addLine(to: CGPoint(x: x, y: size.height)); x += sp }
        var y = sp
        while y < size.height { ctx.move(to: CGPoint(x: 0, y: y)); ctx.addLine(to: CGPoint(x: size.width, y: y)); y += sp }
        stroke(ctx, color, width, [])
    }

    private static func roundedRect(_ ctx: CGContext, _ r: CGRect, _ radius: CGFloat, _ color: UIColor, _ width: CGFloat, dash: [CGFloat] = []) {
        let rad = min(radius, min(r.width, r.height) / 2)
        ctx.addPath(CGPath(roundedRect: r, cornerWidth: rad, cornerHeight: rad, transform: nil))
        stroke(ctx, color, width, dash)
    }

    private static func arrow(_ ctx: CGContext, _ tip: CGPoint, _ dir: CGPoint, _ s: CGFloat, _ color: UIColor) {
        let nx = -dir.y, ny = dir.x
        ctx.move(to: tip)
        ctx.addLine(to: CGPoint(x: tip.x - dir.x * s + nx * s * 0.5, y: tip.y - dir.y * s + ny * s * 0.5))
        ctx.addLine(to: CGPoint(x: tip.x - dir.x * s - nx * s * 0.5, y: tip.y - dir.y * s - ny * s * 0.5))
        ctx.closePath()
        ctx.setFillColor(color.cgColor)
        ctx.fillPath()
    }
}

/// Off-screen rendering of whole pages: thumbnails, exports, previews.
enum PageRenderer {
    static func inkImage(_ drawing: PKDrawing, rect: CGRect, scale: CGFloat) -> UIImage {
        var img = UIImage()
        // PencilKit adapts ink colours to dark mode; pages always render with their literal colours.
        UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
            img = drawing.image(from: rect, scale: scale)
        }
        return img
    }

    static func image(page: BoardPage, drawing: PKDrawing?, assets: URL?, maxDimension: CGFloat) -> UIImage {
        let scale = maxDimension / max(page.size.width, page.size.height)
        let out = CGSize(width: max(1, (page.size.width * scale).rounded()), height: max(1, (page.size.height * scale).rounded()))
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        return UIGraphicsImageRenderer(size: out, format: fmt).image { rc in
            let ctx = rc.cgContext
            ctx.saveGState()
            ctx.scaleBy(x: scale, y: scale)
            BackgroundPainter.draw(page.background, size: page.size, assets: assets, in: ctx)
            ElementPainter.draw(page.elements, assets: assets, in: ctx)
            ctx.restoreGState()
            if let d = drawing.map(StrokeFX.withoutGhosts), !d.strokes.isEmpty {
                inkImage(d, rect: CGRect(origin: .zero, size: page.size), scale: scale).draw(in: CGRect(origin: .zero, size: out))
            }
        }
    }

    /// Writes the notebook as a PDF. Backgrounds stay vector (imported PDF pages keep their original quality).
    static func exportPDF(doc: NotebookDocument, store: DocumentStore, includeInk: Bool, includeHidden: Bool, to url: URL) throws {
        let pages = doc.pages.filter { includeHidden || !$0.isHidden }
        let assets = store.assetsURL(doc.id)
        let first = pages.first?.size ?? CGSize(width: 1920, height: 1080)
        let renderer = UIGraphicsPDFRenderer(bounds: CGRect(origin: .zero, size: first))
        try renderer.writePDF(to: url) { rc in
            for page in pages {
                autoreleasepool {
                    let bounds = CGRect(origin: .zero, size: page.size)
                    rc.beginPage(withBounds: bounds, pageInfo: [:])
                    BackgroundPainter.draw(page.background, size: page.size, assets: assets, in: rc.cgContext)
                    ElementPainter.draw(page.elements, assets: assets, in: rc.cgContext)
                    if includeInk {
                        let d = StrokeFX.withoutGhosts(store.loadDrawing(doc.id, page: page.id))
                        if !d.strokes.isEmpty { inkImage(d, rect: bounds, scale: 2).draw(in: bounds) }
                    }
                }
            }
        }
    }

    static func exportPNG(page: BoardPage, drawing: PKDrawing, assets: URL?, to url: URL) throws {
        let img = image(page: page, drawing: drawing, assets: assets, maxDimension: max(page.size.width, page.size.height) * 2)
        guard let data = img.pngData() else { throw StoreError.missingNotebook }
        try data.write(to: url, options: .atomic)
    }
}
