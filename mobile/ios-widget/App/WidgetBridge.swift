// Called from the Rust shell (`mobile/src-tauri/src/widgets.rs`) with a
// validated snapshot. Stores it in the App Group and asks WidgetKit to
// redraw; an empty string deletes it. Compiled into the app target by
// `scripts/patch-ios-widget.sh`.

import Foundation
import UIKit
import WidgetKit

/// Re-stamps the stored snapshot's "as of" as the app goes to the
/// background, natively: the page's own push at that moment may not run
/// before iOS suspends it.
private enum BackgroundStamp {
    static var observer: NSObjectProtocol?

    static func install() {
        guard observer == nil else { return }
        observer = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { _ in
            guard let data = WidgetStorage.loadData(), let stamped = WidgetStorage.restamped(data, now: Date()),
                  WidgetStorage.save(stamped)
            else { return }
            WidgetCenter.shared.reloadAllTimelines()
        }
    }
}

@_cdecl("openagentd_widget_write")
public func openagentdWidgetWrite(_ json: UnsafePointer<CChar>) -> Bool {
    guard WidgetStorage.save(Data(String(cString: json).utf8)) else { return false }
    WidgetCenter.shared.reloadAllTimelines()
    DispatchQueue.main.async { BackgroundStamp.install() }
    return true
}
