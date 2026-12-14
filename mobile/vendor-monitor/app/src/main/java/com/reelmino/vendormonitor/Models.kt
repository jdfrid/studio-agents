package com.reelmino.vendormonitor

import kotlinx.serialization.Serializable

@Serializable
data class ServiceStatus(
    val generatedAt: String = "",
    val readFrom: String = "worker_poll",
    val rateLimited: Boolean = false,
    val liveError: String? = null,
    val quote: VideoQuote = VideoQuote(),
    val summary: StatusSummary = StatusSummary(),
    val vendors: List<VendorRow> = emptyList(),
    val thresholds: List<ServerThreshold> = emptyList()
)

@Serializable
data class VideoQuote(
    val videoSeconds: Int = 30,
    val billedVideoSeconds: Int = 0,
    val profileLabelHe: String = "",
    val totalUsd: Double = 0.0
)

@Serializable
data class StatusSummary(
    val videosRemaining: Double? = null,
    val bottleneckName: String? = null
)

@Serializable
data class ServerThreshold(
    val provider: String,
    val unit: String,
    val warning: Double,
    val critical: Double = 0.0
)

@Serializable
data class VendorRow(
    val provider: String,
    val name: String,
    val status: String = "unknown",
    val alertLevel: String = "unknown",
    val balance: Double? = null,
    val balanceUnit: String? = null,
    val noBalanceApi: Boolean = false,
    val operationsLeft: Double? = null,
    val operationsUnit: String? = null,
    val videosLeft: Double? = null,
    val monthSpendUsd: Double? = null,
    val ledgerTracked: Boolean = false,
    val lastCheckedAt: String? = null,
    val billingUrl: String? = null,
    val warningThreshold: Double? = null,
    val criticalThreshold: Double? = null,
    val thresholdUnit: String? = null,
    val requiredForVideo: Boolean = false,
    val monitorTile: Boolean = false,
    val gaugeMax: Double? = null
)

fun VendorRow.displayLevel(localWarning: Double?): AlertLevel {
    return resolvedLevel(
        serverLevel = parseLevel(alertLevel),
        balance = balance,
        serverWarning = warningThreshold,
        localWarning = localWarning
    )
}

fun VendorRow.balanceLabel(): String {
    if (noBalanceApi && balance == null) return "אין API ליתרה"
    val value = balance ?: return "—"
    return formatAmount(value, balanceUnit)
}

fun VendorRow.operationsLabel(): String? {
    val left = operationsLeft ?: return null
    val unit = when (operationsUnit) {
        "video_seconds" -> "שניות וידאו"
        "narrations" -> "קריינות"
        "credits" -> "קרדיטים"
        "images" -> "תמונות"
        "text_calls" -> "קריאות טקסט"
        "tts_calls" -> "קריאות קריינות"
        "music_clips" -> "קטעי מוזיקה"
        else -> operationsUnit ?: ""
    }
    return "${formatCount(left)} $unit".trim()
}

fun VendorRow.detailLine(): String {
    val parts = mutableListOf(balanceLabel())
    videosLeft?.let { parts += "${formatCount(it)} סרטונים" }
    operationsLabel()?.let { parts += it }
    return parts.joinToString(" · ")
}

fun formatAmount(value: Double, unit: String?): String {
    val normalized = unit?.lowercase().orEmpty()
    return when {
        normalized.startsWith("usd") -> "$${String.format(java.util.Locale.US, "%.2f", value)}"
        normalized.contains("character") -> "${formatCount(value)} תווים"
        normalized.contains("credit") -> "${formatCount(value)} קרדיטים"
        else -> formatCount(value)
    }
}

fun formatCount(value: Double): String {
    val whole = kotlin.math.abs(value - value.toLong()) < 0.001
    val number = if (whole) value.toLong().toString() else String.format(java.util.Locale.US, "%.2f", value)
    return number
}

fun levelLabel(level: AlertLevel): String = when (level) {
    AlertLevel.OK -> "תקין"
    AlertLevel.LOW -> "נמוך"
    AlertLevel.CRITICAL -> "קריטי"
    AlertLevel.UNKNOWN -> "לא ידוע"
}

fun statusNote(row: VendorRow): String? = when (row.status) {
    "check_failed" -> "הבדיקה האחרונה נכשלה"
    "no_balance" -> "אין קריאת יתרה מהספק"
    "not_configured" -> "הספק לא מוגדר"
    "blocked" -> if (row.balance == null) "אי אפשר להפיק אצל הספק הזה" else null
    else -> null
}
