package com.reelmino.vendormonitor.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.reelmino.vendormonitor.UiState
import com.reelmino.vendormonitor.VendorRow
import com.reelmino.vendormonitor.balanceLabel
import com.reelmino.vendormonitor.displayLevel
import com.reelmino.vendormonitor.formatAmount
import com.reelmino.vendormonitor.formatCount
import com.reelmino.vendormonitor.levelLabel
import com.reelmino.vendormonitor.operationsLabel
import com.reelmino.vendormonitor.statusNote
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MonitorScreen(
    state: UiState,
    onRefresh: () -> Unit,
    onOpenSettings: () -> Unit,
    onLocalThreshold: (provider: String, value: Double?) -> Unit,
    onRequestNotifications: () -> Unit
) {
    val report = state.report
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column {
                Text("מצב ספקים", style = MaterialTheme.typography.headlineSmall)
                Text(sourceLine(state), style = MaterialTheme.typography.bodySmall)
            }
            TextButton(onClick = onOpenSettings) { Text("הגדרות") }
        }
        if (!state.notificationsOn) {
            TextButton(onClick = onRequestNotifications, modifier = Modifier.padding(horizontal = 8.dp)) {
                Text("לאפשר התראות כשהיתרה יורדת")
            }
        }
        if (!state.error.isNullOrBlank()) {
            Text(
                state.error,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)
            )
        }
        PullToRefreshBox(
            isRefreshing = state.refreshing,
            onRefresh = onRefresh,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            if (report == null && state.loading) {
                Text("טוען מצב ספקים…", modifier = Modifier.padding(16.dp))
            } else if (report == null) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("אין נתונים עדיין.")
                    Button(onClick = onRefresh) { Text("רענון") }
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    item { SummaryCard(state) }
                    items(report.vendors, key = { it.provider }) { row ->
                        VendorCard(row, state.localThresholds[row.provider], onLocalThreshold)
                    }
                }
            }
        }
    }
}

@Composable
private fun SummaryCard(state: UiState) {
    val report = state.report ?: return
    val remaining = report.summary.videosRemaining
    val title = if (remaining == null) {
        "אי אפשר לחשב כמה סרטונים נשארו"
    } else {
        "אפשר להפיק עוד כ־${formatCount(remaining)} סרטונים"
    }
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            report.summary.bottleneckName?.let { Text("צוואר הבקבוק: $it") }
            if (report.quote.profileLabelHe.isNotBlank()) {
                Text(
                    "המודל הפעיל: ${report.quote.profileLabelHe}. סרטון של ${report.quote.videoSeconds} שניות עולה כ־$${
                        String.format(java.util.Locale.US, "%.2f", report.quote.totalUsd)
                    }."
                )
            }
            if (report.rateLimited) Text("בדיקה חיה דולגה כדי לא להציף את הספקים.")
            if (!report.liveError.isNullOrBlank()) Text("הבדיקה החיה נכשלה. מוצגת הקריאה האחרונה שנשמרה.")
        }
    }
}

@Composable
private fun VendorCard(
    row: VendorRow,
    localWarning: Double?,
    onLocalThreshold: (provider: String, value: Double?) -> Unit
) {
    val context = LocalContext.current
    val level = row.displayLevel(localWarning)
    var editing by rememberSaveable(row.provider) { mutableStateOf(false) }
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(row.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text(levelLabel(level), color = levelColor(level), fontWeight = FontWeight.Bold)
            }
            if (row.requiredForVideo) Text("נדרש לסרטון הפעיל", style = MaterialTheme.typography.bodySmall)
            Text("יתרה: ${row.balanceLabel()}", style = MaterialTheme.typography.bodyLarge)
            row.operationsLabel()?.let { Text("פעולות שנשארו: $it") }
            row.videosLeft?.let { Text("סרטונים של 30 שנ׳: ${formatCount(it)}") }
            if (row.ledgerTracked) {
                Text("הוצאה החודש: $${String.format(java.util.Locale.US, "%.2f", row.monthSpendUsd ?: 0.0)}")
            }
            statusNote(row)?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            when {
                row.warningThreshold != null -> {
                    Text("סף מהשרת: ${formatAmount(row.warningThreshold, row.thresholdUnit ?: row.balanceUnit)}")
                }
                row.balance != null -> {
                    val shown = localWarning?.let { formatAmount(it, row.balanceUnit) } ?: "לא הוגדר"
                    Text("סף מקומי: $shown")
                    TextButton(onClick = { editing = true }) { Text("עריכת סף") }
                }
            }
            Text(checkedLabel(row.lastCheckedAt), style = MaterialTheme.typography.bodySmall)
            if (!row.billingUrl.isNullOrBlank()) {
                TextButton(onClick = {
                    runCatching {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(row.billingUrl)))
                    }
                }) { Text("דף חיוב") }
            }
        }
    }
    if (editing) {
        ThresholdDialog(
            name = row.name,
            initial = localWarning,
            onDismiss = { editing = false },
            onSave = { value ->
                onLocalThreshold(row.provider, value)
                editing = false
            }
        )
    }
}

@Composable
private fun ThresholdDialog(
    name: String,
    initial: Double?,
    onDismiss: () -> Unit,
    onSave: (Double?) -> Unit
) {
    var text by rememberSaveable(name) { mutableStateOf(initial?.let { formatCount(it) } ?: "") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("סף מקומי · $name") },
        text = {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                label = { Text("סף התראה") },
                singleLine = true
            )
        },
        confirmButton = {
            TextButton(onClick = {
                val parsed = text.trim().replace(",", ".").toDoubleOrNull()
                if (text.isBlank()) onSave(null) else if (parsed != null && parsed >= 0) onSave(parsed)
            }) { Text("שמירה") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("ביטול") } }
    )
}

private fun sourceLine(state: UiState): String {
    val report = state.report
    val source = when (report?.readFrom) {
        "live" -> "נבדק עכשיו מול הספקים"
        null -> "מושכים לרענון מול הספקים"
        else -> "נקרא מבדיקת הרקע"
    }
    return source
}

private fun checkedLabel(iso: String?): String {
    if (iso.isNullOrBlank()) return "לא נבדק"
    return try {
        val zoned = Instant.parse(iso).atZone(ZoneId.of("Asia/Jerusalem"))
        val formatted = DateTimeFormatter.ofPattern("d.M.yyyy HH:mm").format(zoned)
        "נבדק $formatted"
    } catch (_: Exception) {
        "נבדק"
    }
}
