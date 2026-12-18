import XCTest

/// Drives the real app on an iPad simulator (finger input) and attaches screenshots for review.
final class NovaBoardUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ language: String, locale: String, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uitest", "-AppleLanguages", "(\(language))", "-AppleLocale", locale] + extra
        app.launch()
        return app
    }

    private func el(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func tap(_ app: XCUIApplication, _ id: String, file: StaticString = #filePath, line: UInt = #line) {
        let e = el(app, id)
        XCTAssertTrue(e.waitForExistence(timeout: 8), "missing \(id)", file: file, line: line)
        e.tap()
    }

    private func snap(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    /// Finger stroke across the page, in window-relative coordinates.
    private func draw(_ app: XCUIApplication, from a: CGVector, to b: CGVector) {
        let w = app.windows.firstMatch
        w.coordinate(withNormalizedOffset: a).press(forDuration: 0.05, thenDragTo: w.coordinate(withNormalizedOffset: b))
    }

    private func openDemo(_ app: XCUIApplication) {
        tap(app, "notebook-card-0")
        XCTAssertTrue(el(app, "toggle-pages").waitForExistence(timeout: 10))
        sleep(1)
    }

    @MainActor
    func testWritingPensAndPages() throws {
        let app = launch("ar", locale: "ar_DZ")
        XCTAssertTrue(el(app, "notebook-card-0").waitForExistence(timeout: 15))
        snap(app, "01-library-ar")

        openDemo(app)
        snap(app, "02-editor-board")

        // Ballpoint, then NOVA Board's own pens.
        tap(app, "pen-ballpoint")
        draw(app, from: CGVector(dx: 0.30, dy: 0.68), to: CGVector(dx: 0.55, dy: 0.70))
        tap(app, "pen-calligraphy")
        draw(app, from: CGVector(dx: 0.30, dy: 0.62), to: CGVector(dx: 0.50, dy: 0.56))
        tap(app, "pen-neon")
        draw(app, from: CGVector(dx: 0.55, dy: 0.62), to: CGVector(dx: 0.70, dy: 0.67))
        tap(app, "pen-geometric")
        draw(app, from: CGVector(dx: 0.60, dy: 0.52), to: CGVector(dx: 0.78, dy: 0.525))
        tap(app, "pen-highlighter")
        draw(app, from: CGVector(dx: 0.30, dy: 0.65), to: CGVector(dx: 0.50, dy: 0.65))
        sleep(1)
        snap(app, "03-after-drawing")

        // Pen settings (tap the selected pen again).
        tap(app, "pen-calligraphy")
        tap(app, "pen-calligraphy")
        XCTAssertTrue(el(app, "pen-add-favorite").waitForExistence(timeout: 5))
        snap(app, "04-pen-settings")
        tap(app, "pen-add-favorite")
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.95)).tap()
        sleep(1)

        // Undo removes the last stroke; pages panel; navigation.
        tap(app, "undo")
        tap(app, "toggle-pages")
        XCTAssertTrue(el(app, "page-row-0").waitForExistence(timeout: 5))
        snap(app, "05-pages-panel")
        tap(app, "page-next")
        sleep(1)
        XCTAssertEqual(el(app, "page-counter").label, "2 / 4")
        snap(app, "06-math-page")
        tap(app, "page-next")
        sleep(1)
        snap(app, "07-arabic-writing-page")
        tap(app, "board-new")
        sleep(1)
        XCTAssertEqual(el(app, "page-counter").label, "4 / 5")
        snap(app, "08-new-board-page")

        // Templates.
        tap(app, "open-backgrounds")
        XCTAssertTrue(el(app, "template-cornell").waitForExistence(timeout: 5))
        snap(app, "09-backgrounds")
        tap(app, "template-cornell")
        tap(app, "paper-#1E4D3B")
        tap(app, "background-apply")
        sleep(1)
        snap(app, "10-cornell-green-board")

        tap(app, "editor-close")
        XCTAssertTrue(el(app, "notebook-card-0").waitForExistence(timeout: 10))
        sleep(1)
        snap(app, "11-library-after")
    }

    /// Line-style pens, the list of all pens, stickers and moving them.
    @MainActor
    func testLinePensAndStickers() throws {
        let app = launch("ar", locale: "ar_DZ")
        XCTAssertTrue(el(app, "notebook-card-0").waitForExistence(timeout: 15))
        openDemo(app)
        tap(app, "page-next") // white maths page

        tap(app, "all-pens")
        XCTAssertTrue(el(app, "allpens-wavy").waitForExistence(timeout: 5))
        snap(app, "50-all-pens")
        tap(app, "allpens-wavy")
        draw(app, from: CGVector(dx: 0.20, dy: 0.40), to: CGVector(dx: 0.60, dy: 0.405))
        for (kind, y) in [("dashed", 0.45), ("dotted", 0.50), ("arrow", 0.55), ("highlighter", 0.60)] {
            tap(app, "all-pens")
            tap(app, "allpens-\(kind)")
            draw(app, from: CGVector(dx: 0.20, dy: y), to: CGVector(dx: 0.60, dy: y + 0.004))
        }
        // A slanted arrow.
        tap(app, "all-pens")
        tap(app, "allpens-arrow")
        draw(app, from: CGVector(dx: 0.65, dy: 0.62), to: CGVector(dx: 0.85, dy: 0.42))
        sleep(1)
        snap(app, "51-line-pens")

        // Stickers: a word badge, then an emoji; move one and write over it.
        tap(app, "insert-menu")
        let stickers = app.buttons["ملصقات"]
        XCTAssertTrue(stickers.waitForExistence(timeout: 5))
        stickers.tap()
        XCTAssertTrue(el(app, "sticker-badge-0").waitForExistence(timeout: 5))
        snap(app, "52-sticker-library")
        tap(app, "sticker-badge-0")
        XCTAssertTrue(el(app, "element-delete").waitForExistence(timeout: 5))
        sleep(1)
        snap(app, "53-sticker-selected")
        // Drag it up and to the side.
        draw(app, from: CGVector(dx: 0.50, dy: 0.528), to: CGVector(dx: 0.78, dy: 0.66))
        tap(app, "element-duplicate")
        tap(app, "insert-menu")
        stickers.tap()
        tap(app, "sticker-emoji-0")
        sleep(1)
        snap(app, "54-stickers-moved")
        tap(app, "element-done")
        tap(app, "pen-ballpoint")
        draw(app, from: CGVector(dx: 0.40, dy: 0.50), to: CGVector(dx: 0.60, dy: 0.56))
        tap(app, "toggle-presenter")
        sleep(2)
        snap(app, "55-stickers-on-audience")
        tap(app, "toggle-pages")
        sleep(2)
        snap(app, "56-stickers-in-thumbnails")
    }

    @MainActor
    func testPresenterModes() throws {
        let app = launch("ar", locale: "ar_DZ")
        XCTAssertTrue(el(app, "notebook-card-0").waitForExistence(timeout: 15))
        openDemo(app)

        tap(app, "toggle-presenter")
        XCTAssertTrue(el(app, "mode-mirror").waitForExistence(timeout: 5))
        sleep(1)
        snap(app, "20-presenter-clean")

        // Clean mode: zooming on the iPad must not change the audience picture.
        tap(app, "zoom-in")
        tap(app, "zoom-in")
        sleep(1)
        snap(app, "21-clean-teacher-zoomed")

        // Mirror: the audience follows the teacher's viewport.
        tap(app, "mode-mirror")
        sleep(1)
        snap(app, "22-mirror-zoomed")

        // Presenter: lock the audience frame on the zoomed region, then zoom back out.
        tap(app, "mode-presenter")
        tap(app, "region-lock")
        tap(app, "zoom-fit")
        sleep(1)
        snap(app, "23-presenter-locked-region")
        tap(app, "mode-clean")
        sleep(1)

        // Freeze: new ink stays on the iPad only.
        tap(app, "toggle-freeze")
        tap(app, "pen-bold")
        draw(app, from: CGVector(dx: 0.50, dy: 0.60), to: CGVector(dx: 0.80, dy: 0.62))
        sleep(1)
        snap(app, "24-frozen-new-ink-not-on-audience")
        tap(app, "toggle-freeze")
        sleep(1)
        snap(app, "25-unfrozen")

        tap(app, "toggle-blackout")
        sleep(1)
        snap(app, "26-blackout")
        tap(app, "toggle-blackout")

        tap(app, "toggle-spotlight")
        draw(app, from: CGVector(dx: 0.55, dy: 0.45), to: CGVector(dx: 0.65, dy: 0.50))
        sleep(1)
        snap(app, "27-spotlight")
        tap(app, "toggle-spotlight")

        // Laser and timer.
        tap(app, "pen-laser")
        tap(app, "timer-toggle")
        draw(app, from: CGVector(dx: 0.55, dy: 0.50), to: CGVector(dx: 0.70, dy: 0.55))
        tap(app, "presenter-next")
        sleep(2)
        snap(app, "28-next-page-with-timer")
        XCTAssertEqual(el(app, "page-counter").label, "2 / 4")
        XCTAssertNotEqual(el(app, "lesson-timer").label, "00:00")
    }

    @MainActor
    func testNewNotebookAndOtherLanguages() throws {
        var app = launch("fr", locale: "fr_FR")
        XCTAssertTrue(el(app, "library-new").waitForExistence(timeout: 15))
        snap(app, "30-library-fr")
        tap(app, "library-new")
        XCTAssertTrue(el(app, "new-create").waitForExistence(timeout: 5))
        snap(app, "31-new-notebook-fr")
        tap(app, "new-create")
        XCTAssertTrue(el(app, "toggle-pages").waitForExistence(timeout: 10))
        sleep(1)
        draw(app, from: CGVector(dx: 0.35, dy: 0.45), to: CGVector(dx: 0.6, dy: 0.55))
        tap(app, "toggle-presenter")
        sleep(1)
        snap(app, "32-editor-fr")
        app.terminate()

        app = launch("en", locale: "en_US")
        XCTAssertTrue(el(app, "quick-board").waitForExistence(timeout: 15))
        tap(app, "quick-board")
        XCTAssertTrue(el(app, "toggle-pages").waitForExistence(timeout: 10))
        sleep(1)
        tap(app, "pen-brush")
        draw(app, from: CGVector(dx: 0.3, dy: 0.45), to: CGVector(dx: 0.65, dy: 0.6))
        tap(app, "toggle-pages")
        sleep(1)
        snap(app, "33-quick-board-en")
    }

    /// Landscape layout: rotate after launch, zoom deep into the page and back.
    @MainActor
    func testZLandscapeAndDeepZoom() throws {
        let app = launch("ar", locale: "ar_DZ")
        XCTAssertTrue(el(app, "notebook-card-0").waitForExistence(timeout: 15))
        openDemo(app)
        for _ in 0..<4 { tap(app, "zoom-in") }
        sleep(2)
        snap(app, "40-deep-zoom")
        // Write with NOVA Board's own pens while zoomed in, then zoom out: the ink must be there at every zoom.
        tap(app, "pen-neon")
        draw(app, from: CGVector(dx: 0.30, dy: 0.80), to: CGVector(dx: 0.80, dy: 0.84))
        tap(app, "pen-calligraphy")
        draw(app, from: CGVector(dx: 0.30, dy: 0.88), to: CGVector(dx: 0.80, dy: 0.80))
        sleep(1)
        snap(app, "40b-drawn-while-zoomed")
        tap(app, "zoom-fit")
        sleep(2)
        snap(app, "40c-zoomed-out-after-drawing")
        for _ in 0..<4 { tap(app, "zoom-in") }
        sleep(1)
        tap(app, "page-next")
        sleep(1)
        for _ in 0..<3 { tap(app, "zoom-in") }
        sleep(2)
        snap(app, "41-deep-zoom-math")
        tap(app, "zoom-fit")
        sleep(2)
        snap(app, "42-fit-again")
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(3)
        snap(app, "43-landscape")
        tap(app, "toggle-presenter")
        tap(app, "toggle-pages")
        sleep(2)
        snap(app, "44-landscape-panels")
        XCUIDevice.shared.orientation = .portrait
        sleep(2)
    }

    /// Finger stroke inside the page canvas, in canvas-relative coordinates (reliable in every orientation).
    private func drawOnCanvas(_ app: XCUIApplication, from a: CGVector, to b: CGVector) {
        let c = el(app, "editor-canvas")
        c.coordinate(withNormalizedOffset: a).press(forDuration: 0.05, thenDragTo: c.coordinate(withNormalizedOffset: b))
    }

    private func snapScreen(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    /// Broadcast mode: the camera beside the board in one 16:9 frame, the four layouts, and a recording of that frame.
    /// The simulator has no camera, so a drawn stand-in picture plays the camera's part.
    @MainActor
    func testZZLiveStudioBroadcastAndRecording() throws {
        let app = launch("ar", locale: "ar_DZ", extra: ["-novaboard.studio.name", "الدكتور حيقون أسامة", "-novaboard.studio.layout", "cameraLeft"])
        XCTAssertTrue(el(app, "notebook-card-0").waitForExistence(timeout: 15))
        openDemo(app)
        snap(app, "50-editor-with-studio-button")

        tap(app, "open-studio")
        XCTAssertTrue(el(app, "studio-record").waitForExistence(timeout: 8))
        XCTAssertTrue(el(app, "studio-camera-pane").exists)
        XCTAssertFalse(el(app, "toggle-pages").exists, "the editor's top bar is hidden in broadcast mode")
        sleep(2)
        snap(app, "51-studio-existing-page")

        // A page in the broadcast size fills the board area with no bars.
        tap(app, "studio-page-add")
        sleep(1)
        XCTAssertEqual(el(app, "studio-page-counter").label, "2 / 5")
        tap(app, "pen-bold")
        drawOnCanvas(app, from: CGVector(dx: 0.12, dy: 0.15), to: CGVector(dx: 0.88, dy: 0.20))
        sleep(1)
        snap(app, "52-studio-broadcast-page")

        // Record the frame while writing on the board.
        tap(app, "studio-record")
        sleep(1)
        tap(app, "pen-calligraphy")
        drawOnCanvas(app, from: CGVector(dx: 0.15, dy: 0.40), to: CGVector(dx: 0.80, dy: 0.55))
        tap(app, "pen-ballpoint")
        drawOnCanvas(app, from: CGVector(dx: 0.20, dy: 0.75), to: CGVector(dx: 0.85, dy: 0.80))
        sleep(4)
        snap(app, "53-studio-recording")
        tap(app, "studio-record")
        sleep(3)

        for (i, title) in ["السبورة + أنا يمينًا", "أنا في دائرة صغيرة", "السبورة كاملة", "أنا يسارًا + السبورة"].enumerated() {
            tap(app, "studio-layout")
            let item = app.buttons[title]
            XCTAssertTrue(item.waitForExistence(timeout: 5), "missing layout \(title)")
            item.tap()
            sleep(2)
            snap(app, "5\(4 + i)-studio-layout-\(i + 1)")
        }

        // The recording is listed and plays back.
        tap(app, "studio-more")
        XCTAssertTrue(el(app, "recording-row-0").waitForExistence(timeout: 10), "the recording was not saved")
        sleep(4)
        snap(app, "58-studio-settings-and-recordings")
        tap(app, "recording-play-0")
        XCTAssertTrue(el(app, "recording-player-close").waitForExistence(timeout: 8))
        sleep(4)
        snap(app, "59-recording-playback")
        tap(app, "recording-player-close")
        sleep(1)
        el(app, "editor-canvas").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        sleep(1)

        // Landscape is how a lesson is broadcast: the frame takes the full width.
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(3)
        snap(app, "60-studio-landscape")
        snapScreen("61-studio-landscape-screen")
        tap(app, "studio-exit")
        XCTAssertTrue(el(app, "open-studio").waitForExistence(timeout: 8))
        sleep(1)
        XCUIDevice.shared.orientation = .portrait
        sleep(2)
        snap(app, "62-back-to-the-editor")
    }

    /// Development probe: where do touches land on the board in broadcast mode?
    @MainActor
    func testZZZStudioTouchProbe() throws {
        let app = launch("ar", locale: "ar_DZ", extra: ["-novaboard.studio.layout", "cameraLeft"])
        XCTAssertTrue(el(app, "notebook-card-0").waitForExistence(timeout: 15))
        openDemo(app)
        tap(app, "open-studio")
        XCTAssertTrue(el(app, "studio-record").waitForExistence(timeout: 8))
        tap(app, "studio-page-add")
        sleep(2)
        let canvas = el(app, "editor-canvas")
        let info = "canvas: \(canvas.frame)\nwindow: \(app.windows.firstMatch.frame)\npane: \(el(app, "studio-camera-pane").frame)\nrecord: \(el(app, "studio-record").frame)\n\n" + app.debugDescription
        let note = XCTAttachment(string: info)
        note.name = "probe-frames.txt"
        note.lifetime = .keepAlways
        add(note)
        // A: window coordinates, inside the board area at the top right.
        draw(app, from: CGVector(dx: 0.45, dy: 0.08), to: CGVector(dx: 0.90, dy: 0.10))
        sleep(1)
        snap(app, "probe-1-after-window-stroke")
        // B: canvas coordinates.
        drawOnCanvas(app, from: CGVector(dx: 0.12, dy: 0.50), to: CGVector(dx: 0.88, dy: 0.55))
        sleep(1)
        snap(app, "probe-2-after-canvas-stroke")
        // C: a plain tap in the middle of the board with the laser-free default pen, then a slow drag.
        let w = app.windows.firstMatch
        w.coordinate(withNormalizedOffset: CGVector(dx: 0.60, dy: 0.25)).press(forDuration: 0.3, thenDragTo: w.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.32)))
        sleep(1)
        snap(app, "probe-3-after-slow-stroke")
        tap(app, "studio-exit")
        XCTAssertTrue(el(app, "open-studio").waitForExistence(timeout: 8))
        sleep(1)
        // D: the same page in the normal editor.
        drawOnCanvas(app, from: CGVector(dx: 0.20, dy: 0.70), to: CGVector(dx: 0.80, dy: 0.75))
        sleep(1)
        snap(app, "probe-4-normal-editor-canvas-stroke")
        draw(app, from: CGVector(dx: 0.30, dy: 0.50), to: CGVector(dx: 0.70, dy: 0.52))
        sleep(1)
        snap(app, "probe-5-normal-editor-window-stroke")
    }
}
