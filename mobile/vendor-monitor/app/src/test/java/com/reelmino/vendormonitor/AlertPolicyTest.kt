package com.reelmino.vendormonitor

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AlertPolicyTest {
    private fun vendor(provider: String, level: AlertLevel) =
        VendorAlertState(provider, provider, level, "$provider balance")

    @Test
    fun firstPollRecordsLevelsWithoutNotifying() {
        val decision = decideAlerts(
            previous = null,
            baselineEstablished = false,
            current = listOf(vendor("heygen", AlertLevel.LOW), vendor("fal", AlertLevel.CRITICAL))
        )
        assertTrue(decision.notify.isEmpty())
        assertTrue(decision.baselineEstablished)
        assertEquals(AlertLevel.LOW, decision.levels["heygen"])
    }

    @Test
    fun steadyLowDoesNotNotifyAgain() {
        val decision = decideAlerts(
            previous = mapOf("heygen" to AlertLevel.LOW),
            baselineEstablished = true,
            current = listOf(vendor("heygen", AlertLevel.LOW))
        )
        assertTrue(decision.notify.isEmpty())
    }

    @Test
    fun crossingIntoLowOrCriticalNotifiesOncePerChange() {
        val toLow = decideAlerts(
            previous = mapOf("heygen" to AlertLevel.OK, "fal" to AlertLevel.UNKNOWN),
            baselineEstablished = true,
            current = listOf(vendor("heygen", AlertLevel.LOW), vendor("fal", AlertLevel.CRITICAL), vendor("gcs", AlertLevel.UNKNOWN))
        )
        assertEquals(listOf("heygen", "fal"), toLow.notify.map { it.provider })

        val worse = decideAlerts(
            previous = mapOf("heygen" to AlertLevel.LOW),
            baselineEstablished = true,
            current = listOf(vendor("heygen", AlertLevel.CRITICAL))
        )
        assertEquals(listOf("heygen"), worse.notify.map { it.provider })

        val recovery = decideAlerts(
            previous = mapOf("heygen" to AlertLevel.CRITICAL),
            baselineEstablished = true,
            current = listOf(vendor("heygen", AlertLevel.LOW))
        )
        assertTrue(recovery.notify.isEmpty())
    }

    @Test
    fun serverThresholdBeatsALocalLine() {
        assertEquals(
            AlertLevel.OK,
            resolvedLevel(AlertLevel.OK, balance = 2.0, serverWarning = 1.0, localWarning = 10.0)
        )
        assertEquals(
            AlertLevel.LOW,
            resolvedLevel(AlertLevel.UNKNOWN, balance = 4.0, serverWarning = null, localWarning = 5.0)
        )
        assertEquals(
            AlertLevel.CRITICAL,
            resolvedLevel(AlertLevel.UNKNOWN, balance = 0.0, serverWarning = null, localWarning = 5.0)
        )
        assertEquals(
            AlertLevel.CRITICAL,
            resolvedLevel(AlertLevel.CRITICAL, balance = null, serverWarning = null, localWarning = 5.0)
        )
    }

    @Test
    fun statusUrlUsesTheProductionApiPath() {
        assertEquals(
            "https://reelmino.com/api/vendor-monitor/status",
            statusUrl("https://reelmino.com", live = false)
        )
        assertEquals(
            "https://reelmino.com/api/vendor-monitor/status?live=1",
            statusUrl("https://reelmino.com/", live = true)
        )
        assertEquals(
            "https://reelmino.com/api/vendor-monitor/status",
            statusUrl("https://reelmino.com/api", live = false)
        )
    }
}
