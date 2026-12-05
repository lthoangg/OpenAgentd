// Home-screen widgets: Quick start (small), Sessions inbox (medium) and Next
// task (small). They draw the snapshot WidgetStore holds and open the app
// through its `openagentd://` deep links; they never talk to the server.

package app.openagentd.shell

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.text.format.DateUtils
import android.view.View
import android.widget.RemoteViews

/**
 * After this long, "Running" may be over: show a plain age instead. "Needs
 * you" stays until answered, with the time it has waited since.
 */
private const val STATUS_FRESH_MS = 30 * 60_000L
private const val SCHEME = "openagentd"

internal object Widgets {
    private val providers = listOf(
        QuickStartWidget::class.java,
        InboxWidget::class.java,
        NextTaskWidget::class.java,
    )

    /** Redraw every placed OpenAgentd widget from the stored snapshot. */
    fun refreshAll(context: Context) {
        val manager = AppWidgetManager.getInstance(context)
        for (provider in providers) {
            val ids = manager.getAppWidgetIds(ComponentName(context, provider))
            if (ids.isEmpty()) continue
            val update = Intent(context, provider)
                .setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
            context.sendBroadcast(update)
        }
    }

    fun link(context: Context, url: String, requestCode: Int): PendingIntent {
        val intent = Intent(context, WidgetLinkActivity::class.java)
            .setData(Uri.parse(url))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * A session's link, naming the server it is on by the app's opaque token
     * (`?srv=`, never an address) so a tap opens it there.
     */
    fun sessionUrl(id: String, server: String?) =
        "$SCHEME://session/${Uri.encode(id)}" + (server?.let { "?srv=${Uri.encode(it)}" } ?: "")

    /** "New session" in the folder Quick start names (`path`, on `server`). */
    fun newSessionUrl(path: String?, server: String?) =
        if (path == null) "$SCHEME://new"
        else "$SCHEME://new?workspace=${Uri.encode(path)}" + (server?.let { "&srv=${Uri.encode(it)}" } ?: "")
    fun appUrl() = "$SCHEME://session"
    fun schedulerUrl(taskId: String?, server: String?) =
        if (taskId == null) "$SCHEME://scheduler"
        else "$SCHEME://scheduler?task=${Uri.encode(taskId)}" + (server?.let { "&srv=${Uri.encode(it)}" } ?: "")

    /**
     * Redraw Next task when its task is due, so it stops counting down to a
     * time that has passed. Inexact: no exact-alarm permission is needed.
     */
    fun redrawNextTaskAt(context: Context, at: Long?) {
        val alarms = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val manager = AppWidgetManager.getInstance(context)
        val ids = manager.getAppWidgetIds(ComponentName(context, NextTaskWidget::class.java))
        val update = Intent(context, NextTaskWidget::class.java)
            .setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
        val pending = PendingIntent.getBroadcast(
            context, 0, update, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        if (at == null || at <= System.currentTimeMillis() || ids.isEmpty()) {
            alarms.cancel(pending)
        } else {
            alarms.set(AlarmManager.RTC, at, pending)
        }
    }

    /** "now", "5m", "2h", "3d". */
    fun age(now: Long, at: Long?): String {
        if (at == null) return ""
        val minutes = ((now - at) / 60_000L).coerceAtLeast(0)
        return when {
            minutes < 1 -> "now"
            minutes < 60 -> "${minutes}m"
            minutes < 24 * 60 -> "${minutes / 60}h"
            else -> "${minutes / (24 * 60)}d"
        }
    }

    fun asOf(context: Context, now: Long, updatedAt: Long): String {
        val age = age(now, updatedAt)
        return if (age == "now") context.getString(R.string.openagentd_widget_as_of_now)
        else context.getString(R.string.openagentd_widget_as_of, age)
    }

    /** A request code unique to one widget instance and one tap target. */
    fun requestCode(widgetId: Int, slot: Int) = widgetId * 16 + slot

    /**
     * A pill's text colour, by resource. Android 12 and later resolve it in
     * the launcher, so it follows dark mode with the pill's background;
     * before that it is fixed until the next redraw.
     */
    fun pillTextColor(context: Context, views: RemoteViews, viewId: Int, colorRes: Int) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            views.setColor(viewId, "setTextColor", colorRes)
        } else {
            views.setTextColor(viewId, context.getColor(colorRes))
        }
    }
}

class QuickStartWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val snapshot = WidgetStore.load(context)
        val now = System.currentTimeMillis()
        for (id in ids) {
            val views = RemoteViews(context.packageName, R.layout.openagentd_widget_quick)
            val last = snapshot?.lastSession
            if (last != null) {
                views.setTextViewText(R.id.openagentd_widget_quick_title, last.title)
                val meta = listOfNotNull(last.workspace, Widgets.age(now, last.lastMessageAt).ifEmpty { null })
                views.setTextViewText(R.id.openagentd_widget_quick_meta, meta.joinToString(" · "))
                views.setViewVisibility(R.id.openagentd_widget_quick_label, View.VISIBLE)
                views.setOnClickPendingIntent(
                    R.id.openagentd_widget_quick_last,
                    Widgets.link(context, Widgets.sessionUrl(last.id, snapshot?.server), Widgets.requestCode(id, 0)),
                )
            } else {
                views.setTextViewText(R.id.openagentd_widget_quick_title, context.getString(R.string.openagentd_widget_no_sessions))
                views.setTextViewText(R.id.openagentd_widget_quick_meta, "")
                views.setViewVisibility(R.id.openagentd_widget_quick_label, View.GONE)
                views.setOnClickPendingIntent(
                    R.id.openagentd_widget_quick_last,
                    Widgets.link(context, Widgets.appUrl(), Widgets.requestCode(id, 0)),
                )
            }
            views.setOnClickPendingIntent(
                R.id.openagentd_widget_quick_new,
                Widgets.link(context, Widgets.newSessionUrl(snapshot?.lastSession?.path, snapshot?.server), Widgets.requestCode(id, 1)),
            )
            manager.updateAppWidget(id, views)
        }
    }
}

class InboxWidget : AppWidgetProvider() {
    private val rows = listOf(
        Row(R.id.openagentd_widget_inbox_row0, null, R.id.openagentd_widget_inbox_title0, R.id.openagentd_widget_inbox_meta0, R.id.openagentd_widget_inbox_pill0),
        Row(R.id.openagentd_widget_inbox_row1, R.id.openagentd_widget_inbox_divider1, R.id.openagentd_widget_inbox_title1, R.id.openagentd_widget_inbox_meta1, R.id.openagentd_widget_inbox_pill1),
        Row(R.id.openagentd_widget_inbox_row2, R.id.openagentd_widget_inbox_divider2, R.id.openagentd_widget_inbox_title2, R.id.openagentd_widget_inbox_meta2, R.id.openagentd_widget_inbox_pill2),
    )

    private data class Row(val row: Int, val divider: Int?, val title: Int, val meta: Int, val pill: Int)

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val snapshot = WidgetStore.load(context)
        val now = System.currentTimeMillis()
        val fresh = snapshot != null && now - snapshot.updatedAt < STATUS_FRESH_MS
        for (id in ids) {
            val views = RemoteViews(context.packageName, R.layout.openagentd_widget_inbox)
            views.setTextViewText(
                R.id.openagentd_widget_inbox_as_of,
                if (snapshot == null) "" else Widgets.asOf(context, now, snapshot.updatedAt),
            )
            views.setOnClickPendingIntent(
                R.id.openagentd_widget_inbox_header,
                Widgets.link(context, Widgets.appUrl(), Widgets.requestCode(id, 0)),
            )
            val sessions = snapshot?.inbox.orEmpty()
            views.setViewVisibility(R.id.openagentd_widget_inbox_empty, if (sessions.isEmpty()) View.VISIBLE else View.GONE)
            // Before the app has saved anything, "Nothing needs you" would be a guess.
            views.setTextViewText(
                R.id.openagentd_widget_inbox_empty,
                context.getString(if (snapshot == null) R.string.openagentd_widget_inbox_unloaded else R.string.openagentd_widget_inbox_empty),
            )
            rows.forEachIndexed { index, row ->
                val session = sessions.getOrNull(index)
                row.divider?.let { views.setViewVisibility(it, if (session == null) View.GONE else View.VISIBLE) }
                if (session == null) {
                    views.setViewVisibility(row.row, View.GONE)
                    return@forEachIndexed
                }
                views.setViewVisibility(row.row, View.VISIBLE)
                views.setTextViewText(row.title, session.title)
                // An old snapshot: say since when the question has waited.
                val waiting = if (!fresh && session.state == "needs_input" && session.lastMessageAt != null) {
                    context.getString(
                        R.string.openagentd_widget_waiting_since,
                        DateUtils.formatDateTime(context, session.lastMessageAt, DateUtils.FORMAT_SHOW_TIME),
                    )
                } else {
                    null
                }
                views.setTextViewText(row.meta, listOfNotNull(session.workspace, waiting).joinToString(" · "))
                val (label, background, textColor) = when {
                    session.state == "needs_input" ->
                        Triple(context.getString(R.string.openagentd_widget_needs_you), R.drawable.openagentd_widget_pill_needs, R.color.openagentd_widget_needs_text)
                    fresh && session.state == "running" ->
                        Triple(context.getString(R.string.openagentd_widget_running), R.drawable.openagentd_widget_pill_running, R.color.openagentd_widget_running_text)
                    else -> Triple(Widgets.age(now, session.lastMessageAt), R.drawable.openagentd_widget_pill_idle, R.color.openagentd_widget_idle_text)
                }
                views.setTextViewText(row.pill, label)
                // No time to age by: no empty pill.
                views.setViewVisibility(row.pill, if (label.isEmpty()) View.GONE else View.VISIBLE)
                views.setInt(row.pill, "setBackgroundResource", background)
                Widgets.pillTextColor(context, views, row.pill, textColor)
                views.setOnClickPendingIntent(
                    row.row,
                    Widgets.link(context, Widgets.sessionUrl(session.id, snapshot?.server), Widgets.requestCode(id, index + 1)),
                )
            }
            manager.updateAppWidget(id, views)
        }
    }
}

class NextTaskWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val snapshot = WidgetStore.load(context)
        val task = snapshot?.nextTask
        val now = System.currentTimeMillis()
        for (id in ids) {
            val views = RemoteViews(context.packageName, R.layout.openagentd_widget_task)
            if (task == null) {
                views.setTextViewText(
                    R.id.openagentd_widget_task_name,
                    context.getString(if (snapshot == null) R.string.openagentd_widget_tasks_unloaded else R.string.openagentd_widget_no_tasks),
                )
                views.setTextViewText(R.id.openagentd_widget_task_when, "")
                views.setTextViewText(R.id.openagentd_widget_task_in, "")
                views.setViewVisibility(R.id.openagentd_widget_task_last_row, View.GONE)
            } else {
                views.setTextViewText(R.id.openagentd_widget_task_name, task.name)
                // An absolute time stays right however old the snapshot is.
                val sameDay = DateUtils.isToday(task.nextFireAt)
                val flags = DateUtils.FORMAT_SHOW_TIME or
                    (if (sameDay) 0 else DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY)
                views.setTextViewText(R.id.openagentd_widget_task_when, DateUtils.formatDateTime(context, task.nextFireAt, flags))
                views.setTextViewText(
                    R.id.openagentd_widget_task_in,
                    if (task.nextFireAt > now) {
                        DateUtils.getRelativeTimeSpanString(task.nextFireAt, now, DateUtils.MINUTE_IN_MILLIS)
                    } else {
                        // Past its time: the app knows the run after it once opened.
                        context.getString(R.string.openagentd_widget_due)
                    },
                )
                views.setViewVisibility(R.id.openagentd_widget_task_last_row, if (task.lastRunOk == null) View.GONE else View.VISIBLE)
                if (task.lastRunOk != null) {
                    views.setTextViewText(
                        R.id.openagentd_widget_task_last,
                        context.getString(if (task.lastRunOk) R.string.openagentd_widget_run_ok else R.string.openagentd_widget_run_failed),
                    )
                    views.setInt(
                        R.id.openagentd_widget_task_last,
                        "setBackgroundResource",
                        if (task.lastRunOk) R.drawable.openagentd_widget_pill_idle else R.drawable.openagentd_widget_pill_failed,
                    )
                    Widgets.pillTextColor(
                        context,
                        views,
                        R.id.openagentd_widget_task_last,
                        if (task.lastRunOk) R.color.openagentd_widget_idle_text else R.color.openagentd_widget_failed_text,
                    )
                }
            }
            views.setOnClickPendingIntent(
                R.id.openagentd_widget_task_root,
                Widgets.link(context, Widgets.schedulerUrl(task?.id, snapshot?.server), Widgets.requestCode(id, 0)),
            )
            manager.updateAppWidget(id, views)
        }
        Widgets.redrawNextTaskAt(context, task?.nextFireAt)
    }
}
