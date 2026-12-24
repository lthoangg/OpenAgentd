// Pre-paint theme application. Keep in sync with web/src/lib/theme.ts.
(function () {
  try {
    // Rust injects these as webview globals on every document load, so they
    // survive reloads even though the SPA router drops the query params. The
    // params remain the fallback for browser/dev builds.
    var appId = window.__OAD_APP_ID__
      || new URLSearchParams(window.location.search).get('oa-app-id');
    var windowId = window.__OAD_WINDOW_ID__
      || new URLSearchParams(window.location.search).get('oa-window-id');
    if (appId) document.documentElement.dataset.openagentdAppId = appId;
    if (windowId) document.documentElement.dataset.openagentdWindowId = windowId;
    var storageKey = appId && windowId
      ? 'oa-theme:' + appId + ':' + windowId
      : appId ? 'oa-theme:' + appId : 'oa-theme';
    var stored = localStorage.getItem(storageKey);
    // A new desktop window opens with the pick of the window it came from
    // (window.rs injects __OAD_OPENER_THEME__) until it has one of its own.
    var opener = window.__OAD_OPENER_THEME__;
    var pref = stored === 'light' || stored === 'dark' || stored === 'system'
      ? stored
      : opener === 'light' || opener === 'dark' ? opener : 'system';
    var resolved = pref === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : pref;
    var root = document.documentElement;
    root.classList.toggle('dark', resolved === 'dark');
    root.classList.toggle('light', resolved === 'light');
    // A theme picked in Settings → Appearance (web/src/lib/custom-theme.ts):
    // its set for this mode, checked the same way before it reaches the page.
    try {
      var custom = JSON.parse(localStorage.getItem('oa.customTheme.v1') || 'null');
      var set = custom && custom[resolved];
      if (set && (set.tokens || set.wash)) {
        var token = /^--[a-z0-9-]{1,60}$/;
        var color = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i;
        var set_ = [];
        if (set.tokens) {
          for (var key in set.tokens) {
            var value = set.tokens[key];
            if (token.test(key) && typeof value === 'string' && color.test(value.trim())) {
              root.style.setProperty(key, value.trim());
              set_.push(key);
            }
          }
        }
        var wash = set.wash;
        if (wash && Array.isArray(wash.stops) && wash.stops.length >= 2 && wash.stops.length <= 4 && typeof wash.strength === 'number' && isFinite(wash.strength)) {
          var alpha = Math.max(0.02, Math.min(0.3, 0.18 * wash.strength));
          var parts = [];
          for (var i = 0; i < wash.stops.length; i++) {
            var stop = wash.stops[i];
            if (!Array.isArray(stop) || stop.length < 3 || typeof stop[0] !== 'number' || typeof stop[1] !== 'number' || typeof stop[2] !== 'number') {
              parts = null;
              break;
            }
            parts.push('rgba(' + (stop[0] | 0) + ', ' + (stop[1] | 0) + ', ' + (stop[2] | 0) + ', ' + alpha.toFixed(3) + ')');
          }
          if (parts) {
            root.style.setProperty('--theme-wash', 'linear-gradient(135deg, ' + parts.join(', ') + ')');
            set_.push('--theme-wash');
            root.dataset.themeWash = '';
            var drifting = custom && typeof custom.drift === 'boolean' ? custom.drift : wash.drift === true;
            if (drifting) {
              root.dataset.themeDrift = '';
              var rawSpeed = custom && typeof custom.driftSpeed === 'number' && isFinite(custom.driftSpeed) ? custom.driftSpeed : 1;
              var speed = Math.max(0.25, Math.min(3.0, rawSpeed));
              if (speed !== 1) {
                root.style.setProperty('--motion-drift', Math.round(20000 / speed) + 'ms');
                set_.push('--motion-drift');
              }
            }
          }
        }
        // So the app can take them off again (custom-theme.ts).
        if (set_.length > 0) root.dataset.themeTokens = set_.join(' ');
      }
    } catch (_e) {
      // An unreadable choice: the app's own colours.
    }
  } catch (_e) {
    // Fall back to light (the canonical default in index.css).
    document.documentElement.classList.add('light');
  }
  // Text size (stores/useDisplayPrefsStore.ts): set before paint so the first
  // frame already has the right type scale. Unknown values keep the default.
  try {
    var prefs = JSON.parse(localStorage.getItem('oa.display.v1') || 'null');
    var size = prefs && prefs.state && prefs.state.textSize;
    if (size === 'compact' || size === 'default' || size === 'large') {
      document.documentElement.dataset.textSize = size;
    }
  } catch (_e) {
    // Unreadable prefs: Default text size.
  }
  // Linux desktop app: the desktop's interface font, which window.rs reads
  // from GTK because WebKitGTK does not give it to system-ui. It goes first
  // in --font-ui (styles/tokens.css). A name that could leave the CSS string
  // is ignored; the stack's named desktop fonts take over.
  try {
    var desktopFont = window.__OAD_DESKTOP_FONT__;
    if (typeof desktopFont === 'string' && /^[\p{L}\p{N} .+&()'_-]{1,100}$/u.test(desktopFont)) {
      document.documentElement.style.setProperty('--font-desktop', '"' + desktopFont + '"');
    }
  } catch (_e) {
    // No desktop font: the stack's own order.
  }
})();
