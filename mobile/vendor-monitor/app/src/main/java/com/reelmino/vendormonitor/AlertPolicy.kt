package com.reelmino.vendormonitor

enum class AlertLevel {
    OK,
    LOW,
    CRITICAL,
    UNKNOWN
}

data class VendorAlertState(
    val provider: String,
    val name: String,
    val level: AlertLevel,
    val detail: String
)

data class AlertDecision(
    val levels: Map<String, AlertLevel>,
    val notify: List<VendorAlertState>,
    val baselineEstablished: Boolean
)

fun parseLevel(raw: String?): AlertLevel = when (raw?.lowercase()) {
    "ok" -> AlertLevel.OK
    "low" -> AlertLevel.LOW
    "critical" -> AlertLevel.CRITICAL
    else -> AlertLevel.UNKNOWN
}

/**
 * Server warning line wins. A local line is used only when the server did not send one
 * and there is a number to compare. A billing refusal (critical with no line) stays critical.
 */
fun resolvedLevel(
    serverLevel: AlertLevel,
    balance: Double?,
    serverWarning: Double?,
    localWarning: Double?
): AlertLevel {
    if (serverWarning != null || serverLevel == AlertLevel.CRITICAL) return serverLevel
    if (balance == null || localWarning == null || localWarning < 0) return serverLevel
    if (balance <= 0.0) return AlertLevel.CRITICAL
    if (balance <= localWarning) return AlertLevel.LOW
    return AlertLevel.OK
}

fun worsened(before: AlertLevel, after: AlertLevel): Boolean {
    if (after != AlertLevel.LOW && after != AlertLevel.CRITICAL) return false
    if (before == after) return false
    val rank = mapOf(
        AlertLevel.UNKNOWN to 0,
        AlertLevel.OK to 0,
        AlertLevel.LOW to 1,
        AlertLevel.CRITICAL to 2
    )
    return rank.getValue(after) > rank.getValue(before)
}

/**
 * The first successful poll records levels and does not notify.
 * Later polls notify only when a vendor newly enters low or critical, or worsens from low to critical.
 */
fun decideAlerts(
    previous: Map<String, AlertLevel>?,
    baselineEstablished: Boolean,
    current: List<VendorAlertState>
): AlertDecision {
    val levels = current.associate { it.provider to it.level }
    if (!baselineEstablished || previous == null) {
        return AlertDecision(levels, emptyList(), baselineEstablished = true)
    }
    val notify = current.filter { vendor ->
        val before = previous[vendor.provider] ?: AlertLevel.UNKNOWN
        worsened(before, vendor.level)
    }
    return AlertDecision(levels, notify, baselineEstablished = true)
}

const val DEFAULT_SERVER_URL = "https://reelmino.com"

fun statusUrl(base: String, live: Boolean): String {
    var trimmed = base.trim().trimEnd('/')
    trimmed = trimmed.removeSuffix("/vendor-monitor/status")
    val parsed = try {
        java.net.URI(trimmed)
    } catch (_: Exception) {
        throw IllegalArgumentException("כתובת השרת לא תקינה")
    }
    val scheme = parsed.scheme?.lowercase()
    if (scheme != "https" && scheme != "http") throw IllegalArgumentException("הכתובת חייבת להתחיל ב־https")
    if (parsed.host.isNullOrBlank()) throw IllegalArgumentException("כתובת השרת לא תקינה")
    val path = (parsed.rawPath ?: "").trimEnd('/')
    val root = if (path == "/api" || path.endsWith("/api")) trimmed else "$trimmed/api"
    val query = if (live) "?live=1" else ""
    return "$root/vendor-monitor/status$query"
}
