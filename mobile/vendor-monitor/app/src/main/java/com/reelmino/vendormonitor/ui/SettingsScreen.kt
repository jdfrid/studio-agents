package com.reelmino.vendormonitor.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.reelmino.vendormonitor.DEFAULT_SERVER_URL

@Composable
fun SettingsScreen(
    initialUrl: String,
    error: String?,
    canClose: Boolean,
    onClose: () -> Unit,
    onSave: (url: String, token: String) -> Unit,
    onClear: () -> Unit,
    onBattery: () -> Unit
) {
    var url by rememberSaveable(initialUrl) { mutableStateOf(initialUrl.ifBlank { DEFAULT_SERVER_URL }) }
    var token by rememberSaveable { mutableStateOf("") }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("מצב ספקים", style = MaterialTheme.typography.headlineMedium)
        Text("הזינו את כתובת השרת ואת האסימון פעם אחת. האסימון נשמר מוצפן במכשיר.")
        if (!error.isNullOrBlank()) {
            Text(error, color = MaterialTheme.colorScheme.error)
        }
        OutlinedTextField(
            value = url,
            onValueChange = { url = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("כתובת השרת") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri)
        )
        OutlinedTextField(
            value = token,
            onValueChange = { token = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("אסימון") },
            placeholder = {
                Text(if (canClose) "השאירו ריק כדי לשמור את האסימון הקיים" else "VENDOR_MONITOR_TOKEN")
            },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation()
        )
        Text("הבדיקה הראשונה נשמרת בלי התראה. התראה נשלחת רק כשמצב ספק משתנה לנמוך או לקריטי.")
        Button(onClick = { onSave(url, token) }, modifier = Modifier.fillMaxWidth()) {
            Text("שמירה")
        }
        OutlinedButton(onClick = onBattery, modifier = Modifier.fillMaxWidth()) {
            Text("לא להגביל את האפליקציה ברקע")
        }
        if (canClose) {
            TextButton(onClick = onClear, modifier = Modifier.fillMaxWidth()) {
                Text("מחיקת האסימון")
            }
            TextButton(onClick = onClose, modifier = Modifier.fillMaxWidth()) {
                Text("חזרה")
            }
        }
    }
}
