// Frees space on the phone. Nothing goes before the NAS has read its copy back from the disk and it is the same.
import AVFoundation
import ImageIO
import Photos
import SwiftUI

@MainActor
final class Space: ObservableObject {
    static let shared = Space()
    enum Way: String, CaseIterable, Identifiable { case smaller, remove; var id: String { rawValue } }
    @Published private(set) var busy = false
    @Published private(set) var step = ""
    @Published private(set) var progress = 0.0
    @Published var result: String?
    private var stopped = false

    /// Photos the NAS has as they are now, taken before that day.
    func ready(_ before: Date, favorites: Bool, _ way: Way) -> [Item] {
        Library.shared.items.filter { i in
            guard let a = i.asset, i.saved, i.node != nil, i.date < before, favorites || !a.isFavorite else { return false }
            return way == .remove || !i.small
        }
    }
    func size(_ l: [Item]) -> Int64 { l.reduce(0) { $0 + ($1.small ? 0 : $1.node?.size ?? 0) } }

    func stop() { stopped = true }

    func start(_ list: [Item], _ way: Way) async {
        guard !busy else { return }
        (busy, stopped, result, progress) = (true, false, nil, 0)
        var freed: Int64 = 0, count = 0, bad = 0, why = ""
        // iOS asks once for each group. Small copies need space first, so those groups are not large.
        let group = way == .smaller ? 100 : 1000
        for from in stride(from: 0, to: list.count, by: group) where !stopped {
            let part = Array(list[from..<min(from + group, list.count)])
            var good: [Item] = []
            for (k, i) in part.enumerated() where !stopped {
                step = "Checking the copies on the NAS…"
                progress = Double(from + k) / Double(max(1, list.count))
                do { if try await same(i) { good.append(i) } else { bad += 1 } } catch { bad += 1; why = error.localizedDescription; if (error as? NasError)?.lost == true { stopped = true } }
            }
            if stopped || good.isEmpty { continue }
            do {
                let (n, b) = way == .remove ? try await remove(good) : try await shrink(good)
                count += n
                freed += b
            } catch let e as PHPhotosError where e.code == .userCancelled { stopped = true } catch { why = error.localizedDescription; stopped = true }
        }
        if count > 0 { result = "\(count) \(count == 1 ? "photo" : "photos") done, \(bytes(freed)) freed. iOS keeps deleted photos in “Recently Deleted” for 30 days. Empty it in the Photos app to get the space now." }
        else { result = why.isEmpty ? "Nothing was changed." : "Nothing was changed. \(why)" }
        if bad > 0 { result! += " \(bad) could not be confirmed on the NAS and stay on this iPhone." }
        busy = false
        Library.shared.reload()
    }

    /// Whether every file of this photo is on the disk of the NAS as it was sent, and the photo has not changed since.
    private func same(_ i: Item) async throws -> Bool {
        guard let a = i.asset, let now = PHAsset.fetchAssets(withLocalIdentifiers: [a.localIdentifier], options: nil).firstObject,
              let d = Ledger.shared.done()[a.localIdentifier], d.small || d.stamp == now.stamp else { return false }
        let files = Ledger.shared.files(a.localIdentifier).values
        if files.isEmpty { return false }
        for f in files where try await Nas.run({ try Nas.ask { phone_check(f.path, f.digest, $0, $1) } }) != 1 { return false }
        return true
    }

    private func remove(_ l: [Item]) async throws -> (Int, Int64) {
        let assets = l.compactMap(\.asset)
        step = "iOS asks you to confirm…"
        try await PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest.deleteAssets(assets as NSArray) }
        return (assets.count, size(l))
    }

    private struct Copy { let item: Item, file: URL, size: Int64, albums: [PHAssetCollection] }

    /// Puts small copies in the place of the originals: both in one step, so that a photo is never gone.
    private func shrink(_ l: [Item]) async throws -> (Int, Int64) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("small-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        var copies: [Copy] = []
        for (k, i) in l.enumerated() where !stopped {
            step = "Making small copies: \(k + 1) of \(l.count)"
            guard let a = i.asset, let u = await Self.small(a, dir.appendingPathComponent("\(k)")) else { continue }
            let s = Int64((try? u.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0), was = i.node?.size ?? 0
            if s == 0 || s > was * 7 / 10 { continue } // hardly smaller: it stays as it is
            var albums: [PHAssetCollection] = []
            PHAssetCollection.fetchAssetCollectionsContaining(a, with: .album, options: nil).enumerateObjects { c, _, _ in if c.canPerform(.addContent) { albums.append(c) } }
            copies.append(Copy(item: i, file: u, size: s, albums: albums))
        }
        if stopped || copies.isEmpty { return (0, 0) }
        step = "iOS asks you to confirm…"
        var ids: [String] = []
        try await PHPhotoLibrary.shared().performChanges {
            ids = []
            for c in copies {
                guard let a = c.item.asset else { continue }
                let r = PHAssetCreationRequest.forAsset(), o = PHAssetResourceCreationOptions()
                o.originalFilename = (c.item.name as NSString).deletingPathExtension + "." + c.file.pathExtension
                r.addResource(with: c.item.video ? .video : .photo, fileURL: c.file, options: o)
                r.creationDate = a.creationDate
                r.location = a.location
                r.isFavorite = a.isFavorite
                guard let p = r.placeholderForCreatedAsset else { continue }
                ids.append(p.localIdentifier)
                // noted before iOS shows it to the backup, which would take it for a new photo
                Ledger.shared.small(p.localIdentifier, for: a.localIdentifier, main: c.item.node?.path ?? "")
                for al in c.albums { PHAssetCollectionChangeRequest(for: al)?.addAssets([p] as NSArray) }
            }
            PHAssetChangeRequest.deleteAssets(copies.compactMap(\.item.asset) as NSArray)
        }
        return (ids.count, copies.reduce(0) { $0 + max(0, ($1.item.node?.size ?? 0) - $1.size) })
    }

    private nonisolated static func small(_ a: PHAsset, _ to: URL) async -> URL? {
        if a.mediaType == .video {
            let o = PHVideoRequestOptions(), once = Once(), out = to.appendingPathExtension("mp4")
            o.isNetworkAccessAllowed = true
            o.version = .current
            let e: AVAssetExportSession? = await withCheckedContinuation { c in
                PHImageManager.default().requestExportSession(forVideo: a, options: o, exportPreset: AVAssetExportPreset960x540) { e, _ in if once.first() { c.resume(returning: e) } }
            }
            guard let e else { return nil }
            e.outputURL = out
            e.outputFileType = .mp4
            e.shouldOptimizeForNetworkUse = true
            await e.export()
            return e.status == .completed ? out : nil
        }
        let o = PHImageRequestOptions(), once = Once(), out = to.appendingPathExtension("jpg")
        o.isNetworkAccessAllowed = true
        o.version = .current
        o.deliveryMode = .highQualityFormat
        let d: Data? = await withCheckedContinuation { c in
            PHImageManager.default().requestImageDataAndOrientation(for: a, options: o) { d, _, _, _ in if once.first() { c.resume(returning: d) } }
        }
        guard let d, let s = CGImageSourceCreateWithData(d as CFData, nil) else { return nil }
        // the camera's details stay, except the ones about the old size and direction
        var meta = CGImageSourceCopyPropertiesAtIndex(s, 0, nil) as? [CFString: Any] ?? [:]
        let keep: Set<CFString> = [kCGImagePropertyExifDictionary, kCGImagePropertyGPSDictionary, kCGImagePropertyTIFFDictionary]
        meta = meta.filter { keep.contains($0.key) }
        if var t = meta[kCGImagePropertyTIFFDictionary] as? [CFString: Any] { t[kCGImagePropertyTIFFOrientation] = 1; meta[kCGImagePropertyTIFFDictionary] = t }
        guard let j = Pictures.jpeg(s, 1600, 0.6, keep: meta), (try? j.write(to: out)) != nil else { return nil }
        return out
    }
}
