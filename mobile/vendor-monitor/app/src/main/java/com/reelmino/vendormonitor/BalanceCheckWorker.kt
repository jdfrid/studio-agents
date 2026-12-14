package com.reelmino.vendormonitor

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters

class BalanceCheckWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val settings = try {
            SecureSettings(applicationContext)
        } catch (_: Exception) {
            return Result.retry()
        }
        if (!settings.configured()) return Result.success()
        return try {
            val report = VendorApi.fetch(settings.serverUrl(), settings.token(), live = false)
            val notifier = Notifier(applicationContext)
            AlertSync.deliver(settings, report) { notifier.post(it) }
            Result.success()
        } catch (_: VendorApiException) {
            Result.retry()
        } catch (_: Exception) {
            Result.retry()
        }
    }
}
