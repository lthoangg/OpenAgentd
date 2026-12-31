// The status bar tap, for the Rust shell (`mobile/src-tauri/src/status_bar_tap.rs`).
// Compiled into the app target by `scripts/patch-ios-widget.sh` (every Swift
// file in ios-widget/App is).
//
// iOS scrolls a page's main scroll view when the status bar is tapped, but
// this app scrolls inside elements, so the tap did nothing. The system asks
// one scroll view about the tap, and in a WKWebView app that is the web
// view's own scroll view; its content never scrolls, so the tap left no
// trace and the page never heard of it. This installs a forwarding proxy on
// that scroll view's delegate: every message still goes to the web view's
// delegate unchanged, except the one question the tap needs,
// `scrollViewShouldScrollToTop`. Answering false keeps the web view still
// (the page scrolls inside, not the web view) and tells the shell the tap
// happened; the shell emits `status-bar-tap`, and the page
// (`web/src/lib/page/status-bar-scroll.ts`) takes the topmost visible scroller
// to its start. Nothing here moves or touches anything on screen.

import UIKit
import WebKit

/// The web view's scroll view delegate, forwarded unchanged, that answers
/// the status bar tap question itself.
private final class StatusBarTapDelegateProxy: NSObject, UIScrollViewDelegate {
    /// The one delegate question this proxy answers; the rest are forwarded.
    static let shouldScrollToTop = Selector(("scrollViewShouldScrollToTop:"))

    /// The web view's own delegate, which keeps every other message.
    weak var original: UIScrollViewDelegate?
    /// Called on the status bar tap, on the main thread.
    var onStatusBarTap: (() -> Void)?

    override func responds(to selector: Selector) -> Bool {
        if selector == Self.shouldScrollToTop { return true }
        return original?.responds(to: selector) ?? super.responds(to: selector)
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        // The tap question is answered here; everything else is the
        // original delegate's.
        if aSelector == Self.shouldScrollToTop { return nil }
        return original
    }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        onStatusBarTap?()
        // The web view itself must not scroll: the page scrolls inside,
        // and moving the web view would shift the whole page.
        return false
    }
}

private final class StatusBarTapBridge {
    static let shared = StatusBarTapBridge()

    /// Told after each status bar tap (a C function; the shell emits).
    var onStatusBarTap: (@convention(c) () -> Void)?

    private var proxy: StatusBarTapDelegateProxy?
    /// The window is created by the shell around this call; a few tries
    /// cover the page's WebView arriving a beat later.
    private var attempts = 0
    private static let maxAttempts = 40

    func install() {
        attempt()
    }

    private func attempt() {
        if proxy != nil { return }
        guard let window = keyWindow(), let webView = findWebView(in: window) else {
            attempts += 1
            if attempts < Self.maxAttempts {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
                    self?.attempt()
                }
            }
            return
        }
        // The web view's scroll view is the one the tap is asked of in this
        // app; keep it able to be asked, and let the proxy answer.
        webView.scrollView.scrollsToTop = true
        let proxy = StatusBarTapDelegateProxy()
        proxy.original = webView.scrollView.delegate
        proxy.onStatusBarTap = { [weak self] in self?.onStatusBarTap?() }
        webView.scrollView.delegate = proxy
        self.proxy = proxy
    }

    private func keyWindow() -> UIWindow? {
        for scene in UIApplication.shared.connectedScenes {
            guard let scene = scene as? UIWindowScene else { continue }
            if let window = scene.windows.first(where: { $0.isKeyWindow }) { return window }
        }
        return nil
    }

    private func findWebView(in view: UIView) -> WKWebView? {
        if let webView = view as? WKWebView { return webView }
        for subview in view.subviews {
            if let found = findWebView(in: subview) { return found }
        }
        return nil
    }
}

/// Stores the tap callback and starts catching taps. Call once at launch.
/// `onStatusBarTap` is called on the main thread after each status bar tap.
@_cdecl("openagentd_status_bar_tap_install")
public func openagentdStatusBarTapInstall(_ onStatusBarTap: (@convention(c) () -> Void)?) {
    StatusBarTapBridge.shared.onStatusBarTap = onStatusBarTap
    // Synchronously during launch, like the notification taps bridge.
    if Thread.isMainThread {
        StatusBarTapBridge.shared.install()
    } else {
        DispatchQueue.main.async { StatusBarTapBridge.shared.install() }
    }
}
