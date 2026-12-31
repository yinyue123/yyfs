// The main page: a home screen of its own, which needs no connection.
import SwiftUI

struct HomeView: View {
    @ObservedObject private var nas = Nas.shared
    @ObservedObject private var backup = Backup.shared
    @ObservedObject private var lib = Library.shared
    @State private var account = false

    private struct App: Identifiable {
        let name: String, symbol: String, colors: [Color], open: () -> Void
        var id: String { name }
    }
    private static func go(_ p: Place) -> () -> Void { { Router.shared.section = p } }
    private static func web(_ app: String?) -> () -> Void { { Router.shared.page = Page(app: app) } }
    /// Parts of this app: they also show what they know without the NAS.
    private static let own: [App] = [
        App(name: "Photos", symbol: "photo.fill.on.rectangle.fill", colors: [.orange, .pink], open: go(.photos)),
        App(name: "Files", symbol: "folder.fill", colors: [.cyan, .blue], open: go(.files)),
        App(name: "Movies", symbol: "play.rectangle.fill", colors: [.purple, .indigo], open: go(.movies)),
        App(name: "Documents", symbol: "doc.text.fill", colors: [.teal, .green], open: go(.documents)),
        App(name: "Preview", symbol: "doc.viewfinder.fill", colors: [.red, .pink], open: go(.preview)),
        App(name: "Notes", symbol: "note.text", colors: [.yellow, .orange], open: go(.notes)),
        App(name: "Code", symbol: "chevron.left.forwardslash.chevron.right", colors: [.indigo, Color(red: 0.1, green: 0.1, blue: 0.3)], open: go(.code)),
        App(name: "Settings", symbol: "gearshape.fill", colors: [.gray, Color(white: 0.35)], open: go(.settings)),
    ]
    /// Pages of the web desktop.
    private static let pages: [App] = [
        App(name: "Word", symbol: "w.square.fill", colors: [.blue, .indigo], open: web("word")),
        App(name: "Excel", symbol: "tablecells.fill", colors: [.green, Color(red: 0, green: 0.4, blue: 0.25)], open: web("excel")),
        App(name: "PowerPoint", symbol: "chart.pie.fill", colors: [.orange, .red], open: web("ppt")),
        App(name: "Downloads", symbol: "arrow.down.circle.fill", colors: [.mint, .green], open: web("downloads")),
        App(name: "Terminal", symbol: "terminal.fill", colors: [Color(white: 0.3), .black], open: web("terminal")),
        App(name: "Web Desktop", symbol: "macwindow", colors: [.pink, .purple], open: web(nil)),
    ]

    var body: some View {
        ScrollView {
            VStack(spacing: 26) {
                card
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 74), spacing: 14)], spacing: 22) {
                    ForEach(Self.own) { icon($0, off: false) }
                    ForEach(Self.pages) { icon($0, off: !nas.online) }
                }
            }.padding(.horizontal, 22).padding(.vertical, 18)
        }
        .background { Image("wall").resizable().scaledToFill().ignoresSafeArea() }
        .sheet(isPresented: $account) { AccountView() }
    }

    private func icon(_ a: App, off: Bool) -> some View {
        Button(action: a.open) {
            VStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 15, style: .continuous).fill(LinearGradient(colors: a.colors, startPoint: .topLeading, endPoint: .bottomTrailing)).frame(width: 62, height: 62)
                    .overlay { Image(systemName: a.symbol).font(.system(size: 27, weight: .medium)).foregroundStyle(.white) }
                Text(a.name).font(.caption).foregroundStyle(.white).shadow(radius: 2).lineLimit(1).fixedSize()
            }.opacity(off ? 0.55 : 1)
        }.buttonStyle(.plain).accessibilityElement().accessibilityAddTraits(.isButton).accessibilityLabel(a.name).accessibilityIdentifier("icon-" + a.name)
    }

    private var line: String {
        switch backup.phase {
        case .working: return backup.total == 0 ? "Looking for new photos" : "Backing up: \(backup.left) left"
        case .done: return backup.failed.isEmpty ? "All photos are on the NAS" : "\(backup.failed.count) photos could not be backed up"
        case .noWifi: return "Backup waits for Wi-Fi"
        case .noNas: return "Backup goes on when the NAS is back"
        case .noPhotos: return "yyfs may not see your photos"
        case .off: return "Photo backup is off"
        }
    }
    /// Like a widget: the NAS and the backup.
    private var card: some View {
        Button { account = true } label: {
            HStack(spacing: 14) {
                AccountMark().scaleEffect(1.3).padding(.leading, 4)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) { Circle().fill(nas.online ? .green : .orange).frame(width: 8, height: 8); Text(nas.online ? "NAS connected" : "NAS not connected").font(.headline).accessibilityIdentifier("connection") }
                    Text(line).font(.subheadline).foregroundStyle(.secondary)
                    if !nas.online { Text("Your list of files and the photos on this iPhone still show.").font(.caption).foregroundStyle(.secondary) } else if nas.total > 0 { Text("\(bytes(Int64(nas.free))) free").font(.caption).foregroundStyle(.secondary) }
                }
                Spacer(minLength: 0)
            }.padding(16).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        }.buttonStyle(.plain)
    }
}
