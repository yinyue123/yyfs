// The NAS in the Finder. macOS keeps the files people open and asks us for the others; libyyfs does the rest.
import FileProvider
import os

let log = Logger(subsystem: "app.yyfs", category: "files")

/// libyyfs, which can run once in a process.
enum Engine {
    static var manager: NSFileProviderManager?
    private static let queue = DispatchQueue(label: "app.yyfs.requests", attributes: .concurrent)
    private static let starting = NSLock(), noting = NSLock()
    private static var started = false, noted = false

    /// Starts it if necessary, waits for the list of files, and goes on with an error or nil.
    static func run(_ body: @escaping (Error?) -> Void) {
        queue.async {
            starting.lock()
            if !started {
                let r = engine_start(Shared.dir, { Engine.changed() }, { on in if on == 1 { Engine.online() } })
                started = r == 0
                if r != 0 {
                    starting.unlock()
                    log.error("cannot start: \(r)")
                    return body(problem(r))
                }
            }
            starting.unlock()
            body(engine_ready(20000) == 1 ? nil : NSFileProviderError(.serverUnreachable))
        }
    }

    static func stop() {
        starting.lock()
        if started { engine_stop() }
    }

    /// Many changes in a short time are told once.
    private static func changed() {
        noting.lock()
        defer { noting.unlock() }
        if noted { return }
        noted = true
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.3) {
            noting.lock()
            noted = false
            noting.unlock()
            manager?.signalEnumerator(for: .workingSet) { if let e = $0 { log.error("signal: \(e.localizedDescription)") } }
        }
    }

    private static func online() {
        DispatchQueue.global().async { manager?.signalErrorResolved(NSFileProviderError(.serverUnreachable)) { _ in } }
    }
}

@objc(FileProviderExtension)
final class FileProviderExtension: NSObject, NSFileProviderReplicatedExtension {
    /// Off in tests, which go on after invalidate().
    static var endsProcess = true

    required init(domain: NSFileProviderDomain) {
        super.init()
        Engine.manager = NSFileProviderManager(for: domain)
        Engine.run { if let e = $0 { log.error("not ready: \(e.localizedDescription)") } }
    }

    /// The domain is gone, or another account comes: libyyfs cannot start twice, so the next one gets a new process.
    func invalidate() {
        guard Self.endsProcess else { return }
        DispatchQueue.global().async { Engine.stop(); exit(0) }
    }

    func item(for id: NSFileProviderItemIdentifier, request: NSFileProviderRequest, completionHandler done: @escaping (NSFileProviderItem?, Error?) -> Void) -> Progress {
        Engine.run { e in
            if let e { return done(nil, e) }
            if let i = Item.find(id) { done(i, nil) } else { done(nil, NSFileProviderError(.noSuchItem)) }
        }
        return Progress()
    }

    func enumerator(for id: NSFileProviderItemIdentifier, request: NSFileProviderRequest) throws -> NSFileProviderEnumerator { Enumerator(id) }

    // ---- contents ----

    func fetchContents(for id: NSFileProviderItemIdentifier, version: NSFileProviderItemVersion?, request: NSFileProviderRequest,
                       completionHandler done: @escaping (URL?, NSFileProviderItem?, Error?) -> Void) -> Progress {
        let progress = Progress(totalUnitCount: 1)
        Engine.run { e in
            if let e { return done(nil, nil, e) }
            guard let i = Item.find(id) else { return done(nil, nil, NSFileProviderError(.noSuchItem)) }
            do {
                let (url, item) = try Self.copy(i, progress)
                done(url, item, nil)
            } catch { done(nil, nil, error) }
        }
        return progress
    }

    private static func copy(_ i: Item, _ progress: Progress) throws -> (URL, Item) {
        // next to where macOS keeps the files, so that it only has to move it
        let dir = (try? Engine.manager?.temporaryDirectoryURL()) ?? FileManager.default.temporaryDirectory
        let url = dir.appendingPathComponent(UUID().uuidString)
        let fd = open(url.path, O_WRONLY | O_CREAT | O_EXCL, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
        defer { close(fd) }
        var f: OpaquePointer?, ok = false
        defer { if !ok { unlink(url.path) } }
        var r = yy_open(i.path, 0, 0, &f)
        guard r == 0, let f else { throw problem(r, i.path) }
        defer { yy_close(f) }
        let n = 1 << 20
        let buf = UnsafeMutableRawPointer.allocate(byteCount: n, alignment: 16)
        defer { buf.deallocate() }
        for _ in 0..<5 { // again if another version arrives meanwhile
            var before = yy_info_t(), after = yy_info_t(), off: Int64 = 0
            yy_fstat(f, &before)
            progress.totalUnitCount = max(before.size, 1)
            ftruncate(fd, 0)
            r = 0
            while true {
                if progress.isCancelled { throw CocoaError(.userCancelled) }
                let got = yy_read(f, buf, n, off)
                if got <= 0 { r = Int32(got); break }
                guard pwrite(fd, buf, got, off) == got else { throw CocoaError(.fileWriteOutOfSpace) }
                off += Int64(got)
                progress.completedUnitCount = min(off, progress.totalUnitCount)
            }
            if r < 0 { throw problem(r, i.path) }
            yy_fstat(f, &after)
            if before.mtime == after.mtime && before.size == after.size && off == after.size {
                guard let now = Item.find(i.itemIdentifier) else { throw NSFileProviderError(.noSuchItem) }
                if now.info.mtime == after.mtime && now.info.size == after.size {
                    ok = true
                    return (url, now)
                }
            }
        }
        throw NSFileProviderError(.serverUnreachable)
    }

    // ---- changes ----

    /// nil: something that stays on this computer, such as node_modules, or a link.
    private static func target(_ name: String, in parent: NSFileProviderItemIdentifier) throws -> String? {
        guard let p = Item.find(parent) else { throw NSFileProviderError(.noSuchItem) }
        let path = (p.path == "/" ? "" : p.path) + "/" + name.precomposedStringWithCanonicalMapping
        var real = [CChar](repeating: 0, count: 4700)
        return yy_local(path, &real, real.count) == 1 ? nil : path
    }

    private static func milliseconds(_ d: Date??) -> Int64 { (d ?? nil).map { Int64(($0.timeIntervalSince1970 * 1000).rounded()) } ?? 0 }

    private static func put(_ url: URL, _ path: String, was: Int64, _ t: NSFileProviderItem) throws {
        let fd = open(url.path, O_RDONLY)
        guard fd >= 0 else { throw CocoaError(.fileReadUnknown) }
        defer { close(fd) }
        let r = yy_put(path, fd, was, milliseconds(t.contentModificationDate), t.fileSystemFlags?.contains(.userExecutable) == true ? 1 : 0)
        if r != 0 { throw problem(r, path) }
        // macOS ends us soon after the last answer, so that comes when the NAS has the file. Without a connection it is sent later.
        while yy_waiting(path) == 1 && net_online() == 1 { usleep(50_000) }
    }

    func createItem(basedOn t: NSFileProviderItem, fields: NSFileProviderItemFields, contents url: URL?, options: NSFileProviderCreateItemOptions = [],
                    request: NSFileProviderRequest, completionHandler done: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void) -> Progress {
        Engine.run { e in
            if let e { return done(nil, [], false, e) }
            do {
                let type = t.contentType ?? .data
                guard type != .symbolicLink, let path = try Self.target(t.filename, in: t.parentItemIdentifier) else { throw NSFileProviderError(.excludedFromSync) }
                let there = Item.at(path)
                if type.conforms(to: .directory) || type == .folder {
                    let r = there?.info.dir == 1 ? 0 : yy_mkdir(path)
                    if r != 0 { throw problem(r, path) }
                } else if let there, options.contains(.mayAlreadyExist), url == nil || there.info.size == t.documentSize??.int64Value {
                    return done(there, [], url != nil && there.info.mtime != Self.milliseconds(t.contentModificationDate), nil)
                } else if let url {
                    try Self.put(url, path, was: 0, t)
                } else {
                    return done(nil, [], false, nil) // the system only remembered it, and the NAS has it no longer
                }
                done(Item.at(path), [], false, nil)
            } catch { done(nil, [], false, error) }
        }
        return Progress()
    }

    func modifyItem(_ t: NSFileProviderItem, baseVersion: NSFileProviderItemVersion, changedFields: NSFileProviderItemFields, contents url: URL?,
                    options: NSFileProviderModifyItemOptions = [], request: NSFileProviderRequest,
                    completionHandler done: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void) -> Progress {
        Engine.run { e in
            if let e { return done(nil, [], false, e) }
            do {
                guard var i = Item.find(t.itemIdentifier) else { throw NSFileProviderError(.noSuchItem) }
                let was = Item.date(of: baseVersion) ?? i.info.mtime
                if changedFields.contains(.filename) || changedFields.contains(.parentItemIdentifier) {
                    guard var to = try Self.target(t.filename, in: t.parentItemIdentifier) else { throw NSFileProviderError(.excludedFromSync) }
                    if t.parentItemIdentifier == .trashContainer { // names in there may repeat
                        let whole = to as NSString, ext = whole.pathExtension, stem = whole.deletingPathExtension
                        for n in 2..<1000 where Item.at(to) != nil && to != i.path { to = "\(stem) \(n)" + (ext.isEmpty ? "" : "." + ext) }
                    }
                    let r = to == i.path ? 0 : yy_rename(i.path, to, 1)
                    if r != 0 { throw problem(r, to) }
                    guard let moved = Item.find(t.itemIdentifier) else { throw NSFileProviderError(.noSuchItem) }
                    i = moved
                }
                if changedFields.contains(.contents), let url {
                    try Self.put(url, i.path, was: was, t)
                } else if i.info.dir == 0 {
                    let date = changedFields.contains(.contentModificationDate) ? Self.milliseconds(t.contentModificationDate) : 0
                    let exec: Int32 = changedFields.contains(.fileSystemFlags) ? (t.fileSystemFlags?.contains(.userExecutable) == true ? 1 : 0) : -1
                    if date > 0 || exec >= 0 { _ = yy_attr(i.path, date, exec) }
                }
                guard let now = Item.find(t.itemIdentifier) else { throw NSFileProviderError(.noSuchItem) }
                // the NAS had a newer version than the one that was only renamed here
                let newer = !changedFields.contains(.contents) && now.info.dir == 0 && i.info.mtime != was
                done(now, [], newer, nil)
            } catch { done(nil, [], false, error) }
        }
        return Progress()
    }

    func deleteItem(identifier: NSFileProviderItemIdentifier, baseVersion: NSFileProviderItemVersion, options: NSFileProviderDeleteItemOptions = [],
                    request: NSFileProviderRequest, completionHandler done: @escaping (Error?) -> Void) -> Progress {
        Engine.run { e in
            if let e { return done(e) }
            guard let i = Item.find(identifier) else { return done(nil) }
            if let was = Item.date(of: baseVersion), i.info.dir == 0, was != i.info.mtime { // changed on the NAS: that is worth more
                return done(NSFileProviderError(.deletionRejected))
            }
            let r = Self.remove(i.path, i.info.dir != 0, options.contains(.recursive))
            done(r == 0 || r == -ENOENT ? nil : problem(r, i.path))
        }
        return Progress()
    }

    private static func remove(_ path: String, _ dir: Bool, _ below: Bool) -> Int32 {
        if !dir { return yy_unlink(path) }
        if below {
            for c in childrenOf(path) {
                let r = remove(c.path, c.info.dir != 0, true)
                if r != 0 && r != -ENOENT { return r }
            }
        }
        return yy_rmdir(path)
    }
}
