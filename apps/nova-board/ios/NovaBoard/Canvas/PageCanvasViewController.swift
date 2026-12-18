import PencilKit
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Watches the touch that PencilKit is drawing with, without ever recognising anything itself.
/// It gives NOVA Board the points of the stroke in progress (PencilKit only reports finished strokes),
/// which is what lets the audience display follow the pen in real time.
final class StrokeTapRecognizer: UIGestureRecognizer {
    enum Phase { case began, moved, ended, cancelled }

    var pencilOnly = false
    var onPencil: (() -> Void)?
    /// Samples are in the coordinate space of the recogniser's view.
    var onStroke: ((Phase, [InkSample]) -> Void)?
    private weak var tracked: UITouch?

    private func sample(_ t: UITouch) -> InkSample {
        let p = view.map { t.preciseLocation(in: $0) } ?? .zero
        let force = t.maximumPossibleForce > 0 ? t.force : 0
        return InkSample(p: p, force: force, altitude: t.type == .pencil ? t.altitudeAngle : .pi / 2, time: t.timestamp)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if touches.contains(where: { $0.type == .pencil }) { onPencil?() }
        if let current = tracked {
            // A second finger means scroll/zoom: PencilKit drops the stroke, so do we.
            if current.type != .pencil, touches.contains(where: { $0.type != .pencil }) {
                tracked = nil
                onStroke?(.cancelled, [])
            }
            return
        }
        let candidate = touches.first { pencilOnly ? $0.type == .pencil : true }
        guard let t = candidate else { return }
        if t.type != .pencil, (event.allTouches?.filter { $0.type != .pencil && $0.phase != .ended && $0.phase != .cancelled }.count ?? 1) > 1 { return }
        tracked = t
        onStroke?(.began, [sample(t)])
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = tracked, touches.contains(t) else { return }
        let all = event.coalescedTouches(for: t) ?? [t]
        onStroke?(.moved, all.map(sample))
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = tracked, touches.contains(t) else { return }
        tracked = nil
        onStroke?(.ended, [sample(t)])
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = tracked, touches.contains(t) else { return }
        tracked = nil
        onStroke?(.cancelled, [])
        state = .failed
    }

    override func reset() {
        super.reset()
        tracked = nil
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }
}

/// What the teacher's pen is doing right now, forwarded to the audience displays.
enum LiveInkEvent {
    case begin(LiveStyle)
    case append([InkSample])
    case end
    case cancel
    case laser(CGPoint?, colorHex: String, size: CGFloat)
    case fading([CGPoint], LiveStyle, TimeInterval)
    case spotlight(CGPoint)
}

/// The teacher's page: PencilKit canvas with zoom, NOVA Board's own pens, Apple Pencil gestures.
final class PageCanvasViewController: UIViewController, PKCanvasViewDelegate, UIGestureRecognizerDelegate, UIPencilInteractionDelegate {
    /// Rebuilt for every page: a PencilKit canvas that is given another drawing and another zoom in the same
    /// moment can keep showing tiles of the previous page, so each page gets a canvas of its own.
    private(set) var stack = PageStackView()
    var canvas: PKCanvasView { stack.canvas }

    var onDrawingChanged: ((PKDrawing) -> Void)?
    var onViewport: ((CGRect) -> Void)?
    var onLive: ((LiveInkEvent) -> Void)?
    var onPencilDetected: (() -> Void)?
    var onPencilDoubleTap: (() -> Void)?
    var onPencilSqueeze: (() -> Void)?
    var onElementsChanged: (([BoardElement], Bool) -> Void)?
    var onElementSelected: ((UUID?) -> Void)?

    private let tap = StrokeTapRecognizer()
    private var externalDisplayRegistration: AnyObject?
    private(set) var tool = ToolSnapshot()
    private var suppressChanges = false
    private var needsFit = true
    private var lastBounds = CGSize.zero
    private var strokePoints: [CGPoint] = []
    private var strokeStyle: LiveStyle?
    /// Broadcast mode: the page fills the board area edge to edge, and any bars around it are black.
    var fillsBounds = false {
        didSet {
            guard fillsBounds != oldValue, isViewLoaded else { return }
            view.backgroundColor = fillsBounds ? .black : Brand.workspace
            needsFit = true
            view.setNeedsLayout()
            applyAudienceFrame()
        }
    }
    /// Part of the page the audience's screen shows, outlined on the page (nil = nothing to outline).
    var audienceFrame: CGRect? {
        didSet { if audienceFrame != oldValue { applyAudienceFrame() } }
    }

    private func applyAudienceFrame() {
        guard isViewLoaded else { return }
        // Not in broadcast mode: there the board itself is what people watch.
        stack.overlay.setAudienceFrame(fillsBounds ? nil : audienceFrame)
    }
    var spotlightRadius: CGFloat = 220
    var spotlightVisible = false {
        didSet { if !spotlightVisible { stack.overlay.setSpotlight(center: nil, radius: 0) } }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = fillsBounds ? .black : Brand.workspace
        view.accessibilityIdentifier = "editor-canvas"
        tap.delegate = self
        tap.cancelsTouchesInView = false
        tap.delaysTouchesBegan = false
        tap.delaysTouchesEnded = false
        tap.onPencil = { [weak self] in self?.onPencilDetected?() }
        tap.onStroke = { [weak self] phase, samples in self?.strokeEvent(phase, samples) }
        attachStack()

        let pencil = UIPencilInteraction()
        pencil.delegate = self
        view.addInteraction(pencil)
        externalDisplayRegistration = ExternalDisplayAccessory.register(on: self)

        apply(tool)
    }

    // MARK: Page

    private func attachStack() {
        stack.frame = view.bounds
        stack.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.insertSubview(stack, at: 0)
        canvas.delegate = self
        canvas.alwaysBounceVertical = true
        canvas.alwaysBounceHorizontal = true
        canvas.addGestureRecognizer(tap)
        stack.elements.onChange = { [weak self] elements, commit in self?.onElementsChanged?(elements, commit) }
        stack.elements.onSelect = { [weak self] id in self?.onElementSelected?(id) }
        applyAudienceFrame()
    }

    private func replaceStack() {
        canvas.delegate = nil
        canvas.removeGestureRecognizer(tap)
        stack.removeFromSuperview()
        stack = PageStackView(frame: view.bounds)
        attachStack()
        strokeStyle = nil
        apply(tool)
    }

    func load(page: BoardPage, drawing: PKDrawing, assets: URL?) {
        loadViewIfNeeded()
        replaceStack()
        suppressChanges = true
        stack.configure(page: page, assets: assets)
        canvas.drawing = StrokeFX.withoutGhosts(drawing)
        suppressChanges = false
        canvas.undoManager?.removeAllActions()
        needsFit = true
        view.setNeedsLayout()
    }

    func updateBackground(page: BoardPage, assets: URL?) {
        stack.background.configure(spec: page.background, pageSize: page.size, assets: assets)
        stack.syncLayers()
    }

    var drawing: PKDrawing { StrokeFX.withoutGhosts(canvas.drawing) }

    func undo() { canvas.undoManager?.undo() }
    func redo() { canvas.undoManager?.redo() }

    // MARK: Zoom

    private var fitScale: CGFloat {
        let b = canvas.bounds.size
        guard b.width > 20, b.height > 20 else { return 1 }
        return min(b.width / stack.pageSize.width, b.height / stack.pageSize.height) * (fillsBounds ? 1 : 0.97)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let size = canvas.bounds.size
        guard size.width > 20 else { return }
        let fit = fitScale
        let wasAtFit = abs(canvas.zoomScale - canvas.minimumZoomScale / 0.6) < 0.01
        canvas.minimumZoomScale = fit * 0.6
        canvas.maximumZoomScale = max(fit * 10, 5)
        if needsFit || (size != lastBounds && wasAtFit) {
            needsFit = false
            canvas.zoomScale = fit
        }
        lastBounds = size
        stack.syncLayers()
        stack.centerContent()
        reportViewport()
    }

    func zoomToFit(animated: Bool = true) {
        canvas.setZoomScale(fitScale, animated: animated)
    }

    /// The page across the full width of the canvas — for a tall page on a wide iPad, like the audience sees it.
    func zoomToWidth(animated: Bool = true) {
        let b = canvas.bounds.size
        guard b.width > 20, stack.pageSize.width > 0 else { return }
        let z = (b.width / stack.pageSize.width * (fillsBounds ? 1 : 0.97)).clamped(canvas.minimumZoomScale, canvas.maximumZoomScale)
        canvas.setZoomScale(z, animated: animated)
    }

    func zoom(by factor: CGFloat) {
        let z = (canvas.zoomScale * factor).clamped(canvas.minimumZoomScale, canvas.maximumZoomScale)
        canvas.setZoomScale(z, animated: true)
    }

    private func reportViewport() {
        onViewport?(stack.visiblePageRect)
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        stack.syncLayers()
        stack.centerContent()
        reportViewport()
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        stack.syncLayers()
        reportViewport()
    }

    // MARK: Tools

    func apply(_ t: ToolSnapshot) {
        tool = t
        guard isViewLoaded else { return }
        canvas.drawingPolicy = t.fingerDraws ? .anyInput : .pencilOnly
        tap.pencilOnly = !t.fingerDraws
        switch t.active {
        case .pen: canvas.tool = InkFactory.pkTool(for: t.pen)
        case .eraserPartial: canvas.tool = InkFactory.eraser(partial: true, width: t.eraserWidth)
        case .eraserStroke: canvas.tool = InkFactory.eraser(partial: false, width: t.eraserWidth)
        case .lasso: canvas.tool = PKLassoTool()
        case .spotlight: canvas.tool = InkFactory.ghostTool()
        case .select: break
        }
        // Moving images and stickers: no ink is drawn, and the elements come above the ink.
        let selecting = t.active == .select
        canvas.drawingGestureRecognizer.isEnabled = !selecting
        stack.elementsOnTop = selecting
        stack.elements.isEditing = selecting
    }

    func setElements(_ elements: [BoardElement]) {
        stack.elements.set(elements)
    }

    func selectElement(_ id: UUID?) {
        stack.elements.select(id)
    }

    private func liveStyle() -> LiveStyle? {
        guard tool.active == .pen else { return nil }
        let p = tool.pen
        return LiveStyle(kind: p.kind, colorHex: p.colorHex, width: CGFloat(p.width), opacity: CGFloat(p.opacity), pen: p)
    }

    // MARK: Stroke in progress

    private func pagePoint(_ s: InkSample) -> InkSample {
        var out = s
        let z = max(canvas.zoomScale, 0.0001)
        out.p = CGPoint(x: s.p.x / z, y: s.p.y / z)
        return out
    }

    private func strokeEvent(_ phase: StrokeTapRecognizer.Phase, _ raw: [InkSample]) {
        let samples = raw.map(pagePoint)

        if tool.active == .spotlight {
            if let p = samples.last?.p, phase != .cancelled {
                stack.overlay.setSpotlight(center: p, radius: spotlightRadius)
                onLive?(.spotlight(p))
            }
            return
        }
        guard let style = (phase == .began ? liveStyle() : strokeStyle) else { return }
        let overlay = stack.overlay

        switch phase {
        case .began:
            strokeStyle = style
            strokePoints = samples.map(\.p)
            if style.kind == .laser {
                if let p = samples.last?.p {
                    overlay.laserMove(to: p, colorHex: style.colorHex, size: style.width)
                    onLive?(.laser(p, colorHex: style.colorHex, size: style.width))
                }
            } else {
                // PencilKit draws its own pens on this screen; NOVA Board's pens are previewed by the overlay.
                if style.kind.isCustom {
                    overlay.liveBegin(style)
                    overlay.liveAppend(samples)
                }
                if style.kind != .fading {
                    onLive?(.begin(style))
                    onLive?(.append(samples))
                }
            }

        case .moved:
            strokePoints.append(contentsOf: samples.map(\.p))
            if style.kind == .laser {
                if let p = samples.last?.p {
                    overlay.laserMove(to: p, colorHex: style.colorHex, size: style.width)
                    onLive?(.laser(p, colorHex: style.colorHex, size: style.width))
                }
            } else {
                if style.kind.isCustom { overlay.liveAppend(samples) }
                if style.kind != .fading { onLive?(.append(samples)) }
            }

        case .ended:
            strokeStyle = nil
            if style.kind == .laser {
                overlay.laserEnd()
                onLive?(.laser(nil, colorHex: style.colorHex, size: style.width))
            } else if style.kind == .fading {
                overlay.liveClear()
                overlay.addFading(strokePoints, style: style, lifetime: style.pen.lifetime)
                onLive?(.fading(strokePoints, style, style.pen.lifetime))
            } else {
                onLive?(.end)
                // The committed ink normally replaces the preview within a frame; never leave it behind.
                let generation = overlay.liveGeneration
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak overlay] in
                    if let overlay, overlay.liveGeneration == generation { overlay.liveClear() }
                }
            }

        case .cancelled:
            strokeStyle = nil
            overlay.liveClear()
            if style.kind == .laser {
                overlay.laserEnd()
                onLive?(.laser(nil, colorHex: style.colorHex, size: style.width))
            } else {
                onLive?(.cancel)
            }
        }
    }

    // MARK: PencilKit

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard !suppressChanges else { return }
        let pageRect = CGRect(origin: .zero, size: stack.pageSize).insetBy(dx: -2, dy: -2)
        let current = canvasView.drawing
        var kept: [PKStroke] = []
        var changed = false
        var added = false
        for s in current.strokes {
            if StrokeFX.isGhost(s) {
                changed = true
                if tool.active == .pen, tool.pen.kind.isCustom, !tool.pen.kind.isEphemeral {
                    let fx = StrokeFX.transform(s, pen: tool.pen).filter { $0.renderBounds.intersects(pageRect) }
                    if !fx.isEmpty { added = true }
                    kept.append(contentsOf: fx)
                }
            } else if !s.renderBounds.intersects(pageRect) {
                changed = true // drawn entirely outside the page
            } else {
                kept.append(s)
            }
        }

        if changed {
            let before = PKDrawing(strokes: current.strokes.filter { !StrokeFX.isGhost($0) && $0.renderBounds.intersects(pageRect) })
            let after = PKDrawing(strokes: kept)
            setDrawing(after)
            if added { registerUndo(to: before, from: after) }
            stack.overlay.liveEnd(after: 0.03)
            if added { onDrawingChanged?(after) }
            return
        }
        onDrawingChanged?(current)
    }

    private func setDrawing(_ d: PKDrawing) {
        suppressChanges = true
        canvas.drawing = d
        suppressChanges = false
    }

    private func registerUndo(to target: PKDrawing, from current: PKDrawing) {
        canvas.undoManager?.registerUndo(withTarget: self) { vc in
            vc.setDrawing(target)
            vc.registerUndo(to: current, from: target)
            vc.onDrawingChanged?(target)
        }
    }

    // MARK: Gestures

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
        onPencilDoubleTap?()
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        if squeeze.phase == .ended { onPencilSqueeze?() }
    }
}
