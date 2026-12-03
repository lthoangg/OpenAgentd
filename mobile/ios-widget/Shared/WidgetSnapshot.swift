// Home-screen widget snapshot, shared by the app (which writes it) and the
// widget extension (which reads it). Same JSON shape as
// `mobile/src-tauri/src/widgets.rs`. Compiled into both targets by
// `mobile/scripts/patch-ios-widget.sh`.

import Foundation

struct WidgetSession: Codable, Hashable {
    enum State: String, Codable {
        case needsInput = "needs_input"
        case running
        case idle
    }

    let id: String
    let title: String
    let workspace: String?
    let state: State
    let lastMessageAt: Date?
    /// The folder's path on its server, on the last session only: Quick
    /// start's "New session" starts there.
    var path: String? = nil
}

extension WidgetSession {
    /// A time that does not parse costs the row its age, not the whole
    /// snapshot (one bad date used to blank every widget).
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        workspace = try c.decodeIfPresent(String.self, forKey: .workspace)
        state = (try? c.decode(State.self, forKey: .state)) ?? .idle
        lastMessageAt = try? c.decodeIfPresent(Date.self, forKey: .lastMessageAt)
        path = try c.decodeIfPresent(String.self, forKey: .path)
    }
}

struct WidgetTask: Codable, Hashable {
    let id: String
    let name: String
    let nextFireAt: Date
    let lastRunOk: Bool?
}

struct WidgetSnapshot: Codable, Hashable {
    let updatedAt: Date
    let lastSession: WidgetSession?
    let inbox: [WidgetSession]
    let nextTask: WidgetTask?
    /// The app's opaque token for the server these sessions are on (never
    /// an address); session links carry it as `?srv=`.
    var server: String? = nil
}

extension WidgetSnapshot {
    /// A task whose time does not parse is no next task; the rest stays.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        updatedAt = try c.decode(Date.self, forKey: .updatedAt)
        lastSession = try? c.decodeIfPresent(WidgetSession.self, forKey: .lastSession)
        inbox = ((try? c.decode([FailableSession].self, forKey: .inbox)) ?? []).compactMap(\.session)
        nextTask = try? c.decodeIfPresent(WidgetTask.self, forKey: .nextTask)
        server = try c.decodeIfPresent(String.self, forKey: .server)
    }
}

/// One inbox row that may not decode, so the others still do.
private struct FailableSession: Decodable {
    let session: WidgetSession?
    init(from decoder: Decoder) throws {
        session = try? WidgetSession(from: decoder)
    }
}

enum WidgetStorage {
    private static let fileName = "widget-snapshot.json"

    /// The App Group the app and the extension share, named in
    /// `OAWidgetAppGroup`. Nil when it is unusable: the widgets then show
    /// only what needs no data.
    static var appGroup: String? {
        let info = Bundle.main.infoDictionary ?? [:]
        if let group = info["OAWidgetAppGroup"] as? String, !group.isEmpty, !group.contains("$(") {
            return group
        }
        return nil
    }

    static var snapshotURL: URL? {
        guard let group = appGroup,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { return nil }
        return container.appendingPathComponent(fileName)
    }

    /// Timestamps come from JavaScript (`toISOString`, with milliseconds) or
    /// the server (microseconds, or an offset): try each shape.
    static func parseDate(_ text: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFraction.date(from: text) { return date }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        if let date = plain.date(from: text) { return date }
        // Microseconds: keep the first three fraction digits.
        if let dot = text.firstIndex(of: ".") {
            let digits = text[text.index(after: dot)...].prefix(while: { $0.isNumber })
            let trimmed = text.replacingCharacters(
                in: dot..<text.index(dot, offsetBy: 1 + digits.count),
                with: "." + digits.prefix(3)
            )
            if let date = withFraction.date(from: trimmed) { return date }
        }
        return nil
    }

    static func decode(_ data: Data) -> WidgetSnapshot? {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let text = try container.decode(String.self)
            guard let date = parseDate(text) else {
                throw DecodingError.dataCorruptedError(in: container, debugDescription: "Bad date \(text)")
            }
            return date
        }
        return try? decoder.decode(WidgetSnapshot.self, from: data)
    }

    static func load() -> WidgetSnapshot? {
        guard let data = loadData() else { return nil }
        return decode(data)
    }

    static func loadData() -> Data? {
        guard let url = snapshotURL else { return nil }
        return try? Data(contentsOf: url)
    }

    /// Store the JSON the shell validated; empty data deletes what is stored
    /// (the server the widgets showed is gone). False without a usable App
    /// Group.
    static func save(_ data: Data) -> Bool {
        guard let url = snapshotURL else { return false }
        if data.isEmpty {
            try? FileManager.default.removeItem(at: url)
            return true
        }
        do {
            try data.write(to: url, options: .atomic)
            return true
        } catch {
            return false
        }
    }
}
