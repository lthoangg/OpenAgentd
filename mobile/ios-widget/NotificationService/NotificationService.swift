// The Notification Service Extension: replaces a push's placeholder text
// ("OpenAgentd", "New activity") with the text of the end-to-end encrypted
// letter it carries. Added to the Xcode project by
// `scripts/patch-ios-widget.sh`.
//
// It reads, from storage shared with the app (the App Group):
// * the box seed, a Keychain item in the App Group's access group, readable
//   after first unlock (`ios-widget/App/KeychainBridge.swift`);
// * `cloud-push.json`: the account id, this phone's device id, and the box
//   keys of the computers in its verified roster. Not secret.
// A letter that does not open keeps the placeholder; nothing is logged.
//
// A letter about a session the home-screen widgets show also updates that
// row (Needs you, or no longer running), so the widgets do not wait for the
// app to be opened. Only the state changes: no text, whatever the previews
// setting, and never a row for a session the widgets do not already show.

import Foundation
import Security
import UserNotifications
import WidgetKit

final class NotificationService: UNNotificationServiceExtension {
    private var handler: ((UNNotificationContent) -> Void)?
    private var content: UNMutableNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        handler = contentHandler
        let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        self.content = content
        let info = request.content.userInfo
        // Only a letter that opens says which session and computer a tap
        // goes to; a push that names them in plain text is not believed.
        content.userInfo.removeValue(forKey: "session")
        content.userInfo.removeValue(forKey: "sender")
        content.userInfo.removeValue(forKey: "q")
        content.userInfo.removeValue(forKey: "options")
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            var actions: NotificationActions.Spec?
            if let opened = Self.open(info), let text = LetterOpener.text(opened.json) {
                // Show Previews off: the placeholder stays, the tap still
                // opens the session (PreviewPolicy.swift).
                let fill = PreviewPolicy.fill(
                    title: text.title, body: text.body, session: text.session, sender: opened.sender,
                    setting: settings.showPreviewsSetting
                )
                if let shown = fill.text {
                    content.title = String(shown.title.prefix(120))
                    content.body = String(shown.body.prefix(600))
                }
                if let route = fill.route {
                    content.threadIdentifier = route.session
                    content.userInfo["session"] = route.session
                    content.userInfo["sender"] = route.sender
                    Self.updateWidgets(session: route.session, kind: opened.kind)
                    // A question's answers, or Review plan, as actions that
                    // open the app (NotificationActions.swift).
                    actions = NotificationActions.spec(
                        question: text.ask?.q, options: text.ask?.options, plan: text.ask?.plan,
                        showsText: fill.text != nil
                    )
                }
                content.userInfo.removeValue(forKey: "l")
            }
            guard let actions else {
                contentHandler(content)
                return
            }
            content.categoryIdentifier = actions.category
            for (key, value) in actions.userInfo { content.userInfo[key] = value }
            if !actions.options.isEmpty { content.userInfo["options"] = actions.options }
            let center = UNUserNotificationCenter.current()
            center.getNotificationCategories { existing in
                center.setNotificationCategories(Set(NotificationActions.merged(Array(existing), adding: actions)))
                // Read back, so the category is registered before the
                // notification that names it shows.
                center.getNotificationCategories { _ in contentHandler(content) }
            }
        }
    }

    override func serviceExtensionTimeWillExpire() {
        if let handler = handler, let content = content { handler(content) }
    }

    private static func updateWidgets(session: String, kind: String) {
        guard let data = WidgetStorage.loadData(),
              let patched = WidgetStorage.marking(data, session: session, kind: kind),
              WidgetStorage.save(patched)
        else { return }
        WidgetCenter.shared.reloadAllTimelines()
    }

    private struct Context: Decodable {
        let account_id: String
        let me: String
        let senders: [String: String]
    }

    static func appGroup() -> String? {
        if let g = Bundle.main.infoDictionary?["OAWidgetAppGroup"] as? String, !g.isEmpty, !g.contains("$(") { return g }
        return nil
    }

    private static func open(_ info: [AnyHashable: Any]) -> LetterOpener.Opened? {
        guard let l = info["l"] as? String, let sealed = LetterOpener.fromB64(l),
              let group = appGroup(),
              let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
              let data = try? Data(contentsOf: dir.appendingPathComponent("cloud-push.json")),
              let ctx = try? JSONDecoder().decode(Context.self, from: data),
              let seed = boxSeed(group: group)
        else { return nil }
        var senders: [String: Data] = [:]
        for (id, box) in ctx.senders { if let b = LetterOpener.fromB64(box) { senders[id] = b } }
        return LetterOpener.open(
            sealed: sealed, recipientBoxSeed: seed, recipientID: ctx.me, accountID: ctx.account_id, senders: senders
        )
    }

    private static func boxSeed(group: String) -> Data? {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "dev.openagentd.cloud",
            kSecAttrAccount as String: "box",
            kSecAttrAccessGroup as String: group,
            kSecUseDataProtectionKeychain as String: true,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data, let text = String(data: data, encoding: .utf8)
        else { return nil }
        return LetterOpener.fromB64(text)
    }
}
