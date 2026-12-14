// The actions a Needs you notification offers, from the `ask` its letter
// carries: a plain question's options, or "Review plan" for a plan waiting
// for review. Every action opens the app (`.foreground`, which also needs
// the phone unlocked): the app sends a chosen answer over its own signed-in
// connection, and only to the question the letter named
// (`web/src/lib/notification-answer.ts`). Nothing is answered from here.
//
// An option's label is preview text: with Show Previews off the options are
// left out, so a locked phone shows no more than the setting allows. "Review
// plan" says nothing about the plan and stays.
//
// iOS shows a notification's actions from its category, and categories hold
// fixed titles, so each set of options gets a category of its own, named
// after the labels. The Notification Service Extension registers it before
// the notification shows, and keeps only a few of them. In `Shared/`: the
// app reads an action back into an answer with the same rules.

import Foundation
import UserNotifications

enum NotificationActions {
    /// Every category this app registers starts with this.
    static let prefix = "oa."
    static let planCategory = "oa.plan"
    /// Option categories kept registered; past this the others go.
    static let keptCategories = 12
    static let reviewAction = "review"
    static let openAction = "open"

    struct Spec: Equatable {
        let category: String
        /// (identifier, title), in the order they show.
        let actions: [Action]
        /// What the app needs to turn an action back into an answer.
        let userInfo: [String: String]
        let options: [String]
    }

    struct Action: Equatable {
        let id: String
        let title: String
    }

    /// The answer an action picks: `answer:<index>` into `options`.
    static func answer(action: String, options: [String]) -> String? {
        guard action.hasPrefix("answer:"), let i = Int(action.dropFirst("answer:".count)), options.indices.contains(i) else {
            return nil
        }
        return options[i]
    }

    /// The category for this notification, or nil for a plain tap.
    static func spec(question: String?, options: [String]?, plan: Bool?, showsText: Bool) -> Spec? {
        guard let question, !question.isEmpty else { return nil }
        if plan == true {
            return Spec(
                category: planCategory, actions: [Action(id: reviewAction, title: "Review plan")],
                userInfo: ["q": question], options: []
            )
        }
        let options = Array((options ?? []).prefix(4))
        guard showsText, !options.isEmpty else { return nil }
        var actions = options.enumerated().map { Action(id: "answer:\($0.offset)", title: $0.element) }
        actions.append(Action(id: openAction, title: "Open"))
        return Spec(category: prefix + "ask." + digest(options), actions: actions, userInfo: ["q": question], options: options)
    }

    /// A short stable name for a set of labels (FNV-1a over their UTF-8).
    static func digest(_ labels: [String]) -> String {
        var h: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in labels.joined(separator: "\u{1f}").utf8 {
            h ^= UInt64(byte)
            h = h &* 0x0000_0100_0000_01b3
        }
        return String(h, radix: 16)
    }

    /// The registered categories with `spec`'s added, and this app's other
    /// option categories past `keptCategories` dropped. Categories of the
    /// notification plugin are kept as they are.
    static func merged(_ existing: [UNNotificationCategory], adding spec: Spec) -> [UNNotificationCategory] {
        let actions = spec.actions.map { UNNotificationAction(identifier: $0.id, title: $0.title, options: [.foreground]) }
        let new = UNNotificationCategory(identifier: spec.category, actions: actions, intentIdentifiers: [], options: [])
        var kept: [UNNotificationCategory] = [new]
        var ours = 0
        for category in existing where category.identifier != spec.category {
            if category.identifier.hasPrefix(prefix + "ask.") {
                ours += 1
                if ours >= keptCategories { continue }
            }
            kept.append(category)
        }
        return kept
    }
}
