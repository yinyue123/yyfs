// Without arguments the menu bar app. With them, the same things from the terminal; the tests use this.
import AppKit
import FileProvider
import Foundation

private func say(_ s: String) { print(s); fflush(stdout) }

private func finish(_ body: @escaping () async throws -> Void) -> Never {
    Task {
        do { try await body(); exit(0) } catch { say("error: \((error as NSError).domain) \((error as NSError).code) \(error.localizedDescription)"); exit(1) }
    }
    dispatchMain()
}

let args = Array(CommandLine.arguments.dropFirst())
switch args.first {
case "login" where args.count >= 3:
    let pass = readLine() ?? ""
    var why = [CChar](repeating: 0, count: 300)
    try? FileManager.default.createDirectory(atPath: Shared.dir, withIntermediateDirectories: true)
    let ca = args.count > 3 ? args[3] : nil
    var r = engine_login(Shared.dir, args[1], args[2], pass, "", ca, &why, 300)
    if r == 1 { r = engine_login(Shared.dir, args[1], args[2], pass, readLine() ?? "", ca, &why, 300) }
    if r != 0 { say(String(cString: why)); exit(1) }
    say("Logged in as \(Shared.who ?? "?").")
case "dir": say(Shared.dir)
case "show": finish { try await Domain.show(); try await Domain.link(); say(try await Domain.folder().path) }
case "enabled": finish { if await Domain.present()?.userEnabled != true { throw NSFileProviderError(.providerNotFound) } }
case "hide": finish { try await Domain.hideAll() }
case "status": say(FileManager.default.contents(atPath: Shared.dir + "/status").flatMap { String(data: $0, encoding: .utf8) } ?? "{\"running\":false}")
case "look" where args.count == 2:
    let ui = NSApplication.shared
    Task { @MainActor in exit(await Look.run(args[1]) ? 0 : 1) }
    ui.run()
case let a? where !a.hasPrefix("-"):
    say("usage: yyfs login HUB USER [CA_FILE] | show | enabled | hide | status | dir")
    exit(2)
default: YyfsApp.main() // macOS itself may give arguments that begin with -
}
