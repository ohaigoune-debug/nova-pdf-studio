import XCTest

/// Walks every main screen on the simulator (iPhone and iPad) and attaches screenshots for review.
final class NovaStudioUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    @MainActor
    func testMainScreens() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-uitest"]
        app.launch()
        snap(app, "01-home")

        tab(app, "السكريبتات")
        XCTAssertTrue(app.staticTexts["فكرة 1: مقدمة في الذكاء الاصطناعي"].waitForExistence(timeout: 5))
        snap(app, "02-scripts")

        app.staticTexts["فكرة 1: مقدمة في الذكاء الاصطناعي"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["نص السكريبت"].waitForExistence(timeout: 5))
        snap(app, "03-editor")

        // Practice mode: teleprompter on screen without camera/mic.
        app.buttons["تدريب"].firstMatch.tap()
        sleep(1)
        snap(app, "04-teleprompter")
        let start = app.buttons["بدء"]
        if start.waitForExistence(timeout: 3) {
            start.tap()
            sleep(5) // countdown 3 s + scrolling
            snap(app, "05-teleprompter-scrolling")
            app.buttons["إعدادات العرض"].firstMatch.tap()
            sleep(1)
            snap(app, "06-teleprompter-settings")
        }
    }

    @MainActor
    func testOtherTabs() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-uitest"]
        app.launch()
        tab(app, "التسجيلات"); sleep(1); snap(app, "07-recordings")
        tab(app, "المشاريع"); sleep(1); snap(app, "08-projects")
        tab(app, "الإعدادات"); sleep(1); snap(app, "09-settings")
    }

    /// iPhone shows a bottom tab bar; iPad (iOS 18+) shows a floating top tab bar.
    private func tab(_ app: XCUIApplication, _ name: String) {
        let bar = app.tabBars.buttons[name]
        if bar.waitForExistence(timeout: 2) { bar.tap(); return }
        app.buttons[name].firstMatch.tap()
    }

    private func snap(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
