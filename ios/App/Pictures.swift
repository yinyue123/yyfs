// Pictures for the grid and the viewer: from the phone if they are there, or from the NAS.
import AVFoundation
import ImageIO
import Photos
import UIKit
import UniformTypeIdentifiers

final class Pictures {
    static let shared = Pictures()
    private let mem = NSCache<NSString, UIImage>()
    private let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("previews")
    private let gate = Gate(6)

    private init() {
        mem.totalCostLimit = 120 << 20
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    func clear() {
        mem.removeAllObjects()
        try? FileManager.default.removeItem(at: dir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    /// A smaller, upright JPEG.
    static func jpeg(_ s: CGImageSource, _ px: Int, _ q: Double, keep: [CFString: Any] = [:]) -> Data? {
        guard let i = small(s, px) else { return nil }
        let d = NSMutableData()
        guard let out = CGImageDestinationCreateWithData(d, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(out, i, keep.merging([kCGImageDestinationLossyCompressionQuality: q, kCGImageDestinationOptimizeColorForSharing: true]) { $1 } as CFDictionary)
        return CGImageDestinationFinalize(out) ? d as Data : nil
    }
    static func small(_ s: CGImageSource, _ px: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(s, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                                   kCGImageSourceThumbnailMaxPixelSize: px, kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
    }

    /// Already here, for showing without a flash.
    func now(_ i: Item, _ px: Int) -> UIImage? { mem.object(forKey: "\(i.id)|\(i.stamp)|\(px)" as NSString) }

    func get(_ i: Item, _ px: Int) async -> UIImage? {
        if let u = now(i, px) { return u }
        let u: UIImage?
        if let a = i.asset, !(i.small && px > 400) { u = await phone(a, px) } else if let n = i.node { u = await nas(n, px) } else { u = nil }
        if let u { mem.setObject(u, forKey: "\(i.id)|\(i.stamp)|\(px)" as NSString, cost: Int(u.size.width * u.size.height * u.scale * u.scale * 4)) }
        return u
    }

    private func phone(_ a: PHAsset, _ px: Int) async -> UIImage? {
        let o = PHImageRequestOptions()
        o.deliveryMode = .highQualityFormat
        o.isNetworkAccessAllowed = true
        o.resizeMode = .fast
        let once = Once()
        return await withCheckedContinuation { c in
            PHImageManager.default().requestImage(for: a, targetSize: CGSize(width: px, height: px), contentMode: px <= 400 ? .aspectFill : .aspectFit, options: o) { u, _ in
                if once.first() { c.resume(returning: u) }
            }
        }
    }

    /// Of a file on the NAS. Kept on the phone, so that the library also shows without a connection.
    func nas(_ n: Node, _ px: Int) async -> UIImage? {
        let file = dir.appendingPathComponent("\(n.mtime)-\(n.size)-\(px)-" + Data(n.path.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_").suffix(150))
        if let d = try? Data(contentsOf: file), let u = UIImage(data: d) { return await u.byPreparingForDisplay() ?? u }
        await gate.enter()
        defer { Task { await gate.leave() } }
        if Task.isCancelled { return nil }
        if let d = try? await Nas.shared.read(n.path, preview: Int32(px)), let u = UIImage(data: d) {
            try? d.write(to: file)
            return await u.byPreparingForDisplay() ?? u
        }
        // the NAS cannot read it: perhaps the phone can
        if n.kind == .video, ["mp4", "m4v", "mov"].contains((n.path as NSString).pathExtension.lowercased()), !Task.isCancelled, let u = await Self.frame(Stream.asset(n), px) {
            try? u.jpegData(compressionQuality: 0.8)?.write(to: file)
            return u
        }
        guard n.kind == .image, n.size < 60 << 20, !Task.isCancelled, let d = try? await Nas.shared.read(n.path), let s = CGImageSourceCreateWithData(d as CFData, nil),
              let j = Self.jpeg(s, px, 0.8), let u = UIImage(data: j) else { return nil }
        try? j.write(to: file)
        return u
    }

    static func frame(_ a: AVURLAsset, _ px: Int) async -> UIImage? {
        let g = AVAssetImageGenerator(asset: a)
        g.appliesPreferredTrackTransform = true
        g.maximumSize = CGSize(width: px, height: px)
        guard let (c, _) = try? await g.image(at: CMTime(seconds: 0.5, preferredTimescale: 600)) else { return nil }
        return UIImage(cgImage: c)
    }

    /// Every pixel, for zooming in.
    func full(_ i: Item) async -> UIImage? {
        if let a = i.asset, !i.small { return await phone(a, 8192) }
        guard let n = i.node, n.kind == .image, let u = try? await Nas.shared.copy(n), let s = CGImageSourceCreateWithURL(u as CFURL, nil), let c = Self.small(s, 8192) else { return nil }
        return UIImage(cgImage: c)
    }
}

/// So many at a time.
actor Gate {
    private var n: Int
    private var waiting: [CheckedContinuation<Void, Never>] = []
    init(_ n: Int) { self.n = n }
    func enter() async { if n > 0 { n -= 1 } else { await withCheckedContinuation { waiting.append($0) } } }
    func leave() { if waiting.isEmpty { n += 1 } else { waiting.removeLast().resume() } } // what was asked for last is on the screen
}

final class Once {
    private var done = false
    private let lock = NSLock()
    func first() -> Bool { lock.lock(); defer { lock.unlock() }; if done { return false }; done = true; return true }
}

/// Plays a movie from the NAS while it arrives.
final class Stream: NSObject, AVAssetResourceLoaderDelegate {
    private let node: Node
    private let queue = DispatchQueue(label: "stream")
    private var jobs: [ObjectIdentifier: Task<Void, Never>] = [:]
    private static var key = 0
    init(_ n: Node) { node = n }

    static func item(_ n: Node) -> AVPlayerItem { AVPlayerItem(asset: asset(n)) }
    static func asset(_ n: Node) -> AVURLAsset {
        var c = URLComponents()
        (c.scheme, c.host, c.path) = ("yyfs", "nas", n.path)
        let a = AVURLAsset(url: c.url!), s = Stream(n)
        a.resourceLoader.setDelegate(s, queue: s.queue)
        objc_setAssociatedObject(a, &key, s, .OBJC_ASSOCIATION_RETAIN) // the loader does not keep it
        return a
    }

    func resourceLoader(_ l: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource r: AVAssetResourceLoadingRequest) -> Bool {
        if let i = r.contentInformationRequest {
            i.contentType = (UTType(filenameExtension: (node.path as NSString).pathExtension) ?? .mpeg4Movie).identifier
            i.contentLength = node.size
            i.isByteRangeAccessSupported = true
        }
        guard let d = r.dataRequest else { r.finishLoading(); return true }
        let end = d.requestsAllDataToEndOfResource ? node.size : min(node.size, d.requestedOffset + Int64(d.requestedLength))
        jobs[ObjectIdentifier(r)] = Task { [node, queue] in
            var at = d.currentOffset
            do {
                while at < end && !Task.isCancelled {
                    let b = try await Nas.shared.read(node.path, from: at, length: min(1 << 20, end - at))
                    if b.isEmpty { throw NasError(text: "The movie ended early.") }
                    at += Int64(b.count)
                    queue.sync { if !r.isCancelled { d.respond(with: b) } }
                }
                queue.async { if !r.isCancelled { r.finishLoading() }; self.jobs[ObjectIdentifier(r)] = nil }
            } catch { queue.async { if !r.isCancelled { r.finishLoading(with: error) }; self.jobs[ObjectIdentifier(r)] = nil } }
        }
        return true
    }
    func resourceLoader(_ l: AVAssetResourceLoader, didCancel r: AVAssetResourceLoadingRequest) { jobs.removeValue(forKey: ObjectIdentifier(r))?.cancel() }
}
