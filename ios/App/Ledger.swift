// What has been backed up: which photo is which file on the NAS.
import Foundation
import SQLite3

final class Ledger {
    static let shared = Ledger()
    /// One file of a photo: the picture, the moving part of a Live Photo, the RAW, or the edited version.
    struct File { let path: String, digest: String, size: Int64, mtime: Int64 }
    private var db: OpaquePointer?
    private let lock = NSRecursiveLock()
    private let copyText = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    private init() { open(Nas.shared.who ?? "") }

    /// Each account has a record of its own.
    func open(_ who: String) {
        lock.lock(); defer { lock.unlock() }
        if db != nil { sqlite3_close(db); db = nil }
        guard !who.isEmpty else { return }
        sqlite3_open("\(Nas.dir)/photos-\(who.replacingOccurrences(of: "/", with: "_")).db", &db)
        sqlite3_exec(db, """
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS file(asset TEXT, part INTEGER, path TEXT, digest TEXT, size INTEGER, mtime INTEGER, PRIMARY KEY(asset, part));
            CREATE TABLE IF NOT EXISTS asset(id TEXT PRIMARY KEY, stamp INTEGER, main TEXT, small INTEGER DEFAULT 0);
            """, nil, nil, nil)
    }

    @discardableResult
    private func query(_ sql: String, _ args: [Any], _ row: (OpaquePointer) -> Void = { _ in }) -> Bool {
        lock.lock(); defer { lock.unlock() }
        var s: OpaquePointer?
        guard db != nil, sqlite3_prepare_v2(db, sql, -1, &s, nil) == SQLITE_OK, let s else { return false }
        defer { sqlite3_finalize(s) }
        for (i, a) in args.enumerated() {
            if let t = a as? String { sqlite3_bind_text(s, Int32(i + 1), t, -1, copyText) } else if let n = a as? Int64 { sqlite3_bind_int64(s, Int32(i + 1), n) }
        }
        var r = sqlite3_step(s)
        while r == SQLITE_ROW { row(s); r = sqlite3_step(s) }
        return r == SQLITE_DONE
    }
    private static func text(_ s: OpaquePointer, _ i: Int32) -> String { sqlite3_column_text(s, i).map { String(cString: $0) } ?? "" }

    func files(_ asset: String) -> [Int: File] {
        var out: [Int: File] = [:]
        query("SELECT part, path, digest, size, mtime FROM file WHERE asset=?", [asset]) {
            out[Int(sqlite3_column_int64($0, 0))] = File(path: Self.text($0, 1), digest: Self.text($0, 2), size: sqlite3_column_int64($0, 3), mtime: sqlite3_column_int64($0, 4))
        }
        return out
    }
    func put(_ asset: String, _ part: Int, _ f: File) {
        query("INSERT OR REPLACE INTO file VALUES(?,?,?,?,?,?)", [asset, Int64(part), f.path, f.digest, f.size, f.mtime])
    }

    struct Done { let stamp: Int64, main: String, small: Bool }
    /// Every photo that is completely on the NAS. stamp: which state of it.
    func done() -> [String: Done] {
        var out: [String: Done] = [:]
        query("SELECT id, stamp, main, small FROM asset", []) { out[Self.text($0, 0)] = Done(stamp: sqlite3_column_int64($0, 1), main: Self.text($0, 2), small: sqlite3_column_int64($0, 3) != 0) }
        return out
    }
    func paths() -> [String: String] {
        var out: [String: String] = [:]
        query("SELECT path, asset FROM file", []) { out[Self.text($0, 0)] = Self.text($0, 1) }
        return out
    }
    func finish(_ asset: String, stamp: Int64, main: String) { query("INSERT OR REPLACE INTO asset VALUES(?,?,?,0)", [asset, stamp, main]) }
    /// asset is now a small copy that stands for the same files.
    func small(_ asset: String, for old: String, main: String) {
        query("INSERT OR REPLACE INTO file SELECT ?, part, path, digest, size, mtime FROM file WHERE asset=?", [asset, old])
        query("INSERT OR REPLACE INTO asset VALUES(?,0,?,1)", [asset, main])
    }
    /// Files that are gone from the NAS are to be sent again.
    func forget(where gone: (String) -> Bool) -> Int {
        let bad = Set(paths().filter { gone($0.key) }.values)
        let small = done().filter { $0.value.small }
        for a in bad where small[a] == nil {
            query("DELETE FROM file WHERE asset=?", [a])
            query("DELETE FROM asset WHERE id=?", [a])
        }
        return bad.count
    }
}
