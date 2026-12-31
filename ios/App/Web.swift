// The editors for Word, Excel and PowerPoint, and films the NAS converts: one page of the web desktop, already logged in.
import SwiftUI
import WebKit

struct Page: Identifiable {
    var file: String?, app: String?, fresh = false // a new window, also if one is open
    init(file: String) { self.file = file }
    init(app: String?, fresh: Bool = false) { (self.app, self.fresh) = (app, fresh) }
    var id: String { file ?? app ?? "" }
    var whole: Bool { file == nil && app == nil }
    var title: String { file.map { ($0 as NSString).lastPathComponent } ?? (app == nil ? "Web Desktop" : "") }
    /// "in=tabs" is for servers since 0.1.8; older ones show the file or app alone, or the whole desktop.
    var hash: String { let c = CharacterSet.alphanumerics; return "in=tabs" + (file.map { "&file=" + ($0.addingPercentEncoding(withAllowedCharacters: c) ?? "") } ?? "") + (app.map { "&app=" + $0 } ?? "") + (fresh ? "&fresh=1" : "") }
    var ask: [String: Any] { var d: [String: Any] = ["fresh": fresh]; d["file"] = file; d["app"] = app; return d }
}

@MainActor
final class WebPage: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKHTTPCookieStoreObserver, WKScriptMessageHandler {
    static let cookie = "yyfs_session"
    let view: WKWebView
    @Published var problem: String?
    @Published var got: URL? // downloaded
    /// The page has its own bar with tabs, so it needs no title.
    @Published var tabs = false
    /// Set by the screen that shows the page.
    var leave: (() -> Void)?
    /// One page for all: its tabs stay as they are while someone looks at another part of the app.
    private static var kept: WebPage?
    static var shared: WebPage {
        if let kept { return kept }
        let w = WebPage()
        kept = w
        return w
    }
    private var watching = false
    private var loaded = false
    private var waiting = false // loaded before someone needs it
    private var starting: Task<Void, Never>?
    private var home: URL?

    override init() {
        let c = WKWebViewConfiguration()
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = []
        view = WKWebView(frame: .zero, configuration: c)
        super.init()
        c.userContentController.add(self, name: "yyfs")
        view.navigationDelegate = self
        view.uiDelegate = self
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.isScrollEnabled = false
        #if DEBUG
        view.isInspectable = true
        #endif
    }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard m.frameInfo.isMainFrame, let s = m.body as? String else { return }
        switch s {
        case "tabs": tabs = true
        case "notabs": tabs = false
        case "home", "close": view.pauseAllMediaPlayback(); leave?()
        default: break
        }
    }
    /// Loads the page and connects it before someone needs it, so that Word or the terminal are there at once.
    func prepare() {
        guard Nas.shared.who != nil, !loaded || problem != nil, Router.shared.page == nil else { return }
        loaded = true
        park()
        starting = Task { await open(Page(app: nil), wait: true); starting = nil }
    }
    /// Behind the rest of the app: iOS stops pages that are in no window, and their connection with them.
    func park() {
        guard let w = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap(\.windows).first(where: { $0.isKeyWindow }) else { NSLog("yyfs page: no window"); return }
        view.endEditing(true)
        view.accessibilityElementsHidden = true
        view.frame = w.bounds
        w.insertSubview(view, at: 0)
    }
    static func parkAgain(from v: UIView) { if let k = kept, k.view.superview === v { k.park() } }
    /// Opens it as a tab of the page that is there, or loads the page.
    func show(_ p: Page) async {
        await starting?.value
        var none = 0
        for _ in 0..<40 where loaded && problem == nil && none < 10 {
            let r = try? await view.callAsyncJavaScript("""
                if (window.yyfsOpen) { void window.yyfsOpen(a); return "yes" }
                if (window.yyfsTabs && location.hash.includes("wait=1")) { history.replaceState(null, "", "#" + h); return "yes" } // still connecting: it opens this then
                return document.readyState === "complete" && location.protocol !== "about:" ? "no" : "later"
                """, arguments: ["a": p.ask, "h": p.hash], contentWorld: .page)
            let said = r as? String ?? "nothing"
            if said == "yes" { NSLog("yyfs page: shows %@", p.id); return }
            if !waiting { NSLog("yyfs page: said %@", said); break }
            if said == "no" { none += 1 } // it is there, but its program is not yet, or it is an old one
            try? await Task.sleep(for: .milliseconds(200))
        }
        await open(p)
    }
    func open(_ p: Page, wait: Bool = false) async {
        (tabs, loaded, waiting) = (false, true, wait)
        NSLog("yyfs page: loads %@%@", p.id, wait ? " ahead" : "")
        var hub = [CChar](repeating: 0, count: 300), session = [CChar](repeating: 0, count: 256)
        guard engine_session(Nas.dir, &hub, 300, &session, 256) == 0, let url = URL(string: String(cString: hub) + "/?" + String(Int(Date().timeIntervalSince1970)) + "#" + p.hash + (wait ? "&wait=1" : "")), let host = url.host else { problem = "Log in again."; return }
        var d: [HTTPCookiePropertyKey: Any] = [.name: Self.cookie, .value: String(cString: session).split(separator: "=", maxSplits: 1).last.map(String.init) ?? "", .domain: host, .path: "/",
                                               .expires: Date(timeIntervalSinceNow: 365 * 86400), .sameSitePolicy: "Strict", HTTPCookiePropertyKey("HttpOnly"): "TRUE"]
        if url.scheme == "https" { d[.secure] = "TRUE" }
        if let c = HTTPCookie(properties: d) { await WKWebsiteDataStore.default().httpCookieStore.setCookie(c) }
        home = url
        problem = nil
        if !watching { watching = true; WKWebsiteDataStore.default().httpCookieStore.add(self) }
        view.load(URLRequest(url: url))
    }
    /// Saves. False: that did not work.
    func done() async -> Bool {
        guard let r = try? await view.callAsyncJavaScript("return window.yyfsDone ? await window.yyfsDone() : true", contentWorld: .page) else { return problem != nil }
        return r as? Bool ?? true
    }
    static func forget() async {
        if let w = kept { WKWebsiteDataStore.default().httpCookieStore.remove(w); w.view.configuration.userContentController.removeAllScriptMessageHandlers(); w.view.loadHTMLString("", baseURL: nil); w.view.removeFromSuperview(); kept = nil }
        let s = WKWebsiteDataStore.default().httpCookieStore
        for c in await s.allCookies() where c.name == cookie { await s.deleteCookie(c) }
    }

    func webView(_ v: WKWebView, decidePolicyFor a: WKNavigationAction) async -> WKNavigationActionPolicy {
        if a.shouldPerformDownload { return .download }
        guard a.targetFrame?.isMainFrame == true, let u = a.request.url, u.host != home?.host || u.port != home?.port, u.scheme != "about" else { return .allow }
        if ["http", "https", "mailto"].contains(u.scheme ?? "") { await UIApplication.shared.open(u) }
        return .cancel
    }
    func webView(_ v: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        let e = e as NSError
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled || e.domain == "WebKitErrorDomain" && e.code == 102 { return } // became a download
        problem = e.localizedDescription
    }
    /// Signed out inside the desktop: that ends the session for the app too.
    nonisolated func cookiesDidChange(in s: WKHTTPCookieStore) {
        Task { @MainActor in
            guard Self.kept === self, !(await s.allCookies().contains { $0.name == Self.cookie && $0.domain == home?.host }), Self.kept === self else { return }
            await Nas.shared.logout()
        }
    }

    // MARK: what a browser would show itself

    private func ask(_ m: String, cancel: Bool) async -> Bool {
        guard var top = view.window?.rootViewController else { return false }
        while let p = top.presentedViewController { top = p }
        return await withCheckedContinuation { c in
            let a = UIAlertController(title: nil, message: m, preferredStyle: .alert)
            if cancel { a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in c.resume(returning: false) }) }
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in c.resume(returning: true) })
            top.present(a, animated: true)
        }
    }
    func webView(_ v: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo) async { _ = await ask(m, cancel: false) }
    func webView(_ v: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo) async -> Bool { await ask(m, cancel: true) }
    func webView(_ v: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url, ["http", "https", "mailto"].contains(u.scheme ?? "") { UIApplication.shared.open(u) }
        return nil
    }
    func webView(_ v: WKWebView, navigationAction a: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self }
    private var saving: [ObjectIdentifier: URL] = [:]
    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String) async -> URL? {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let u = dir.appendingPathComponent((name as NSString).lastPathComponent)
        saving[ObjectIdentifier(d)] = u
        return u
    }
    func downloadDidFinish(_ d: WKDownload) { got = saving.removeValue(forKey: ObjectIdentifier(d)) }
    func download(_ d: WKDownload, didFailWithError e: Error, resumeData: Data?) { saving[ObjectIdentifier(d)] = nil; Router.shared.fail(e) }
    func webViewWebContentProcessDidTerminate(_ v: WKWebView) {
        (tabs, loaded) = (false, false)
        NSLog("yyfs page: ended by iOS")
        if view.accessibilityElementsHidden { prepare() } else { problem = "The page was ended by iOS. Open it again." }
    }
}

private struct WebHost: UIViewRepresentable {
    let view: WKWebView
    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        view.accessibilityElementsHidden = false
        view.frame = v.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        v.addSubview(view)
        return v
    }
    func updateUIView(_ v: UIView, context: Context) {}
    static func dismantleUIView(_ v: UIView, coordinator: ()) { WebPage.parkAgain(from: v) }
}

struct WebScreen: View {
    let page: Page
    @ObservedObject private var web = WebPage.shared
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false
    @State private var unsaved = false
    private static let bar = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.125, green: 0.133, blue: 0.153, alpha: 1) : UIColor(red: 0.839, green: 0.882, blue: 0.984, alpha: 1) })
    var body: some View {
        NavigationStack {
            WebHost(view: web.view).ignoresSafeArea(.container, edges: .bottom)
                .background { if web.tabs { Self.bar.ignoresSafeArea() } } // the bar of tabs goes on behind the clock
                .overlay { if let p = web.problem { ContentUnavailableView { Label("This Cannot Be Shown", systemImage: "wifi.exclamationmark") } description: { Text(p) } actions: { Button("Try Again") { Task { await web.open(page) } } }.background() } }
                .navigationTitle(page.title).navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { if page.whole { dismiss(); return }; saving = true; Task { if await web.done() { dismiss() } else { unsaved = true }; saving = false } } label: { if saving { ProgressView() } else { Text("Done").bold() } }.disabled(saving)
                    }
                }
                .toolbar(web.tabs ? .hidden : .visible, for: .navigationBar)
                .alert("The changes could not be saved", isPresented: $unsaved) { Button("Keep Editing", role: .cancel) {}; Button("Close Without Saving", role: .destructive) { dismiss() } }
        }
        .interactiveDismissDisabled()
        .sheet(isPresented: Binding(get: { web.got != nil }, set: { if !$0 { web.got = nil } })) { if let u = web.got { ShareSheet(items: [u]) } }
        .task { web.leave = { dismiss() }; await web.show(page) }
    }
}
