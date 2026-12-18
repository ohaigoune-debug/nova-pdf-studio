import PencilKit
import UIKit

/// Page background (paper, guide lines, template, imported PDF page or image) under the ink.
///
/// Two bitmaps, both rendered by BackgroundPainter:
///   • base   — the whole page at a modest resolution, drawn immediately so the page is never empty;
///   • detail — the visible part of the page at the exact resolution of the screen and the current zoom,
///              re-rendered off the main thread shortly after zooming or scrolling stops.
/// A deep zoom or a 4K external screen therefore stays sharp without ever allocating a huge full-page bitmap.
final class PageBackgroundView: UIView {
    private let baseLayer = CALayer()
    private let detailLayer = CALayer()
    private var spec = BackgroundSpec()
    private var pageSize = CGSize(width: 1920, height: 1080)
    private var assets: URL?
    private var generation = 0
    private var basePixelsPerPoint: CGFloat = 1
    private var detailRect = CGRect.null
    private var detailPixelsPerPoint: CGFloat = 0
    private var pending: DispatchWorkItem?
    private static let queue = DispatchQueue(label: "novaboard.background", qos: .userInitiated)

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isOpaque = true
        for l in [baseLayer, detailLayer] {
            l.contentsGravity = .resize
            l.minificationFilter = .trilinear
            l.isOpaque = true
            layer.addSublayer(l)
        }
        detailLayer.isHidden = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func configure(spec: BackgroundSpec, pageSize: CGSize, assets: URL?) {
        self.spec = spec
        self.pageSize = pageSize
        self.assets = assets
        generation += 1
        pending?.cancel()
        backgroundColor = UIColor(hex: spec.kind == .pdf ? "#FFFFFF" : spec.paperHex)
        let page = CGRect(origin: .zero, size: pageSize)
        basePixelsPerPoint = min(2, 1400 / max(pageSize.width, pageSize.height))
        let base = Self.render(spec, pageSize: pageSize, assets: assets, rect: page, pixelsPerPoint: basePixelsPerPoint)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        baseLayer.frame = page
        baseLayer.contents = base
        detailLayer.contents = nil
        detailLayer.isHidden = true
        CATransaction.commit()
        detailRect = .null
        detailPixelsPerPoint = 0
    }

    /// Tells the view which part of the page is on screen and at how many screen pixels per page point.
    func viewportChanged(_ visible: CGRect, pixelsPerPoint ppp: CGFloat) {
        guard visible.width > 1, visible.height > 1, ppp > 0 else { return }
        if ppp <= basePixelsPerPoint * 1.05 {
            // The base bitmap is already at least as sharp as the screen.
            pending?.cancel()
            if !detailLayer.isHidden {
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                detailLayer.isHidden = true
                CATransaction.commit()
            }
            detailRect = .null
            return
        }
        let covered = detailRect.insetBy(dx: -1, dy: -1).contains(visible) && abs(detailPixelsPerPoint - ppp) < ppp * 0.03
        if covered { return }
        pending?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.renderDetail(visible, ppp) }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: work)
    }

    private func renderDetail(_ visible: CGRect, _ ppp: CGFloat) {
        let page = CGRect(origin: .zero, size: pageSize)
        // A margin around the viewport so short scrolls stay sharp.
        let rect = visible.insetBy(dx: -visible.width * 0.2, dy: -visible.height * 0.2).intersection(page)
        guard !rect.isNull, rect.width > 1, rect.height > 1 else { return }
        let scale = min(ppp, 4096 / max(rect.width, rect.height))
        let gen = generation
        let spec = self.spec, size = pageSize, assets = self.assets
        Self.queue.async { [weak self] in
            let image = Self.render(spec, pageSize: size, assets: assets, rect: rect, pixelsPerPoint: scale)
            DispatchQueue.main.async {
                guard let self, self.generation == gen, let image else { return }
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                self.detailLayer.frame = rect
                self.detailLayer.contents = image
                self.detailLayer.isHidden = false
                CATransaction.commit()
                self.detailRect = rect
                self.detailPixelsPerPoint = ppp
            }
        }
    }

    /// Renders `rect` of the page (page coordinates) into a bitmap at `k` pixels per page point.
    static func render(_ spec: BackgroundSpec, pageSize: CGSize, assets: URL?, rect: CGRect, pixelsPerPoint k: CGFloat) -> CGImage? {
        let w = max(1, Int((rect.width * k).rounded(.up))), h = max(1, Int((rect.height * k).rounded(.up)))
        let info = CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: info) else { return nil }
        // Top-left origin, page coordinates — what BackgroundPainter expects.
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: k, y: -k)
        ctx.translateBy(x: -rect.minX, y: -rect.minY)
        ctx.clip(to: rect)
        BackgroundPainter.draw(spec, size: pageSize, assets: assets, in: ctx)
        return ctx.makeImage()
    }
}

/// How a stroke that is still being drawn (or a temporary one) should look.
struct LiveStyle: Equatable {
    var kind: PenKind
    var colorHex: String
    var width: CGFloat
    var opacity: CGFloat
    var pen: PenPreset
}

/// Ink that is not (yet) part of the page: the stroke in progress, the laser pointer, fading ink and the spotlight.
/// Lives in page coordinates above the PencilKit ink, on the teacher's canvas and on every audience display.
final class InkOverlayView: UIView {
    private var samples: [InkSample] = []
    private var style: LiveStyle?
    private var liveLayers: [CAShapeLayer] = []
    private var generation = 0

    private let laserTrail = CAShapeLayer()
    private let laserDot = CAShapeLayer()
    private var laserPoints: [CGPoint] = []

    private let spotlightLayer = CAShapeLayer()
    private let audienceFrameLayer = CAShapeLayer()
    /// Darkness outside the spotlight (lighter on the teacher's screen so they can keep reading the page).
    var spotlightDim: CGFloat = 0.3

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isOpaque = false
        backgroundColor = .clear
        spotlightLayer.fillRule = .evenOdd
        spotlightLayer.isHidden = true
        layer.addSublayer(spotlightLayer)
        audienceFrameLayer.fillColor = nil
        audienceFrameLayer.strokeColor = UIColor(hex: "#3D8BFF").withAlphaComponent(0.95).cgColor
        audienceFrameLayer.lineWidth = 6
        audienceFrameLayer.isHidden = true
        layer.addSublayer(audienceFrameLayer)
        laserTrail.fillColor = nil
        laserTrail.lineCap = .round
        laserTrail.lineJoin = .round
        layer.addSublayer(laserTrail)
        laserDot.shadowOpacity = 0.9
        laserDot.shadowOffset = .zero
        layer.addSublayer(laserDot)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    private func quiet(_ block: () -> Void) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        block()
        CATransaction.commit()
    }

    // MARK: Stroke in progress

    func liveBegin(_ style: LiveStyle) {
        liveClear()
        self.style = style
        samples = []
        let color = UIColor(hex: style.colorHex)
        quiet {
            switch style.kind {
            case .neon:
                liveLayers = [
                    strokeLayer(color.withAlphaComponent(0.10), style.width * 3.4),
                    strokeLayer(color.withAlphaComponent(0.22), style.width * 2.0),
                    strokeLayer(color.mixed(with: .white, 0.7), style.width * 0.8)
                ]
            case .calligraphy, .brush:
                let l = CAShapeLayer()
                l.fillColor = color.withAlphaComponent(style.opacity).cgColor
                l.strokeColor = nil
                liveLayers = [l]
            case .highlighter:
                liveLayers = [strokeLayer(color.withAlphaComponent(style.opacity * StrokeFX.highlighterAlpha), style.width)]
            default:
                liveLayers = [strokeLayer(color.withAlphaComponent(style.opacity), style.width)]
            }
            for l in liveLayers { layer.addSublayer(l) }
        }
    }

    func liveAppend(_ new: [InkSample]) {
        guard let style, !liveLayers.isEmpty else { return }
        samples.append(contentsOf: new)
        let pts = samples.map(\.p)
        quiet {
            switch style.kind {
            case .calligraphy:
                liveLayers[0].path = StrokeGeometry.outline(pts, widths: StrokeGeometry.calligraphyWidths(samples, pen: style.pen))
            case .brush:
                liveLayers[0].path = StrokeGeometry.outline(pts, widths: StrokeGeometry.brushWidths(samples, pen: style.pen))
            case .highlighter, .wavy, .dashed, .dotted, .arrow:
                // Same geometry as the ink that will be committed.
                let path = CGMutablePath()
                for line in StrokeFX.polylines(style.kind, points: pts, width: style.width) where !line.isEmpty {
                    path.addLines(between: line)
                }
                liveLayers[0].path = path
            default:
                let path = StrokeGeometry.centerLine(pts)
                for l in liveLayers { l.path = path }
            }
        }
    }

    /// Removes the preview, optionally a moment later (lets the committed ink appear first, without a blink).
    func liveEnd(after delay: TimeInterval = 0) {
        let layers = liveLayers
        liveLayers = []
        style = nil
        samples = []
        generation += 1
        guard !layers.isEmpty else { return }
        if delay <= 0 {
            quiet { layers.forEach { $0.removeFromSuperlayer() } }
        } else {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                layers.forEach { $0.removeFromSuperlayer() }
                CATransaction.commit()
            }
        }
    }

    func liveClear() { liveEnd(after: 0) }

    var hasLiveStroke: Bool { !liveLayers.isEmpty }
    var liveGeneration: Int { generation }

    private func strokeLayer(_ color: UIColor, _ width: CGFloat) -> CAShapeLayer {
        let l = CAShapeLayer()
        l.fillColor = nil
        l.strokeColor = color.cgColor
        l.lineWidth = width
        l.lineCap = .round
        l.lineJoin = .round
        return l
    }

    // MARK: Fading ink

    func addFading(_ pts: [CGPoint], style: LiveStyle, lifetime: TimeInterval) {
        guard !pts.isEmpty else { return }
        let l = strokeLayer(UIColor(hex: style.colorHex), style.width)
        l.path = StrokeGeometry.centerLine(pts)
        layer.addSublayer(l)
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 1
        fade.toValue = 0
        fade.beginTime = CACurrentMediaTime() + lifetime * 0.55
        fade.duration = max(0.3, lifetime * 0.45)
        fade.fillMode = .both
        fade.isRemovedOnCompletion = false
        l.add(fade, forKey: "fade")
        DispatchQueue.main.asyncAfter(deadline: .now() + lifetime + 0.1) { l.removeFromSuperlayer() }
    }

    // MARK: Laser pointer

    func laserMove(to p: CGPoint, colorHex: String, size: CGFloat) {
        let color = UIColor(hex: colorHex)
        laserPoints.append(p)
        if laserPoints.count > 16 { laserPoints.removeFirst(laserPoints.count - 16) }
        quiet {
            laserDot.removeAnimation(forKey: "out")
            laserTrail.removeAnimation(forKey: "out")
            laserDot.opacity = 1
            laserTrail.opacity = 1
            laserDot.path = CGPath(ellipseIn: CGRect(x: p.x - size / 2, y: p.y - size / 2, width: size, height: size), transform: nil)
            laserDot.fillColor = color.mixed(with: .white, 0.25).cgColor
            laserDot.shadowColor = color.cgColor
            laserDot.shadowRadius = size
            laserTrail.path = StrokeGeometry.centerLine(laserPoints)
            laserTrail.strokeColor = color.withAlphaComponent(0.45).cgColor
            laserTrail.lineWidth = size * 0.45
        }
    }

    func laserEnd() {
        laserPoints = []
        for l in [laserDot, laserTrail] {
            let a = CABasicAnimation(keyPath: "opacity")
            a.fromValue = 1
            a.toValue = 0
            a.duration = 0.45
            a.fillMode = .forwards
            a.isRemovedOnCompletion = false
            l.add(a, forKey: "out")
        }
    }

    // MARK: Spotlight

    /// Outline, in page coordinates, of the part of the page the audience's screen is showing.
    /// Only the teacher's canvas draws it.
    func setAudienceFrame(_ rect: CGRect?) {
        quiet {
            guard let rect, rect.width > 8, rect.height > 8 else {
                audienceFrameLayer.isHidden = true
                return
            }
            audienceFrameLayer.path = CGPath(rect: rect.insetBy(dx: 3, dy: 3), transform: nil)
            audienceFrameLayer.isHidden = false
        }
    }

    func setSpotlight(center: CGPoint?, radius: CGFloat) {
        quiet {
            guard let center else {
                spotlightLayer.isHidden = true
                return
            }
            let path = CGMutablePath()
            path.addRect(bounds)
            path.addEllipse(in: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
            spotlightLayer.path = path
            spotlightLayer.fillColor = UIColor.black.withAlphaComponent(spotlightDim).cgColor
            spotlightLayer.isHidden = false
        }
    }
}

/// The page as a stack of layers inside one PencilKit canvas: background, ink, overlay.
/// The canvas itself scrolls and zooms; the other layers follow its zoom. Used by the teacher's
/// editor (interactive) and by every audience display (driven programmatically).
final class PageStackView: UIView {
    let canvas = PKCanvasView()
    let background = PageBackgroundView()
    let elements = ElementsView()
    let overlay = InkOverlayView()
    /// True while the "move" tool is active: images and stickers come above the ink to be handled.
    var elementsOnTop = false {
        didSet { if oldValue != elementsOnTop { syncLayers() } }
    }
    private(set) var pageSize = CGSize(width: 1920, height: 1080)

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        canvas.frame = bounds
        canvas.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        // PencilKit recolours ink in dark mode; a board must show the colours the teacher chose.
        canvas.overrideUserInterfaceStyle = .light
        canvas.contentInsetAdjustmentBehavior = .never
        canvas.showsVerticalScrollIndicator = false
        canvas.showsHorizontalScrollIndicator = false
        canvas.bouncesZoom = true
        addSubview(canvas)

        for v in [background, elements, overlay] as [UIView] {
            v.layer.anchorPoint = .zero
            v.layer.position = .zero
        }
        canvas.insertSubview(background, at: 0)
        canvas.addSubview(elements)
        canvas.addSubview(overlay)
        applyPageSize()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func configure(page: BoardPage, assets: URL?) {
        pageSize = page.size
        applyPageSize()
        background.configure(spec: page.background, pageSize: page.size, assets: assets)
        elements.assets = assets
        elements.set(page.elements)
        overlay.liveClear()
        syncLayers()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        syncLayers()
    }

    private func applyPageSize() {
        let b = CGRect(origin: .zero, size: pageSize)
        background.bounds = b
        elements.bounds = b
        overlay.bounds = b
    }

    /// Keeps the background and overlay glued to the ink at the current zoom.
    func syncLayers() {
        let z = canvas.zoomScale
        let t = CGAffineTransform(scaleX: z, y: z)
        background.transform = t
        elements.transform = t
        overlay.transform = t
        background.layer.position = .zero
        elements.layer.position = .zero
        overlay.layer.position = .zero
        elements.zoomScale = z
        let target = CGSize(width: pageSize.width * z, height: pageSize.height * z)
        if abs(canvas.contentSize.width - target.width) > 0.5 || abs(canvas.contentSize.height - target.height) > 0.5 {
            canvas.contentSize = target
        }
        // PencilKit keeps its own content view; make sure our overlay stays on top and the background below.
        if canvas.subviews.first !== background { canvas.sendSubviewToBack(background) }
        if elementsOnTop {
            if canvas.subviews.last !== elements {
                canvas.bringSubviewToFront(overlay)
                canvas.bringSubviewToFront(elements)
            }
        } else {
            if canvas.subviews.firstIndex(of: elements) != 1 { canvas.insertSubview(elements, at: 1) }
            if canvas.subviews.last !== overlay { canvas.bringSubviewToFront(overlay) }
        }
        let screenScale = window?.screen.scale ?? traitCollection.displayScale
        background.viewportChanged(visiblePageRect, pixelsPerPoint: z * max(screenScale, 1))
    }

    /// Visible part of the page, in page coordinates.
    var visiblePageRect: CGRect {
        let z = max(canvas.zoomScale, 0.0001)
        let r = CGRect(x: canvas.contentOffset.x / z, y: canvas.contentOffset.y / z, width: canvas.bounds.width / z, height: canvas.bounds.height / z)
        return r.intersection(CGRect(origin: .zero, size: pageSize))
    }

    /// Centres the page when it is smaller than the viewport.
    func centerContent() {
        let z = canvas.zoomScale
        let ix = max(0, (canvas.bounds.width - pageSize.width * z) / 2)
        let iy = max(0, (canvas.bounds.height - pageSize.height * z) / 2)
        let inset = UIEdgeInsets(top: iy, left: ix, bottom: iy, right: ix)
        if canvas.contentInset != inset { canvas.contentInset = inset }
    }
}
