import PencilKit
import UIKit

private final class InstantTiledLayer: CATiledLayer {
    override class func fadeDuration() -> CFTimeInterval { 0 }
}

/// Page background drawn in tiles: only what is visible is rendered, at the resolution of the current zoom,
/// so a deep zoom or a 4K external screen never allocates a full-page bitmap.
final class BackgroundTiledView: UIView {
    override class var layerClass: AnyClass { InstantTiledLayer.self }

    private let lock = NSLock()
    private var spec = BackgroundSpec()
    private var pageSize = CGSize(width: 1920, height: 1080)
    private var assets: URL?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = true
        isUserInteractionEnabled = false
        if let tiled = layer as? CATiledLayer {
            tiled.tileSize = CGSize(width: 512, height: 512)
            tiled.levelsOfDetail = 5
            tiled.levelsOfDetailBias = 3
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func configure(spec: BackgroundSpec, pageSize: CGSize, assets: URL?) {
        lock.lock()
        self.spec = spec
        self.pageSize = pageSize
        self.assets = assets
        lock.unlock()
        layer.contents = nil
        layer.setNeedsDisplay()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if let scale = window?.screen.scale { layer.contentsScale = scale }
    }

    // Called on background threads by the tiled layer.
    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        lock.lock()
        let s = spec, size = pageSize, a = assets
        lock.unlock()
        BackgroundPainter.draw(s, size: size, assets: a, in: ctx)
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
                let l = strokeLayer(color.withAlphaComponent(style.opacity * 0.45), style.width)
                l.lineCap = .butt
                liveLayers = [l]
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

    func setSpotlight(center: CGPoint?, radius: CGFloat) {
        quiet {
            guard let center else {
                spotlightLayer.isHidden = true
                return
            }
            let path = CGMutablePath()
            path.addRect(bounds.insetBy(dx: -4000, dy: -4000))
            path.addEllipse(in: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
            spotlightLayer.path = path
            spotlightLayer.fillColor = UIColor.black.withAlphaComponent(spotlightDim).cgColor
            spotlightLayer.isHidden = false
        }
    }
}

/// The page as a stack of layers inside one PencilKit canvas: tiled background, ink, overlay.
/// The canvas itself scrolls and zooms; the other layers follow its zoom. Used by the teacher's
/// editor (interactive) and by every audience display (driven programmatically).
final class PageStackView: UIView {
    let canvas = PKCanvasView()
    let background = BackgroundTiledView()
    let overlay = InkOverlayView()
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

        for v in [background, overlay] as [UIView] {
            v.layer.anchorPoint = .zero
            v.layer.position = .zero
        }
        canvas.insertSubview(background, at: 0)
        canvas.addSubview(overlay)
        applyPageSize()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func configure(page: BoardPage, assets: URL?) {
        pageSize = page.size
        applyPageSize()
        background.configure(spec: page.background, pageSize: page.size, assets: assets)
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
        overlay.bounds = b
    }

    /// Keeps the background and overlay glued to the ink at the current zoom.
    func syncLayers() {
        let z = canvas.zoomScale
        let t = CGAffineTransform(scaleX: z, y: z)
        background.transform = t
        overlay.transform = t
        background.layer.position = .zero
        overlay.layer.position = .zero
        let target = CGSize(width: pageSize.width * z, height: pageSize.height * z)
        if abs(canvas.contentSize.width - target.width) > 0.5 || abs(canvas.contentSize.height - target.height) > 0.5 {
            canvas.contentSize = target
        }
        // PencilKit keeps its own content view; make sure our overlay stays on top and the background below.
        if canvas.subviews.first !== background { canvas.sendSubviewToBack(background) }
        if canvas.subviews.last !== overlay { canvas.bringSubviewToFront(overlay) }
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
