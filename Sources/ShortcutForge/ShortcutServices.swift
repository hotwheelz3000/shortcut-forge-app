import Foundation

/// A problem worded for the message box under the editor.
struct ServiceError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// Signs shortcuts with Shortcuty's free service. An iPhone only adds signed ones.
/// https://github.com/Shortcuty/Signing-Server-API-Documentation
enum Signer {
    private static let address = "https://sign.shortcuty.app/api/v1/sign"

    private struct Failure: Decodable {
        struct Detail: Decodable {
            let code: String?
            let message: String?
        }

        let error: Detail?
    }

    static func sign(_ plist: Data, name: String) async throws -> Data {
        guard let url = URL(string: address) else { throw URLError(.badURL) }
        var request = URLRequest(url: url, timeoutInterval: 60)
        request.httpMethod = "POST"
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let plainName = String(name.unicodeScalars.filter { $0.isASCII && $0.value >= 32 && $0.value != 127 })
        request.setValue("\(plainName.isEmpty ? "Shortcut" : plainName).shortcut", forHTTPHeaderField: "X-Filename")
        request.httpBody = plist

        var (data, status) = try await send(request)
        if status == 503 {
            // Its queue was full; it asks for a retry after a second.
            try await Task.sleep(for: .seconds(2))
            (data, status) = try await send(request)
        }
        // Signed shortcuts always start with this marker.
        if status == 200, data.starts(with: Data("AEA1".utf8)) { return data }

        let detail = (try? JSONDecoder().decode(Failure.self, from: data))?.error
        let why = [detail?.code, detail?.message].compactMap { $0 }.joined(separator: ": ")
        throw ServiceError(message: L10n.signReplied(status) + (why.isEmpty ? "" : " (\(why))"))
    }

    private static func send(_ request: URLRequest) async throws -> (Data, Int) {
        let (data, response) = try await URLSession.shared.data(for: request)
        return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }
}

/// Reads a shared shortcut from its iCloud link.
enum SharedShortcut {
    private struct Record: Decodable {
        struct Text: Decodable { let value: String }
        struct Asset: Decodable {
            struct Value: Decodable { let downloadURL: String }
            let value: Value
        }

        struct Fields: Decodable {
            let name: Text
            let shortcut: Asset
        }

        let fields: Fields
    }

    static func load(_ link: String) async throws -> (name: String, plist: Data) {
        guard let match = link.firstMatch(of: /shortcuts\/(?:api\/records\/)?([0-9a-fA-F\-]{32,36})/),
              let url = URL(string: "https://www.icloud.com/shortcuts/api/records/\(match.1)")
        else { throw ServiceError(message: L10n.badLink) }

        let (body, response) = try await URLSession.shared.data(from: url)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let fields = (try? JSONDecoder().decode(Record.self, from: body))?.fields,
              let file = URL(string: fields.shortcut.value.downloadURL
                  .replacingOccurrences(of: "${f}", with: "shortcut.plist"))
        else { throw ServiceError(message: L10n.linkNotFound) }

        let (plist, fileResponse) = try await URLSession.shared.data(from: file)
        guard (fileResponse as? HTTPURLResponse)?.statusCode == 200 else {
            throw ServiceError(message: L10n.linkNotFound)
        }
        return (fields.name.value, plist)
    }
}
