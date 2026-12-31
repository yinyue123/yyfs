// Used by the app and by the extension.
import FileProvider
import Foundation

enum Shared {
    /// The app group. The Makefile puts it into both Info.plist files.
    static let group = Bundle.main.object(forInfoDictionaryKey: "YYGroup") as? String ?? "group.app.yyfs"

    /// client.ini, status and state/: the extension may write nowhere else.
    static var dir: String = {
        if let d = ProcessInfo.processInfo.environment["YYFS_DIR"] { return d }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.path
            ?? NSHomeDirectory() + "/Library/Group Containers/" + group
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
