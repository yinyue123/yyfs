// One library of what is on the phone and what is on the NAS.
import Photos
import SwiftUI

struct Item: Identifiable, Equatable {
    let id: String // of the photo on the phone, or the path on the NAS
    let asset: PHAsset?
    let node: Node?
    let date: Date
    let small: Bool // the phone has only a small copy
    let saved: Bool // the NAS has it as it is now
    var stamp: Int64 { asset?.stamp ?? node?.mtime ?? 0 }
    var video: Bool { asset.map { $0.mediaType == .video } ?? (node?.kind == .video) }
    var live: Bool { asset?.mediaSubtypes.contains(.photoLive) ?? false }
    var name: String { node?.name ?? asset.flatMap { PHAssetResource.assetResources(for: $0).first?.originalFilename } ?? "Photo" }
    static func == (a: Item, b: Item) -> Bool { a.id == b.id && a.stamp == b.stamp && a.saved == b.saved && a.small == b.small && a.node == b.node }
}

struct Month: Identifiable { let id: Int; let title: String; let items: [Item] }

final class Library: ObservableObject {
    static let shared = Library()
    @Published private(set) var months: [Month] = []
    @Published private(set) var items: [Item] = []
    @Published private(set) var loaded = false
    private var busy = false, again = false

    func reload() {
        if busy { again = true; return }
        busy = true
        let nodes = Nas.shared.nodes, access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        Task.detached(priority: .userInitiated) {
            let items = Self.join(nodes, access == .authorized || access == .limited)
            let f = DateFormatter()
            f.setLocalizedDateFormatFromTemplate("MMMM yyyy")
            let cal = Calendar.current
            var months: [Month] = [], from = 0
            func key(_ d: Date) -> Int { let c = cal.dateComponents([.year, .month], from: d); return (c.year ?? 0) * 100 + (c.month ?? 0) }
            for i in 0..<items.count where i + 1 == items.count || key(items[i].date) != key(items[i + 1].date) {
                months.append(Month(id: key(items[i].date), title: f.string(from: items[i].date), items: Array(items[from...i])))
                from = i + 1
            }
            let result = months
            await MainActor.run {
                if items != self.items || !self.loaded { (self.items, self.months, self.loaded) = (items, result, true) }
                self.busy = false
                if self.again { self.again = false; self.reload() }
            }
        }
    }

    private static func join(_ nodes: [String: Node], _ mayRead: Bool) -> [Item] {
        let done = Ledger.shared.done(), owner = Ledger.shared.paths()
        var out: [Item] = [], here = Set<String>()
        if mayRead {
            let o = PHFetchOptions()
            o.includeAssetSourceTypes = [.typeUserLibrary]
            PHAsset.fetchAssets(with: o).enumerateObjects { a, _, _ in
                let d = done[a.localIdentifier], n = d.flatMap { nodes[$0.main] }
                here.insert(a.localIdentifier)
                out.append(Item(id: a.localIdentifier, asset: a, node: n, date: a.made, small: d?.small ?? false, saved: d.map { $0.small || $0.stamp == a.stamp } ?? false))
            }
        }
        // every file of a photo that is on the phone is already there as that photo; a small copy and its original share files
        var shown = Set<String>()
        for i in out { if let n = i.node { shown.insert(n.path) } }
        for (p, a) in owner where here.contains(a) { shown.insert(p) }
        let photos = nodes.values.filter { $0.path.hasPrefix("/Photos/") && !$0.path.contains("/.") && ($0.kind == .image || $0.kind == .video) }
        // stems of pictures, to find the moving parts of Live Photos, originals of edited ones, and RAW files
        var pictures = Set<String>(), edited = Set<String>(), plain = Set<String>()
        for n in photos {
            let stem = (n.path as NSString).deletingPathExtension, e = (n.path as NSString).pathExtension.lowercased()
            if n.kind == .image { pictures.insert(stem); if e != "dng" { plain.insert(stem) } }
            if stem.hasSuffix(" (edited)") { edited.insert(String(stem.dropLast(9))) }
        }
        for n in photos where !shown.contains(n.path) {
            let stem = (n.path as NSString).deletingPathExtension, e = (n.path as NSString).pathExtension.lowercased()
            if edited.contains(stem) || e == "mov" && pictures.contains(stem) || e == "dng" && plain.contains(stem) { continue }
            out.append(Item(id: n.path, asset: nil, node: n, date: n.date, small: false, saved: true))
        }
        return out.sorted { $0.date != $1.date ? $0.date < $1.date : $0.id < $1.id }
    }

    // MARK: removing

    /// The files on the NAS that make up a photo: also the moving part, the RAW and the original of an edited one.
    func files(_ i: Item) -> [String] {
        if let a = i.asset { return Ledger.shared.files(a.localIdentifier).values.map(\.path) }
        guard let n = i.node else { return [] }
        var stem = (n.path as NSString).deletingPathExtension
        if stem.hasSuffix(" (edited)") { stem = String(stem.dropLast(9)) }
        return Nas.shared.nodes.values.filter { $0.folder == n.folder }.map(\.path).filter { let s = ($0 as NSString).deletingPathExtension; return s == stem || s == stem + " (edited)" }
    }

    /// From the phone and into the Trash of the NAS. iOS asks first, for what is on the phone.
    func delete(_ list: [Item]) async throws {
        let paths = Set(list.flatMap(files)), assets = list.compactMap(\.asset)
        if !assets.isEmpty { try await PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest.deleteAssets(assets as NSArray) } }
        for p in paths where Nas.shared.nodes[p] != nil { try await Nas.shared.trash(p) }
    }

    /// The original from the NAS back to the phone.
    func bring(_ i: Item) async throws {
        guard let n = i.node else { return }
        let u = try await Nas.shared.copy(n)
        try await PHPhotoLibrary.shared().performChanges {
            let r = PHAssetCreationRequest.forAsset(), o = PHAssetResourceCreationOptions()
            o.originalFilename = n.name
            r.addResource(with: n.kind == .video ? .video : .photo, fileURL: u, options: o)
            r.creationDate = i.date
        }
    }
}
