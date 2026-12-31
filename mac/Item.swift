// Files and folders as File Provider wants to see them.
import CryptoKit
import FileProvider
import UniformTypeIdentifiers

let trashPath = "/.Trash"
let fixedNames: Set<String> = ["Documents", "Photos", "Movies", "Downloads", "Projects", "Family", ".Trash"]

final class Item: NSObject, NSFileProviderItem {
    let path: String
    let info: yy_info_t
    let waiting: Bool

    init(path: String, info: yy_info_t) {
        self.path = path
        self.info = info
        waiting = info.dir == 0 && yy_waiting(path) == 1
    }

    static func at(_ path: String) -> Item? {
        var i = yy_info_t()
        return yy_stat(path, &i) == 0 ? Item(path: path, info: i) : nil
    }

    static func find(_ id: NSFileProviderItemIdentifier) -> Item? {
        if id == .rootContainer { return at("/") }
        if id == .trashContainer { return at(trashPath) }
        var i = yy_info_t(), b = [CChar](repeating: 0, count: 4096)
        guard let n = UInt64(id.rawValue), yy_by_id(n, &b, b.count, &i) == 0 else { return nil }
        return Item(path: String(cString: b), info: i)
    }

    static func identifier(_ ino: UInt64, _ path: String?) -> NSFileProviderItemIdentifier {
        ino == 1 ? .rootContainer : path == trashPath ? .trashContainer : NSFileProviderItemIdentifier(String(ino))
    }

    private var parentPath: String { let p = (path as NSString).deletingLastPathComponent; return p.isEmpty ? "/" : p }
    /// One of the folders every account has.
    private var fixed: Bool { path == "/" || (info.up == 1 && fixedNames.contains(filename)) }

    var itemIdentifier: NSFileProviderItemIdentifier { Item.identifier(info.ino, path) }
    var parentItemIdentifier: NSFileProviderItemIdentifier { info.ino == 1 ? .rootContainer : Item.identifier(info.up, parentPath) }
    var filename: String { path == "/" ? "yyfs" : (path as NSString).lastPathComponent }
    var contentType: UTType { info.dir != 0 ? .folder : UTType(filenameExtension: (path as NSString).pathExtension) ?? .data }
    var documentSize: NSNumber? { info.dir != 0 ? nil : NSNumber(value: info.size) }
    var contentModificationDate: Date? { Date(timeIntervalSince1970: Double(info.mtime) / 1000) }
    var isUploaded: Bool { !waiting }
    var isUploading: Bool { waiting }
    var fileSystemFlags: NSFileProviderFileSystemFlags {
        info.dir != 0 || info.exec != 0 ? [.userReadable, .userWritable, .userExecutable] : [.userReadable, .userWritable]
    }

    var capabilities: NSFileProviderItemCapabilities {
        if info.dir != 0 {
            var c: NSFileProviderItemCapabilities = [.allowsReading, .allowsContentEnumerating]
            if path != "/" { c.insert(.allowsAddingSubItems) }
            if !fixed { c.formUnion([.allowsRenaming, .allowsReparenting, .allowsTrashing, .allowsDeleting]) }
            if path == "/" { c.insert(.allowsAddingSubItems) }
            return c
        }
        return [.allowsReading, .allowsWriting, .allowsRenaming, .allowsReparenting, .allowsTrashing, .allowsDeleting, .allowsEvicting]
    }

    /// Contents: their date and size. The date is what the NAS compares, so it has to be readable: see `date(of:)`.
    var itemVersion: NSFileProviderItemVersion {
        let content = info.dir != 0 ? "folder" : "\(info.mtime).\(info.size)"
        let rest = "\(info.up) \(filename) \(content) \(info.exec) \(waiting)"
        return NSFileProviderItemVersion(contentVersion: Data(content.utf8), metadataVersion: Data(SHA256.hash(data: Data(rest.utf8))))
    }

    static func date(of v: NSFileProviderItemVersion) -> Int64? {
        guard let s = String(data: v.contentVersion, encoding: .utf8), let first = s.split(separator: ".").first else { return nil }
        return Int64(first)
    }
}

/// From libyyfs, which returns -errno.
func problem(_ r: Int32, _ path: String = "") -> Error {
    switch -r {
    case ENOENT: return NSFileProviderError(.noSuchItem)
    case EEXIST: return Item.at(path).map { NSError.fileProviderErrorForCollision(with: $0) } ?? NSFileProviderError(.cannotSynchronize)
    case ENOTEMPTY: return NSFileProviderError(.directoryNotEmpty)
    case ENOSPC: return CocoaError(.fileWriteOutOfSpace)
    case EINVAL: return CocoaError(.fileWriteInvalidFileName)
    case EPERM, EISDIR, ENOTDIR: return CocoaError(.fileWriteNoPermission)
    case EAUTH: return NSFileProviderError(.notAuthenticated)
    default: return NSFileProviderError(.serverUnreachable)
    }
}
