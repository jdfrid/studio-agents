package com.reelmino.vendormonitor

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKeys
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

class SecureSettings(context: Context) {
    private val json = Json { ignoreUnknownKeys = true }
    private val secret: SharedPreferences = encrypted(context.applicationContext)
    private val state: SharedPreferences =
        context.applicationContext.getSharedPreferences("vendor_monitor_state", Context.MODE_PRIVATE)

    fun serverUrl(): String = secret.getString(KEY_URL, DEFAULT_SERVER_URL)?.trim().orEmpty().ifBlank { DEFAULT_SERVER_URL }

    fun token(): String = secret.getString(KEY_TOKEN, "")?.trim().orEmpty()

    fun configured(): Boolean = token().length >= 24 && serverUrl().startsWith("http")

    fun saveConnection(url: String, token: String) {
        val normalized = url.trim().trimEnd('/').ifBlank { DEFAULT_SERVER_URL }
        statusUrl(normalized, live = false)
        secret.edit().putString(KEY_URL, normalized).putString(KEY_TOKEN, token.trim()).apply()
    }

    fun clearConnection() {
        secret.edit().remove(KEY_TOKEN).apply()
        state.edit().remove(KEY_LEVELS).putBoolean(KEY_BASELINE, false).apply()
    }

    fun localThresholds(): Map<String, Double> {
        val raw = state.getString(KEY_LOCAL, null) ?: return emptyMap()
        return runCatching { json.decodeFromString<Map<String, Double>>(raw) }.getOrDefault(emptyMap())
    }

    fun setLocalThreshold(provider: String, value: Double?) {
        val next = localThresholds().toMutableMap()
        if (value == null || value < 0) next.remove(provider) else next[provider] = value
        state.edit().putString(KEY_LOCAL, json.encodeToString(next)).apply()
    }

    fun alertLevels(): Map<String, AlertLevel> {
        val raw = state.getString(KEY_LEVELS, null) ?: return emptyMap()
        val decoded = runCatching { json.decodeFromString<Map<String, String>>(raw) }.getOrDefault(emptyMap())
        return decoded.mapValues { parseLevel(it.value) }
    }

    fun baselineDone(): Boolean = state.getBoolean(KEY_BASELINE, false)

    fun saveAlerts(levels: Map<String, AlertLevel>, baseline: Boolean) {
        val encoded = levels.mapValues { it.value.name.lowercase() }
        state.edit()
            .putString(KEY_LEVELS, json.encodeToString(encoded))
            .putBoolean(KEY_BASELINE, baseline)
            .apply()
    }

    private fun encrypted(context: Context): SharedPreferences {
        val masterKeyAlias = MasterKeys.getOrCreate(MasterKeys.AES256_GCM_SPEC)
        return EncryptedSharedPreferences.create(
            "vendor_monitor_secret",
            masterKeyAlias,
            context,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    private companion object {
        const val KEY_URL = "server_url"
        const val KEY_TOKEN = "token"
        const val KEY_LOCAL = "local_thresholds"
        const val KEY_LEVELS = "alert_levels"
        const val KEY_BASELINE = "baseline_done"
    }
}
