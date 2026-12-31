// The editors for Word, Excel and PowerPoint, and films the NAS converts: one page of the web desktop, already logged in.
import SwiftUI
import WebKit

struct Page: Identifiable {
    var file: String?, app: String?
    init(file: String) { self.file = file }
    init(app: String?) { self.app = app }
    var id: String { file ?? app ?? "" }
    var title: String { file.map { ($0 as NSString).lastPathComponent } ?? "New" }
    var hash: String { let c = CharacterSet.alphanumerics; return file.map { "file=" + ($0.addingPercentEncoding(withAllowedCharacters: c) ?? "") } ?? app.map { "app=" + $0 } ?? "in=app" }
}

@MainActor
final class WebPage: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKHTTPCookieStoreObserver {
    static let cookie = "yyfs_session"
    let view: WKWebView
    @Published var problem: String?
    @Published var got: URL? // downloaded
    /// The whole desktop. Stays as it is while someone looks at another part of the app.
    private static var kept: WebPage?
    static var desktop: WebPage {
        if let kept { return kept }
        let w = WebPage()
        kept = w
        Task { await w.open(Page(app: nil)); WKWebsiteDataStore.default().httpCookieStore.add(w) }
        return w
    }
    private var home: URL?

    override init() {
        let c = WKWebViewConfiguration()
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = []
        view = WKWebView(frame: .zero, configuration: c)
        super.init()
        view.navigationDelegate = self
        view.uiDelegate = self
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.isScrollEnabled = false
        #if DEBUG
        view.isInspectable = true
        #endif
    }
    func open(_ p: Page) async {
        var hub = [CChar](repeating: 0, count: 300), session = [CChar](repeating: 0, count: 256)
        guard engine_session(Nas.dir, &hub, 300, &session, 256) == 0, let url = URL(string: String(cString: hub) + "/#" + p.hash), let host = url.host else { problem = "Log in again."; return }
        var d: [HTTPCookiePropertyKey: Any] = [.name: Self.cookie, .value: String(cString: session).split(separator: "=", maxSplits: 1).last.map(String.init) ?? "", .domain: host, .path: "/",
                                               .expires: Date(timeIntervalSinceNow: 365 * 86400), .sameSitePolicy: "Strict", HTTPCookiePropertyKey("HttpOnly"): "TRUE"]
        if url.scheme == "https" { d[.secure] = "TRUE" }
        if let c = HTTPCookie(properties: d) { await WKWebsiteDataStore.default().httpCookieStore.setCookie(c) }
        home = url
        problem = nil
        view.load(URLRequest(url: url))
    }
    /// Saves. False: that did not work.
    func done() async -> Bool {
        guard let r = try? await view.callAsyncJavaScript("return window.yyfsDone ? await window.yyfsDone() : true", contentWorld: .page) else { return problem != nil }
        return r as? Bool ?? true
    }
    static func forget() async {
        if let w = kept { WKWebsiteDataStore.default().httpCookieStore.remove(w); w.view.loadHTMLString("", baseURL: nil); kept = nil }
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
    func webViewWebContentProcessDidTerminate(_ v: WKWebView) { problem = "The page was ended by iOS. Open it again." }
}

private struct WebHost: UIViewRepresentable {
    let view: WKWebView
    func makeUIView(context: Context) -> WKWebView { view }
    func updateUIView(_ v: WKWebView, context: Context) {}
}

struct WebScreen: View {
    let page: Page
    @StateObject private var web = WebPage()
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false
    @State private var unsaved = false
    var body: some View {
        NavigationStack {
            WebHost(view: web.view).ignoresSafeArea(.container, edges: .bottom)
                .overlay { if let p = web.problem { ContentUnavailableView("This Cannot Be Shown", systemImage: "wifi.exclamationmark", description: Text(p)).background() } }
                .navigationTitle(page.title).navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { saving = true; Task { if await web.done() { dismiss() } else { unsaved = true }; saving = false } } label: { if saving { ProgressView() } else { Text("Done").bold() } }.disabled(saving)
                    }
                }
                .alert("The changes could not be saved", isPresented: $unsaved) { Button("Keep Editing", role: .cancel) {}; Button("Close Without Saving", role: .destructive) { dismiss() } }
        }
        .interactiveDismissDisabled()
        .task { await web.open(page) }
        .onDisappear { web.view.loadHTMLString("", baseURL: nil) }
    }
}

struct DesktopView: View {
    @ObservedObject private var web = WebPage.desktop
    var body: some View {
        NavigationStack {
            WebHost(view: web.view).ignoresSafeArea(.container, edges: .bottom)
                .overlay {
                    if let p = web.problem {
                        ContentUnavailableView { Label("The Desktop Cannot Be Shown", systemImage: "wifi.exclamationmark") } description: { Text(p) } actions: { Button("Try Again") { Task { await web.open(Page(app: nil)) } } }.background()
                    }
                }
                .navigationTitle("Desktop").switcher()
                .toolbar { ToolbarItem(placement: .topBarLeading) { Button { Router.shared.section = .photos } label: { Image(systemName: Place.photos.symbol) }.accessibilityLabel("Back to Photos") } }
                .sheet(isPresented: Binding(get: { web.got != nil }, set: { if !$0 { web.got = nil } })) { if let u = web.got { ShareSheet(items: [u]) } }
        }
    }
}
