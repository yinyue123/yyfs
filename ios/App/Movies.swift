import AVKit
import Photos
import SwiftUI

struct MoviesView: View {
    @ObservedObject private var nas = Nas.shared
    private var list: [Node] {
        nas.nodes.values.filter { $0.kind == .video && !$0.path.hasPrefix("/Photos/") && !$0.path.contains("/.") }.sorted { $0.mtime > $1.mtime }
    }
    var body: some View {
        NavigationStack {
            let list = list
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 160), spacing: 14)], spacing: 18) {
                    ForEach(list) { n in
                        Button { play(n) } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Tile(item: Item(id: n.path, asset: nil, node: n, date: n.date, small: false, saved: true), dense: true, ratio: 16 / 9).clipShape(RoundedRectangle(cornerRadius: 12))
                                    .overlay(alignment: .bottom) { if let p = Seen.part(n) { ProgressView(value: p).tint(.white).padding(8) } }
                                Text((n.name as NSString).deletingPathExtension).font(.subheadline.weight(.semibold)).lineLimit(1)
                                Text(bytes(n.size)).font(.caption).foregroundStyle(.secondary)
                            }
                        }.buttonStyle(.plain).accessibilityIdentifier("movie")
                    }
                }.padding()
            }
            .overlay { if list.isEmpty { ContentUnavailableView("No Movies", systemImage: "film", description: Text("Movies on the NAS appear here.")) } }
            .navigationTitle("Movies").switcher()
        }
    }
    private func play(_ n: Node) { open(n) }
}

/// Where someone stopped watching.
enum Seen {
    static func key(_ n: Node) -> String { "seen:" + n.path }
    static func part(_ n: Node) -> Double? { guard let a = UserDefaults.standard.array(forKey: key(n)) as? [Double], a.count == 2, a[1] > 0, a[0] > 5, a[0] < a[1] - 10 else { return nil }; return a[0] / a[1] }
}

/// Shows a file the best way there is.
func open(_ n: Node) {
    switch n.kind {
    case .video:
        // the iPhone plays these itself; the NAS converts the others for the web player
        if ["mp4", "m4v", "mov"].contains((n.path as NSString).pathExtension.lowercased()) { Router.shared.movie = n } else { Router.shared.page = Page(file: n.path) }
    case .word, .excel, .ppt:
        if n.name.lowercased().hasSuffix("x") { Router.shared.page = Page(file: n.path) } else { FilesModel.shared.look(n) } // .doc, .xls and .ppt: only to look at
    case .code, .text: if n.size < 4 << 20 { Router.shared.text = n } else { FilesModel.shared.look(n) }
    default: FilesModel.shared.look(n)
    }
}

struct PlayerScreen: UIViewControllerRepresentable {
    var node: Node?
    var asset: PHAsset?
    init(node: Node) { self.node = node }
    init(asset: PHAsset) { self.asset = asset }

    final class Holder { var watch: NSKeyValueObservation?, player: AVPlayer? }
    func makeCoordinator() -> Holder { Holder() }
    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let c = AVPlayerViewController(), p = AVPlayer()
        c.player = p
        context.coordinator.player = p
        try? AVAudioSession.sharedInstance().setCategory(.playback)
        if let n = node {
            let i = Stream.item(n)
            context.coordinator.watch = i.observe(\.status) { i, _ in
                guard i.status == .failed else { return }
                // a format the iPhone does not know after all: the NAS converts it
                DispatchQueue.main.async { Router.shared.movie = nil; DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { Router.shared.page = Page(file: n.path) } }
            }
            p.replaceCurrentItem(with: i)
            if let a = UserDefaults.standard.array(forKey: Seen.key(n)) as? [Double], a.count == 2, Seen.part(n) != nil { p.seek(to: CMTime(seconds: a[0], preferredTimescale: 600)) }
            p.addPeriodicTimeObserver(forInterval: CMTime(seconds: 5, preferredTimescale: 1), queue: .main) { [weak p] t in
                if let d = p?.currentItem?.duration.seconds, d.isFinite { UserDefaults.standard.set([t.seconds, d], forKey: Seen.key(n)) }
            }
        } else if let a = asset {
            let o = PHVideoRequestOptions()
            o.isNetworkAccessAllowed = true
            PHImageManager.default().requestPlayerItem(forVideo: a, options: o) { i, _ in DispatchQueue.main.async { p.replaceCurrentItem(with: i); p.play() } }
        }
        p.play()
        return c
    }
    func updateUIViewController(_ c: AVPlayerViewController, context: Context) {}
    static func dismantleUIViewController(_ c: AVPlayerViewController, coordinator: Holder) { coordinator.player?.pause(); coordinator.player?.replaceCurrentItem(with: nil) }
}
