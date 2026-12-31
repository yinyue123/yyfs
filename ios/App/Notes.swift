// Notes are text files in Documents/Notes on the NAS. Code edits programs and other texts.
import SwiftUI

struct Note: Identifiable, Hashable { let path: String, date: Date; var fresh = false; var id: String { path } }

struct NotesView: View {
    static let folder = "/Documents/Notes"
    @ObservedObject private var nas = Nas.shared
    @ObservedObject private var drafts = Drafts.shared
    @State private var stack: [Note] = []
    @State private var texts: [String: String] = [:]
    @State private var search = ""

    private var list: [Note] {
        var d = Dictionary(nas.children(Self.folder).filter { $0.kind == .text }.map { ($0.path, $0.date) }) { $1 }
        for (p, x) in drafts.list where p.hasPrefix(Self.folder + "/") { d[p] = x.at }
        return d.map { Note(path: $0.key, date: $0.value) }.filter { search.isEmpty || (texts[$0.path] ?? $0.path).localizedCaseInsensitiveContains(search) }.sorted { $0.date > $1.date }
    }
    private func lines(_ n: Note) -> [String] {
        (texts[n.path] ?? "").split(separator: "\n").map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "#*-> ").union(.whitespaces)) }.filter { !$0.isEmpty }
    }
    var body: some View {
        NavigationStack(path: $stack) {
            let list = list
            List(list) { n in
                NavigationLink(value: n) {
                    let l = lines(n)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(l.first ?? ((n.path as NSString).lastPathComponent as NSString).deletingPathExtension).font(.headline).lineLimit(1)
                        HStack { Text(n.date.formatted(date: .numeric, time: .omitted)); Text(l.dropFirst().first ?? "No additional text").lineLimit(1) }.font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                .accessibilityIdentifier("note")
                .swipeActions { Button("Delete", role: .destructive) { remove(n) } }
                .task(id: n.date) { if let t = try? await drafts.text(n.path) { texts[n.path] = t } }
            }
            .overlay { if list.isEmpty { ContentUnavailableView(search.isEmpty ? "No Notes" : "No Results", systemImage: "note.text", description: Text("Notes are files in Documents/Notes on your NAS.")) } }
            .searchable(text: $search)
            .navigationTitle("Notes").switcher()
            .toolbar { ToolbarItem(placement: .bottomBar) { HStack { Spacer(); Button { add() } label: { Image(systemName: "square.and.pencil") }.accessibilityLabel("New note") } } }
            .navigationDestination(for: Note.self) { n in TextScreen(path: n.path, fresh: n.fresh).onDisappear { Task { texts[n.path] = try? await drafts.text(n.path) } } }
        }
    }
    private func add() {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH.mm.ss"
        let p = "\(Self.folder)/Note \(f.string(from: Date())).md"
        stack = [Note(path: p, date: Date(), fresh: true)]
    }
    private func remove(_ n: Note) {
        Task {
            guard nas.nodes[n.path] != nil else { drafts.drop(n.path); return } // was never on the NAS
            do { try await nas.trash(n.path); drafts.drop(n.path) } catch { Router.shared.fail(error) }
        }
    }
}

struct CodeView: View {
    @State private var path: [String] = []
    var body: some View {
        NavigationStack(path: $path) {
            CodeFolder(dir: "/Projects").navigationDestination(for: String.self) { p in if Nas.shared.nodes[p]?.isDir == true { CodeFolder(dir: p) } else { TextScreen(path: p, code: Nas.shared.nodes[p]?.kind != .text) } }
        }
    }
}

struct CodeFolder: View {
    let dir: String
    @ObservedObject private var nas = Nas.shared
    @State private var naming = false
    @State private var name = ""
    var body: some View {
        let list = nas.children(dir).filter { $0.isDir || $0.kind == .code || $0.kind == .text }.sorted { $0.isDir != $1.isDir ? $0.isDir : $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        List(list) { n in
            NavigationLink(value: n.path) { Label { Text(n.name) } icon: { Image(systemName: n.kind.symbol).foregroundStyle(n.kind.color) } }.accessibilityLabel(n.name)
        }
        .listStyle(.plain)
        .overlay { if list.isEmpty { ContentUnavailableView("No Code Here", systemImage: "chevron.left.forwardslash.chevron.right", description: Text("Programs and texts in Projects on your NAS appear here. Files opens those in other folders.")) } }
        .navigationTitle(dir == "/Projects" ? "Code" : (dir as NSString).lastPathComponent).switcher(home: dir == "/Projects")
        .toolbar { ToolbarItem(placement: .bottomBar) { HStack { Spacer(); Button { (name, naming) = ("main.py", true) } label: { Image(systemName: "doc.badge.plus") }.accessibilityLabel("New file") } } }
        .alert("New File", isPresented: $naming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Create") {
                let c = name.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "/", with: "-")
                if !c.isEmpty, !c.hasPrefix(".") { do { try Drafts.shared.save(nas.free(dir, c), "") } catch { Router.shared.fail(error) } }
            }
        }
    }
}

/// PDFs and pictures that are not in the photo library, to look at.
struct PreviewView: View {
    @ObservedObject private var nas = Nas.shared
    @State private var search = ""
    private var list: [Node] {
        nas.nodes.values.filter { ($0.kind == .pdf || $0.kind == .image && !$0.path.hasPrefix("/Photos/")) && !$0.path.contains("/.") && (search.isEmpty || $0.name.localizedCaseInsensitiveContains(search)) }.sorted { $0.mtime > $1.mtime }
    }
    var body: some View {
        NavigationStack {
            let list = list
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), spacing: 12)], spacing: 18) {
                    ForEach(list) { n in
                        Button { open(n) } label: { VStack(spacing: 4) { FileIcon(node: n, big: true); Text(n.name).font(.footnote).lineLimit(2).multilineTextAlignment(.center) }.frame(maxWidth: .infinity) }.buttonStyle(.plain).accessibilityLabel(n.name)
                    }
                }.padding()
            }
            .overlay { if list.isEmpty { ContentUnavailableView("Nothing to Preview", systemImage: "doc.viewfinder", description: Text("PDFs and pictures on the NAS appear here.")) } }
            .searchable(text: $search)
            .navigationTitle("Preview").switcher()
        }.modifier(Looking())
    }
}

/// A text opened from Files.
struct TextSheet: View {
    let node: Node
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack { TextScreen(path: node.path, code: node.kind == .code).toolbar { ToolbarItem(placement: .topBarLeading) { Button("Done") { dismiss() }.bold() } } }
    }
}
