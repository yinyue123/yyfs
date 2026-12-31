// The menu bar item: log in, open the folder, see what is on its way.
import ServiceManagement
import SwiftUI

@MainActor
final class Model: ObservableObject {
    @Published var who = Shared.who
    @Published var status: Status?
    @Published var error = ""
    @Published var busy = false
    /// Only for accounts with two-step login: the hub asks for it.
    @Published var needCode = false
    /// macOS asks people to turn on a new extension in System Settings.
    @Published var off = false
    @Published var atLogin = SMAppService.mainApp.status == .enabled

    init() {
        Desktop.shared.signedOut = { [weak self] in Task { await self?.logout() } }
        Task {
            await run { if Shared.who != nil { try await Domain.show(); try await Domain.link() } }
            while true {
                status = Status.read()
                if who != nil { off = await Domain.present()?.userEnabled == false }
                if who != nil && status == nil && !off { await Domain.wake() }
                try? await Task.sleep(for: .seconds(status == nil ? 5 : 1))
            }
        }
    }

    private func run(_ body: () async throws -> Void) async {
        do { try await body() } catch { self.error = error.localizedDescription }
    }

    func login(hub: String, user: String, password: String, code: String) async -> Bool {
        busy = true
        error = ""
        defer { busy = false }
        let (r, why) = await Task.detached { () -> (Int32, String) in
            var b = [CChar](repeating: 0, count: 300)
            try? FileManager.default.createDirectory(atPath: Shared.dir, withIntermediateDirectories: true)
            let r = engine_login(Shared.dir, hub, user, password, code, nil, &b, Int32(b.count))
            return (r, String(cString: b))
        }.value
        if r == 1 && !needCode { needCode = true; return false } // no mistake: the next step
        if r != 0 { error = why; return false }
        needCode = false
        who = Shared.who
        await run { try await Domain.show(); try await Domain.link() }
        await Desktop.shared.open()
        return error.isEmpty
    }

    func logout() async {
        guard who != nil else { return }
        await Desktop.shared.forget()
        await run { try await Domain.hideAll(); engine_logout(Shared.dir) }
        who = Shared.who
    }

    func open() async { await run { NSWorkspace.shared.open(try await Domain.folder()) } }

    func setAtLogin(_ on: Bool) {
        do { if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() } } catch { self.error = error.localizedDescription }
        atLogin = SMAppService.mainApp.status == .enabled
    }

    var line: String {
        guard who != nil else { return "Not logged in" }
        if off { return "Turn on yyfs in System Settings to see your files" }
        guard let s = status else { return "Starting…" }
        if !s.online { return s.waiting + s.changes > 0 ? "Not connected. Changes are sent later." : "Not connected" }
        if let m = s.moving.first {
            let name = (m.path as NSString).lastPathComponent
            return (m.up ? "Sending " : "Getting ") + name + (m.size > 0 ? " (\(Int(min(m.done / m.size, 1) * 100))%)" : "")
        }
        return s.waiting + s.changes > 0 ? "\(s.waiting + s.changes) changes to send" : "Everything is on the NAS"
    }

    var way: String? {
        guard let s = status, s.online else { return nil }
        switch s.path {
        case "direct": return "Connected directly"
        case "relay/udp": return "Connected through TURN (UDP)"
        case "relay/tcp": return "Connected through TURN (TCP)"
        default: return "Connected through TURN (TLS)"
        }
    }
}

struct Login: View {
    @ObservedObject var model: Model
    @Environment(\.dismiss) private var dismiss
    @AppStorage("hub") private var hub = ""
    @AppStorage("user") private var user = ""
    @State private var password = ""
    @State private var code = ""
    @State private var visible = false

    var body: some View {
        Form {
            if model.needCode { // the second step, only for accounts with two-step login
                Text("Enter the code from your authenticator app.")
                TextField("Code", text: $code, prompt: Text("6 digits"))
            } else {
                TextField("Address", text: $hub, prompt: Text("hub.example.com"))
                TextField("Name", text: $user)
                LabeledContent("Password") {
                    HStack {
                        Group { if visible { TextField("Password", text: $password) } else { SecureField("Password", text: $password) } }.labelsHidden()
                        Button { visible.toggle() } label: { Image(systemName: visible ? "eye.slash" : "eye") }
                            .buttonStyle(.borderless)
                            .help(visible ? "Hide password" : "Show password")
                            .accessibilityLabel(visible ? "Hide password" : "Show password")
                    }
                }
            }
            if !model.error.isEmpty { Text(model.error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
            HStack {
                if model.needCode { Button("Back") { model.needCode = false; model.error = ""; code = "" } }
                Spacer()
                if model.busy { ProgressView().controlSize(.small) }
                Button("Log In") {
                    Task { let done = await model.login(hub: hub, user: user, password: password, code: model.needCode ? code.filter(\.isNumber) : "")
                        code = ""
                        if done { password = ""; visible = false; dismiss() } }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(model.busy || hub.isEmpty || user.isEmpty || password.isEmpty || model.needCode && code.isEmpty)
            }
        }
        .padding(20)
        .frame(width: 380)
    }
}

/// Opening the app again, as from Applications, shows the desktop.
@MainActor
final class Again: NSObject, NSApplicationDelegate {
    func applicationShouldHandleReopen(_ a: NSApplication, hasVisibleWindows: Bool) -> Bool {
        Task { await Desktop.shared.open() }
        return true
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { false }
}

struct YyfsApp: App {
    @NSApplicationDelegateAdaptor(Again.self) private var again
    @StateObject private var model = Model()
    @Environment(\.openWindow) private var openWindow

    var body: some Scene {
        MenuBarExtra("yyfs", systemImage: model.who != nil && model.status?.online != true ? "externaldrive.badge.xmark" : "externaldrive") {
            Text(model.line)
            if let w = model.way { Text(w) }
            if let p = model.status?.problem, !p.isEmpty { Text(p) }
            if !model.error.isEmpty { Text(model.error) }
            Divider()
            if model.who == nil {
                Button("Log In…") { openWindow(id: "login"); NSApp.activate(ignoringOtherApps: true) }
            } else {
                if model.off { Button("Open System Settings…") { NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.LoginItems-Settings.extension")!) } }
                Button("Open Desktop") { Task { await Desktop.shared.open() } }
                Button("Open Folder") { Task { await model.open() } }
                Button("Log Out") { Task { await model.logout() } }
            }
            Toggle("Start at Login", isOn: Binding(get: { model.atLogin }, set: { model.setAtLogin($0) }))
            Divider()
            Button("Quit") { NSApp.terminate(nil) }.keyboardShortcut("q")
        }
        Window("Log in to your NAS", id: "login") { Login(model: model) }.windowResizability(.contentSize)
    }
}
