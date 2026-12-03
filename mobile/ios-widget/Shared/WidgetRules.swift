// What the widgets decide from a snapshot, apart from drawing it: which pill
// a row shows, when a widget redraws, where a tap goes, and how the stored
// snapshot is patched by a push or re-stamped as the app leaves. Foundation
// only, so `tests/run-swift-checks.sh` checks it on macOS. Compiled into the
// app, the widget extension and the Notification Service Extension by
// `scripts/patch-ios-widget.sh`.

import Foundation

/// After this long, "Running" may be over: show a plain age instead.
let widgetStatusFreshFor: TimeInterval = 30 * 60

enum WidgetPill: Equatable {
    /// Waiting on you: true until answered, so it never fades. `since` is
    /// shown once the snapshot is old enough that "now" is not implied.
    case needsYou(since: Date?)
    case running
    case age(Date)
    case none
}

enum WidgetRules {
    /// A question waits until it is answered, so "Needs you" stays; a turn
    /// can end unseen, so "Running" turns into an age once the snapshot is
    /// older than `widgetStatusFreshFor`.
    static func pill(state: WidgetSession.State, lastMessageAt: Date?, fresh: Bool) -> WidgetPill {
        switch state {
        case .needsInput:
            return .needsYou(since: fresh ? nil : lastMessageAt)
        case .running where fresh:
            return .running
        default:
            return lastMessageAt.map(WidgetPill.age) ?? .none
        }
    }

    static func fresh(snapshot: WidgetSnapshot?, at date: Date) -> Bool {
        guard let snapshot else { return false }
        return date.timeIntervalSince(snapshot.updatedAt) < widgetStatusFreshFor
    }

    /// When a widget redraws without the app: now, when "Running" fades,
    /// and when the next task is due (its countdown ends).
    static func timelineDates(now: Date, snapshot: WidgetSnapshot?) -> [Date] {
        var dates = [now]
        guard let snapshot else { return dates }
        let fade = snapshot.updatedAt.addingTimeInterval(widgetStatusFreshFor)
        if fade > now { dates.append(fade) }
        if let due = snapshot.nextTask?.nextFireAt, due > now { dates.append(due) }
        return dates.sorted()
    }

    private static func encode(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "/?&=+#"))) ?? value
    }

    private static func query(_ items: [(String, String?)]) -> String {
        let parts = items.compactMap { name, value in value.map { "\(name)=\(encode($0))" } }
        return parts.isEmpty ? "" : "?" + parts.joined(separator: "&")
    }

    static func appURL(scheme: String) -> URL { URL(string: "\(scheme)://session")! }

    /// A session's link, naming its server by the app's opaque token so a
    /// tap opens it there.
    static func sessionURL(scheme: String, id: String, server: String?) -> URL {
        URL(string: "\(scheme)://session/\(encode(id))\(query([("srv", server)]))") ?? appURL(scheme: scheme)
    }

    /// "New session" in the folder the widget names (`path`, on `server`).
    static func newSessionURL(scheme: String, path: String?, server: String?) -> URL {
        let items = path == nil ? [] : [("workspace", path), ("srv", server)]
        return URL(string: "\(scheme)://new\(query(items))") ?? appURL(scheme: scheme)
    }

    static func schedulerURL(scheme: String, task: String?, server: String?) -> URL {
        let items = task == nil ? [] : [("task", task), ("srv", server)]
        return URL(string: "\(scheme)://scheduler\(query(items))") ?? appURL(scheme: scheme)
    }
}

extension WidgetStorage {
    static func timestamp(_ date: Date) -> String {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format.string(from: date)
    }

    /// The stored snapshot with its "as of" moved to `now`: the app showed
    /// this until it went to the background. Nil when there is none.
    static func restamped(_ data: Data, now: Date) -> Data? {
        guard var root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        root["updatedAt"] = timestamp(now)
        return try? JSONSerialization.data(withJSONObject: root)
    }

    /// The stored snapshot after a push about `session` (`kind`: needs_you,
    /// done or failed): that row's state changes, and a row that needs you
    /// moves first. Nil when the session is not on the widgets: a push from
    /// another computer must not add a row filed under this server's token.
    static func marking(_ data: Data, session: String, kind: String) -> Data? {
        let state: String
        switch kind {
        case "needs_you": state = WidgetSession.State.needsInput.rawValue
        case "done", "failed": state = WidgetSession.State.idle.rawValue
        default: return nil
        }
        guard var root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        var changed = false
        func mark(_ row: Any?) -> [String: Any]? {
            guard var row = row as? [String: Any], row["id"] as? String == session else { return nil }
            changed = changed || row["state"] as? String != state
            row["state"] = state
            return row
        }
        if let last = mark(root["lastSession"]) { root["lastSession"] = last }
        if var inbox = root["inbox"] as? [Any], let index = inbox.firstIndex(where: { mark($0) != nil }), let row = mark(inbox[index]) {
            inbox.remove(at: index)
            if state == WidgetSession.State.needsInput.rawValue {
                inbox.insert(row, at: 0)
            } else {
                inbox.insert(row, at: index)
            }
            root["inbox"] = inbox
        }
        guard changed else { return nil }
        return try? JSONSerialization.data(withJSONObject: root)
    }
}
