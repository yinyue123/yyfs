import QuickLook
import SwiftUI
import UniformTypeIdentifiers

final class FilesModel: ObservableObject {
    static let shared = FilesModel()
    @Published var shown: URL?
    @Published var loading: String?
    private var job: Task<Void, Never>?
    func look(_ n: Node) {
        job?.cancel()
        loading = n.name
        job = Task { @MainActor in
            do { let u = try await Nas.shared.copy(n); if !Task.isCancelled { shown = u } } catch { if !Task.isCancelled { Router.shared.fail(error) } }
            if !Task.isCancelled { loading = nil }
        }
    }
    func cancel() { job?.cancel(); loading = nil }
}

/// Shows files, and that one is on its way. For every screen that opens files.
struct Looking: ViewModifier {
    @ObservedObject private var m = FilesModel.shared
    func body(content: Content) -> some View {
        content.quickLookPreview($m.shown).overlay(alignment: .bottom) {
            if let l = m.loading {
                HStack { ProgressView(); Text("Opening \(l)").lineLimit(1); Button("Cancel") { m.cancel() } }.font(.subheadline).padding(12).background(.regularMaterial, in: Capsule()).padding()
            }
        }
    }
}

struct FilesView: View {
    @State private var path: [String] = []
    var body: some View {
        NavigationStack(path: $path) {
            Folder(path: "/", stack: $path).navigationDestination(for: String.self) { Folder(path: $0, stack: $path) }
        }.modifier(Looking())
    }
}

struct FileIcon: View {
    let node: Node
    var big = false
    var body: some View {
        if node.kind == .image || node.kind == .video {
            Tile(item: Item(id: node.path, asset: nil, node: node, date: node.date, small: false, saved: true), dense: true).frame(width: big ? 84 : 40, height: big ? 84 : 40).clipShape(RoundedRectangle(cornerRadius: big ? 10 : 6))
        } else { Image(systemName: node.kind.symbol).font(.system(size: big ? 58 : 26)).foregroundStyle(node.kind.color).frame(width: big ? 84 : 40, height: big ? 84 : 40) }
    }
}

struct Folder: View {
    let path: String
    @Binding var stack: [String]
    @ObservedObject private var nas = Nas.shared
    @AppStorage("files.grid") private var grid = true
    @AppStorage("files.sort") private var sort = "name"
    @State private var search = ""
    @State private var name = ""
    @State private var making = false
    @State private var importing = false
    @State private var busy = 0
    @State private var renaming: Node?
    @State private var moving: Node?
    @State private var share: URL?
    private let fixed = ["/Documents", "/Photos", "/Movies", "/Downloads", "/Projects", "/Family", "/.Trash"]
    private var trash: Bool { path == "/.Trash" }

    private var list: [Node] {
        let l = search.isEmpty ? nas.children(path) : nas.nodes.values.filter { $0.name.localizedCaseInsensitiveContains(search) && !$0.path.contains("/.") && (path == "/" || $0.path.hasPrefix(path + "/")) }
        return l.sorted {
            if $0.isDir != $1.isDir { return $0.isDir }
            if sort == "date" && $0.mtime != $1.mtime { return $0.mtime > $1.mtime }
            if sort == "size" && $0.size != $1.size { return $0.size > $1.size }
            return $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }
    private var parents: [(String, () -> Void)] {
        guard path != "/" else { return [] }
        return [("Files", { stack = [] })] + stack.dropLast().enumerated().map { k, p in ((p as NSString).lastPathComponent, { stack = Array(stack.prefix(k + 1)) }) }
    }

    var body: some View {
        let list = list
        Group {
            if grid {
                ScrollView {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), spacing: 12)], spacing: 18) {
                        ForEach(list) { n in
                            Button { tap(n) } label: {
                                VStack(spacing: 4) { FileIcon(node: n, big: true); Text(n.name).font(.footnote).lineLimit(2).multilineTextAlignment(.center); Text(detail(n)).font(.caption2).foregroundStyle(.secondary) }.frame(maxWidth: .infinity)
                            }.buttonStyle(.plain).contextMenu { menu(n) }.accessibilityLabel(n.name)
                        }
                    }.padding()
                }
            } else {
                List(list) { n in
                    Button { tap(n) } label: { HStack(spacing: 12) { FileIcon(node: n); VStack(alignment: .leading) { Text(n.name).lineLimit(1); Text(detail(n)).font(.caption).foregroundStyle(.secondary) }; Spacer(); if n.isDir { Image(systemName: "chevron.right").font(.footnote.bold()).foregroundStyle(.tertiary) } } }
                        .buttonStyle(.plain).contextMenu { menu(n) }.accessibilityLabel(n.name)
                        .swipeActions { if !fixed.contains(n.path) { Button("Delete", role: .destructive) { remove(n) } } }
                }.listStyle(.plain)
            }
        }
        .overlay {
            if list.isEmpty {
                if !search.isEmpty { ContentUnavailableView.search(text: search) } else if !nas.listed && nas.nodes.isEmpty { ContentUnavailableView("Connecting to the NAS", systemImage: "externaldrive.connected.to.line.below", description: Text(nas.problem)) } else { ContentUnavailableView(trash ? "The Trash Is Empty" : "Folder is Empty", systemImage: trash ? "trash" : "folder") }
            }
        }
        .overlay(alignment: .bottom) { if busy > 0 { HStack { ProgressView(); Text("Uploading \(busy) \(busy == 1 ? "file" : "files")") }.font(.subheadline).padding(12).background(.regularMaterial, in: Capsule()).padding() } }
        .refreshable { await nas.load() }
        .searchable(text: $search)
        .navigationTitle(path == "/" ? "Files" : trash ? "Trash" : (path as NSString).lastPathComponent)
        .switcher(parents, home: path == "/")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if !trash {
                        Button { (name, making) = ("New Folder", true) } label: { Label("New Folder", systemImage: "folder.badge.plus") }
                        Button { importing = true } label: { Label("Upload Files", systemImage: "square.and.arrow.up.on.square") }
                    }
                    if path == "/" { Button { stack.append("/.Trash") } label: { Label("Trash", systemImage: "trash") } }
                    Picker("View", selection: $grid) { Label("Icons", systemImage: "square.grid.2x2").tag(true); Label("List", systemImage: "list.bullet").tag(false) }
                    Picker("Sort", selection: $sort) { Text("Name").tag("name"); Text("Date").tag("date"); Text("Size").tag("size") }
                } label: { Image(systemName: "ellipsis.circle") }.accessibilityLabel("More")
            }
        }
        .alert("New Folder", isPresented: $making) { TextField("Name", text: $name); Button("Cancel", role: .cancel) {}; Button("Create") { let p = nas.free(path, clean(name)); act { try await nas.call("fs.mkdir", ["path": p]) } } }
        .alert("Rename", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { if let n = renaming, clean(name) != n.name { let p = nas.free(n.folder, clean(name)); act { try await nas.move(n.path, to: p) } } }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { r in
            guard let l = try? r.get() else { return }
            busy += l.count
            Task { @MainActor in for u in l { do { try await nas.upload(u, to: path) } catch { Router.shared.fail(error) }; busy -= 1 } }
        }
        .sheet(item: $moving) { n in MoveView(node: n) }
        .sheet(isPresented: Binding(get: { share != nil }, set: { if !$0 { share = nil } })) { if let share { ShareSheet(items: [share]) } }
    }

    private func clean(_ s: String) -> String { let t = s.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "/", with: "-"); return t.isEmpty || t.hasPrefix(".") ? "Untitled" : t }
    private func detail(_ n: Node) -> String { if n.isDir { let c = nas.children(n.path).count; return "\(c) \(c == 1 ? "item" : "items")" }; return "\(n.date.formatted(date: .numeric, time: .omitted)), \(bytes(n.size))" }
    private func tap(_ n: Node) { if n.isDir { if search.isEmpty { stack.append(n.path) } else { search = ""; stack = Self.way(n.path) } } else { open(n) } }
    private static func way(_ p: String) -> [String] { var out: [String] = [], at = ""; for x in p.split(separator: "/") { at += "/" + x; out.append(at) }; return out }
    private func act(_ f: @escaping () async throws -> Void) { Task { @MainActor in do { try await f() } catch { Router.shared.fail(error) } } }
    private func remove(_ n: Node) { act { if trash { try await nas.call("fs.remove", ["path": n.path]) } else { try await nas.trash(n.path) } } }

    @ViewBuilder private func menu(_ n: Node) -> some View {
        if !n.isDir { Button { act { share = try await nas.copy(n) } } label: { Label("Share", systemImage: "square.and.arrow.up") } }
        if trash {
            Button { act { let to = n.from ?? "/Documents/" + n.name, f = (to as NSString).deletingLastPathComponent; try await nas.move(n.path, to: nas.free(nas.nodes[f] != nil ? f : "/Documents", (to as NSString).lastPathComponent)) } } label: { Label("Put Back", systemImage: "arrow.uturn.backward") }
            Button(role: .destructive) { remove(n) } label: { Label("Delete Forever", systemImage: "trash") }
        } else if !fixed.contains(n.path) {
            Button { (name, renaming) = (n.name, n) } label: { Label("Rename", systemImage: "pencil") }
            Button { moving = n } label: { Label("Move", systemImage: "folder") }
            Button(role: .destructive) { remove(n) } label: { Label("Delete", systemImage: "trash") }
        }
    }
}

struct MoveView: View {
    let node: Node
    @ObservedObject private var nas = Nas.shared
    @Environment(\.dismiss) private var dismiss
    @State private var at = "/"
    var body: some View {
        NavigationStack {
            List {
                if at != "/" { Button { let d = (at as NSString).deletingLastPathComponent; at = d.isEmpty ? "/" : d } label: { Label("Back", systemImage: "chevron.left") } }
                ForEach(nas.children(at).filter { $0.isDir && $0.path != node.path }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) { n in Button { at = n.path } label: { Label(n.name, systemImage: "folder.fill") } }
            }
            .navigationTitle(at == "/" ? "Files" : (at as NSString).lastPathComponent).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Move") { Task { @MainActor in do { try await nas.move(node.path, to: nas.free(at, node.name)); dismiss() } catch { dismiss(); Router.shared.fail(error) } } }.disabled(at == node.folder || at == "/")
                }
            }
        }
    }
}

struct DocumentsView: View {
    @ObservedObject private var nas = Nas.shared
    @State private var search = ""
    private var list: [Node] {
        nas.nodes.values.filter { [.word, .excel, .ppt, .pdf].contains($0.kind) && !$0.path.contains("/.") && (search.isEmpty || $0.name.localizedCaseInsensitiveContains(search)) }.sorted { $0.mtime > $1.mtime }
    }
    var body: some View {
        NavigationStack {
            let list = list
            List(list) { n in
                Button { open(n) } label: { HStack(spacing: 12) { FileIcon(node: n); VStack(alignment: .leading) { Text(n.name).lineLimit(1); Text("\(n.date.formatted(.relative(presentation: .named))), \(n.folder)").font(.caption).foregroundStyle(.secondary).lineLimit(1) } } }
                    .buttonStyle(.plain).accessibilityLabel(n.name)
            }
            .listStyle(.plain)
            .overlay { if list.isEmpty { ContentUnavailableView("No Documents", systemImage: "doc.text", description: Text("Word, Excel, PowerPoint and PDF files on the NAS appear here.")) } }
            .searchable(text: $search)
            .navigationTitle("Documents").switcher()
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button { Router.shared.page = Page(app: "word", fresh: true) } label: { Label("Word Document", systemImage: Kind.word.symbol) }
                        Button { Router.shared.page = Page(app: "excel", fresh: true) } label: { Label("Excel Workbook", systemImage: Kind.excel.symbol) }
                        Button { Router.shared.page = Page(app: "ppt", fresh: true) } label: { Label("PowerPoint Presentation", systemImage: Kind.ppt.symbol) }
                    } label: { Image(systemName: "plus") }.accessibilityLabel("New document")
                }
            }
        }.modifier(Looking())
    }
}
