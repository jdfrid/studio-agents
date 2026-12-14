package com.reelmino.vendormonitor.ui

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import com.reelmino.vendormonitor.AlertLevel

private val Background = Color(0xFF12141A)
private val SurfaceColor = Color(0xFF1C2030)
private val OnSurface = Color(0xFFE8EAF2)

private val scheme = darkColorScheme(
    background = Background,
    surface = SurfaceColor,
    surfaceContainer = Color(0xFF252A3A),
    primary = Color(0xFF9BB6FF),
    onPrimary = Color(0xFF10131C),
    onBackground = OnSurface,
    onSurface = OnSurface,
    error = Color(0xFFFF8A80)
)

@Composable
fun VendorMonitorTheme(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
        MaterialTheme(colorScheme = scheme) {
            Surface(modifier = Modifier.fillMaxSize(), color = scheme.background) {
                content()
            }
        }
    }
}

fun levelColor(level: AlertLevel): Color = when (level) {
    AlertLevel.OK -> Color(0xFF3DDC97)
    AlertLevel.LOW -> Color(0xFFF5C16C)
    AlertLevel.CRITICAL -> Color(0xFFFF6B6B)
    AlertLevel.UNKNOWN -> Color(0xFF9AA3B5)
}
