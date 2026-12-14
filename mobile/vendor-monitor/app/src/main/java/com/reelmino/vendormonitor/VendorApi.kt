package com.reelmino.vendormonitor

import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

class VendorApiException(message: String) : Exception(message)

object VendorApi {
    private val json = Json { ignoreUnknownKeys = true }
    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .build()

    fun fetch(baseUrl: String, token: String, live: Boolean): ServiceStatus {
        val url = statusUrl(baseUrl, live)
        val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .get()
            .build()
        client.newCall(request).execute().use { response ->
            val body = response.body?.string().orEmpty()
            when (response.code) {
                401, 403 -> throw VendorApiException(
                    "השרת דחה את האסימון. ודאו ש־VENDOR_MONITOR_TOKEN מוגדר בשרת ושהערך זהה."
                )
                429 -> throw VendorApiException("יותר מדי בקשות. נסו שוב בעוד דקה.")
            }
            if (!response.isSuccessful) {
                throw VendorApiException("השרת החזיר שגיאה (${response.code}).")
            }
            return try {
                json.decodeFromString(ServiceStatus.serializer(), body)
            } catch (_: Exception) {
                throw VendorApiException("תשובת השרת לא מובנת.")
            }
        }
    }
}
