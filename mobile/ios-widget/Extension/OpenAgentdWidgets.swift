// Home-screen widgets: Quick start, Sessions inbox and Next task. They draw
// the snapshot the app saved (WidgetStorage) and open the app through its
// own deep links; they never talk to the server.

import SwiftUI
import WidgetKit

// MARK: - Deep links

/// Where a tap goes; the links themselves are built by `WidgetRules`.
private enum AppLink {
    /// The app's URL scheme (`openagentd`, or `openagentd-dev` for dev
    /// builds), read from the containing app's Info.plist.
    static let scheme: String = {
        let appURL = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
        let types = Bundle(url: appURL)?.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]]
        let schemes = types?.compactMap { $0["CFBundleURLSchemes"] as? [String] }.flatMap { $0 }
        return schemes?.first(where: { $0.hasPrefix("openagentd") }) ?? "openagentd"
    }()

    static var app: URL { WidgetRules.appURL(scheme: scheme) }
    /// A new session in the folder Quick start names, on its server.
    static func newSession(_ snapshot: WidgetSnapshot?) -> URL {
        WidgetRules.newSessionURL(scheme: scheme, path: snapshot?.lastSession?.path, server: snapshot?.server)
    }
    static func session(_ id: String, server: String?) -> URL {
        WidgetRules.sessionURL(scheme: scheme, id: id, server: server)
    }
    static func scheduler(task: String?, server: String?) -> URL {
        WidgetRules.schedulerURL(scheme: scheme, task: task, server: server)
    }
}

// MARK: - Palette (matches the app's paper tones, light and dark)

private extension Color {
    init(light: UInt32, dark: UInt32) {
        func color(_ hex: UInt32) -> UIColor {
            UIColor(
                red: CGFloat((hex >> 16) & 0xFF) / 255,
                green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: 1
            )
        }
        self.init(UIColor { $0.userInterfaceStyle == .dark ? color(dark) : color(light) })
    }

    // The app's tokens (web/src/styles/tokens.css), as the Android widget
    // resources are; widget-vocabulary.test.ts holds the pills to Android's.
    static let widgetBackground = Color(light: 0xFFFEFB, dark: 0x1C1813)
    static let widgetBorder = Color(light: 0xE9E3D9, dark: 0x2C231A)
    static let widgetText = Color(light: 0x1C1712, dark: 0xF5EBD8)
    static let widgetMuted = Color(light: 0x6B5F51, dark: 0xAF9F85)
    static let buttonBackground = Color(light: 0x2A231C, dark: 0xF5EBD8)
    static let buttonText = Color(light: 0xFFFEFB, dark: 0x15110D)
    static let needsBackground = Color(light: 0xFFF1D8, dark: 0x3D2D14)
    static let needsText = Color(light: 0x873E05, dark: 0xFCC780)
    static let runningBackground = Color(light: 0xF0ECE4, dark: 0x2A2219)
    static let runningText = Color(light: 0x473D33, dark: 0xD3C5AD)
    static let idleBackground = Color(light: 0xFFFEFB, dark: 0x1C1813)
    static let idleText = Color(light: 0x6B5F51, dark: 0xAF9F85)
    static let failedBackground = Color(light: 0xF8ECEA, dark: 0x34241E)
    static let failedText = Color(light: 0xA71C24, dark: 0xE8806F)
}

private extension View {
    /// iOS 17 wants the background declared as the widget's container.
    @ViewBuilder
    func widgetBackground() -> some View {
        if #available(iOS 17.0, *) {
            containerBackground(for: .widget) { Color.widgetBackground }
        } else {
            padding().background(Color.widgetBackground)
        }
    }
}

private struct Pill: View {
    let text: String
    let foreground: Color
    let background: Color

    var body: some View {
        Text(text)
            .font(.system(size: 10, weight: .bold))
            .foregroundColor(foreground)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Capsule().fill(background))
    }
}

private struct Header: View {
    let title: String

    var body: some View {
        Text(title)
            .font(.system(size: 12, weight: .semibold))
            .foregroundColor(.widgetMuted)
    }
}

// MARK: - Timeline

struct SnapshotEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?

    /// Whether session states are recent enough to show as states.
    var statusFresh: Bool {
        WidgetRules.fresh(snapshot: snapshot, at: date)
    }
}

struct SnapshotProvider: TimelineProvider {
    func placeholder(in context: Context) -> SnapshotEntry {
        SnapshotEntry(date: Date(), snapshot: .sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (SnapshotEntry) -> Void) {
        let stored = WidgetStorage.load()
        completion(SnapshotEntry(date: Date(), snapshot: context.isPreview ? (stored ?? .sample) : stored))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SnapshotEntry>) -> Void) {
        let now = Date()
        let snapshot = WidgetStorage.load()
        // Redraw when "Running" goes stale (it turns into an age) and when
        // the next task is due (its countdown ends).
        let entries = WidgetRules.timelineDates(now: now, snapshot: snapshot).map { SnapshotEntry(date: $0, snapshot: snapshot) }
        completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(widgetStatusFreshFor))))
    }
}

extension WidgetSnapshot {
    static let sample = WidgetSnapshot(
        updatedAt: Date(),
        lastSession: WidgetSession(id: "sample", title: "Fix flaky compaction test", workspace: "openagentd", state: .running, lastMessageAt: Date()),
        inbox: [
            WidgetSession(id: "a", title: "Deploy plan for v3.31", workspace: "openagentd", state: .needsInput, lastMessageAt: Date()),
            WidgetSession(id: "b", title: "Fix flaky compaction test", workspace: "openagentd", state: .running, lastMessageAt: Date()),
            WidgetSession(id: "c", title: "Release notes", workspace: "docs", state: .idle, lastMessageAt: Date().addingTimeInterval(-7200)),
        ],
        nextTask: WidgetTask(id: "t", name: "Daily repo digest", nextFireAt: Date().addingTimeInterval(8040), lastRunOk: true)
    )
}

// MARK: - Quick start

private struct NewSessionButton: View {
    var body: some View {
        Text("+ New session")
            .font(.system(size: 12, weight: .semibold))
            .foregroundColor(.buttonText)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 7)
            .background(Capsule().fill(Color.buttonBackground))
    }
}

private struct LastSessionView: View {
    let session: WidgetSession?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let session {
                Text("Continue").font(.system(size: 11)).foregroundColor(.widgetMuted)
                Text(session.title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(.widgetText)
                    .lineLimit(2)
                HStack(spacing: 4) {
                    if let workspace = session.workspace { Text(workspace) }
                    // `.relative` reads "5 min", without "ago".
                    if let at = session.lastMessageAt { Text("· \(at, style: .relative) ago") }
                }
                .font(.system(size: 11))
                .foregroundColor(.widgetMuted)
                .lineLimit(1)
            } else {
                Text("No sessions yet")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(.widgetText)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct QuickStartView: View {
    @Environment(\.widgetFamily) private var family
    let entry: SnapshotEntry

    var body: some View {
        let last = entry.snapshot?.lastSession
        Group {
            if family == .systemSmall {
                // A small widget has a single tap target: it starts a session.
                VStack(alignment: .leading) {
                    Header(title: "OpenAgentd")
                    Spacer(minLength: 4)
                    if let workspace = last?.workspace {
                        Text("Start a session in").font(.system(size: 11)).foregroundColor(.widgetMuted)
                        Text(workspace)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundColor(.widgetText)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    NewSessionButton()
                }
                .widgetURL(AppLink.newSession(entry.snapshot))
            } else {
                VStack(alignment: .leading) {
                    Header(title: "OpenAgentd")
                    Spacer(minLength: 4)
                    Link(destination: last.map { AppLink.session($0.id, server: entry.snapshot?.server) } ?? AppLink.app) {
                        LastSessionView(session: last)
                    }
                    Spacer(minLength: 4)
                    Link(destination: AppLink.newSession(entry.snapshot)) { NewSessionButton() }
                }
            }
        }
        .widgetBackground()
    }
}

struct QuickStartWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "OpenAgentdQuickStart", provider: SnapshotProvider()) { entry in
            QuickStartView(entry: entry)
        }
        .configurationDisplayName("Quick start")
        .description("Start a new session or continue your last one.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

// MARK: - Sessions inbox

private struct InboxRow: View {
    let session: WidgetSession
    let statusFresh: Bool

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(session.title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(.widgetText)
                    .lineLimit(1)
                if let workspace = session.workspace {
                    Text(workspace).font(.system(size: 11)).foregroundColor(.widgetMuted).lineLimit(1)
                }
                if case let .needsYou(since?) = rowPill {
                    // An old snapshot: say since when it has waited.
                    Text("Waiting since \(since, style: .time)").font(.system(size: 11)).foregroundColor(.needsText).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            pill
        }
    }

    private var rowPill: WidgetPill {
        WidgetRules.pill(state: session.state, lastMessageAt: session.lastMessageAt, fresh: statusFresh)
    }

    @ViewBuilder private var pill: some View {
        switch rowPill {
        case .needsYou:
            Pill(text: "Needs you", foreground: .needsText, background: .needsBackground)
        case .running:
            Pill(text: "Running", foreground: .runningText, background: .runningBackground)
        case let .age(at):
            Text(at, style: .relative)
                .font(.system(size: 10, weight: .bold))
                .foregroundColor(.idleText)
                .multilineTextAlignment(.trailing)
                .frame(maxWidth: 64, alignment: .trailing)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(Capsule().fill(Color.idleBackground))
        case .none:
            EmptyView()
        }
    }
}

struct InboxView: View {
    let entry: SnapshotEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Link(destination: AppLink.app) {
                HStack {
                    Header(title: "Sessions")
                    Spacer()
                    if let updatedAt = entry.snapshot?.updatedAt {
                        Text("as of \(updatedAt, style: .relative) ago")
                            .font(.system(size: 11))
                            .foregroundColor(.widgetMuted)
                            .lineLimit(1)
                    }
                }
            }
            if let snapshot = entry.snapshot, !snapshot.inbox.isEmpty {
                ForEach(Array(snapshot.inbox.enumerated()), id: \.element.id) { index, session in
                    if index > 0 { Divider().overlay(Color.widgetBorder) }
                    Link(destination: AppLink.session(session.id, server: snapshot.server)) {
                        InboxRow(session: session, statusFresh: entry.statusFresh)
                    }
                }
                Spacer(minLength: 0)
            } else {
                Spacer()
                // The inbox lists recent sessions too: empty means none yet.
                Text(entry.snapshot == nil ? "Open OpenAgentd to load your sessions" : "No sessions yet")
                    .font(.system(size: 12))
                    .foregroundColor(.widgetMuted)
                    .frame(maxWidth: .infinity)
                Spacer()
            }
        }
        .widgetBackground()
    }
}

struct InboxWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "OpenAgentdInbox", provider: SnapshotProvider()) { entry in
            InboxView(entry: entry)
        }
        .configurationDisplayName("Sessions")
        .description("Your latest sessions, the ones that need you first.")
        .supportedFamilies([.systemMedium])
    }
}

// MARK: - Next task

struct NextTaskView: View {
    let entry: SnapshotEntry

    var body: some View {
        let task = entry.snapshot?.nextTask
        VStack(alignment: .leading, spacing: 2) {
            Header(title: "Next task")
            Spacer(minLength: 4)
            if let task {
                Text(task.name)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(.widgetText)
                    .lineLimit(2)
                if task.nextFireAt > entry.date {
                    // The OS counts this down without a refresh.
                    Text(task.nextFireAt, style: .relative)
                        .font(.system(size: 22, weight: .bold))
                        .foregroundColor(.widgetText)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                } else {
                    // Redrawn at its time (WidgetRules.timelineDates): the
                    // app knows the run after it once opened.
                    Text("Due")
                        .font(.system(size: 22, weight: .bold))
                        .foregroundColor(.widgetMuted)
                        .lineLimit(1)
                }
                Text(task.nextFireAt, style: .time)
                    .font(.system(size: 11))
                    .foregroundColor(.widgetMuted)
                Spacer(minLength: 4)
                if let ok = task.lastRunOk {
                    HStack(spacing: 6) {
                        Text("Last run").font(.system(size: 11)).foregroundColor(.widgetMuted)
                        if ok {
                            Pill(text: "ok", foreground: .idleText, background: .idleBackground)
                        } else {
                            Pill(text: "failed", foreground: .failedText, background: .failedBackground)
                        }
                    }
                }
            } else {
                Text(entry.snapshot == nil ? "Open OpenAgentd to load your tasks" : "No scheduled tasks")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(.widgetText)
                Spacer(minLength: 4)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .widgetURL(AppLink.scheduler(task: task?.id, server: entry.snapshot?.server))
        .widgetBackground()
    }
}

struct NextTaskWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "OpenAgentdNextTask", provider: SnapshotProvider()) { entry in
            NextTaskView(entry: entry)
        }
        .configurationDisplayName("Next task")
        .description("Your next scheduled task and how its last run went.")
        .supportedFamilies([.systemSmall])
    }
}

@main
struct OpenAgentdWidgets: WidgetBundle {
    var body: some Widget {
        QuickStartWidget()
        InboxWidget()
        NextTaskWidget()
    }
}
