// Texts being edited. Every change is kept on the phone first and goes to the NAS when it can be reached.
import SwiftUI

@MainActor
final class Drafts: ObservableObject {
    static let shared = Drafts()
    struct Draft: Codable { var base: Int64, file: String, at: Date }
    @Published private(set) var list: [String: Draft] = [:] // by path: not on the NAS yet
    @Published private(set) var problem: [String: String] = [:]
    private var versions: [String: Int64] = [:] // of what was read or sent last
    private var turns: [String: Int] = [:] // counts the changes, to see one that came while sending
    private var moved: [String: String] = [:] // after a conflict, the open editor goes on in its own copy
    private var dir = "", busy = false, soon: Task<Void, Never>?

    private init() { open(Nas.shared.who ?? "") }

    /// Each account has drafts of its own; they wait for the next login.
    func open(_ who: String) {
        (list, problem, versions, moved) = ([:], [:], [:], [:])
        dir = who.isEmpty ? "" : "\(Nas.dir)/drafts-\(who.replacingOccurrences(of: "/", with: "_"))"
        guard !dir.isEmpty else { return }
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        if let d = FileManager.default.contents(atPath: dir + "/list.json"), let l = try? JSONDecoder().decode([String: Draft].self, from: d) { list = l }
    }
    private func note() { try? JSONEncoder().encode(list).write(to: URL(fileURLWithPath: dir + "/list.json"), options: .atomic) }

    func place(_ path: String) -> String { moved[path] ?? path }

    func text(_ path: String) async throws -> String {
        moved[path] = nil
        if let d = list[path], let b = FileManager.default.contents(atPath: dir + "/" + d.file) { return String(decoding: b, as: UTF8.self) }
        guard let n = Nas.shared.nodes[path] else { throw NasError(text: "This file is not there any more.") }
        guard n.size < 4 << 20 else { throw NasError(text: "This file is too large to edit on a phone.") }
        let b = try Data(contentsOf: try await Nas.shared.copy(n))
        guard let s = String(data: b, encoding: .utf8) else { throw NasError(text: "This is not a text in UTF-8, so it cannot be edited here.") } // anything else would be damaged by saving
        versions[path] = n.mtime
        return s
    }

    func save(_ path: String, _ text: String) throws {
        guard !dir.isEmpty else { return }
        let path = place(path)
        let d = Draft(base: list[path]?.base ?? versions[path] ?? 0, file: list[path]?.file ?? UUID().uuidString, at: Date())
        do { try Data(text.utf8).write(to: URL(fileURLWithPath: dir + "/" + d.file), options: .atomic) } catch { throw NasError(text: "The change cannot be kept on this iPhone: \(error.localizedDescription)") }
        list[path] = d
        turns[path, default: 0] += 1
        note()
        soon?.cancel()
        soon = Task { try? await Task.sleep(for: .seconds(1)); if !Task.isCancelled { await push() } }
    }

    func drop(_ path: String) {
        if let d = list.removeValue(forKey: path) { try? FileManager.default.removeItem(atPath: dir + "/" + d.file); note() }
        problem[path] = nil
        versions[path] = nil
    }

    /// Sends what waits. A file that was changed elsewhere meanwhile is not replaced: the NAS keeps both.
    func push() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        for path in list.keys.sorted() {
            guard Nas.shared.online, Nas.shared.listed, let d = list[path] else { continue }
            let turn = turns[path], url = URL(fileURLWithPath: dir + "/" + d.file), out = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            let mtime = Int64(Date().timeIntervalSince1970 * 1000), here = dir
            defer { try? FileManager.default.removeItem(at: out) }
            do {
                try FileManager.default.copyItem(at: url, to: out) // typing goes on in the other
                try await Nas.shared.folder((path as NSString).deletingLastPathComponent)
                let h = try FileHandle(forReadingFrom: out)
                defer { try? h.close() }
                let placed = try await Nas.run { () -> String in
                    var digest = [CChar](repeating: 0, count: 65), at = [CChar](repeating: 0, count: 3200), sent: Int64 = 0, stop: Int32 = 0
                    try Nas.ask { phone_send(path, h.fileDescriptor, mtime, d.base, "", &sent, &stop, &digest, &at, 3200, $0, $1) }
                    return String(cString: at)
                }
                guard here == dir else { return } // another account by now
                problem[path] = nil
                if placed != path {
                    let more = turns[path] == turn ? nil : try? String(contentsOf: url, encoding: .utf8) // typed while sending
                    drop(path)
                    for (k, v) in moved where v == path { moved[k] = placed }
                    moved[path] = placed
                    versions[placed] = mtime
                    if let more { try save(placed, more) }
                    Router.shared.note = "“\((path as NSString).lastPathComponent)” was also changed somewhere else. Your version is saved as “\((placed as NSString).lastPathComponent)”."
                    continue
                }
                versions[path] = mtime
                if turns[path] == turn { list[path] = nil; try? FileManager.default.removeItem(at: url) } else { list[path]?.base = mtime }
                note()
            } catch { if (error as? NasError)?.lost != true { problem[path] = error.localizedDescription } }
        }
    }
}

/// A text with the colors of a program, if it is one.
struct TextBox: UIViewRepresentable {
    @Binding var text: String
    var code = false
    var focus = false

    final class Box: NSObject, UITextViewDelegate {
        var parent: TextBox
        private var paint: DispatchWorkItem?
        init(_ p: TextBox) { parent = p }
        func textViewDidChange(_ v: UITextView) {
            parent.text = v.text
            paint?.cancel()
            let w = DispatchWorkItem { [weak self, weak v] in if let v { self?.color(v) } }
            paint = w
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: w)
        }
        private static let rules: [(NSRegularExpression, UIColor)] = [
            (#"\b(func|function|def|class|struct|enum|let|var|const|if|else|elif|for|while|return|import|from|export|default|switch|case|break|continue|try|catch|except|finally|throw|new|async|await|static|void|int|char|float|double|bool|long|unsigned|public|private|protected|package|type|interface|in|is|and|or|not|None|True|False|true|false|null|nil|self|this|fn|mut|pub|use|match|echo|then|fi|do|done|end)\b"#, UIColor.systemPink),
            (#"\b\d+(\.\d+)?\b"#, .systemOrange),
            (#""(\\.|[^"\\\n])*"|'(\\.|[^'\\\n])*'|`(\\.|[^`\\])*`"#, .systemGreen),
            (#"(?m)(?<![:"'])//.*$|/\*[\s\S]*?\*/|(?m)(^|\s)#(?!include|define|if|endif|else).*$"#, .secondaryLabel),
        ].map { (try! NSRegularExpression(pattern: $0.0), $0.1) }
        func color(_ v: UITextView) {
            guard parent.code, v.markedTextRange == nil, v.textStorage.length < 60000 else { return }
            let s = v.textStorage, all = NSRange(location: 0, length: s.length)
            s.beginEditing()
            s.addAttribute(.foregroundColor, value: UIColor.label, range: all)
            for (r, c) in Self.rules { r.enumerateMatches(in: s.string, range: all) { m, _, _ in if let m { s.addAttribute(.foregroundColor, value: c, range: m.range) } } }
            s.endEditing()
        }
        @objc func done(_ sender: Any) { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
    }
    func makeCoordinator() -> Box { Box(self) }
    func makeUIView(context: Context) -> UITextView {
        let v = UITextView()
        v.delegate = context.coordinator
        v.font = code ? .monospacedSystemFont(ofSize: 14, weight: .regular) : .preferredFont(forTextStyle: .body)
        v.adjustsFontForContentSizeCategory = !code
        v.textColor = .label
        v.alwaysBounceVertical = true
        v.keyboardDismissMode = .interactive
        v.textContainerInset = UIEdgeInsets(top: 12, left: 12, bottom: 30, right: 12)
        v.accessibilityIdentifier = "text"
        if code { (v.autocorrectionType, v.autocapitalizationType, v.smartQuotesType, v.smartDashesType, v.smartInsertDeleteType, v.spellCheckingType) = (.no, .none, .no, .no, .no, .no) }
        let bar = UIToolbar(frame: CGRect(x: 0, y: 0, width: 320, height: 44))
        bar.items = [UIBarButtonItem(systemItem: .flexibleSpace), UIBarButtonItem(image: UIImage(systemName: "keyboard.chevron.compact.down"), style: .plain, target: context.coordinator, action: #selector(Box.done))]
        v.inputAccessoryView = bar
        v.text = text
        context.coordinator.color(v)
        if focus { DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { v.becomeFirstResponder() } }
        return v
    }
    func updateUIView(_ v: UITextView, context: Context) {
        context.coordinator.parent = self
        if v.text != text { v.text = text; context.coordinator.color(v) }
    }
}

/// Edits one text; saves by itself.
struct TextScreen: View {
    let path: String
    var code = false
    var fresh = false // a new note
    @ObservedObject private var drafts = Drafts.shared
    @ObservedObject private var nas = Nas.shared
    @State private var text = ""
    @State private var saved: String?
    @State private var why: String?
    var body: some View {
        Group {
            if let why { ContentUnavailableView("This Cannot Be Opened", systemImage: "doc.questionmark", description: Text(why)) } else if saved == nil { ProgressView() } else { TextBox(text: $text, code: code, focus: fresh) }
        }
        .navigationTitle(path.hasPrefix(NotesView.folder + "/") ? "" : (path as NSString).lastPathComponent).navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Text(state).font(.caption).foregroundStyle(.secondary).accessibilityIdentifier("saved") } }
        .task {
            if saved != nil { return } // back from another screen
            if fresh { saved = ""; return }
            do { let t = try await drafts.text(path); (text, saved) = (t, t) } catch { why = error.localizedDescription }
        }
        .onChange(of: text) { _, t in
            guard let s = saved, t != s else { return }
            do { try drafts.save(path, t); saved = t } catch { Router.shared.fail(error) }
        }
        .onDisappear { Task { await drafts.push() } }
    }
    private var state: String {
        let path = drafts.place(path)
        if drafts.problem[path] != nil { return "Not on the NAS" }
        if drafts.list[path] != nil { return nas.online ? "Saving…" : "On this iPhone" }
        return saved == nil || fresh && text.isEmpty ? "" : "Saved"
    }
}
