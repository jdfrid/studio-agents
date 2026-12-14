package com.reelmino.vendormonitor.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.reelmino.vendormonitor.AlertLevel
import com.reelmino.vendormonitor.UiState
import com.reelmino.vendormonitor.VendorRow
import com.reelmino.vendormonitor.displayLevel
import com.reelmino.vendormonitor.formatAmount
import kotlin.math.max

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MonitorScreen(
    state: UiState,
    onRefresh: () -> Unit,
    onOpenSettings: () -> Unit,
    onRequestNotifications: () -> Unit
) {
    val tiles = state.report?.vendors.orEmpty().filter { it.onTile() }
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                "ספקים",
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.padding(start = 12.dp, top = 12.dp)
            )
            TextButton(onClick = onOpenSettings) { Text("הגדרות") }
        }
        if (!state.notificationsOn) {
            TextButton(onClick = onRequestNotifications) { Text("התראות") }
        }
        if (!state.error.isNullOrBlank()) {
            Text(
                state.error,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 16.dp)
            )
        }
        PullToRefreshBox(
            isRefreshing = state.refreshing,
            onRefresh = onRefresh,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            if (tiles.isEmpty() && state.loading) {
                Text("…", modifier = Modifier.padding(16.dp))
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(2),
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(12.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    items(tiles, key = { it.provider }) { row ->
                        VendorTile(row, state.localThresholds[row.provider])
                    }
                }
            }
        }
    }
}

@Composable
private fun VendorTile(row: VendorRow, localWarning: Double?) {
    val context = LocalContext.current
    val level = row.displayLevel(localWarning)
    val color = levelColor(level)
    val number = row.balance?.let { formatAmount(it, row.balanceUnit) } ?: if (level == AlertLevel.CRITICAL) "0" else "—"
    val fraction = gaugeFraction(row)
    val mark = gaugeMark(row)
    Card(
        onClick = {
            val url = row.billingUrl
            if (!url.isNullOrBlank()) {
                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
            }
        },
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Text(row.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                number,
                color = color,
                style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Gauge(fraction, color, mark)
        }
    }
}

@Composable
private fun Gauge(fraction: Float, color: Color, mark: Float?) {
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxWidth()
            .height(12.dp)
            .clip(RoundedCornerShape(6.dp))
            .background(color.copy(alpha = 0.18f))
    ) {
        Box(
            modifier = Modifier
                .fillMaxHeight()
                .fillMaxWidth(fraction.coerceIn(0f, 1f))
                .background(color)
        )
        if (mark != null) {
            Box(
                modifier = Modifier
                    .offset(x = maxWidth * mark.coerceIn(0f, 1f))
                    .width(2.dp)
                    .fillMaxHeight()
                    .background(Color.White.copy(alpha = 0.85f))
            )
        }
    }
}

private fun VendorRow.onTile(): Boolean {
    if (monitorTile) return true
    return balance != null && !noBalanceApi
}

private fun gaugeFraction(row: VendorRow): Float {
    val value = row.balance ?: return 0f
    val max = row.gaugeMax ?: row.warningThreshold?.let { max(it * 3, value) } ?: value
    if (max <= 0) return 0f
    return (value / max).toFloat()
}

private fun gaugeMark(row: VendorRow): Float? {
    val warning = row.warningThreshold ?: return null
    val max = row.gaugeMax ?: return null
    if (max <= 0 || warning <= 0 || warning >= max) return null
    return (warning / max).toFloat()
}
