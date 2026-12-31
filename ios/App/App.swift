import SwiftUI

@main
struct PhoneApp: App {
    @Environment(\.scenePhase) private var scene
    init() {
        Backup.shared.registerTasks()
        Nas.shared.start()
    }
    var body: some Scene {
        WindowGroup { Root() }
            .onChange(of: scene) { _, s in
                if s == .active { Nas.shared.release(); Backup.shared.kick(); Library.shared.reload(); if Nas.shared.listed { WebPage.shared.prepare() } }
                if s == .background { Nas.shared.hold(); Backup.shared.schedule() }
            }
    }
}

enum Place: String, CaseIterable, Identifiable {
    case desktop = "Desktop", photos = "Photos", files = "Files", movies = "Movies", documents = "Documents", preview = "Preview", notes = "Notes", code = "Code", settings = "Settings"
    var id: String { rawValue }
    var symbol: String {
        switch self {
        case .photos: return "photo.on.rectangle.angled"
        case .files: return "folder"
        case .movies: return "film"
        case .documents: return "doc.text"
        case .preview: return "doc.viewfinder"
        case .notes: return "note.text"
        case .code: return "chevron.left.forwardslash.chevron.right"
        case .settings: return "gearshape"
        case .desktop: return "square.grid.2x2"
        }
    }
}

final class Router: ObservableObject {
    static let shared = Router()
    @Published var section = Place.desktop
    @Published var note: String? // something went wrong
    @Published var page: Page? // a document or movie of the web desktop
    @Published var movie: Node?
    @Published var text: Node?
    func fail(_ e: Error) { note = e.localizedDescription }
}

struct Root: View {
    @AppStorage("look") private var look = 0
    @ObservedObject private var nas = Nas.shared
    @ObservedObject private var router = Router.shared
    var body: some View {
        Group {
            if nas.who == nil { LoginView() } else {
                switch router.section {
                case .photos: PhotosView()
                case .files: FilesView()
                case .movies: MoviesView()
                case .documents: DocumentsView()
                case .preview: PreviewView()
                case .notes: NotesView()
                case .code: CodeView()
                case .settings: AccountView(page: true)
                case .desktop: HomeView()
                }
            }
        }
        .onReceive(nas.$version) { _ in DispatchQueue.main.async { Library.shared.reload() } }
        .onReceive(nas.$listed) { on in DispatchQueue.main.async { Backup.shared.kick(); if on { Task { await Drafts.shared.push() }; if UIApplication.shared.applicationState != .background { WebPage.shared.prepare() } } } }
        .alert("yyfs", isPresented: Binding(get: { router.note != nil }, set: { if !$0 { router.note = nil } })) { Button("OK") {} } message: { Text(router.note ?? "") }
        .fullScreenCover(item: $router.page) { WebScreen(page: $0) }
        .fullScreenCover(item: $router.text) { TextSheet(node: $0) }
        .preferredColorScheme(look == 1 ? .light : look == 2 ? .dark : nil)
        .fullScreenCover(item: $router.movie) { PlayerScreen(node: $0) }
    }
}

/// The title at the top is the switch between the parts of the app.
struct Switcher: ViewModifier {
    var parents: [(String, () -> Void)] = []
    var home = true // the button at the top left
    @ObservedObject private var router = Router.shared
    @State private var account = false
    func body(content: Content) -> some View {
        content
            .navigationBarTitleDisplayMode(.inline)
            .toolbarTitleMenu {
                if !parents.isEmpty {
                    Section { ForEach(parents.indices, id: \.self) { i in Button { parents[i].1() } label: { Label(parents[i].0, systemImage: "folder") } } }
                }
                Picker("Go to", selection: Binding(get: { router.section }, set: { router.section = $0 })) {
                    ForEach(Place.allCases) { s in Label(s.rawValue, systemImage: s.symbol).tag(s) }
                }
            }
            .toolbar { ToolbarItem(placement: .topBarLeading) { if home { Button { router.section = .desktop } label: { Image(systemName: Place.desktop.symbol) }.accessibilityLabel("Desktop") } } }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button { account = true } label: { AccountMark() }.accessibilityLabel("Account and backup") } }
            .sheet(isPresented: $account) { AccountView() }
    }
}
extension View { func switcher(_ parents: [(String, () -> Void)] = [], home: Bool = true) -> some View { modifier(Switcher(parents: parents, home: home)) } }

/// The round picture with the progress of the backup around it, as in Apple's Photos.
struct AccountMark: View {
    @ObservedObject private var b = Backup.shared
    @ObservedObject private var nas = Nas.shared
    var body: some View {
        Image(systemName: "person.crop.circle.fill").font(.title2).foregroundStyle(nas.online ? Color.accentColor : .secondary)
            .overlay {
                if b.phase == .working, b.total > 0 {
                    Circle().trim(from: 0, to: max(0.04, Double(b.total - b.left) / Double(b.total))).stroke(Color.accentColor, style: .init(lineWidth: 2.5, lineCap: .round)).rotationEffect(.degrees(-90)).padding(-3)
                }
            }
    }
}

struct LoginView: View {
    @State private var hub = ""
    @State private var name = ""
    @State private var password = ""
    @State private var code = ""
    @State private var why = ""
    @State private var show = false
    @State private var needCode = false
    @State private var busy = false
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(spacing: 10) {
                        Image(systemName: "externaldrive.connected.to.line.below.fill").font(.system(size: 52)).foregroundStyle(.tint)
                        Text("yyfs").font(.largeTitle.bold())
                        Text("Your photos, files and movies on your own NAS.").font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    }.frame(maxWidth: .infinity).listRowBackground(Color.clear)
                }
                if needCode {
                    Section { TextField("6 digits", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode).accessibilityIdentifier("code") } header: { Text("Code from your authenticator app") }
                } else {
                    Section {
                        TextField("Address, like nas.example.com", text: $hub).keyboardType(.URL).textContentType(.URL).accessibilityIdentifier("hub")
                        TextField("Name", text: $name).textContentType(.username).accessibilityIdentifier("name")
                        HStack {
                            Group { if show { TextField("Password", text: $password) } else { SecureField("Password", text: $password) } }.textContentType(.password).accessibilityIdentifier("password")
                            Button { show.toggle() } label: { Image(systemName: show ? "eye.slash" : "eye") }.buttonStyle(.borderless).accessibilityLabel(show ? "Hide password" : "Show password")
                        }
                    }
                }
                if !why.isEmpty { Text(why).foregroundStyle(.red) }
                Section {
                    Button { Task { await go() } } label: { HStack { Spacer(); if busy { ProgressView() } else { Text("Log In").bold() }; Spacer() } }
                        .disabled(busy || missing)
                    if needCode { Button("Back") { (needCode, code, why) = (false, "", "") } }
                }
            }
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .scrollDismissesKeyboard(.interactively)
            .submitLabel(.go).onSubmit { if !busy && !missing { Task { await go() } } }
        }
    }
    private var missing: Bool { needCode ? code.isEmpty : hub.isEmpty || name.isEmpty || password.isEmpty }
    private func go() async {
        (busy, why) = (true, "")
        switch await Nas.shared.login(hub: hub.trimmingCharacters(in: .whitespaces), name: name.trimmingCharacters(in: .whitespaces), password: password, code: code) {
        case .ok: break
        case .code: needCode = true
        case .no(let w): why = w
        }
        busy = false
    }
}

struct AccountView: View {
    var page = false // Settings on the main page, or a sheet
    @AppStorage("look") private var look = 0
    @ObservedObject private var drafts = Drafts.shared
    @ObservedObject private var b = Backup.shared
    @ObservedObject private var nas = Nas.shared
    @ObservedObject private var lib = Library.shared
    @Environment(\.dismiss) private var dismiss
    @State private var out = false
    @State private var told: String?
    private let tick = Timer.publish(every: 2, on: .main, in: .common).autoconnect()

    private var state: String {
        switch b.phase {
        case .off: return "Backup is off"
        case .noPhotos: return "yyfs may not see your photos"
        case .noNas: return "Waiting for the NAS"
        case .noWifi: return "Waiting for Wi-Fi"
        case .working: return b.total == 0 ? "Looking for new photos" : "Backing up: \(b.left) left"
        case .done: return b.failed.isEmpty ? "All photos are on the NAS" : "Done, except for \(b.failed.count)"
        }
    }
    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(state, systemImage: b.phase == .done && b.failed.isEmpty ? "checkmark.icloud.fill" : "icloud.and.arrow.up").font(.headline).accessibilityIdentifier("state")
                        if b.phase == .working, b.total > 0 {
                            ProgressView(value: Double(b.total - b.left), total: Double(b.total))
                            Text(b.current).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Text("\(lib.items.filter { $0.saved }.count) of \(lib.items.count) items in your library are on the NAS").font(.caption).foregroundStyle(.secondary)
                    }.padding(.vertical, 4)
                    Toggle("Back Up Photos", isOn: Binding(get: { b.on }, set: { on in b.on = on; if on && b.access == .notDetermined { Task { await b.askAccess() } } }))
                    Toggle("Use Mobile Data", isOn: $b.mobile)
                    if b.phase == .noPhotos || b.access == .limited {
                        Button("Allow All Photos in Settings") { UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }
                    }
                    if b.on { Button("Back Up Now") { b.keepGoing() } }
                } header: { Text("Photos") } footer: { Text("New photos go to the NAS by themselves. iOS decides when the app may work in the background, usually while the iPhone charges. For the first backup, keep yyfs open.") }
                if !b.failed.isEmpty {
                    Section("Not backed up") { ForEach(Array(Set(b.failed.values)).sorted(), id: \.self) { w in Text("\(b.failed.values.filter { $0 == w }.count) × \(w)").font(.footnote) } }
                }
                Section {
                    NavigationLink { SpaceView() } label: { Label("Free Up iPhone Space", systemImage: "iphone.gen3") }
                    Button { told = nas.listed ? "\(b.recheck()) photos are missing on the NAS and will be sent again." : "The NAS is not connected." } label: { Label("Check the Backup", systemImage: "checklist") }
                    if let told { Text(told).font(.footnote).foregroundStyle(.secondary) }
                }
                Section("NAS") {
                    LabeledContent("Account", value: nas.who ?? "")
                    LabeledContent("Connection", value: nas.online ? (nas.route.isEmpty ? "Connected" : nas.route.capitalized) : "Not connected")
                    if !nas.problem.isEmpty { Text(nas.problem).font(.footnote).foregroundStyle(.secondary) }
                    if nas.total > 0 { LabeledContent("Free", value: "\(bytes(Int64(nas.free))) of \(bytes(Int64(nas.total)))") }
                }
                Section("App") {
                    Picker("Appearance", selection: $look) { Text("Automatic").tag(0); Text("Light").tag(1); Text("Dark").tag(2) }
                    Button("Empty the Cache") { Pictures.shared.clear(); Nas.shared.emptyCache(); told = "Pictures and files from the NAS are loaded again when you open them." }
                    LabeledContent("Version", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")
                    if !drafts.list.isEmpty { LabeledContent("Texts not on the NAS yet", value: "\(drafts.list.count)") }
                }
                Section { Button("Users and More on the Web") { dismiss(); DispatchQueue.main.asyncAfter(deadline: .now() + (page ? 0 : 0.6)) { Router.shared.page = Page(app: "settings") } } }
                Section { Button("Log Out", role: .destructive) { out = true } }
            }
            .navigationTitle(page ? "Settings" : "Account").navigationBarTitleDisplayMode(.inline)
            .modifier(Frame(page: page) { dismiss() })
            .onReceive(tick) { _ in nas.look() }
            .confirmationDialog("Log out? Photos on this iPhone and on the NAS stay where they are.", isPresented: $out, titleVisibility: .visible) {
                Button("Log Out", role: .destructive) { Task { await nas.logout(); dismiss() } }
            }
        }
    }
}

private struct Frame: ViewModifier {
    let page: Bool
    let done: () -> Void
    func body(content: Content) -> some View {
        if page { content.switcher() } else { content.toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: done) } } }
    }
}

struct SpaceView: View {
    @ObservedObject private var s = Space.shared
    @ObservedObject private var lib = Library.shared
    @AppStorage("space.way") private var way = Space.Way.smaller
    @AppStorage("space.days") private var days = 30
    @AppStorage("space.favorites") private var favorites = true
    @State private var list: [Item] = []
    var body: some View {
        List {
            Section {
                Picker("On this iPhone", selection: $way) {
                    Text("Keep small copies").tag(Space.Way.smaller)
                    Text("Remove photos").tag(Space.Way.remove)
                }.pickerStyle(.inline).labelsHidden()
            } footer: {
                Text(way == .smaller ? "Each photo is replaced by a small copy that works without the NAS. A Live Photo becomes a still picture. The original stays on the NAS." : "The photos go from this iPhone. In yyfs you still see them, from the NAS.")
            }
            Section {
                Picker("Older than", selection: $days) { Text("Any age").tag(0); Text("30 days").tag(30); Text("6 months").tag(182); Text("1 year").tag(365) }
                Toggle("Include Favorites", isOn: $favorites)
                LabeledContent("Photos and videos", value: "\(list.count)")
                LabeledContent("Their size", value: bytes(s.size(list)))
            } footer: { Text("Only photos that are completely on the NAS. Before anything goes, the NAS reads its copy and compares it.") }
            Section {
                if s.busy {
                    ProgressView(value: s.progress) { Text(s.step).font(.footnote) }
                    Button("Stop", role: .cancel) { s.stop() }
                } else {
                    Button("Free Up Space") { Task { await s.start(list, way) } }.disabled(list.isEmpty)
                }
                if let r = s.result { Text(r).font(.footnote).accessibilityIdentifier("result") }
            } footer: { Text("If you use iCloud Photos, the change also reaches iCloud and your other Apple devices.").foregroundStyle(.orange) }
        }
        .navigationTitle("Free Up Space").navigationBarTitleDisplayMode(.inline)
        .task(id: "\(way)\(days)\(favorites)\(lib.items.count)\(s.busy)\(Backup.shared.version)") {
            list = s.ready(days == 0 ? .distantFuture : Date(timeIntervalSinceNow: -Double(days) * 86400), favorites: favorites, way)
        }
    }
}
