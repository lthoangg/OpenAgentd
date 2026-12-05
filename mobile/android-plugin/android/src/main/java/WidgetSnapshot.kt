// Home-screen widget snapshot: what the app last knew, saved by the web UI
// through `ShellPlugin.updateWidgets` and read by the AppWidget providers in
// Widgets.kt. Same JSON shape as `mobile/src-tauri/src/widgets.rs`.

package app.openagentd.shell

import android.content.Context
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

internal data class WidgetSession(
    val id: String,
    val title: String,
    val workspace: String?,
    /** "needs_input", "running" or "idle". */
    val state: String,
    val lastMessageAt: Long?,
    /** The folder's path on its server, on the last session only (Quick start's New session). */
    val path: String? = null,
)

internal data class WidgetTask(
    val id: String,
    val name: String,
    val nextFireAt: Long,
    val lastRunOk: Boolean?,
)

internal data class WidgetSnapshot(
    val updatedAt: Long,
    val lastSession: WidgetSession?,
    val inbox: List<WidgetSession>,
    val nextTask: WidgetTask?,
    /** The app's opaque token for the server these sessions are on. */
    val server: String?,
)

internal object WidgetStore {
    private const val PREFS = "openagentd_widgets"
    private const val KEY = "snapshot"

    /** An empty string deletes it: the server the widgets showed is gone. */
    fun save(context: Context, json: String) {
        // commit, not apply: the providers read it right after this returns.
        val edit = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (json.isEmpty()) edit.remove(KEY) else edit.putString(KEY, json)
        edit.commit()
    }

    private fun raw(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)

    fun load(context: Context): WidgetSnapshot? {
        val json = raw(context) ?: return null
        return try {
            parse(JSONObject(json))
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Move "as of" to now as the app leaves: it showed this until then, and
     * the page's own push at that moment may not run. False with nothing stored.
     */
    fun restamp(context: Context, now: Long): Boolean {
        val root = raw(context)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return false
        val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
        save(context, root.put("updatedAt", format.format(Date(now))).toString())
        return true
    }

    /**
     * A push about `session` (`kind`: needs_you, done or failed) changes that
     * row's state, and a row that needs you moves first. Only a session the
     * widgets already show: a push from another computer must not add a row
     * filed under this server's token. True when something changed.
     */
    fun mark(context: Context, session: String, kind: String): Boolean {
        val state = when (kind) {
            "needs_you" -> "needs_input"
            "done", "failed" -> "idle"
            else -> return false
        }
        val root = raw(context)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return false
        var changed = false
        fun mark(row: JSONObject?): Boolean {
            if (row == null || row.optString("id") != session) return false
            if (row.optString("state") != state) changed = true
            row.put("state", state)
            return true
        }
        mark(root.optJSONObject("lastSession"))
        val inbox = root.optJSONArray("inbox")
        if (inbox != null) {
            val rows = (0 until inbox.length()).mapNotNull { inbox.optJSONObject(it) }
            val hit = rows.indexOfFirst { mark(it) }
            if (hit >= 0 && state == "needs_input") {
                val ordered = listOf(rows[hit]) + rows.filterIndexed { index, _ -> index != hit }
                root.put("inbox", org.json.JSONArray(ordered))
            }
        }
        if (changed) save(context, root.toString())
        return changed
    }

    private fun parse(root: JSONObject): WidgetSnapshot {
        val inbox = root.optJSONArray("inbox")
        return WidgetSnapshot(
            // A time that does not parse is no snapshot (as on iOS), not 1970:
            // "as of 20000d ago" over rows of unknown age helps nobody.
            updatedAt = parseIsoMillis(root.optString("updatedAt")) ?: throw IllegalArgumentException("Bad updatedAt"),
            lastSession = root.optJSONObject("lastSession")?.let(::parseSession),
            inbox = (0 until (inbox?.length() ?: 0)).mapNotNull { inbox?.optJSONObject(it)?.let(::parseSession) },
            nextTask = root.optJSONObject("nextTask")?.let(::parseTask),
            server = root.optStringOrNull("server"),
        )
    }

    private fun parseSession(item: JSONObject) = WidgetSession(
        id = item.getString("id"),
        title = item.optString("title"),
        workspace = item.optStringOrNull("workspace"),
        state = item.optString("state", "idle"),
        lastMessageAt = parseIsoMillis(item.optStringOrNull("lastMessageAt")),
        path = item.optStringOrNull("path"),
    )

    private fun parseTask(item: JSONObject): WidgetTask? {
        val fireAt = parseIsoMillis(item.optStringOrNull("nextFireAt")) ?: return null
        return WidgetTask(
            id = item.getString("id"),
            name = item.optString("name"),
            nextFireAt = fireAt,
            lastRunOk = if (item.isNull("lastRunOk") || !item.has("lastRunOk")) null else item.getBoolean("lastRunOk"),
        )
    }

    private fun JSONObject.optStringOrNull(name: String): String? =
        if (isNull(name) || !has(name)) null else optString(name)

    private val ISO = Regex(
        """^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$""",
    )

    /**
     * Epoch millis of an ISO 8601 timestamp; null when it does not parse.
     * Hand-rolled because java.time needs API 26 and the app supports 24.
     * A timestamp without an offset is UTC, as the server writes them.
     */
    fun parseIsoMillis(value: String?): Long? {
        val match = ISO.matchEntire(value?.trim() ?: return null) ?: return null
        val g = match.groupValues
        val calendar = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            clear()
            set(g[1].toInt(), g[2].toInt() - 1, g[3].toInt(), g[4].toInt(), g[5].toInt(), g[6].toInt())
        }
        val millis = g[7].padEnd(3, '0').take(3).toInt()
        val zone = g[8]
        val offsetMinutes = if (zone.isEmpty() || zone == "Z") {
            0
        } else {
            val digits = zone.substring(1).replace(":", "")
            val minutes = digits.substring(0, 2).toInt() * 60 + digits.substring(2, 4).toInt()
            if (zone[0] == '-') -minutes else minutes
        }
        return calendar.timeInMillis + millis - offsetMinutes * 60_000L
    }
}
