// Uses the app like a person would, on a simulator. Started by tests/ios.mjs, which looks at the NAS in between.
import XCTest

final class Tests: XCTestCase {
    let app = XCUIApplication(), springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    override func setUp() { continueAfterFailure = false }

    func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        (a.name, a.lifetime) = (name, .keepAlways)
        add(a)
    }
    /// Answers the questions of iOS, whatever they are now.
    func allow(_ titles: [String], for seconds: Double = 8) {
        let end = Date(timeIntervalSinceNow: seconds)
        while Date() < end {
            for a in [springboard, app] {
                for t in titles where a.buttons[t].firstMatch.exists && a.buttons[t].firstMatch.isHittable { a.buttons[t].firstMatch.tap(); return }
            }
            usleep(300_000)
        }
    }
    /// "Photos" or "Photos, Actions Menu", as this iOS likes it.
    var title: XCUIElement { app.navigationBars.buttons.matching(NSPredicate(format: "label MATCHES '(Photos|Files|Movies|Documents|Desktop|Preview|Notes|Code|Settings)(,.*)?'")).firstMatch }
    func go(_ place: String) {
        let icon = app.buttons["icon-" + place].firstMatch
        if icon.waitForExistence(timeout: 15) { icon.tap(); sleep(1); return }
        let title = title
        XCTAssert(title.waitForExistence(timeout: 10), app.debugDescription)
        title.tap()
        let b = app.buttons[place].firstMatch
        let item = app.collectionViews.buttons[place].firstMatch
        XCTAssert(item.waitForExistence(timeout: 5) || b.exists, app.debugDescription)
        (item.exists ? item : b).tap()
        sleep(2)
        XCTAssert(self.title.label.hasPrefix(place), app.debugDescription)
    }
    func account() { app.buttons["Account and backup"].firstMatch.tap() }

    func test1Backup() {
        app.launch()
        shot("1 login")
        let hub = app.textFields["hub"]
        XCTAssert(hub.waitForExistence(timeout: 20))
        hub.tap(); hub.typeText("http://localhost:18190")
        let name = app.textFields["name"]; name.tap(); name.typeText("anna")
        let pass = app.secureTextFields["password"]; pass.tap()
        for c in "a long password" { pass.typeText(String(c)) } // all at once, a busy Mac sometimes mixes them up
        pass.typeText("\n") // the keyboard may cover the button
        if !app.buttons["icon-Photos"].firstMatch.waitForExistence(timeout: 40) {
            shot("1 refused")
            let eye = app.buttons["Show password"].firstMatch
            if eye.exists && eye.isHittable { eye.tap(); sleep(1); print("typed:", app.textFields["password"].firstMatch.value ?? "", hub.value ?? "", name.value ?? "") }
        }
        XCTAssert(app.buttons["icon-Photos"].firstMatch.waitForExistence(timeout: 30), app.debugDescription)
        allow(["Not Now"]) // to save the password
        sleep(3) // its window fades away
        shot("1b home")
        go("Photos")
        let on = app.buttons["Turn On Backup"]
        XCTAssert(on.waitForExistence(timeout: 10), app.debugDescription)
        shot("2 welcome")
        on.tap()
        allow(["Allow Full Access", "Allow Access to All Photos"], for: 90)
        XCTAssert(app.buttons["photo"].firstMatch.waitForExistence(timeout: 30), app.debugDescription)
        account()
        sleep(40) // while it makes small copies of everything, a slow Mac does not answer the test in time
        let done = app.staticTexts["All photos are on the NAS"]
        XCTAssert(done.waitForExistence(timeout: 180), app.debugDescription)
        shot("3 backed up")
        app.buttons["Done"].firstMatch.tap()
        sleep(2)
        shot("4 library")
        app.buttons.matching(identifier: "photo").allElementsBoundByIndex.last!.tap()
        sleep(3)
        shot("5 photo")
        app.buttons["Back"].firstMatch.tap()
        sleep(1)
        app.buttons.matching(identifier: "photo").allElementsBoundByIndex.last!.press(forDuration: 1.2)
        XCTAssert(app.staticTexts["1 selected"].waitForExistence(timeout: 5), "a long press selects")
        shot("5b select")
        app.buttons["Cancel"].firstMatch.tap()
    }

    func free(_ choice: String, _ shotName: String) {
        account()
        app.staticTexts["Free Up iPhone Space"].firstMatch.tap()
        let c = app.buttons[choice].firstMatch
        XCTAssert(c.waitForExistence(timeout: 10), app.debugDescription)
        c.tap()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Older than'")).firstMatch.tap()
        app.buttons["Any age"].firstMatch.tap()
        sleep(1)
        shot(shotName)
        let b = app.buttons["Free Up Space"].firstMatch
        XCTAssert(b.isEnabled, app.debugDescription)
        b.tap()
        allow(["Delete"], for: 90)
        let r = app.staticTexts["result"]
        for _ in 0..<4 where !r.exists { app.swipeUp(); _ = r.waitForExistence(timeout: 15) }
        XCTAssert(r.exists, app.debugDescription)
        shot(shotName + " done")
        XCTAssert(r.label.contains("done"), r.label)
    }

    func test2Smaller() {
        app.launch()
        go("Photos")
        XCTAssert(app.buttons["photo"].firstMatch.waitForExistence(timeout: 30))
        sleep(4)
        free("Keep small copies", "6 small copies")
    }

    func test3Remove() {
        app.launch()
        go("Photos")
        XCTAssert(app.buttons["photo"].firstMatch.waitForExistence(timeout: 30))
        sleep(4)
        let n = app.buttons.matching(identifier: "photo").count
        free("Remove photos", "7 remove")
        app.terminate()
        app.launch()
        go("Photos")
        XCTAssert(app.buttons["photo"].firstMatch.waitForExistence(timeout: 30), "the library still shows them, from the NAS")
        sleep(5)
        shot("8 library from the NAS")
        XCTAssertEqual(app.buttons.matching(identifier: "photo").count, n)
        app.buttons.matching(identifier: "photo").allElementsBoundByIndex.last!.tap()
        sleep(4)
        shot("9 photo from the NAS")
    }

    func test4Files() {
        app.launch()
        go("Photos")
        XCTAssert(app.buttons["photo"].firstMatch.waitForExistence(timeout: 30))
        title.tap()
        sleep(1)
        shot("10 switch")
        app.tap()
        go("Files")
        XCTAssert(app.buttons["Documents"].firstMatch.waitForExistence(timeout: 20), app.debugDescription)
        sleep(1)
        shot("11 files")
        app.buttons["Documents"].firstMatch.tap()
        let note = app.buttons["note.txt"].firstMatch
        XCTAssert(note.waitForExistence(timeout: 10), app.debugDescription)
        note.tap()
        let there = app.textViews.matching(NSPredicate(format: "value CONTAINS 'hello from'")).firstMatch.waitForExistence(timeout: 25)
        shot("12 look")
        XCTAssert(there, app.debugDescription)
    }

    func test5Movies() {
        app.launch()
        go("Movies")
        let m = app.buttons["movie"].firstMatch
        XCTAssert(m.waitForExistence(timeout: 20), app.debugDescription)
        sleep(2)
        shot("13 movies")
        m.tap()
        sleep(8)
        shot("14 movie")
    }

    func test7Desktop() {
        app.launch()
        go("Web Desktop")
        let there = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Terminal'")).firstMatch.waitForExistence(timeout: 60)
        sleep(2)
        shot("18 desktop")
        XCTAssert(there, app.debugDescription)
        // Home keeps the tabs; another icon adds one; closing all of them leads back.
        app.webViews.buttons["Home"].firstMatch.tap()
        go("Terminal")
        XCTAssert(app.webViews.buttons["Close Terminal"].firstMatch.waitForExistence(timeout: 20), app.debugDescription)
        sleep(2)
        shot("18b tabs")
        app.webViews.buttons["Close Terminal"].firstMatch.tap()
        sleep(1)
        app.webViews.buttons["Close Desktop"].firstMatch.tap()
        XCTAssert(app.buttons["icon-Files"].firstMatch.waitForExistence(timeout: 10), app.debugDescription)
        // It stays connected: also after another app was in front for longer than iOS lets us run.
        XCUIDevice.shared.press(.home)
        sleep(45)
        app.activate()
        XCTAssert(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'NAS connected'")).firstMatch.waitForExistence(timeout: 15), app.debugDescription)
        sleep(4)
        let began = Date()
        go("Terminal")
        XCTAssert(app.webViews.buttons["Close Terminal"].firstMatch.waitForExistence(timeout: 20), app.debugDescription)
        print("terminal after", Date().timeIntervalSince(began))
        XCTAssertFalse(app.webViews.staticTexts["Connecting"].exists)
        shot("18c again")
        app.webViews.buttons["Home"].firstMatch.tap()
    }

    func see(_ s: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch }

    func test9Notes() {
        app.launch()
        go("Notes")
        app.buttons["New note"].firstMatch.tap()
        let t = app.textViews["text"].firstMatch
        XCTAssert(t.waitForExistence(timeout: 10), app.debugDescription)
        sleep(1)
        t.tap(); t.typeText("Shopping\nmilk and bread")
        XCTAssert(app.staticTexts["Saved"].waitForExistence(timeout: 20), app.debugDescription)
        shot("21 note")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssert(see("Shopping").waitForExistence(timeout: 10), app.debugDescription)
        shot("22 notes")
        app.buttons["Desktop"].firstMatch.tap()
        go("Code")
        see("hello.py").tap()
        XCTAssert(t.waitForExistence(timeout: 15), app.debugDescription)
        t.tap(); t.typeText("# phone\n")
        XCTAssert(app.staticTexts["Saved"].waitForExistence(timeout: 20), app.debugDescription)
        shot("23 code")
        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["Desktop"].firstMatch.tap()
        go("Preview")
        XCTAssert(app.buttons["Lake.pdf"].firstMatch.waitForExistence(timeout: 10), app.debugDescription)
        app.buttons["Lake.pdf"].firstMatch.tap()
        sleep(8)
        shot("24 preview")
    }

    func testASettings() {
        app.launch()
        go("Settings")
        XCTAssert(app.staticTexts["Appearance"].firstMatch.waitForExistence(timeout: 10) || app.buttons["Log Out"].exists, app.debugDescription)
        shot("25 settings")
    }

    /// The NAS and the hub are gone.
    func test8Offline() {
        app.launch()
        XCTAssert(app.buttons["icon-Photos"].firstMatch.waitForExistence(timeout: 15), app.debugDescription)
        sleep(3)
        XCTAssert(app.staticTexts["NAS not connected"].exists || app.buttons.matching(NSPredicate(format: "label CONTAINS 'NAS not connected'")).firstMatch.exists, app.debugDescription)
        shot("19 home offline")
        go("Photos")
        XCTAssert(app.buttons["photo"].firstMatch.waitForExistence(timeout: 10), app.debugDescription)
        sleep(2)
        shot("20 photos offline")
        app.buttons["Desktop"].firstMatch.tap()
        go("Notes")
        app.buttons["New note"].firstMatch.tap()
        let t = app.textViews["text"].firstMatch
        XCTAssert(t.waitForExistence(timeout: 10))
        t.tap(); t.typeText("Written offline")
        XCTAssert(app.staticTexts["On this iPhone"].waitForExistence(timeout: 10), app.debugDescription)
        shot("26 note offline")
        app.terminate()
        app.launch()
        go("Notes")
        XCTAssert(see("Written offline").waitForExistence(timeout: 10), app.debugDescription)
        app.buttons["Desktop"].firstMatch.tap()
        XCTAssert(app.buttons["icon-Files"].firstMatch.waitForExistence(timeout: 5))
    }

    func test6Word() {
        app.launch()
        go("Documents")
        let d = app.buttons["Letter.docx"].firstMatch
        XCTAssert(d.waitForExistence(timeout: 20), app.debugDescription)
        shot("15 documents")
        d.tap()
        let word = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS 'yyfs test letter'")).firstMatch
        let there = word.waitForExistence(timeout: 60)
        sleep(2)
        shot("16 word")
        XCTAssert(there, app.debugDescription)
        word.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        sleep(1)
        app.typeText("Phone ")
        sleep(1)
        shot("17 typed")
        app.webViews.buttons["Close Letter.docx"].firstMatch.tap()
        XCTAssert(app.buttons["Letter.docx"].firstMatch.waitForExistence(timeout: 20), app.debugDescription)
    }
}
