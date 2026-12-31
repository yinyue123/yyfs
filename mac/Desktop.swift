// The web desktop in a window of its own, logged in with the same session as the folder.
import AppKit
import WebKit

@MainActor
final class Desktop: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKHTTPCookieStoreObserver {
    static let shared = Desktop()
    static let cookie = "yyfs_session"
    private(set) var window: NSWindow?
    private(set) var web: WKWebView?
    /// Someone signed out inside the desktop: that ends the session for the folder too.
    var signedOut: () -> Void = {}
    private var home: URL?
    private var ready = false
    private var saving: [ObjectIdentifier: URL] = [:]
    private var store: WKHTTPCookieStore { WKWebsiteDataStore.default().httpCookieStore }

    /// False when nobody is logged in.
    @discardableResult
    func open() async -> Bool {
        if let window { show(window); return true }
        var hub = [CChar](repeating: 0, count: 300), session = [CChar](repeating: 0, count: 256)
        guard engine_session(Shared.dir, &hub, 300, &session, 256) == 0, let url = URL(string: String(cString: hub) + "/"), let host = url.host else { return false }
        let value = String(cString: session).split(separator: "=", maxSplits: 1).last.map(String.init) ?? ""
        var p: [HTTPCookiePropertyKey: Any] = [.name: Self.cookie, .value: value, .domain: host, .path: "/", .expires: Date(timeIntervalSinceNow: 365 * 86400), .sameSitePolicy: "Strict",
                                               HTTPCookiePropertyKey("HttpOnly"): "TRUE"]
        if url.scheme == "https" { p[.secure] = "TRUE" }
        guard let c = HTTPCookie(properties: p) else { return false }
        await store.setCookie(c)
        if let window { show(window); return true } // asked twice meanwhile

        let conf = WKWebViewConfiguration()
        conf.preferences.isElementFullscreenEnabled = true
        conf.mediaTypesRequiringUserActionForPlayback = []
        let v = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 820), configuration: conf)
        v.navigationDelegate = self
        v.uiDelegate = self
        let w = NSWindow(contentRect: v.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        w.title = "yyfs"
        w.contentView = v
        w.contentMinSize = NSSize(width: 380, height: 480)
        w.collectionBehavior = .fullScreenPrimary
        w.isReleasedWhenClosed = false
        w.delegate = self
        w.center()
        w.setFrameAutosaveName("desktop")
        (window, web, home, ready) = (w, v, url, true)
        store.add(self)
        show(w)
        v.load(URLRequest(url: url))
        return true
    }

    private func show(_ w: NSWindow) {
        NSApp.setActivationPolicy(.regular) // in the Dock, with a menu, while the window is open
        w.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func close() { window?.close() }

    /// After logging out. The next person must not find this session.
    func forget() async {
        ready = false
        close()
        for c in await store.allCookies() where c.name == Self.cookie { await store.deleteCookie(c) }
    }

    func windowWillClose(_ n: Notification) {
        store.remove(self)
        web?.stopLoading()
        web?.loadHTMLString("", baseURL: nil) // ends films and the connection
        window?.contentView = nil
        window?.delegate = nil
        (window, web, ready) = (nil, nil, false)
        NSApp.setActivationPolicy(.accessory)
    }

    nonisolated func cookiesDidChange(in s: WKHTTPCookieStore) {
        Task { @MainActor in
            guard ready else { return }
            let there = await store.allCookies().contains { $0.name == Self.cookie && $0.domain == home?.host }
            if ready && !there { signedOut() }
        }
    }

    // MARK: pages

    private func ours(_ u: URL) -> Bool { u.scheme == home?.scheme && u.host == home?.host && u.port == home?.port }

    /// Only web and mail links, in the app the person uses for them.
    private func outside(_ u: URL?) {
        if let u, ["http", "https", "mailto"].contains(u.scheme?.lowercased() ?? "") { NSWorkspace.shared.open(u) }
    }

    func webView(_ v: WKWebView, decidePolicyFor a: WKNavigationAction) async -> WKNavigationActionPolicy {
        if a.shouldPerformDownload { return .download }
        guard a.targetFrame?.isMainFrame == true, let u = a.request.url, !ours(u), u.scheme != "about" else { return .allow }
        outside(u)
        return .cancel
    }

    func webView(_ v: WKWebView, decidePolicyFor r: WKNavigationResponse) async -> WKNavigationResponsePolicy { r.canShowMIMEType ? .allow : .download }

    func webView(_ v: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        outside(a.request.url)
        return nil
    }

    func webView(_ v: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        let e = e as NSError
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled || e.domain == "WebKitErrorDomain" && e.code == 102 { return } // became a download, or went elsewhere
        guard let window else { return }
        let a = NSAlert()
        a.messageText = "Your NAS cannot be reached"
        a.informativeText = e.localizedDescription
        a.addButton(withTitle: "Try Again")
        a.addButton(withTitle: "Close")
        a.beginSheetModal(for: window) { [weak self] r in
            guard let self, let home = self.home else { return }
            if r == .alertFirstButtonReturn { self.web?.load(URLRequest(url: home)) } else { self.close() }
        }
    }

    func webViewWebContentProcessDidTerminate(_ v: WKWebView) { v.reload() }

    // MARK: what a browser would show itself

    func webView(_ v: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo) async -> [URL]? {
        let o = NSOpenPanel()
        o.allowsMultipleSelection = p.allowsMultipleSelection
        o.canChooseDirectories = p.allowsDirectories
        o.canChooseFiles = true
        guard let window else { return nil }
        return await o.beginSheetModal(for: window) == .OK ? o.urls : nil
    }

    func webView(_ v: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo) async { _ = await ask(m, cancel: false) }
    func webView(_ v: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo) async -> Bool { await ask(m, cancel: true) }

    private func ask(_ m: String, cancel: Bool) async -> Bool {
        guard let window else { return false }
        let a = NSAlert()
        a.messageText = m
        a.addButton(withTitle: "OK")
        if cancel { a.addButton(withTitle: "Cancel") }
        return await a.beginSheetModal(for: window) == .alertFirstButtonReturn
    }

    // MARK: downloads

    func webView(_ v: WKWebView, navigationAction a: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self }
    func webView(_ v: WKWebView, navigationResponse r: WKNavigationResponse, didBecome d: WKDownload) { d.delegate = self }

    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String) async -> URL? {
        guard let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first else { return nil }
        let safe = (name as NSString).lastPathComponent, ext = (safe as NSString).pathExtension, stem = (safe as NSString).deletingPathExtension
        var u = dir.appendingPathComponent(safe), n = 2
        while FileManager.default.fileExists(atPath: u.path) {
            u = dir.appendingPathComponent(ext.isEmpty ? "\(stem) \(n)" : "\(stem) \(n).\(ext)")
            n += 1
        }
        saving[ObjectIdentifier(d)] = u
        return u
    }

    func downloadDidFinish(_ d: WKDownload) {
        guard let u = saving.removeValue(forKey: ObjectIdentifier(d)) else { return }
        DistributedNotificationCenter.default().post(name: NSNotification.Name("com.apple.DownloadFileFinished"), object: u.path) // the Dock's Downloads jumps
    }

    func download(_ d: WKDownload, didFailWithError e: Error, resumeData: Data?) {
        saving.removeValue(forKey: ObjectIdentifier(d))
        Task { _ = await ask("The file could not be saved: \(e.localizedDescription)", cancel: false) }
    }
}
