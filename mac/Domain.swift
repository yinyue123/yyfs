// The entry in the Finder's sidebar. One for each account.
import FileProvider
import Foundation

enum Domain {
    private static func all() async -> [NSFileProviderDomain] {
        await withCheckedContinuation { c in NSFileProviderManager.getDomainsWithCompletionHandler { d, _ in c.resume(returning: d) } }
    }

    static func present() async -> NSFileProviderDomain? {
        guard let who = Shared.who else { return nil }
        return await all().first { $0.identifier.rawValue == who }
    }

    /// Shows the files of whoever is logged in, and nobody else's.
    static func show(testing: Bool = false) async throws {
        guard let who = Shared.who else { throw NSFileProviderError(.notAuthenticated) }
        for d in await all() where d.identifier.rawValue != who { try await hide(d) }
        if await present() == nil {
            let d = NSFileProviderDomain(identifier: NSFileProviderDomainIdentifier(rawValue: who), displayName: who)
            if testing { d.testingModes = .alwaysEnabled } // for the tests: nobody is there to turn it on
            try await NSFileProviderManager.add(d)
        }
    }

    /// What the NAS does not have yet is kept; macOS puts it into a folder of its own.
    static func hide(_ d: NSFileProviderDomain) async throws {
        _ = try await NSFileProviderManager.remove(d, mode: .preserveDirtyUserData)
    }

    static func hideAll() async throws { for d in await all() { try await hide(d) } }

    static func folder() async throws -> URL {
        guard let d = await present(), let m = NSFileProviderManager(for: d) else { throw NSFileProviderError(.notAuthenticated) }
        return try await m.getUserVisibleURL(for: .rootContainer)
    }

    /// ~/yyfs leads there, as on Linux. Something else with that name is left alone.
    static func link() async throws {
        let to = try await folder().path, at = NSHomeDirectory() + "/yyfs", fm = FileManager.default
        if let old = try? fm.destinationOfSymbolicLink(atPath: at) {
            if old == to { return }
            guard old.contains("/Library/CloudStorage/yyfs") else { return }
            try fm.removeItem(atPath: at)
        }
        if !fm.fileExists(atPath: at) { try fm.createSymbolicLink(atPath: at, withDestinationPath: to) }
    }

    /// Starts the extension if macOS ended it: what waits is sent, and changes on the NAS are noticed.
    static func wake() async {
        guard let d = await present(), let m = NSFileProviderManager(for: d) else { return }
        try? await m.signalEnumerator(for: .workingSet)
    }
}
