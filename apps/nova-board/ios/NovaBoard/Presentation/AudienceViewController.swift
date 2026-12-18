import Combine
import PencilKit
import SwiftUI
import UIKit

/// What the students see: the current page (or part of it), its ink, the pen in motion, the laser and the
/// spotlight — and nothing else. No toolbars, menus, notes or page list ever exist in this view.
final class AudienceViewController: UIViewController {
    /// Previews inside the teacher's panel are not counted as real outputs.
    var isPreview = false

    private let hub = PresentationHub.shared
    private let stage = UIView()
    private var stack = PageStackView()
    private let blackoutView = UIView()
    private let idle = UILabel()
    private let frozenBadge = UILabel()
    private var bag = Set<AnyCancellable>()
    private var wasFrozen = false
    private var lastTarget: CGRect?
    private var applied: (target: CGRect, size: CGSize)?
    private var bandPage: UUID?
    private var attached = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        view.isUserInteractionEnabled = false
        view.accessibilityIdentifier = isPreview ? "audience-preview" : "audience-output"

        idle.text = "NOVA Board"
        idle.textColor = UIColor(white: 1, alpha: 0.35)
        idle.font = .systemFont(ofSize: 28, weight: .semibold)
        idle.textAlignment = .center
        view.addSubview(idle)

        stage.clipsToBounds = true
        stage.backgroundColor = .black
        view.addSubview(stage)
        installStack()

        blackoutView.backgroundColor = .black
        blackoutView.isHidden = true
        view.addSubview(blackoutView)

        // Only the in-app preview tells the teacher the picture is frozen; real outputs stay clean.
        frozenBadge.text = "  ❄︎  "
        frozenBadge.textColor = .white
        frozenBadge.backgroundColor = UIColor(red: 0.11, green: 0.31, blue: 0.98, alpha: 0.9)
        frozenBadge.font = .systemFont(ofSize: 13, weight: .bold)
        frozenBadge.layer.cornerRadius = 8
        frozenBadge.layer.masksToBounds = true
        frozenBadge.isHidden = true
        view.addSubview(frozenBadge)

        hub.changes
            .sink { [weak self] change in self?.handle(change) }
            .store(in: &bag)
        wasFrozen = hub.frozen
        refreshAll()
        applyState()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if !isPreview, !attached {
            attached = true
            hub.outputAttached()
        }
        refreshAll()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        detach()
    }

    func detach() {
        hub.reportTarget(nil, from: self, isPreview: isPreview)
        if attached {
            attached = false
            hub.outputDetached()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        blackoutView.frame = view.bounds
        idle.frame = view.bounds
        frozenBadge.sizeToFit()
        frozenBadge.frame.origin = CGPoint(x: 8, y: 8)
        relayout()
    }

    /// A fresh PencilKit canvas for every page (see PageCanvasViewController.stack).
    private func installStack() {
        stack.removeFromSuperview()
        stack = PageStackView(frame: stage.bounds)
        stage.addSubview(stack)
        applied = nil
        stack.isUserInteractionEnabled = false
        stack.canvas.isUserInteractionEnabled = false
        stack.canvas.minimumZoomScale = 0.02
        stack.canvas.maximumZoomScale = 80
        stack.canvas.bouncesZoom = false
        stack.overlay.spotlightDim = 0.86
    }

    private func handle(_ change: PresentationHub.Change) {
        switch change {
        case .state:
            applyState()
        case .content:
            if !hub.frozen { refreshAll() }
        case .drawing:
            if !hub.frozen {
                stack.canvas.drawing = hub.drawing
                stack.overlay.liveEnd(after: 0.12)
            }
        case .elements:
            if !hub.frozen { stack.elements.set(hub.content?.page.elements ?? []) }
        case .layout:
            if !hub.frozen { relayout() }
        case .live(let event):
            if !hub.frozen { forward(event) }
        }
    }

    private func applyState() {
        blackoutView.isHidden = !hub.blackout
        frozenBadge.isHidden = !(isPreview && hub.frozen)
        if wasFrozen && !hub.frozen { refreshAll() }
        wasFrozen = hub.frozen
        guard !hub.frozen else { return }
        if hub.spotlightOn, hub.content != nil {
            stack.overlay.setSpotlight(center: hub.spotlightCenter, radius: hub.spotlightRadius)
        } else {
            stack.overlay.setSpotlight(center: nil, radius: 0)
        }
    }

    private func refreshAll() {
        guard isViewLoaded else { return }
        guard let content = hub.content else {
            stage.isHidden = true
            idle.isHidden = false
            hub.reportTarget(nil, from: self, isPreview: isPreview)
            return
        }
        stage.isHidden = false
        idle.isHidden = true
        installStack()
        stack.configure(page: content.page, assets: content.assets)
        stack.canvas.drawing = hub.drawing
        relayout()
        if hub.spotlightOn {
            stack.overlay.setSpotlight(center: hub.spotlightCenter, radius: hub.spotlightRadius)
        } else {
            stack.overlay.setSpotlight(center: nil, radius: 0)
        }
    }

    /// Shows the hub's target rectangle of the page, letter-boxed on black. Independent of the teacher's own zoom
    /// unless the mode is "mirror".
    private func relayout() {
        guard isViewLoaded, let content = hub.content else { return }
        // The band of a tall page is remembered per page, so it only moves when the lesson moves.
        if bandPage != content.page.id {
            bandPage = content.page.id
            lastTarget = nil
        }
        let target = hub.target(screen: view.bounds.size, previous: lastTarget)
        lastTarget = target
        hub.reportTarget(target, from: self, isPreview: isPreview)
        // The pen asks for a new layout many times a second; nothing to do while the picture stays put.
        if let a = applied, a.target == target, a.size == view.bounds.size { return }
        let (scale, frame) = PresentationHub.layout(target: target, screen: view.bounds.size)
        guard scale > 0, frame.width > 1 else { return }
        applied = (target, view.bounds.size)
        stage.frame = frame
        stack.frame = stage.bounds
        let canvas = stack.canvas
        canvas.contentInset = .zero
        if abs(canvas.zoomScale - scale) > 0.0001 { canvas.zoomScale = scale }
        stack.syncLayers()
        canvas.contentOffset = CGPoint(x: target.minX * scale, y: target.minY * scale)
        stack.syncLayers()
    }

    private func forward(_ event: LiveInkEvent) {
        let overlay = stack.overlay
        switch event {
        case .begin(let style):
            overlay.liveBegin(style)
        case .append(let samples):
            overlay.liveAppend(samples)
        case .end:
            // Kept until the committed ink arrives (see `.drawing`), with a safety net.
            let generation = overlay.liveGeneration
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak overlay] in
                if let overlay, overlay.liveGeneration == generation { overlay.liveClear() }
            }
        case .cancel:
            overlay.liveClear()
        case .laser(let p, let colorHex, let size):
            if let p { overlay.laserMove(to: p, colorHex: colorHex, size: size) } else { overlay.laserEnd() }
        case .fading(let pts, let style, let lifetime):
            overlay.addFading(pts, style: style, lifetime: lifetime)
        case .spotlight:
            break // carried by `.state`
        }
    }
}

/// Scene shown on an external display (USB-C, HDMI adapter, AirPlay) instead of plain screen mirroring.
/// iPadOS creates it when a screen is connected and tears it down when the screen goes away; the
/// presentation state lives in PresentationHub, so reconnecting resumes exactly where the lesson was.
final class ExternalDisplaySceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let screen = windowScene.screen
        screen.overscanCompensation = .none
        // Use the display's own preferred (native) mode when it is larger than the default one — up to 4K
        // when the iPad, the cable and the screen allow it. Must be done before a window is attached.
        if let preferred = screen.preferredMode, let current = screen.currentMode,
           preferred.size.width * preferred.size.height > current.size.width * current.size.height {
            screen.currentMode = preferred
        }
        let w = UIWindow(windowScene: windowScene)
        w.rootViewController = AudienceViewController()
        w.isHidden = false
        window = w
        let px = screen.nativeBounds.size
        // Isolated left-to-right, so that "1920×1080" does not read "1080×1920" inside Arabic text.
        PresentationHub.shared.externalScreenChanged("\u{2066}\(Int(px.width))×\(Int(px.height))\u{2069}", size: px)
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        (window?.rootViewController as? AudienceViewController)?.detach()
        window?.isHidden = true
        window = nil
        PresentationHub.shared.externalScreenChanged(nil)
    }
}

/// iPadOS 27 gives the external-display scene only to apps that register a "scene accessory" on a view
/// controller of their main interface (earlier systems connect the scene by themselves). The API is looked up
/// at run time so the same build works before and after iPadOS 27.
enum ExternalDisplayAccessory {
    /// Returns the registration, which the caller keeps for as long as the content should be offered.
    static func register(on viewController: UIViewController) -> AnyObject? {
        guard let found = NSClassFromString("UISceneAccessory") else { return nil }
        let accessoryClass = found as AnyObject
        let make = NSSelectorFromString("externalNonInteractiveSceneAccessoryWithConfiguration:")
        let register = NSSelectorFromString("registerSceneAccessory:")
        guard accessoryClass.responds(to: make), viewController.responds(to: register) else { return nil }
        let configuration = UISceneConfiguration(name: "External Display", sessionRole: .windowExternalDisplayNonInteractive)
        configuration.delegateClass = ExternalDisplaySceneDelegate.self
        guard let accessory = accessoryClass.perform(make, with: configuration)?.takeUnretainedValue(),
              let registration = viewController.perform(register, with: accessory)?.takeUnretainedValue() else { return nil }
        if registration.responds(to: NSSelectorFromString("setEnabled:")) {
            (registration as? NSObject)?.setValue(true, forKey: "enabled")
        }
        return registration
    }
}

/// Invisible view controller that keeps the external display registered while the library is on screen.
final class ExternalDisplayHostController: UIViewController {
    private var registration: AnyObject?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.isUserInteractionEnabled = false
        view.backgroundColor = .clear
        registration = ExternalDisplayAccessory.register(on: self)
    }
}

struct ExternalDisplayHost: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> ExternalDisplayHostController { ExternalDisplayHostController() }
    func updateUIViewController(_ vc: ExternalDisplayHostController, context: Context) {}
}

/// SwiftUI wrapper: the audience picture inside a window (extended-display setups) or as a live preview.
struct AudienceRepresentable: UIViewControllerRepresentable {
    var isPreview: Bool

    func makeUIViewController(context: Context) -> AudienceViewController {
        let vc = AudienceViewController()
        vc.isPreview = isPreview
        return vc
    }

    func updateUIViewController(_ vc: AudienceViewController, context: Context) {}
}

/// Content of the "audience window": drag this window to the external display when iPadOS extends the
/// desktop instead of handing the screen to the app.
struct AudienceWindowView: View {
    var body: some View {
        AudienceRepresentable(isPreview: false)
            .ignoresSafeArea()
            .statusBarHidden(true)
            .persistentSystemOverlays(.hidden)
    }
}
