// For the tests: opens the windows, tries them and saves pictures.  yyfs look FOLDER
import AppKit
import SwiftUI
import WebKit

@MainActor
enum Look {
    private static func save(_ rep: NSBitmapImageRep?, _ to: String) { try? rep?.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: to)) }

    private static func login(_ m: Model, _ to: String) async {
        let v = NSHostingView(rootView: Login(model: m))
        v.frame = NSRect(origin: .zero, size: v.fittingSize)
        let w = NSWindow(contentRect: v.frame, styleMask: [.titled], backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        w.contentView = v
        w.makeKeyAndOrderFront(nil)
        try? await Task.sleep(for: .seconds(1))
        if let r = v.bitmapImageRepForCachingDisplay(in: v.bounds) { v.cacheDisplay(in: v.bounds, to: r); save(r, to) }
        w.close()
    }

    private static func js(_ s: String) async -> Any? { try? await Desktop.shared.web?.callAsyncJavaScript(s, contentWorld: .page) }

    private static func soon(_ s: Double, _ f: () async -> Bool) async -> Bool {
        let end = Date(timeIntervalSinceNow: s)
        while Date() < end { if await f() { return true }; try? await Task.sleep(for: .milliseconds(300)) }
        return false
    }

    static func run(_ dir: String) async -> Bool {
        var out: [String: Any] = [:]
        let m = Model()
        await login(m, dir + "/login.png")
        m.needCode = true
        await login(m, dir + "/login-code.png")
        var gone = false
        Desktop.shared.signedOut = { gone = true }
        out["opens"] = await Desktop.shared.open()
        out["desktop"] = await soon(90) { await js("return !!document.querySelector('.menubar')") as? Bool == true }
        try? await Task.sleep(for: .seconds(3))
        out["page"] = await js("return document.body.innerText.slice(0, 400)")
        out["worker"] = await js("return !!navigator.serviceWorker?.controller")
        if let i = try? await Desktop.shared.web?.takeSnapshot(configuration: nil), let t = i.tiffRepresentation { save(NSBitmapImageRep(data: t), dir + "/desktop.png") }
        let file = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0].appendingPathComponent("yyfs look.txt")
        try? FileManager.default.removeItem(at: file)
        _ = await js("const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['saved'])), download: 'yyfs look.txt' }); a.click()")
        out["download"] = await soon(15) { (try? String(contentsOf: file, encoding: .utf8)) == "saved" }
        try? FileManager.default.removeItem(at: file)
        out["calm"] = !gone
        _ = await js("await fetch('/api/v1/logout', { method: 'POST' })")
        out["signedOut"] = await soon(15) { gone }
        await Desktop.shared.forget()
        out["closed"] = Desktop.shared.window == nil
        if let d = try? JSONSerialization.data(withJSONObject: out, options: .sortedKeys) { print(String(decoding: d, as: UTF8.self)) }
        return true
    }
}
