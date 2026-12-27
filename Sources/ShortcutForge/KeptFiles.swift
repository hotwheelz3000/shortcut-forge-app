import Foundation

/// The page's own notes on the phone: the open code ("draft") and the Saved list.
/// They stay when the app is closed or updated, and go when it's deleted.
enum KeptFiles {
    private static let names: Set<String> = ["draft", "saved"]

    private static func file(_ name: String) throws -> URL {
        guard names.contains(name) else { throw CocoaError(.fileNoSuchFile) }
        let folder = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        )
        return folder.appendingPathComponent("\(name).json")
    }

    /// Empty when nothing was kept yet.
    static func read(_ name: String) throws -> String {
        let url = try file(name)
        guard FileManager.default.fileExists(atPath: url.path) else { return "" }
        return try String(contentsOf: url, encoding: .utf8)
    }

    static func write(_ text: String, to name: String) throws {
        try Data(text.utf8).write(to: file(name), options: .atomic)
    }
}
