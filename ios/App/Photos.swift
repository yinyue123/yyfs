import AVKit
import Photos
import SwiftUI

struct PhotosView: View {
    @ObservedObject private var lib = Library.shared
    @ObservedObject private var b = Backup.shared
    @AppStorage("columns") private var columns = 3
    @State private var open: Item?
    @State private var selecting = false
    @State private var chosen = Set<String>()
    @State private var asking = false

    var body: some View {
        NavigationStack {
            Group {
                if lib.items.isEmpty && (b.access == .notDetermined || !b.on) { welcome } else if lib.items.isEmpty {
                    if lib.loaded { ContentUnavailableView("No Photos", systemImage: "photo.on.rectangle", description: Text("Photos you take appear here.")) } else { ProgressView() }
                } else { grid }
            }
            .navigationTitle("Photos")
            .switcher()
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if selecting { Button("Cancel") { selecting = false; chosen = [] } } else { Button { Router.shared.section = .desktop } label: { Image(systemName: Place.desktop.symbol) }.accessibilityLabel("Open Desktop") }
                }
                if selecting {
                    ToolbarItemGroup(placement: .bottomBar) {
                        Text(chosen.isEmpty ? "Select photos" : "\(chosen.count) selected").font(.subheadline.bold())
                        Spacer()
                        Button(role: .destructive) { asking = true } label: { Image(systemName: "trash") }.disabled(chosen.isEmpty).accessibilityLabel("Delete")
                    }
                }
            }
            .confirmationDialog("Delete from this iPhone and move to the Trash on the NAS?", isPresented: $asking, titleVisibility: .visible) {
                Button("Delete \(chosen.count) Everywhere", role: .destructive) {
                    let l = lib.items.filter { chosen.contains($0.id) }
                    Task { do { try await lib.delete(l); selecting = false; chosen = [] } catch let e as PHPhotosError where e.code == .userCancelled {} catch { Router.shared.fail(error) } }
                }
            }
            .fullScreenCover(item: $open) { Viewer(start: $0) }
        }
        .onAppear { lib.reload() }
    }

    private var welcome: some View {
        ContentUnavailableView {
            Label("Back Up Your Photos", systemImage: "photo.on.rectangle.angled")
        } description: { Text("Your photos and videos go to your NAS by themselves, in full quality. You see them here, also after you free up space on this iPhone.") } actions: {
            Button("Turn On Backup") { b.on = true; Task { await b.askAccess() } }.buttonStyle(.borderedProminent).controlSize(.large)
        }
    }

    private var grid: some View {
        ScrollView {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: columns), spacing: 2, pinnedViews: .sectionHeaders) {
                ForEach(lib.months) { m in
                    Section {
                        ForEach(m.items) { i in
                            Tile(item: i, dense: columns > 4, chosen: selecting ? chosen.contains(i.id) : nil)
                                .onTapGesture { if !selecting { open = i } else if chosen.remove(i.id) == nil { chosen.insert(i.id) } }
                                .onLongPressGesture {
                                    if selecting { return }
                                    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                                    (selecting, chosen) = (true, [i.id])
                                }
                                .accessibilityElement().accessibilityAddTraits(.isButton).accessibilityIdentifier("photo").accessibilityLabel(i.date.formatted(date: .long, time: .shortened))
                        }
                    } header: {
                        Text(m.title).font(.headline).padding(.horizontal, 10).padding(.vertical, 5).background(.ultraThinMaterial, in: Capsule()).frame(maxWidth: .infinity, alignment: .leading).padding(6)
                    }
                }
            }
            Text("\(lib.items.filter { !$0.video }.count) Photos, \(lib.items.filter(\.video).count) Videos").font(.footnote).foregroundStyle(.secondary).padding()
        }
        .defaultScrollAnchor(.bottom)
        .gesture(MagnifyGesture().onEnded { g in withAnimation { columns = g.magnification > 1 ? max(2, columns - (columns > 5 ? 2 : 1)) : min(7, columns + (columns >= 5 ? 2 : 1)) } })
    }
}

struct Tile: View {
    let item: Item
    var dense = false
    var ratio: CGFloat = 1
    var chosen: Bool?
    @State private var image: UIImage?
    var body: some View {
        Color(.secondarySystemBackground).aspectRatio(ratio, contentMode: .fit)
            .overlay { if let u = image ?? Pictures.shared.now(item, 400) { Image(uiImage: u).resizable().scaledToFill() } }
            .clipped()
            .overlay(alignment: .bottomTrailing) {
                if !dense {
                    HStack(spacing: 4) {
                        if item.video { if let a = item.asset { Text(Duration.seconds(a.duration.rounded()).formatted(.time(pattern: .minuteSecond))) } else { Image(systemName: "video.fill") } }
                        // on the NAS only: a cloud; not there yet: an arrow
                        if item.asset == nil { Image(systemName: "icloud") } else if !item.saved && Backup.shared.on { Image(systemName: "icloud.and.arrow.up") }
                    }.font(.caption2.bold()).foregroundStyle(.white).shadow(radius: 2).padding(5)
                }
            }
            .overlay(alignment: .topTrailing) {
                if let chosen { Image(systemName: chosen ? "checkmark.circle.fill" : "circle").symbolRenderingMode(.palette).foregroundStyle(.white, chosen ? Color.accentColor : .white).shadow(radius: 2).padding(6) }
            }
            .contentShape(Rectangle())
            .task(id: "\(item.id)\(item.stamp)") { if image == nil { image = await Pictures.shared.get(item, 400) } }
    }
}

struct Viewer: View {
    let start: Item
    @ObservedObject private var lib = Library.shared
    @Environment(\.dismiss) private var dismiss
    @State private var at: String?
    @State private var bars = true
    @State private var asking = false
    @State private var info = false
    @State private var share: URL?
    @State private var busy = false
    private var item: Item? { lib.items.first { $0.id == at } }

    var body: some View {
        NavigationStack {
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    ForEach(lib.items) { i in
                        Page1(item: i, active: i.id == at) { withAnimation(.easeOut(duration: 0.2)) { bars.toggle() } }.containerRelativeFrame([.horizontal, .vertical])
                    }
                }.scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging).scrollPosition(id: $at).scrollIndicators(.hidden)
            .background(bars ? Color(.systemBackground) : .black).ignoresSafeArea()
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button { dismiss() } label: { Image(systemName: "chevron.left") }.accessibilityLabel("Back") }
                ToolbarItem(placement: .principal) {
                    if let i = item { VStack { Text(i.date.formatted(date: .long, time: .omitted)).font(.subheadline.bold()); Text(i.date.formatted(date: .omitted, time: .shortened)).font(.caption) } }
                }
                ToolbarItemGroup(placement: .bottomBar) {
                    Button { Task { await send() } } label: { if busy { ProgressView() } else { Image(systemName: "square.and.arrow.up") } }.accessibilityLabel("Share")
                    Spacer()
                    Button { info = true } label: { Image(systemName: "info.circle") }.accessibilityLabel("Info")
                    Spacer()
                    Button { asking = true } label: { Image(systemName: "trash") }.accessibilityLabel("Delete")
                }
            }
            .toolbar(bars ? .visible : .hidden, for: .navigationBar, .bottomBar).statusBarHidden(!bars)
            .confirmationDialog("Delete this from your library?", isPresented: $asking) {
                Button(item?.asset != nil && item?.node != nil ? "Delete Everywhere" : "Delete", role: .destructive) { remove(true) }
                if let i = item, i.asset != nil, i.node != nil, i.saved { Button("Remove from This iPhone Only") { remove(false) } }
            } message: { Text("On the NAS it goes to the Trash.") }
            .sheet(isPresented: $info) { if let i = item { InfoSheet(item: i).presentationDetents([.medium]) } }
            .sheet(isPresented: Binding(get: { share != nil }, set: { if !$0 { share = nil } })) { if let share { ShareSheet(items: [share]) } }
        }
        .onAppear { if at == nil { at = start.id } }
    }

    private func remove(_ everywhere: Bool) {
        guard let i = item, let n = lib.items.firstIndex(of: i) else { return }
        let next = lib.items.indices.contains(n + 1) ? lib.items[n + 1].id : n > 0 ? lib.items[n - 1].id : nil
        Task {
            do {
                if everywhere { try await lib.delete([i]) } else { await Space.shared.start([i], .remove) }
                if everywhere { if let next { at = next } else { dismiss() } }
            } catch let e as PHPhotosError where e.code == .userCancelled {} catch { Router.shared.fail(error); dismiss() }
        }
    }
    private func send() async {
        guard let i = item, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            if let n = i.node { share = try await Nas.shared.copy(n); return }
            guard let a = i.asset, let r = PHAssetResource.assetResources(for: a).first else { return }
            let u = FileManager.default.temporaryDirectory.appendingPathComponent(r.originalFilename), o = PHAssetResourceRequestOptions()
            o.isNetworkAccessAllowed = true
            try? FileManager.default.removeItem(at: u)
            try await PHAssetResourceManager.default().writeData(for: r, toFile: u, options: o)
            share = u
        } catch { Router.shared.fail(error); dismiss() }
    }
}

private struct Page1: View {
    let item: Item
    let active: Bool
    let tap: () -> Void
    @State private var image: UIImage?
    @State private var full = false
    @State private var playing = false
    var body: some View {
        ZStack {
            if let u = image ?? Pictures.shared.now(item, 2048) ?? Pictures.shared.now(item, 400) {
                Zoom(image: u, tap: tap) { if !full && !item.video { full = true; Task { if let f = await Pictures.shared.full(item) { image = f } } } }.accessibilityIdentifier("picture")
            } else { ProgressView() }
            if item.video { Button { playing = true } label: { Image(systemName: "play.circle.fill").font(.system(size: 66)).symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.4)) }.accessibilityLabel("Play") }
        }
        .task(id: "\(item.id)\(item.stamp)") { if let u = await Pictures.shared.get(item, 2048), !full { image = u } }
        .fullScreenCover(isPresented: $playing) { if let a = item.asset, !item.small || item.node == nil { PlayerScreen(asset: a) } else if let n = item.node { PlayerScreen(node: n) } }
    }
}

/// Pinch and double tap, as everywhere in iOS.
struct Zoom: UIViewRepresentable {
    let image: UIImage
    let tap: () -> Void
    let closer: () -> Void
    final class Box: UIScrollView, UIScrollViewDelegate {
        let view = UIImageView()
        var tap: () -> Void = {}, closer: () -> Void = {}
        init() {
            super.init(frame: .zero)
            delegate = self
            (minimumZoomScale, maximumZoomScale) = (1, 6)
            (showsVerticalScrollIndicator, showsHorizontalScrollIndicator) = (false, false)
            contentInsetAdjustmentBehavior = .never
            view.contentMode = .scaleAspectFit
            addSubview(view)
            let one = UITapGestureRecognizer(target: self, action: #selector(once)), two = UITapGestureRecognizer(target: self, action: #selector(twice))
            two.numberOfTapsRequired = 2
            one.require(toFail: two)
            [one, two].forEach(addGestureRecognizer)
        }
        required init?(coder: NSCoder) { fatalError() }
        override func layoutSubviews() {
            super.layoutSubviews()
            if zoomScale == 1 && view.frame.size != bounds.size { view.frame = CGRect(origin: .zero, size: bounds.size); contentSize = bounds.size }
        }
        func viewForZooming(in s: UIScrollView) -> UIView? { view }
        func scrollViewDidEndZooming(_ s: UIScrollView, with v: UIView?, atScale z: CGFloat) { if z > 1.2 { closer() } }
        @objc private func once() { tap() }
        @objc private func twice(_ g: UITapGestureRecognizer) {
            if zoomScale > 1 { setZoomScale(1, animated: true) } else { let p = g.location(in: view), s = CGSize(width: bounds.width / 2.5, height: bounds.height / 2.5); zoom(to: CGRect(x: p.x - s.width / 2, y: p.y - s.height / 2, width: s.width, height: s.height), animated: true) }
        }
    }
    func makeUIView(context: Context) -> Box { Box() }
    func updateUIView(_ b: Box, context: Context) { (b.tap, b.closer) = (tap, closer); if b.view.image !== image { b.view.image = image } }
}

private struct InfoSheet: View {
    let item: Item
    @State private var done = false
    var body: some View {
        List {
            LabeledContent("Name", value: item.name)
            LabeledContent("Taken", value: item.date.formatted(date: .abbreviated, time: .shortened))
            if let a = item.asset { LabeledContent("Pixels", value: "\(a.pixelWidth) × \(a.pixelHeight)") }
            if let n = item.node { LabeledContent("Original", value: bytes(n.size)); LabeledContent("On the NAS", value: n.path) }
            LabeledContent("On this iPhone", value: item.asset == nil ? "No" : item.small ? "Small copy" : "Original")
            if !item.saved { Label("Not backed up yet", systemImage: "icloud.and.arrow.up") }
            if item.node != nil && (item.asset == nil || item.small) {
                Button(done ? "Saved to This iPhone" : "Save Original to This iPhone") { Task { do { try await Library.shared.bring(item); done = true } catch { Router.shared.fail(error) } } }.disabled(done)
            }
        }
    }
}

struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }
    func updateUIViewController(_ c: UIActivityViewController, context: Context) {}
}
