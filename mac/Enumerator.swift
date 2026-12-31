// Lists folders, and tells the system what changed since it last asked.
import FileProvider

private final class Found {
    var items: [Item] = [], gone: [NSFileProviderItemIdentifier] = []
    /// While the list is locked nothing else may be asked, so items are made afterwards.
    var raw: [(String, yy_info_t)] = []
    func make() { items = raw.map { Item(path: $0.0, info: $0.1) } }
}

func childrenOf(_ path: String) -> [Item] { children(path)?.items ?? [] }

private func children(_ path: String) -> Found? {
    let f = Found(), base = path == "/" ? "/" : path + "/"
    let box = Unmanaged.passUnretained(f).toOpaque()
    let r = yy_list(path, { ud, name, info in
        guard let ud, let name, let info else { return } // without info: something that stays on this computer
        Unmanaged<Found>.fromOpaque(ud).takeUnretainedValue().raw.append((String(cString: name), info.pointee))
    }, box)
    guard r == 0 else { return nil }
    f.raw = f.raw.filter { !(path == "/" && $0.0 == ".Trash") }.map { (base + $0.0, $0.1) }.sorted { $0.0 < $1.0 }
    f.make()
    return f
}

private func changes(since place: String?) -> (Found, String)? {
    let f = Found(), box = Unmanaged.passUnretained(f).toOpaque()
    var next = [CChar](repeating: 0, count: 40)
    let r = yy_changes(place, { ud, ino, path, info in
        guard let ud else { return }
        let f = Unmanaged<Found>.fromOpaque(ud).takeUnretainedValue()
        if let path, let info { f.raw.append((String(cString: path), info.pointee)) } else { f.gone.append(Item.identifier(ino, nil)) }
    }, box, &next)
    guard r == 0 else { return nil }
    f.raw.removeAll { $0.0 == trashPath }
    f.make()
    return (f, String(cString: next))
}

final class Enumerator: NSObject, NSFileProviderEnumerator {
    private let id: NSFileProviderItemIdentifier
    private var all: [Item]?

    init(_ id: NSFileProviderItemIdentifier) { self.id = id }
    func invalidate() {}

    func enumerateItems(for observer: NSFileProviderEnumerationObserver, startingAt page: NSFileProviderPage) {
        Engine.run { [self] e in
            if let e { return observer.finishEnumeratingWithError(e) }
            guard id == .workingSet else {
                guard let i = Item.find(id), let f = children(i.path) else { return observer.finishEnumeratingWithError(NSFileProviderError(.noSuchItem)) }
                observer.didEnumerate(f.items)
                return observer.finishEnumerating(upTo: nil)
            }
            let from = Int(String(data: page.rawValue, encoding: .utf8) ?? "") ?? 0
            if from == 0 || all == nil { all = changes(since: nil)?.0.items }
            let list = all ?? [], to = min(from + 1000, list.count)
            if from < to { observer.didEnumerate(Array(list[from..<to])) }
            observer.finishEnumerating(upTo: to < list.count ? NSFileProviderPage(Data(String(to).utf8)) : nil)
        }
    }

    func enumerateChanges(for observer: NSFileProviderChangeObserver, from anchor: NSFileProviderSyncAnchor) {
        Engine.run { [self] e in
            if let e { return observer.finishEnumeratingWithError(e) }
            guard let (f, next) = changes(since: String(data: anchor.rawValue, encoding: .utf8) ?? "") else {
                return observer.finishEnumeratingWithError(NSFileProviderError(.syncAnchorExpired))
            }
            observer.didUpdate(id == .workingSet ? f.items : f.items.filter { $0.parentItemIdentifier == id })
            observer.didDeleteItems(withIdentifiers: f.gone)
            observer.finishEnumeratingChanges(upTo: NSFileProviderSyncAnchor(Data(next.utf8)), moreComing: false)
        }
    }

    func currentSyncAnchor(completionHandler: @escaping (NSFileProviderSyncAnchor?) -> Void) {
        Engine.run { e in
            var b = [CChar](repeating: 0, count: 40)
            yy_place(&b)
            completionHandler(e == nil ? NSFileProviderSyncAnchor(Data(String(cString: b).utf8)) : nil)
        }
    }
}
