// Checks the home-screen widgets' rules (Shared/WidgetRules.swift) and the
// snapshot decoding (Shared/WidgetSnapshot.swift). Run by run-swift-checks.sh.

import Foundation

enum WidgetChecks {
    static func json(_ text: String) -> Data { Data(text.utf8) }

    static func object(_ data: Data?) -> [String: Any] {
        (data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
    }

    static let stored = """
    {"updatedAt":"2026-10-25T12:00:00.000Z",
     "lastSession":{"id":"s1","title":"One","workspace":"repo","state":"running","lastMessageAt":"2026-10-25T11:59:00Z","path":"/w/repo"},
     "inbox":[{"id":"s1","title":"One","workspace":"repo","state":"running","lastMessageAt":"2026-10-25T11:59:00Z"},
              {"id":"s2","title":"Two","workspace":"repo","state":"idle","lastMessageAt":"2026-10-25T10:00:00Z"}],
     "nextTask":{"id":"t1","name":"Nightly","nextFireAt":"2026-10-25T13:00:00Z","lastRunOk":true},
     "server":"k3x9a0b2c7d1"}
    """

    static func run(_ report: (Bool, String) -> Void) {
        var count = 0
        func check(_ ok: Bool, _ what: String) { count += 1; report(ok, what) }
        let noon = WidgetStorage.parseDate("2026-10-25T12:00:00Z")!

        // Decoding: one bad time costs only what it dates.
        let snapshot = WidgetStorage.decode(json(stored))
        check(snapshot?.lastSession?.path == "/w/repo", "the last session keeps its folder path")
        check(snapshot?.inbox.count == 2 && snapshot?.nextTask?.id == "t1", "a good snapshot decodes whole")
        let badRowTime = WidgetStorage.decode(json(stored.replacingOccurrences(of: "\"2026-10-25T10:00:00Z\"", with: "\"yesterday\"")))
        check(badRowTime?.inbox.count == 2 && badRowTime?.inbox[1].lastMessageAt == nil, "a row with a bad time keeps its place without an age")
        let badTask = WidgetStorage.decode(json(stored.replacingOccurrences(of: "\"2026-10-25T13:00:00Z\"", with: "\"soon\"")))
        check(badTask != nil && badTask?.nextTask == nil && badTask?.inbox.count == 2, "a task with a bad time is no next task; the rows stay")
        check(WidgetStorage.decode(json(stored.replacingOccurrences(of: "2026-10-25T12:00:00.000Z", with: "now"))) == nil, "no readable as-of time: no snapshot")
        check(WidgetStorage.decode(json("{\"updatedAt\":\"2026-10-25T12:00:00Z\",\"lastSession\":null,\"inbox\":[],\"nextTask\":null,\"extra\":1}")) != nil, "an unknown field is ignored")

        // Pills: "Needs you" never fades; "Running" does.
        check(WidgetRules.pill(state: .needsInput, lastMessageAt: noon, fresh: true) == .needsYou(since: nil), "needs you, fresh")
        check(WidgetRules.pill(state: .needsInput, lastMessageAt: noon, fresh: false) == .needsYou(since: noon), "needs you stays after 30 minutes, with since")
        check(WidgetRules.pill(state: .running, lastMessageAt: noon, fresh: true) == .running, "running, fresh")
        check(WidgetRules.pill(state: .running, lastMessageAt: noon, fresh: false) == .age(noon), "running fades to an age")
        check(WidgetRules.pill(state: .idle, lastMessageAt: nil, fresh: true) == .none, "no time: no pill")

        // Redraws: now, when Running fades, and when the next task is due.
        let dates = WidgetRules.timelineDates(now: noon, snapshot: snapshot)
        check(dates == [noon, noon.addingTimeInterval(1800), noon.addingTimeInterval(3600)], "redraws at fade and at the task's time")
        check(WidgetRules.timelineDates(now: noon.addingTimeInterval(7200), snapshot: snapshot).count == 1, "nothing ahead: one entry")

        // Links carry the server and folder they show.
        let new = WidgetRules.newSessionURL(scheme: "openagentd", path: "/w/my repo", server: "k3x9a0b2c7d1").absoluteString
        check(new == "openagentd://new?workspace=%2Fw%2Fmy%20repo&srv=k3x9a0b2c7d1", "new session in the widget's folder: \(new)")
        check(WidgetRules.newSessionURL(scheme: "openagentd", path: nil, server: "k3x9a0b2c7d1").absoluteString == "openagentd://new", "no folder: the last one")
        let task = WidgetRules.schedulerURL(scheme: "openagentd", task: "t&1", server: "k3x9a0b2c7d1").absoluteString
        check(task == "openagentd://scheduler?task=t%261&srv=k3x9a0b2c7d1", "scheduler on the task, on its server: \(task)")
        check(WidgetRules.sessionURL(scheme: "openagentd", id: "s1", server: nil).absoluteString == "openagentd://session/s1", "a session without a server")

        // Leaving the app re-stamps "as of"; nothing else changes.
        let later = noon.addingTimeInterval(600)
        let restamped = WidgetStorage.restamped(json(stored), now: later)
        check(WidgetStorage.decode(restamped ?? Data())?.updatedAt == later, "as of is the moment the app left")
        check(WidgetStorage.decode(restamped ?? Data())?.inbox == snapshot?.inbox, "the rows stay as they were")
        check(WidgetStorage.restamped(Data(), now: later) == nil, "nothing stored: nothing to re-stamp")

        // A push patches a row the widgets show, and only such a row.
        let asked = WidgetStorage.decode(WidgetStorage.marking(json(stored), session: "s2", kind: "needs_you") ?? Data())
        check(asked?.inbox.map(\.id) == ["s2", "s1"] && asked?.inbox.first?.state == .needsInput, "needs you moves the row first")
        check(asked?.updatedAt == snapshot?.updatedAt, "a push leaves as-of alone: the other rows are no newer")
        let done = WidgetStorage.decode(WidgetStorage.marking(json(stored), session: "s1", kind: "done") ?? Data())
        check(done?.lastSession?.state == .idle && done?.inbox.map(\.state) == [.idle, .idle], "done: the row and the last session are idle")
        check(WidgetStorage.marking(json(stored), session: "elsewhere", kind: "needs_you") == nil, "a session not on the widgets adds nothing")
        check(WidgetStorage.marking(json(stored), session: "s2", kind: "done") == nil, "no change: nothing written")
        check(WidgetStorage.marking(json(stored), session: "s1", kind: "mystery") == nil, "an unknown kind changes nothing")
        print("widget checks: \(count) passed")
    }
}
