// The File Provider extension without the Finder: tests/mac.mjs writes one JSON command a line and reads one answer a line.
// It calls the same methods macOS calls, and remembers versions the way macOS does.
import FileProvider
import Foundation
import UniformTypeIdentifiers

final class Template: NSObject, NSFileProviderItem {
    var itemIdentifier = NSFileProviderItemIdentifier("new"), parentItemIdentifier = NSFileProviderItemIdentifier.rootContainer
    var filename = "", contentType = UTType.data
    var contentModificationDate: Date?, documentSize: NSNumber?
    var fileSystemFlags: NSFileProviderFileSystemFlags = [.userReadable, .userWritable]
    var itemVersion = NSFileProviderItemVersion(contentVersion: Data("x".utf8), metadataVersion: Data("x".utf8))
}

final class Observer: NSObject, NSFileProviderEnumerationObserver, NSFileProviderChangeObserver {
    var items: [NSFileProviderItem] = [], gone: [String] = [], error: Error?, next: NSFileProviderPage?, anchor: NSFileProviderSyncAnchor?
    let done = DispatchSemaphore(value: 0)
    func didEnumerate(_ u: [NSFileProviderItemProtocol]) { items += u }
    func finishEnumerating(upTo p: NSFileProviderPage?) { next = p; done.signal() }
    func finishEnumeratingWithError(_ e: Error) { error = e; done.signal() }
    func didUpdate(_ u: [NSFileProviderItemProtocol]) { items += u }
    func didDeleteItems(withIdentifiers d: [NSFileProviderItemIdentifier]) { gone += d.map(\.rawValue) }
    func finishEnumeratingChanges(upTo a: NSFileProviderSyncAnchor, moreComing: Bool) { anchor = a; done.signal() }
}

FileProviderExtension.endsProcess = false
let ext = FileProviderExtension(domain: NSFileProviderDomain(identifier: .init(rawValue: "test"), displayName: "test"))
let request = NSFileProviderRequest()
var kept: [String: NSFileProviderItemVersion] = [:] // by id
var anchor: NSFileProviderSyncAnchor?

func wait<T>(_ body: (@escaping (T) -> Void) -> Void) -> T {
    let s = DispatchSemaphore(value: 0)
    var out: T?
    body { out = $0; s.signal() }
    s.wait()
    return out!
}

func list(_ id: NSFileProviderItemIdentifier) throws -> [NSFileProviderItem] {
    let e = try ext.enumerator(for: id, request: request), o = Observer()
    var page = NSFileProviderPage(NSFileProviderPage.initialPageSortedByName as Data)
    while true {
        e.enumerateItems(for: o, startingAt: page)
        o.done.wait()
        if let x = o.error { throw x }
        guard let n = o.next else { return o.items }
        page = n
    }
}

func find(_ path: String) throws -> NSFileProviderItem {
    var at: NSFileProviderItem = try wait { d in _ = ext.item(for: .rootContainer, request: request) { d(Result { [i = $0, e = $1] in if let i { return i }; throw e! }) } }.get()
    for name in path.split(separator: "/") {
        guard let n = try list(at.itemIdentifier).first(where: { $0.filename == name }) else { throw NSFileProviderError(.noSuchItem) }
        at = n
    }
    return at
}

func about(_ i: NSFileProviderItem) -> [String: Any] {
    ["id": i.itemIdentifier.rawValue, "up": i.parentItemIdentifier.rawValue, "name": i.filename, "size": i.documentSize??.intValue ?? -1,
     "mtime": ((i.contentModificationDate ?? nil)?.timeIntervalSince1970 ?? 0) * 1000, "sent": i.isUploaded ?? true,
     "exec": i.fileSystemFlags?.contains(.userExecutable) ?? false]
}

func fill(_ t: Template, _ c: [String: Any]) {
    if let f = c["file"] as? String, let a = try? FileManager.default.attributesOfItem(atPath: f) {
        t.contentModificationDate = a[.modificationDate] as? Date
        t.documentSize = a[.size] as? NSNumber
    }
    if c["exec"] as? Bool == true { t.fileSystemFlags.insert(.userExecutable) }
}

typealias Changed = Result<NSFileProviderItem?, Error>

func answer(_ c: [String: Any]) throws -> [String: Any] {
    let path = c["path"] as? String ?? "/", up = (path as NSString).deletingLastPathComponent, file = (c["file"] as? String).map { URL(fileURLWithPath: $0) }
    func keep(_ r: Changed) throws -> [String: Any] {
        guard let i = try r.get() else { return [:] }
        kept[i.itemIdentifier.rawValue] = i.itemVersion ?? nil
        return about(i)
    }
    switch c["do"] as? String {
    case "ls": return ["items": try list(find(path).itemIdentifier).map(about)]
    case "all": return ["items": try list(.workingSet).map(about)]
    case "trashed": return ["items": try list(.trashContainer).map(about)]
    case "stat": return about(try find(path))
    case "get": // into file, and remembers which version that is
        let i = try find(path)
        let r: Result<(URL, NSFileProviderItem), Error> = wait { d in
            _ = ext.fetchContents(for: i.itemIdentifier, version: nil, request: request) { u, i, e in if let u, let i { d(.success((u, i))) } else { d(.failure(e!)) } }
        }
        let (u, got) = try r.get()
        try? FileManager.default.removeItem(at: file!)
        try FileManager.default.moveItem(at: u, to: file!)
        return try keep(.success(got))
    case "make", "mkdir":
        let t = Template()
        t.filename = (path as NSString).lastPathComponent
        t.parentItemIdentifier = try find(up).itemIdentifier
        if c["do"] as? String == "mkdir" { t.contentType = .folder } else if c["link"] as? Bool == true { t.contentType = .symbolicLink }
        fill(t, c)
        return try keep(wait { d in _ = ext.createItem(basedOn: t, fields: [.contents, .filename], contents: file, request: request) { i, _, _, e in d(e.map { .failure($0) } ?? .success(i)) } })
    case "save", "move", "trash", "attr": // save: from the version seen last
        let i = try find(path), t = Template()
        t.itemIdentifier = i.itemIdentifier
        t.filename = i.filename
        t.parentItemIdentifier = i.parentItemIdentifier
        t.contentModificationDate = i.contentModificationDate ?? nil
        fill(t, c)
        var f: NSFileProviderItemFields = []
        switch c["do"] as? String {
        case "save": f = [.contents, .contentModificationDate]
        case "attr": f = [.fileSystemFlags]
        case "trash": t.parentItemIdentifier = .trashContainer; f = [.parentItemIdentifier]
        default:
            let to = c["to"] as! String
            t.filename = (to as NSString).lastPathComponent
            t.parentItemIdentifier = try find((to as NSString).deletingLastPathComponent).itemIdentifier
            f = [.filename, .parentItemIdentifier]
        }
        let base = kept[i.itemIdentifier.rawValue] ?? (i.itemVersion ?? nil)!
        return try keep(wait { d in
            _ = ext.modifyItem(t, baseVersion: base, changedFields: f, contents: f.contains(.contents) ? file : nil, request: request) { i, _, _, e in d(e.map { .failure($0) } ?? .success(i)) }
        })
    case "rm":
        let i = try find(path), base = kept[i.itemIdentifier.rawValue] ?? (i.itemVersion ?? nil)!
        let e: Error? = wait { d in _ = ext.deleteItem(identifier: i.itemIdentifier, baseVersion: base, options: c["all"] as? Bool == true ? .recursive : [], request: request) { d($0) } }
        if let e { throw e }
        return [:]
    case "place":
        let e = try ext.enumerator(for: .workingSet, request: request)
        if let a = c["at"] as? String { anchor = NSFileProviderSyncAnchor(Data(a.utf8)) } else { anchor = wait { d in e.currentSyncAnchor!(completionHandler: d) } }
        return ["at": anchor.flatMap { String(data: $0.rawValue, encoding: .utf8) } ?? ""]
    case "changes":
        let e = try ext.enumerator(for: .workingSet, request: request), o = Observer()
        e.enumerateChanges!(for: o, from: anchor!)
        o.done.wait()
        if let x = o.error { throw x }
        anchor = o.anchor
        return ["items": o.items.map(about), "gone": o.gone]
    case "status": return ["text": FileManager.default.contents(atPath: Shared.dir + "/status").flatMap { String(data: $0, encoding: .utf8) } ?? ""]
    case "stop": Engine.stop(); return ["stopped": true]
    default: return ["error": "unknown command"]
    }
}

DispatchQueue.global().async {
    while let l = readLine() {
        var out: [String: Any]
        do { out = try answer(JSONSerialization.jsonObject(with: Data(l.utf8)) as! [String: Any]) } catch {
            let e = error as NSError
            out = ["error": "\(e.domain) \(e.code)", "text": e.localizedDescription]
        }
        print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!)
        fflush(stdout)
    }
    exit(0)
}
dispatchMain()
