// The connection to the NAS and the list of what is on it.
import CryptoKit
import Foundation
import Network
import SwiftUI

struct Node: Hashable, Identifiable {
    let path: String
    let size: Int64 // -1: a folder
    let mtime: Int64 // ms
    var from: String? // in the Trash: where it was
    var id: String { path }
    var isDir: Bool { size < 0 }
    var name: String { (path as NSString).lastPathComponent }
    var folder: String { let d = (path as NSString).deletingLastPathComponent; return d.isEmpty ? "/" : d }
    var date: Date { Date(timeIntervalSince1970: Double(mtime) / 1000) }
    var kind: Kind { isDir ? .folder : Kind.of(path) }

    init(path: String, size: Int64, mtime: Int64, from: String? = nil) { (self.path, self.size, self.mtime, self.from) = (path, size, mtime, from) }
    init?(_ a: Any) {
        guard let a = a as? [Any], a.count >= 3, let p = a[0] as? String, let s = a[1] as? NSNumber, let m = a[2] as? NSNumber else { return nil }
        self.init(path: p, size: s.int64Value, mtime: m.int64Value, from: a.count > 3 ? a[3] as? String : nil)
    }
    var row: [Any] { from.map { [path, size, mtime, $0] } ?? [path, size, mtime] }
}

enum Kind {
    case folder, image, video, audio, word, excel, ppt, pdf, code, text, other
    static func of(_ path: String) -> Kind {
        switch (path as NSString).pathExtension.lowercased() {
        case "jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "avif", "bmp", "tif", "tiff", "dng": return .image
        case "mov", "mp4", "m4v", "webm", "mkv", "avi", "wmv", "flv", "mpg", "mpeg", "m2ts", "3gp", "ogv": return .video
        case "mp3", "m4a", "wav", "flac", "aac", "ogg": return .audio
        case "docx", "doc": return .word
        case "xlsx", "xls": return .excel
        case "pptx", "ppt": return .ppt
        case "pdf": return .pdf
        case "js", "jsx", "tsx", "mjs", "py", "html", "css", "json", "yml", "yaml", "sh", "rs", "go", "c", "h", "cpp", "java", "toml", "xml", "sql", "conf", "ini", "swift", "kt", "rb", "php": return .code
        case "txt", "md", "log", "csv": return .text
        default: return .other
        }
    }
    var symbol: String {
        switch self {
        case .folder: return "folder.fill"
        case .image: return "photo"
        case .video: return "film"
        case .audio: return "music.note"
        case .word: return "doc.richtext.fill"
        case .excel: return "tablecells.fill"
        case .ppt: return "rectangle.on.rectangle.angled.fill"
        case .pdf: return "doc.text.fill"
        case .code: return "chevron.left.forwardslash.chevron.right"
        case .text: return "doc.plaintext.fill"
        case .other: return "doc.fill"
        }
    }
    var color: Color {
        switch self {
        case .folder, .word: return .blue
        case .excel: return .green
        case .code: return .indigo
        case .ppt: return .orange
        case .pdf, .audio: return .red
        default: return .gray
        }
    }
}

struct NasError: LocalizedError {
    let text: String
    var lost = false
    var errorDescription: String? { text }
}

func bytes(_ n: Int64) -> String { ByteCountFormatter.string(fromByteCount: max(0, n), countStyle: .file) }

final class Nas: ObservableObject {
    static let shared = Nas()
    @Published private(set) var online = false
    @Published private(set) var problem = ""
    @Published private(set) var route = ""
    @Published private(set) var who: String?
    @Published private(set) var nodes: [String: Node] = [:] { didSet { copyLock.withLock { kept = nodes } } }
    private let copyLock = NSLock()
    private var kept: [String: Node] = [:]
    /// nodes, for other threads.
    var snapshot: [String: Node] { copyLock.withLock { kept } }
    /// Counts changes of nodes, for views that compute something from all of them.
    @Published private(set) var version = 0
    @Published private(set) var listed = false // from the NAS, not from the last time
    @Published private(set) var free: Double = 0
    @Published private(set) var total: Double = 0

    /// Settings and records: kept in the phone's own backup, but not shown to other apps.
    static let dir: String = {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("yyfs")
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        // photos are also taken in while the phone is locked in a pocket
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: d.path)
        return d.path
    }()
    static let queue = DispatchQueue(label: "nas", qos: .userInitiated, attributes: .concurrent)
    private var early: [String] = [] // changes that came while the list was on its way
    private var loading = false

    private let net = NWPathMonitor()
    private var way = ""
    private var grace = UIBackgroundTaskIdentifier.invalid

    private init() {
        who = Self.account()
        net.pathUpdateHandler = { p in
            let w = p.status == .satisfied ? p.availableInterfaces.first?.name ?? "" : "" // the one in use; the others come and go
            DispatchQueue.main.async { if !w.isEmpty { if !self.way.isEmpty, w != self.way { phone_moved() }; self.way = w } }
        }
        net.start(queue: .main)
    }
    /// Keeps the connection for as long as iOS lets us after someone looks at another app: about half a minute.
    func hold() {
        guard grace == .invalid else { return }
        grace = UIApplication.shared.beginBackgroundTask(withName: "connection") { self.release() }
    }
    func release() {
        guard grace != .invalid else { return }
        UIApplication.shared.endBackgroundTask(grace)
        grace = .invalid
    }

    private static func account() -> String? {
        var b = [CChar](repeating: 0, count: 340)
        return engine_who(dir, &b, 340) == 0 ? String(cString: b) : nil
    }

    /// Calls something that waits for the NAS.
    static func run<T>(_ f: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { c in queue.async { c.resume(with: Result { try f() }) } }
    }
    /// The answer of a phone_ function: a number that is not negative, or an error.
    @discardableResult
    static func ask(_ f: (UnsafeMutablePointer<CChar>, Int32) -> Int32) throws -> Int32 {
        var why = [CChar](repeating: 0, count: 400)
        let r = f(&why, 400)
        if r >= 0 { return r }
        let t = String(cString: why)
        throw NasError(text: r == -1 ? "The NAS is not connected." : t.isEmpty ? "The NAS did not say why." : t, lost: r == -1)
    }

    // MARK: account

    func start() {
        guard who != nil else { return }
        if nodes.isEmpty { fromLastTime() }
        _ = phone_start(Self.dir, { on in DispatchQueue.main.async { Nas.shared.went(on != 0) } },
                        { t in
                            guard let t else { return }
                            let s = String(cString: t)
                            DispatchQueue.main.async { Nas.shared.changed(s) }
                        })
    }

    enum Login { case ok, code, no(String) }
    func login(hub: String, name: String, password: String, code: String) async -> Login {
        let r: Login = await withCheckedContinuation { c in
            Self.queue.async {
                var why = [CChar](repeating: 0, count: 400)
                switch engine_login(Self.dir, hub, name, password, code, "", &why, 400) {
                case 0: c.resume(returning: .ok)
                case 1: c.resume(returning: .code)
                default: c.resume(returning: .no(String(cString: why)))
                }
            }
        }
        if case .ok = r { await MainActor.run { who = Self.account(); Ledger.shared.open(who ?? ""); Drafts.shared.open(who ?? ""); start() } }
        return r
    }

    @MainActor func logout() async {
        Backup.shared.stop()
        await withCheckedContinuation { c in Self.queue.async { phone_stop(); engine_logout(Self.dir); c.resume() } }
        try? FileManager.default.removeItem(atPath: Self.dir + "/list")
        Pictures.shared.clear()
        await WebPage.forget()
        (who, nodes, online, listed) = (nil, [:], false, false)
        version += 1
        Drafts.shared.open("")
        Router.shared.section = .desktop
    }

    // MARK: the list

    private func went(_ on: Bool) {
        online = on
        look()
        if on { Task { await load() } } else { listed = false }
    }

    /// Asks the connection how it is, for the page that shows it.
    func look() {
        var p = [CChar](repeating: 0, count: 32), w = [CChar](repeating: 0, count: 200)
        phone_status(&p, 32, &w, 200)
        let (r, b) = (String(cString: p), String(cString: w))
        if r != route { route = r }
        if b != problem { problem = b }
    }

    @MainActor func load() async {
        guard !loading else { return }
        loading = true
        early = []
        defer { loading = false }
        while online {
            do {
                let (n, t, f) = try await Self.run { () -> ([String: Node], Double, Double) in
                    var j: UnsafeMutablePointer<CChar>?, t = 0.0, f = 0.0
                    try Self.ask { phone_tree(&j, &t, &f, $0, $1) }
                    defer { Darwin.free(j) }
                    guard let j else { throw NasError(text: "The list is empty.") }
                    let d = Data(bytes: j, count: strlen(j))
                    try? d.write(to: URL(fileURLWithPath: Self.dir + "/list"), options: .atomic)
                    return (Self.parse(d), t, f)
                }
                (nodes, total, free, listed, problem) = (n, t, f, true, "")
                let e = early
                early = []
                loading = false
                e.forEach(changed)
                version += 1
                return
            } catch {
                problem = error.localizedDescription
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    private static func parse(_ d: Data) -> [String: Node] {
        let a = (try? JSONSerialization.jsonObject(with: d)) as? [Any] ?? []
        return Dictionary(a.compactMap { Node($0) }.map { ($0.path, $0) }, uniquingKeysWith: { $1 })
    }

    private func fromLastTime() {
        guard let d = FileManager.default.contents(atPath: Self.dir + "/list") else { return }
        nodes = Self.parse(d)
        version += 1
    }

    private func changed(_ json: String) {
        if loading { early.append(json); return }
        guard let o = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else { return }
        if (o["all"] as? NSNumber)?.boolValue == true { Task { await load() }; return }
        var n = nodes
        for p in o["del"] as? [String] ?? [] {
            if n.removeValue(forKey: p)?.isDir ?? true { for k in n.keys where k.hasPrefix(p + "/") { n[k] = nil } }
        }
        for x in (o["set"] as? [Any] ?? []).compactMap({ Node($0) }) { n[x.path] = x }
        nodes = n
        version += 1
    }

    func children(_ dir: String) -> [Node] {
        nodes.values.filter { $0.folder == dir && $0.path != "/" && !$0.name.hasPrefix(".") }
    }

    // MARK: changes

    func call(_ type: String, _ d: [String: Any]) async throws {
        let j = String(decoding: try JSONSerialization.data(withJSONObject: d), as: UTF8.self)
        _ = try await Self.run { try Self.ask { phone_call(type, j, $0, $1) } }
    }

    func free(_ folder: String, _ name: String) -> String {
        let base = folder == "/" ? "" : folder, stem = (name as NSString).deletingPathExtension, e = (name as NSString).pathExtension
        var p = base + "/" + name, n = 2
        while nodes[p] != nil { p = "\(base)/\(stem) \(n)" + (e.isEmpty ? "" : ".\(e)"); n += 1 }
        return p
    }

    func move(_ from: String, to: String) async throws { try await call("fs.move", ["from": from, "to": to]) }
    func trash(_ path: String) async throws { try await call("fs.move", ["from": path, "to": free("/.Trash", (path as NSString).lastPathComponent), "origin": path]) }

    func folder(_ path: String) async throws {
        var p = ""
        for part in path.split(separator: "/") {
            p += "/" + part
            if nodes[p] != nil { continue }
            do { try await call("fs.mkdir", ["path": p]) } catch let e as NasError where !e.lost && e.text.contains("already exists") {}
        }
    }

    /// A file of the phone to the NAS, under a free name.
    func upload(_ url: URL, to folder: String) async throws {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let path = free(folder, url.lastPathComponent), at = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? Date()
        let h = try FileHandle(forReadingFrom: url)
        defer { try? h.close() }
        try await Self.run {
            var digest = [CChar](repeating: 0, count: 65), placed = [CChar](repeating: 0, count: 3200), sent: Int64 = 0, stop: Int32 = 0
            try Self.ask { phone_send(path, h.fileDescriptor, Int64(at.timeIntervalSince1970 * 1000), 0, "", &sent, &stop, &digest, &placed, 3200, $0, $1) }
        }
    }

    // MARK: contents

    func read(_ path: String, preview: Int32 = 0, from: Int64 = 0, length: Int64 = -1) async throws -> Data {
        try await Self.run {
            var m: UnsafeMutablePointer<UInt8>?, n = 0
            try Self.ask { phone_read(path, preview, from, length, &m, &n, $0, $1) }
            guard let m else { return Data() }
            return Data(bytesNoCopy: m, count: n, deallocator: .free)
        }
    }

    private static func short(_ s: String) -> String { SHA256.hash(data: Data(s.utf8)).prefix(10).map { String(format: "%02x", $0) }.joined() }
    func emptyCache() { try? FileManager.default.removeItem(at: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("files")) }
    /// The file itself, on the phone. Kept in the cache, which iOS empties when it needs the space.
    func copy(_ n: Node) async throws -> URL {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("files/\(n.mtime)-\(n.size)-\(Self.short(n.path))")
        let u = dir.appendingPathComponent(n.name)
        if ((try? FileManager.default.attributesOfItem(atPath: u.path))?[.size] as? NSNumber)?.int64Value == n.size { return u }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let part = dir.appendingPathComponent(".part-\(UUID().uuidString)")
        guard FileManager.default.createFile(atPath: part.path, contents: nil) else { throw NasError(text: "There is no space on this iPhone.") }
        defer { try? FileManager.default.removeItem(at: part) }
        let h = try FileHandle(forWritingTo: part)
        defer { try? h.close() }
        _ = try await Self.run { try Self.ask { phone_fetch(n.path, h.fileDescriptor, $0, $1) } }
        try? FileManager.default.removeItem(at: u)
        try FileManager.default.moveItem(at: part, to: u)
        return u
    }
}
