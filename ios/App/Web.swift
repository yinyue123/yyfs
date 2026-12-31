// The editors for Word, Excel and PowerPoint, and films the NAS converts: one page of the web desktop, already logged in.
import SwiftUI
import WebKit

struct Page: Identifiable {
    var file: String?, app: String?
    init(file: String) { self.file = file }
    init(app: String) { self.app = app }
    var id: String { file ?? app ?? "" }
    var title: String { file.map { ($0 as NSString).lastPathComponent } ?? "New" }
    var hash: String { let c = CharacterSet.alphanumerics; return file.map { "file=" + ($0.addingPercentEncoding(withAllowedCharacters: c) ?? "") } ?? "app=\(app ?? "")" }
}

@MainActor
final class WebPage: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    static let cookie = "yyfs_session"
    let view: WKWebView
    @Published var problem: String?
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
        view.load(URLRequest(url: url))
    }
    /// Saves. False: that did not work.
    func done() async -> Bool {
        guard let r = try? await view.callAsyncJavaScript("return window.yyfsDone ? await window.yyfsDone() : true", contentWorld: .page) else { return problem != nil }
        return r as? Bool ?? true
    }
    static func forget() async {
        let s = WKWebsiteDataStore.default().httpCookieStore
        for c in await s.allCookies() where c.name == cookie { await s.deleteCookie(c) }
    }

    func webView(_ v: WKWebView, decidePolicyFor a: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard a.targetFrame?.isMainFrame == true, let u = a.request.url, u.host != home?.host || u.port != home?.port, u.scheme != "about" else { return .allow }
        if ["http", "https", "mailto"].contains(u.scheme ?? "") { await UIApplication.shared.open(u) }
        return .cancel
    }
    func webView(_ v: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { problem = e.localizedDescription }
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
