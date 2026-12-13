package com.reelmino.vendormonitor

object AlertSync {
    fun states(report: ServiceStatus, local: Map<String, Double>): List<VendorAlertState> {
        return report.vendors.map { row ->
            val level = row.displayLevel(local[row.provider])
            VendorAlertState(
                provider = row.provider,
                name = row.name,
                level = level,
                detail = row.detailLine()
            )
        }
    }

    /**
     * Compare with the last stored levels and post only crossings.
     * A notification that fails to post keeps the previous level so the next poll retries it.
     */
    fun deliver(settings: SecureSettings, report: ServiceStatus, post: (VendorAlertState) -> Boolean) {
        val decision = decideAlerts(
            previous = if (settings.baselineDone()) settings.alertLevels() else null,
            baselineEstablished = settings.baselineDone(),
            current = states(report, settings.localThresholds())
        )
        val failed = decision.notify.filterNot(post).map { it.provider }.toSet()
        val previous = settings.alertLevels()
        val stored = decision.levels.toMutableMap()
        for (provider in failed) {
            val prior = previous[provider]
            if (prior == null) stored.remove(provider) else stored[provider] = prior
        }
        val baseline = settings.baselineDone() || failed.isEmpty()
        settings.saveAlerts(stored, baseline)
    }
}
