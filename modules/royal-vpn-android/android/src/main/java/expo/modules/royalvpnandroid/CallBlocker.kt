package expo.modules.royalvpnandroid

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** The call blocker's rules and history. Everything stays on the phone. */
object CallBlocker {
  private const val PREFS = "royal_vpn_calls"
  private const val HIDDEN = "block_hidden"
  private const val UNKNOWN = "block_unknown"
  private const val NUMBERS = "numbers"
  private const val LOG = "log"
  private const val LOG_SIZE = 50

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  // 0803..., +234803... and 234803... are the same phone: compare the last 10 digits.
  private fun key(number: String) = number.filter { it.isDigit() }.takeLast(10)

  fun rules(ctx: Context): Map<String, Any> {
    val p = prefs(ctx)
    return mapOf(
      "blockHidden" to p.getBoolean(HIDDEN, false),
      "blockUnknown" to p.getBoolean(UNKNOWN, false),
      "numbers" to (p.getStringSet(NUMBERS, emptySet()) ?: emptySet()).sorted()
    )
  }

  fun save(ctx: Context, blockHidden: Boolean, blockUnknown: Boolean, numbers: List<String>) {
    prefs(ctx).edit().putBoolean(HIDDEN, blockHidden).putBoolean(UNKNOWN, blockUnknown).putStringSet(NUMBERS, numbers.toSet()).apply()
  }

  /**
   * Why this caller should be rejected, or null to let the phone ring. Without the contacts permission Android
   * only asks us about numbers that are not saved in contacts, so "unknown" covers every call we are asked about.
   */
  fun reasonToBlock(ctx: Context, number: String): String? {
    val p = prefs(ctx)
    val caller = key(number)
    if (caller.isEmpty()) return if (p.getBoolean(HIDDEN, false) || p.getBoolean(UNKNOWN, false)) "Hidden number" else null
    if ((p.getStringSet(NUMBERS, emptySet()) ?: emptySet()).any { key(it) == caller }) return "On your block list"
    return if (p.getBoolean(UNKNOWN, false)) "Not in your contacts" else null
  }

  @Synchronized
  fun record(ctx: Context, number: String, reason: String) {
    val p = prefs(ctx)
    val old = JSONArray(p.getString(LOG, "[]"))
    val next = JSONArray().put(JSONObject().put("number", number).put("reason", reason).put("at", System.currentTimeMillis()))
    for (i in 0 until minOf(old.length(), LOG_SIZE - 1)) next.put(old.getJSONObject(i))
    p.edit().putString(LOG, next.toString()).apply()
  }

  fun log(ctx: Context): List<Map<String, Any>> {
    val a = JSONArray(prefs(ctx).getString(LOG, "[]"))
    return (0 until a.length()).map {
      val e = a.getJSONObject(it)
      mapOf("number" to e.getString("number"), "reason" to e.getString("reason"), "at" to e.getLong("at"))
    }
  }

  fun clearLog(ctx: Context) {
    prefs(ctx).edit().remove(LOG).apply()
  }
}
