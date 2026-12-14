// The actions a Needs you notification offers (Shared/NotificationActions.swift).
// Run by run-swift-checks.sh.

import Foundation
import UserNotifications

enum NotificationActionChecks {
    static func run(_ check: (Bool, String) -> Void) {
        let ask = NotificationActions.spec(question: "q1", options: ["Yes", "No"], plan: nil, showsText: true)
        check(ask?.actions.map(\.id) == ["answer:0", "answer:1", "open"], "a question's options, then Open")
        check(ask?.actions.map(\.title) == ["Yes", "No", "Open"], "the options are the labels")
        check(ask?.userInfo == ["q": "q1"] && ask?.options == ["Yes", "No"], "the app learns the question and its options")
        check(ask?.category.hasPrefix("oa.ask.") == true, "one category per set of options")
        let same = NotificationActions.spec(question: "q2", options: ["Yes", "No"], plan: nil, showsText: true)
        let other = NotificationActions.spec(question: "q2", options: ["No", "Yes"], plan: nil, showsText: true)
        check(ask?.category == same?.category && ask?.category != other?.category, "the category follows the labels")

        // Show Previews off: the labels are preview text, so no options.
        check(NotificationActions.spec(question: "q1", options: ["Yes", "No"], plan: nil, showsText: false) == nil, "previews off: a plain tap")
        let plan = NotificationActions.spec(question: "q3", options: nil, plan: true, showsText: false)
        check(plan?.category == NotificationActions.planCategory && plan?.actions.map(\.title) == ["Review plan"], "a plan: Review plan, whatever the setting")
        check(NotificationActions.spec(question: nil, options: ["Yes"], plan: nil, showsText: true) == nil, "no question: a plain tap")
        check(NotificationActions.spec(question: "q1", options: [], plan: false, showsText: true) == nil, "no options: a plain tap")
        check(NotificationActions.spec(question: "q1", options: ["a", "b", "c", "d", "e"], plan: nil, showsText: true)?.options.count == 4, "four options at most")

        check(NotificationActions.answer(action: "answer:1", options: ["Yes", "No"]) == "No", "an action reads back into its option")
        for action in ["answer:2", "answer:-1", "answer:x", "open", "review", UNNotificationDefaultActionIdentifier] {
            check(NotificationActions.answer(action: action, options: ["Yes", "No"]) == nil, "\(action) answers nothing")
        }

        // The newest set of options is added; past the cap older ones go,
        // and categories that are not this app's options are kept.
        var existing = (0..<20).map { UNNotificationCategory(identifier: "oa.ask.\($0)", actions: [], intentIdentifiers: [], options: []) }
        existing.append(UNNotificationCategory(identifier: "plugin", actions: [], intentIdentifiers: [], options: []))
        existing.append(UNNotificationCategory(identifier: NotificationActions.planCategory, actions: [], intentIdentifiers: [], options: []))
        let merged = NotificationActions.merged(existing, adding: ask!)
        let ids = merged.map(\.identifier)
        check(ids.first == ask!.category, "the new category is registered")
        check(ids.filter { $0.hasPrefix("oa.ask.") }.count == NotificationActions.keptCategories, "option categories are capped")
        check(ids.contains("plugin") && ids.contains(NotificationActions.planCategory), "other categories stay")
        check(merged.first?.actions.allSatisfy { $0.options.contains(.foreground) } == true, "every action opens the app")
        print("notification action checks: passed")
    }
}
