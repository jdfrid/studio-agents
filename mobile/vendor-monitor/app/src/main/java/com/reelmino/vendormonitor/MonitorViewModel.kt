package com.reelmino.vendormonitor

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class UiState(
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val error: String? = null,
    val report: ServiceStatus? = null,
    val showSettings: Boolean = false,
    val configured: Boolean = false,
    val serverUrl: String = DEFAULT_SERVER_URL,
    val localThresholds: Map<String, Double> = emptyMap(),
    val notificationsOn: Boolean = true
)

class MonitorViewModel(app: Application) : AndroidViewModel(app) {
    private val settings = try {
        SecureSettings(app)
    } catch (_: Exception) {
        null
    }
    private val _state = MutableStateFlow(
        UiState(
            configured = settings?.configured() == true,
            showSettings = settings?.configured() != true,
            serverUrl = settings?.serverUrl() ?: DEFAULT_SERVER_URL,
            localThresholds = settings?.localThresholds() ?: emptyMap(),
            notificationsOn = Notifier(app).canPost(),
            error = if (settings == null) "לא ניתן לשמור את האסימון במכשיר הזה." else null
        )
    )
    val state: StateFlow<UiState> = _state

    init {
        if (settings?.configured() == true) {
            BalanceSchedule.ensure(app)
            refresh(live = false)
        }
    }

    fun refresh(live: Boolean) {
        val store = settings ?: return
        if (!store.configured()) {
            _state.update { it.copy(showSettings = true, configured = false) }
            return
        }
        viewModelScope.launch {
            _state.update {
                it.copy(
                    loading = it.report == null,
                    refreshing = live || it.report != null,
                    error = null
                )
            }
            val result = withContext(Dispatchers.IO) {
                runCatching { VendorApi.fetch(store.serverUrl(), store.token(), live) }
            }
            result.onSuccess { report ->
                withContext(Dispatchers.IO) {
                    AlertSync.deliver(store, report) { Notifier(getApplication()).post(it) }
                }
                _state.update {
                    it.copy(
                        loading = false,
                        refreshing = false,
                        report = report,
                        error = null,
                        configured = true,
                        localThresholds = store.localThresholds()
                    )
                }
            }.onFailure { error ->
                val message = when (error) {
                    is VendorApiException -> error.message ?: "הקריאה נכשלה"
                    is java.io.IOException -> "אין חיבור לשרת."
                    else -> "הקריאה נכשלה."
                }
                _state.update { it.copy(loading = false, refreshing = false, error = message) }
            }
        }
    }

    fun openSettings() {
        _state.update { it.copy(showSettings = true, serverUrl = settings?.serverUrl() ?: it.serverUrl) }
    }

    fun closeSettings() {
        if (settings?.configured() == true) _state.update { it.copy(showSettings = false) }
    }

    fun saveConnection(url: String, token: String) {
        val store = settings ?: return
        val cleaned = token.trim()
        val nextToken = if (cleaned.isEmpty() && store.configured()) store.token() else cleaned
        if (nextToken.length < 24) {
            _state.update { it.copy(error = "האסימון קצר מדי. צריך לפחות 24 תווים.") }
            return
        }
        try {
            store.saveConnection(url, nextToken)
        } catch (error: IllegalArgumentException) {
            _state.update { it.copy(error = error.message) }
            return
        }
        BalanceSchedule.ensure(getApplication())
        _state.update {
            it.copy(
                showSettings = false,
                configured = true,
                serverUrl = store.serverUrl(),
                error = null,
                report = null
            )
        }
        refresh(live = true)
    }

    fun clearConnection() {
        settings?.clearConnection()
        BalanceSchedule.cancel(getApplication())
        _state.update {
            it.copy(
                configured = false,
                showSettings = true,
                report = null,
                error = null,
                serverUrl = settings?.serverUrl() ?: DEFAULT_SERVER_URL
            )
        }
    }

    fun setLocalThreshold(provider: String, value: Double?) {
        val store = settings ?: return
        store.setLocalThreshold(provider, value)
        _state.update { it.copy(localThresholds = store.localThresholds()) }
        val report = _state.value.report ?: return
        viewModelScope.launch(Dispatchers.IO) {
            AlertSync.deliver(store, report) { Notifier(getApplication()).post(it) }
        }
    }

    fun refreshPermission() {
        _state.update { it.copy(notificationsOn = Notifier(getApplication()).canPost()) }
    }
}
