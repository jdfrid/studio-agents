package com.reelmino.vendormonitor

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.reelmino.vendormonitor.ui.MonitorScreen
import com.reelmino.vendormonitor.ui.SettingsScreen
import com.reelmino.vendormonitor.ui.VendorMonitorTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            VendorMonitorTheme {
                VendorApp()
            }
        }
    }

}

@Composable
private fun VendorApp(model: MonitorViewModel = viewModel()) {
    val state by model.state.collectAsStateWithLifecycle()
    val context = androidx.compose.ui.platform.LocalContext.current
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        model.refreshPermission()
        BalanceSchedule.ensure(context.applicationContext)
    }
    if (state.showSettings || !state.configured) {
        SettingsScreen(
            initialUrl = state.serverUrl.ifBlank { DEFAULT_SERVER_URL },
            error = state.error,
            canClose = state.configured,
            onClose = model::closeSettings,
            onSave = { url, token ->
                if (Build.VERSION.SDK_INT >= 33) {
                    permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
                model.saveConnection(url, token)
            },
            onClear = model::clearConnection,
            onBattery = {
                val intent = Intent(
                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:${context.packageName}")
                )
                runCatching { context.startActivity(intent) }
            }
        )
    } else {
        MonitorScreen(
            state = state,
            onRefresh = { model.refresh(live = true) },
            onOpenSettings = model::openSettings,
            onLocalThreshold = model::setLocalThreshold,
            onRequestNotifications = {
                if (Build.VERSION.SDK_INT >= 33) permission.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        )
    }
}
