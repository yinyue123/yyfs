// Sends new and changed photos to the NAS, a few at a time, whenever iOS lets the app run.
import AVFoundation
import BackgroundTasks
import ImageIO
import Network
import Photos
import SwiftUI
import UniformTypeIdentifiers

extension PHAsset {
    var made: Date { creationDate ?? modificationDate ?? Date(timeIntervalSince1970: 0) }
    /// Changes when it is edited (and when it becomes a favorite; then nothing needs to be sent).
    var stamp: Int64 { Int64((modificationDate ?? made).timeIntervalSince1970 * 1000) }
}

final class Backup: NSObject, ObservableObject, PHPhotoLibraryChangeObserver {
    static let shared = Backup()
    static let task = "app.yyfs.phone.backup", refresh = "app.yyfs.phone.refresh", now = "app.yyfs.phone.now"
    enum Phase: Equatable { case off, noPhotos, noNas, noWifi, working, done }

    @Published private(set) var phase = Phase.off
    @Published private(set) var left = 0
    @Published private(set) var total = 0
    @Published private(set) var current = ""
    @Published private(set) var failed: [String: String] = [:] // photo: why
    @Published private(set) var access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    /// Counts finished photos, for the marks in the library.
    @Published private(set) var version = 0
    @AppStorage("backup") var on = false { didSet { kick() } }
    @AppStorage("mobile") var mobile = false { didSet { kick() } }

    private var job: Task<Void, Never>?
    private var again = false
    private let net = NWPathMonitor()
    private var expensive = false
    private var stopFlag = UnsafeMutablePointer<Int32>.allocate(capacity: 1)
    private var folders = Set<String>()
    private let folderLock = AsyncLock()

    override private init() {
        super.init()
        stopFlag.pointee = 0
        net.pathUpdateHandler = { p in
            DispatchQueue.main.async {
                let was = self.expensive
                self.expensive = p.isExpensive
                if was != p.isExpensive { self.kick() }
            }
        }
        net.start(queue: .global())
        if access == .authorized || access == .limited { PHPhotoLibrary.shared().register(self) }
    }

    func askAccess() async {
        let a = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        await MainActor.run {
            access = a
            if a == .authorized || a == .limited { PHPhotoLibrary.shared().register(self) }
            Library.shared.reload()
            kick()
        }
    }

    func photoLibraryDidChange(_ c: PHChange) { DispatchQueue.main.async { Library.shared.reload(); self.kick() } }

    private var may: Phase {
        if !on || Nas.shared.who == nil { return .off }
        if access != .authorized && access != .limited { return .noPhotos }
        if !Nas.shared.online || !Nas.shared.listed { return .noNas }
        return expensive && !mobile ? .noWifi : .working
    }

    /// Starts, stops or goes on, whatever is right now. Call it when something has changed.
    func kick() {
        let p = may
        if p == .working {
            if job == nil { stopFlag.pointee = 0; failed = [:]; job = Task { await self.work() } } else { again = true }
        } else {
            if job != nil { stopFlag.pointee = 1; phone_poke() }
            phase = p
        }
    }

    func stop() { stopFlag.pointee = 1; if job != nil { phone_poke() } }
    var running: Bool { job != nil }

    /// Until everything is on the NAS, or it cannot go on. For background time.
    func finishUp() async {
        while !Task.isCancelled {
            if job == nil && (phase == .done || phase == .off || phase == .noWifi || phase == .noPhotos) { return }
            try? await Task.sleep(for: .milliseconds(500))
        }
    }

    // MARK: the work

    @MainActor private func work() async {
        phase = .working
        repeat {
            again = false
            let pending = await Task.detached { () -> [PHAsset] in
                let done = Ledger.shared.done(), o = PHFetchOptions()
                o.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)] // the newest are the least safe
                o.includeAssetSourceTypes = [.typeUserLibrary]
                var out: [PHAsset] = []
                PHAsset.fetchAssets(with: o).enumerateObjects { a, _, _ in
                    if let d = done[a.localIdentifier], d.small || d.stamp == a.stamp { return }
                    out.append(a)
                }
                return out
            }.value.filter { failed[$0.localIdentifier] == nil }
            (total, left) = (pending.count, pending.count)
            var next = pending.makeIterator()
            await withTaskGroup(of: (String, Error?).self) { g in
                func add() { if stopFlag.pointee == 0, let a = next.next() { g.addTask { do { try await self.one(a); return (a.localIdentifier, nil) } catch { return (a.localIdentifier, error) } } } }
                for _ in 0..<3 { add() }
                for await (id, e) in g {
                    if let e {
                        if (e as? NasError)?.lost != true { failed[id] = e.localizedDescription; left -= 1 }
                    } else { left -= 1; version += 1 }
                    add()
                }
            }
            if left > 0 { try? await Task.sleep(for: .seconds(1)) }
        } while (again || left > 0) && stopFlag.pointee == 0 && may == .working
        job = nil
        current = ""
        let stopped = stopFlag.pointee != 0
        stopFlag.pointee = 0
        phase = may == .working ? .done : may
        if stopped && may == .working { kick() }
        Library.shared.reload()
    }

    private struct Part { let n: Int, resource: PHAssetResource, name: String, edited: Bool }

    private static func parts(_ a: PHAsset) -> [Part] {
        let all = PHAssetResource.assetResources(for: a)
        func one(_ t: PHAssetResourceType...) -> PHAssetResource? { t.lazy.compactMap { k in all.first { $0.type == k } }.first }
        var out: [Part] = []
        let first = one(a.mediaType == .video ? .video : .photo) ?? one(.photo, .video, .fullSizePhoto, .fullSizeVideo)
        guard let first else { return [] }
        let name = first.originalFilename.replacingOccurrences(of: "/", with: "_"), stem = (name as NSString).deletingPathExtension
        func ext(_ r: PHAssetResource) -> String { let e = (r.originalFilename as NSString).pathExtension; return e.isEmpty ? UTType(r.uniformTypeIdentifier)?.preferredFilenameExtension ?? "jpg" : e }
        out.append(Part(n: 0, resource: first, name: name, edited: false))
        if let r = one(.pairedVideo) { out.append(Part(n: 1, resource: r, name: "\(stem).\(ext(r))", edited: false)) }
        if let r = one(.alternatePhoto) { out.append(Part(n: 2, resource: r, name: "\(stem).\(ext(r))", edited: false)) }
        if let r = one(a.mediaType == .video ? .fullSizeVideo : .fullSizePhoto), r != first { out.append(Part(n: 3, resource: r, name: "\(stem) (edited).\(ext(r))", edited: true)) }
        return out
    }

    /// One photo with everything that belongs to it.
    private func one(_ a: PHAsset) async throws {
        let id = a.localIdentifier, stamp = a.stamp, made = Int64(a.made.timeIntervalSince1970 * 1000)
        let c = Calendar(identifier: .gregorian).dateComponents([.year, .month], from: a.made)
        let folder = String(format: "/Photos/%04d/%04d-%02d", c.year ?? 1970, c.year ?? 1970, c.month ?? 1)
        let parts = Self.parts(a), had = Ledger.shared.files(id)
        guard !parts.isEmpty else { throw NasError(text: "iOS does not give out this photo.") }
        await MainActor.run { current = parts[0].name }
        try await folderLock.run {
            if !self.folders.contains(folder) { try await Nas.shared.folder(folder); self.folders.insert(folder) }
        }
        var main = had[0]?.path ?? ""
        for p in parts {
            if let h = had[p.n], !p.edited || h.mtime == stamp { main = p.n == 0 || p.edited ? h.path : main; continue }
            let mtime = p.edited ? stamp : made
            let path = had[p.n]?.path ?? place(folder, p.name, mtime, id)
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: tmp) }
            let o = PHAssetResourceRequestOptions()
            o.isNetworkAccessAllowed = true // the original may only be in iCloud
            try await PHAssetResourceManager.default().writeData(for: p.resource, toFile: tmp, options: o)
            let h = try FileHandle(forReadingFrom: tmp)
            defer { try? h.close() }
            let size = Int64(try h.seekToEnd()), old = had[p.n], stop = stopFlag
            let (placed, digest, same) = try await Nas.run { () -> (String, String, Bool) in
                var digest = [CChar](repeating: 0, count: 65), at = [CChar](repeating: 0, count: 3200), sent: Int64 = 0
                let r = try Nas.ask { phone_send(path, h.fileDescriptor, mtime, old?.mtime ?? 0, old?.digest ?? "", &sent, stop, &digest, &at, 3200, $0, $1) }
                return (String(cString: at), String(cString: digest), r == 1)
            }
            // a favorite is not an edit: nothing was sent, and the file keeps its date
            Ledger.shared.put(id, p.n, .init(path: placed, digest: digest, size: size, mtime: same ? old?.mtime ?? mtime : mtime))
            if p.n == 0 || p.edited { main = placed }
            if !same && (p.n == 0 || p.edited) { await preview(tmp, placed, mtime, video: a.mediaType == .video) }
        }
        Ledger.shared.finish(id, stamp: stamp, main: main)
    }

    /// A free name, or the name this very photo already has there: after the app was installed anew.
    private func place(_ folder: String, _ name: String, _ mtime: Int64, _ id: String) -> String {
        let nodes = Nas.shared.snapshot, e = (name as NSString).pathExtension, stem = (name as NSString).deletingPathExtension
        for n in 1..<10000 {
            let p = folder + "/" + (n == 1 ? name : "\(stem) \(n).\(e)")
            guard let x = nodes[p] else { if taken.claim(p, id) { return p } else { continue } }
            if x.mtime == mtime { return p } // the NAS keeps both if the contents are not the same
        }
        return folder + "/" + UUID().uuidString + "." + e
    }
    private let taken = Claims()

    /// What the web page and other devices show. The NAS cannot read HEIC everywhere; the phone can.
    private func preview(_ file: URL, _ path: String, _ mtime: Int64, video: Bool) async {
        let src = video ? nil : CGImageSourceCreateWithURL(file as CFURL, nil)
        for px in [400, 2048] {
            var d = src.flatMap { Pictures.jpeg($0, px, px < 1000 ? 0.7 : 0.8) }
            if video {
                let named = file.appendingPathExtension((path as NSString).pathExtension) // AVFoundation goes by the name
                try? FileManager.default.linkItem(at: file, to: named)
                d = await Pictures.frame(AVURLAsset(url: named), px)?.jpegData(compressionQuality: 0.8)
                try? FileManager.default.removeItem(at: named)
            }
            guard let d else { return }
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: tmp) }
            guard (try? d.write(to: tmp)) != nil, let h = try? FileHandle(forReadingFrom: tmp) else { return }
            defer { try? h.close() }
            _ = try? await Nas.run { try Nas.ask { phone_preview(path, Int32(px), mtime, h.fileDescriptor, $0, $1) } } // an older yyfsd: does without
        }
    }

    /// Sends again what is missing on the NAS. Returns how many photos.
    func recheck() -> Int {
        guard Nas.shared.listed else { return 0 }
        let n = Nas.shared.nodes, c = Ledger.shared.forget { n[$0] == nil }
        folders = []
        failed = [:]
        kick()
        return c
    }

    // MARK: in the background

    func registerTasks() {
        for id in [Self.task, Self.refresh] {
            BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: .main) { t in self.run(t) }
        }
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.now, using: .main) { t in if let t = t as? BGContinuedProcessingTask { self.show(t) } }
        }
        #endif
    }

    func schedule() {
        guard on else { return }
        let p = BGProcessingTaskRequest(identifier: Self.task)
        p.requiresNetworkConnectivity = true
        try? BGTaskScheduler.shared.submit(p)
        try? BGTaskScheduler.shared.submit(BGAppRefreshTaskRequest(identifier: Self.refresh))
    }

    private func run(_ t: BGTask) {
        schedule() // the next time
        let w = Task { @MainActor in
            kick()
            await finishUp()
            t.setTaskCompleted(success: !Task.isCancelled)
        }
        t.expirationHandler = { w.cancel(); DispatchQueue.main.async { self.stop() } }
    }

    /// iOS 26 and later: goes on after leaving the app, with its progress on the lock screen.
    func keepGoing() {
        kick()
        #if compiler(>=6.2)
        if #available(iOS 26.0, *), running {
            let r = BGContinuedProcessingTaskRequest(identifier: Self.now, title: "Backing up photos", subtitle: "\(left) left")
            r.strategy = .queue
            try? BGTaskScheduler.shared.submit(r)
        }
        #endif
    }

    #if compiler(>=6.2)
    @available(iOS 26.0, *)
    private func show(_ t: BGContinuedProcessingTask) {
        let w = Task { @MainActor in
            while running && !Task.isCancelled {
                t.progress.totalUnitCount = Int64(max(1, total))
                t.progress.completedUnitCount = Int64(max(0, total - left))
                t.updateTitle("Backing up photos", subtitle: "\(left) left")
                try? await Task.sleep(for: .seconds(1))
            }
            t.setTaskCompleted(success: !Task.isCancelled)
        }
        t.expirationHandler = { w.cancel() }
    }
    #endif
}

/// Names given to photos that are on their way: two called IMG_0001.HEIC may travel at the same time.
final class Claims {
    private var by: [String: String] = [:]
    private let lock = NSLock()
    func claim(_ p: String, _ id: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if by[p] != nil && by[p] != id { return false }
        by[p] = id
        return true
    }
}

actor AsyncLock {
    private var tail: Task<Void, Never>?
    func run(_ f: @escaping () async throws -> Void) async throws {
        let before = tail
        let t = Task { await before?.value; try await f() }
        tail = Task { _ = await t.result }
        try await t.value
    }
}
