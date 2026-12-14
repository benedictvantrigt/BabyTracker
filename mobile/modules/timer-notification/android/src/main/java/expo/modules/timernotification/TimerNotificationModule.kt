package expo.modules.timernotification

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.provider.Settings
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.records.Required

class TimerNotificationRecord : Record {
  @Field @Required val id: String = ""
  @Field @Required val title: String = ""
  @Field val text: String = ""
  /** When the timer started, in milliseconds since the epoch. */
  @Field @Required val start: Double = 0.0
  @Field @Required val channelId: String = ""
  @Field val color: String? = null
  /** For a countdown: the time it counts down to (past it, the clock counts on). */
  @Field val countdownTo: Double? = null
  /** When the notification removes itself if it has not been updated, in ms since the epoch. */
  @Field val until: Double? = null
  /** A button (#97): its label and the action the headless task gets. */
  @Field val actionLabel: String? = null
  @Field val action: String? = null
}

/**
 * An ongoing notification per running timer whose time counts up on its own (a chronometer from
 * the timer's start), so the app does not have to update it. The awake timer counts down to the
 * next nap instead, and goes on counting (as a negative time) once that has passed. On Android 16 and later it asks to be
 * promoted to a Live Update: a chip in the status bar and a prominent card on the lock screen.
 *
 * When the user swipes a timer away, it stays away (#51): the dismissal is recorded per timer id
 * and `show` posts nothing for that id until the app forgets it (the timer stopped).
 */
class TimerNotificationModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val manager: NotificationManager
    get() = context.getSystemService(NotificationManager::class.java)

  override fun definition() = ModuleDefinition {
    Name("TimerNotification")

    /** Posts the notification for a timer, or updates it in place. */
    Function("show") { timer: TimerNotificationRecord ->
      post(context, TimerSpec.of(timer))
    }

    /**
     * Timers to post at their start, also with the app closed (#108): the morning awake timer
     * at the day start. Replaces the ones set before; an empty list clears them.
     */
    Function("schedule") { timers: List<TimerNotificationRecord> ->
      ScheduledTimers.store(context, timers.map { TimerSpec.of(it) })
      ScheduledTimers.armNext(context)
    }

    Function("dismiss") { id: String ->
      manager.cancel(TAG_PREFIX + id, NOTIFICATION_ID)
    }

    /** Timer ids the user swiped away; `show` skips them. */
    Function("dismissedIds") { dismissed(context).toList() }

    /** Forgets a swiped-away timer (it stopped), so a timer with that id shows again. */
    Function("forgetDismissed") { id: String -> setDismissed(context, id, false) }

    /**
     * Whether the app may post Live Updates (Android 16+); null on older versions, which have
     * no such setting.
     */
    Function("canPostPromoted") {
      if (Build.VERSION.SDK_INT >= 36) manager.canPostPromotedNotifications() else null
    }

    /** Opens the system page where the user allows Live Updates for this app (Android 16+). */
    Function("openPromotedSettings") {
      val intent = Intent("android.settings.MANAGE_APP_PROMOTED_NOTIFICATIONS")
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val fallback = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        context.startActivity(intent)
      } catch (e: Exception) {
        context.startActivity(fallback)
      }
    }

    /** Timer ids whose notification is showing, so stale ones can be dismissed. */
    Function("activeIds") {
      manager.activeNotifications
        .filter { it.id == NOTIFICATION_ID }
        .mapNotNull { it.tag }
        .filter { it.startsWith(TAG_PREFIX) }
        .map { it.removePrefix(TAG_PREFIX) }
    }
  }

  companion object {
    const val TAG_PREFIX = "live-timer-"
    const val NOTIFICATION_ID = 1
    const val ACTION_DISMISSED = "expo.modules.timernotification.DISMISSED"
    const val EXTRA_ID = "id"
    const val ACTION_TIMER_BUTTON = "expo.modules.timernotification.BUTTON"
    const val EXTRA_ACTION = "action"
    private const val PREFS = "timer-notification"
    private const val KEY_DISMISSED = "dismissed"

    /** Posts a timer's notification, or updates it in place; not one the user swiped away. */
    fun post(context: Context, timer: TimerSpec) {
      if (timer.id in dismissed(context)) return
      context.getSystemService(NotificationManager::class.java)
        .notify(TAG_PREFIX + timer.id, NOTIFICATION_ID, build(context, timer))
    }

    private fun build(context: Context, timer: TimerSpec): Notification =
      NotificationCompat.Builder(context, timer.channelId)
        .setSmallIcon(smallIcon(context))
        .setContentTitle(timer.title)
        .setContentText(timer.text)
        .setWhen((timer.countdownTo ?: timer.start).toLong())
        .setShowWhen(true)
        .setUsesChronometer(true)
        .setChronometerCountDown(timer.countdownTo != null)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setContentIntent(openApp(context))
        .setDeleteIntent(onSwipedAway(context, timer.id))
        .setRequestPromotedOngoing(true)
        .apply { timer.color?.let { setColor(Color.parseColor(it)) } }
        .apply {
          timer.until?.let { setTimeoutAfter(maxOf(1L, it.toLong() - System.currentTimeMillis())) }
        }
        .apply {
          val label = timer.actionLabel
          val action = timer.action
          if (label != null && action != null) addAction(0, label, onAction(context, timer.id, action))
        }
        .build()

    private fun openApp(context: Context): PendingIntent? {
      val intent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
      return PendingIntent.getActivity(
        context,
        0,
        intent,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      )
    }

    /**
     * The button runs the headless JS task in TimerActionService, also while the app is closed.
     * Android lets a notification action start a service from the background.
     */
    private fun onAction(context: Context, id: String, action: String): PendingIntent {
      val intent = Intent(context, TimerActionService::class.java)
        .setAction(ACTION_TIMER_BUTTON)
        .putExtra(EXTRA_ID, id)
        .putExtra(EXTRA_ACTION, action)
      return PendingIntent.getService(
        context,
        (id + action).hashCode(),
        intent,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      )
    }

    private fun onSwipedAway(context: Context, id: String): PendingIntent {
      val intent = Intent(context, TimerDismissedReceiver::class.java)
        .setAction(ACTION_DISMISSED)
        .putExtra(EXTRA_ID, id)
      return PendingIntent.getBroadcast(
        context,
        id.hashCode(),
        intent,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      )
    }

    /** The icon the expo-notifications config plugin installs, else the app icon. */
    private fun smallIcon(context: Context): Int {
      val id = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
      return if (id != 0) id else context.applicationInfo.icon
    }

    fun dismissed(context: Context): Set<String> =
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        .getStringSet(KEY_DISMISSED, emptySet())
        ?.toSet() ?: emptySet()

    fun setDismissed(context: Context, id: String, value: Boolean) {
      val ids = dismissed(context).toMutableSet()
      if (value) ids.add(id) else ids.remove(id)
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        .edit()
        .putStringSet(KEY_DISMISSED, ids)
        .apply()
    }
  }
}

/** Records that the user swiped a timer notification away (its delete intent). */
class TimerDismissedReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != TimerNotificationModule.ACTION_DISMISSED) return
    val id = intent.getStringExtra(TimerNotificationModule.EXTRA_ID) ?: return
    TimerNotificationModule.setDismissed(context, id, true)
  }
}

/**
 * Runs the JS task `NapchimeTimerAction` (src/notifications/timer-action.ts) for a tap on a
 * timer's button (#97): Wake, Sleep or Stop. Also while the app is closed; when it is open the
 * task runs in the app's JS. Only the notification's own PendingIntent reaches it (not exported).
 */
class TimerActionService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    if (intent?.action != TimerNotificationModule.ACTION_TIMER_BUTTON) return null
    val action = intent.getStringExtra(TimerNotificationModule.EXTRA_ACTION) ?: return null
    val data = Arguments.createMap().apply { putString("action", action) }
    return HeadlessJsTaskConfig("NapchimeTimerAction", data, TASK_TIMEOUT_MS, true)
  }

  companion object {
    private const val TASK_TIMEOUT_MS = 30_000L
  }
}

/** What a timer notification shows; kept in preferences for a scheduled one. */
data class TimerSpec(
  val id: String,
  val title: String,
  val text: String,
  val start: Double,
  val channelId: String,
  val color: String?,
  val countdownTo: Double?,
  val until: Double?,
  val actionLabel: String?,
  val action: String?,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("id", id)
    .put("title", title)
    .put("text", text)
    .put("start", start)
    .put("channelId", channelId)
    .apply {
      color?.let { put("color", it) }
      countdownTo?.let { put("countdownTo", it) }
      until?.let { put("until", it) }
      actionLabel?.let { put("actionLabel", it) }
      action?.let { put("action", it) }
    }

  companion object {
    fun of(r: TimerNotificationRecord) = TimerSpec(
      r.id, r.title, r.text, r.start, r.channelId, r.color, r.countdownTo, r.until, r.actionLabel, r.action,
    )

    fun fromJson(o: JSONObject) = TimerSpec(
      id = o.getString("id"),
      title = o.getString("title"),
      text = o.optString("text"),
      start = o.getDouble("start"),
      channelId = o.getString("channelId"),
      color = if (o.has("color")) o.getString("color") else null,
      countdownTo = if (o.has("countdownTo")) o.getDouble("countdownTo") else null,
      until = if (o.has("until")) o.getDouble("until") else null,
      actionLabel = if (o.has("actionLabel")) o.getString("actionLabel") else null,
      action = if (o.has("action")) o.getString("action") else null,
    )
  }
}

/**
 * Timers posted at their start time with the app closed (#108): the morning awake timer at
 * the day start. One alarm at a time, for the earliest; the receiver posts it and sets the
 * next. A timer whose time passed while the phone was off is posted if still current.
 */
object ScheduledTimers {
  private const val PREFS = "timer-notification-scheduled"
  private const val KEY = "timers"

  fun store(context: Context, timers: List<TimerSpec>) {
    val list = JSONArray()
    timers.sortedBy { it.start }.forEach { list.put(it.toJson()) }
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, list.toString()).apply()
  }

  private fun load(context: Context): List<TimerSpec> {
    val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return emptyList()
    return try {
      val list = JSONArray(raw)
      (0 until list.length()).map { TimerSpec.fromJson(list.getJSONObject(it)) }
    } catch (e: Exception) {
      emptyList()
    }
  }

  /** Posts the timers that are due and still current, then sets the alarm for the next one. */
  fun postDueAndArmNext(context: Context) {
    val now = System.currentTimeMillis()
    val (due, later) = load(context).partition { it.start.toLong() <= now + 1_000 }
    for (timer in due) {
      if (timer.until == null || timer.until.toLong() > now) TimerNotificationModule.post(context, timer)
    }
    store(context, later)
    armNext(context)
  }

  /** Sets the alarm for the earliest stored timer, or clears it. */
  fun armNext(context: Context) {
    val alarms = context.getSystemService(AlarmManager::class.java) ?: return
    val pending = PendingIntent.getBroadcast(
      context,
      0,
      Intent(context, ScheduledTimerReceiver::class.java),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val next = load(context).minOfOrNull { it.start.toLong() }
    if (next == null) {
      alarms.cancel(pending)
      return
    }
    // Exact alarms can be turned off by the user (Android 12+): then within Doze's window.
    val exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()
    if (exact) {
      alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pending)
    } else {
      alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pending)
    }
  }
}

/**
 * The alarm for a scheduled timer (#108), and a restart or app update, which clear alarms: posts
 * what is due and sets the next alarm. Not exported: only our own PendingIntent and the
 * system's protected boot broadcasts reach it.
 */
class ScheduledTimerReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    ScheduledTimers.postDueAndArmNext(context)
  }
}
