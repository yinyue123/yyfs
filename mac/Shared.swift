// Used by the app and by the extension.
import FileProvider
import Foundation

enum Shared {
    /// client.ini, status and state/. Not an app group: since macOS 15 those are only for apps with an Apple
    /// developer certificate. The extension may write here because of its entitlements, and nowhere else.
    static let dir: String = {
        if let d = ProcessInfo.processInfo.environment["YYFS_DIR"] { return d }
        let home = getpwuid(getuid()).flatMap { String(validatingUTF8: $0.pointee.pw_dir) } ?? NSHomeDirectory() // in the extension NSHomeDirectory() is its sandbox
        return home + "/Library/Application Support/yyfs"
    }()

    /// "anna@hub.example.com", or nil when nobody is logged in.
    static var who: String? {
        var b = [CChar](repeating: 0, count: 340)
        return engine_who(dir, &b, Int32(b.count)) == 0 ? String(cString: b) : nil
    }
}

/// What the extension writes twice a second while it runs.
struct Status: Decodable {
    struct Moving: Decodable { let path: String; let up: Bool; let done: Double; let size: Double }
    let pid: Int32
    let online: Bool
    let ready: Bool
    let in_step: Bool
    let nas: String
    let path: String
    let problem: String
    let waiting: Int
    let changes: Int
    let moving: [Moving]

    static func read() -> Status? {
        guard let d = FileManager.default.contents(atPath: Shared.dir + "/status"), let s = try? JSONDecoder().decode(Status.self, from: d),
              kill(s.pid, 0) == 0 || errno == EPERM else { return nil }
        return s
    }
}
