package com.vision.mindscape.assistant

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.webkit.JavascriptInterface
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.Socket
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLSocketFactory
import kotlin.concurrent.thread

/**
 * Honest permission-gated Android hardware bridge for W.I.Z.E.Y.
 * Exposes a WebView JavascriptInterface (`AndroidDeviceBridge`), a background
 * RFC 6455 WebSocket client to `/ws/bridge`, and a resilient HTTP command polling
 * loop (`/api/devices/:deviceId/commands`) so PC-to-Android commands work even
 * when the screen dims or mobile WebSockets pause.
 */
class DeviceBridgeController(
    private val context: Context,
    initialHudBaseUri: Uri = resolveConfiguredBaseUri(context),
    private val bridgeToken: String? = null
) {
    @Volatile
    private var hudBaseUri: Uri = initialHudBaseUri
    private val running = AtomicBoolean(false)
    private val pollingRunning = AtomicBoolean(false)
    private val random = SecureRandom()
    @Volatile
    private var torchEnabled = false
    private val torchCallbackRegistered = AtomicBoolean(false)
    @Volatile
    private var lastTorchReadbackAt = 0L
    @Volatile
    private var torchReadbackCameraId: String? = null

    fun getDeviceSignature(): String = getOrCreateDeviceSignature(context)

    fun getDeviceId(): String = getOrCreateDeviceId(context)

    fun getHudBaseUri(): Uri = hudBaseUri

    fun updateHudBaseUri(newUri: Uri) {
        val scheme = newUri.scheme?.lowercase().orEmpty()
        if (scheme != "https" && scheme != "http") return
        if (newUri.host.isNullOrBlank()) return
        hudBaseUri = newUri
        saveConfiguredBaseUrl(context, newUri.toString())
    }

    fun startWebSocketBridge(deviceId: String = getDeviceId()) {
        if (!running.compareAndSet(false, true)) {
            startCommandPolling(deviceId)
            return
        }
        thread(isDaemon = true, name = "VisionWsBridge") {
            while (running.get()) {
                try {
                    connectAndLoop(deviceId)
                } catch (_: Exception) {
                    // Transient network failures reconnect cleanly without blocking HUD
                }
                if (!running.get()) break
                try {
                    Thread.sleep(5000L)
                } catch (_: InterruptedException) {
                    break
                }
            }
        }
        startCommandPolling(deviceId)
    }

    fun startCommandPolling(deviceId: String = getDeviceId()) {
        if (!pollingRunning.compareAndSet(false, true)) return
        thread(isDaemon = true, name = "VisionHttpPoll") {
            var tick = 0
            while (pollingRunning.get()) {
                try {
                    if (tick % 3 == 0) {
                        postDeviceTelemetry(deviceId)
                    }
                    pollAndExecuteCommands(deviceId)
                } catch (_: Exception) {
                    // Ignore transient network errors and retry cleanly
                }
                tick += 1
                if (!pollingRunning.get()) break
                try {
                    Thread.sleep(4000L)
                } catch (_: InterruptedException) {
                    break
                }
            }
        }
    }

    fun stopWebSocketBridge() {
        running.set(false)
        pollingRunning.set(false)
    }

    @JavascriptInterface
    fun getDeviceSignatureValue(): String = getDeviceSignature()

    @JavascriptInterface
    fun getServerBaseUrl(): String = hudBaseUri.toString()

    @JavascriptInterface
    fun getDeviceTelemetryJson(): String {
        val battery = readBatteryTelemetry()
        val audio = readAudioTelemetry()
        val root = JSONObject().apply {
            put("device_id", getDeviceId())
            put("device_signature", getDeviceSignature())
            put("device_type", "phone")
            put("platform", "android_${Build.VERSION.SDK_INT}")
            put("torch_on", torchEnabled)
            put("camera_permission", hasPermission(Manifest.permission.CAMERA))
            put("mic_permission", hasPermission(Manifest.permission.RECORD_AUDIO))
            put("battery_pct", battery.first)
            put("charging", battery.second)
            put("volume_pct", audio.first)
            put("muted", audio.second)
        }
        return root.toString()
    }

    @JavascriptInterface
    fun executeDeviceActionJson(action: String, confirmed: Boolean): String {
        val result = executeAction(action.trim().lowercase(), confirmed)
        return result.toString()
    }

    fun executeAction(
        action: String,
        confirmed: Boolean,
        message: String? = null,
        params: JSONObject? = null
    ): JSONObject {
        if (!confirmed) {
            return JSONObject().apply {
                put("ok", false)
                put("status", "confirmation_required")
                put("requires_confirmation", true)
                put("action", action)
                put("message", "Operator confirmation required before executing Android device action '$action'.")
            }
        }

        val parsedValue = params?.let {
            when {
                it.has("level_pct") -> it.optInt("level_pct", -1).takeIf { v -> v >= 0 }
                it.has("percent") -> it.optInt("percent", -1).takeIf { v -> v >= 0 }
                it.has("volume_pct") -> it.optInt("volume_pct", -1).takeIf { v -> v >= 0 }
                it.has("brightness_pct") -> it.optInt("brightness_pct", -1).takeIf { v -> v >= 0 }
                it.has("value") -> it.optInt("value", -1).takeIf { v -> v >= 0 }
                else -> null
            }
        }

        return when (action) {
            "turn_on", "torch_on", "flashlight_on", "android_torch_on" -> setTorchState(true)
            "turn_off", "torch_off", "flashlight_off", "android_torch_off" -> setTorchState(false)
            "set_volume", "volume", "android_volume" -> setVolumePercent(parsedValue)
            "set_brightness", "brightness", "android_brightness" -> setBrightnessPercent(parsedValue)
            "vibrate", "vibration", "android_vibrate" -> {
                val ms = params?.optLong("duration_ms", 250L) ?: 250L
                triggerVibration(ms)
            }
            "airplane_mode_status", "get_airplane_mode" -> readAirplaneModeState(false)
            "airplane_mode", "airplane_mode_on", "airplane_mode_off", "toggle_airplane_mode" -> readAirplaneModeState(true)
            "notify", "notification", "android_notify" -> showRemoteNotification(message ?: "Remote V.I.S.I.O.N. alert")
            "status", "battery", "audio_status", "android_telemetry" -> {
                val battery = readBatteryTelemetry()
                val audio = readAudioTelemetry()
                val airplane = readAirplaneModeState(false).optJSONObject("data")?.optBoolean("airplane_mode", false) ?: false
                JSONObject().apply {
                    put("ok", true)
                    put("status", "success")
                    put("verified_readback", true)
                    put("action", action)
                    put("message", "Android telemetry read (battery ${battery.first}%, volume ${audio.first}%, airplane ${if (airplane) "ON" else "OFF"}).")
                    put("data", JSONObject().apply {
                        put("torch_on", torchEnabled)
                        put("battery_pct", battery.first)
                        put("charging", battery.second)
                        put("volume_pct", audio.first)
                        put("muted", audio.second)
                        put("airplane_mode", airplane)
                    })
                }
            }
            else -> JSONObject().apply {
                put("ok", false)
                put("status", "error")
                put("action", action)
                put("message", "Unsupported Android hardware action '$action'.")
            }
        }
    }

    private fun showRemoteNotification(text: String): JSONObject {
        return try {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return JSONObject().apply {
                    put("ok", false)
                    put("status", "error")
                    put("message", "NotificationManager unavailable.")
                }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val channel = NotificationChannel(
                    REMOTE_NOTIF_CHANNEL_ID,
                    "V.I.S.I.O.N. Remote Alerts",
                    NotificationManager.IMPORTANCE_DEFAULT
                )
                manager.createNotificationChannel(channel)
            }
            val notif = NotificationCompat.Builder(context, REMOTE_NOTIF_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_hud_core)
                .setContentTitle("V.I.S.I.O.N. Command")
                .setContentText(text.take(240))
                .setAutoCancel(true)
                .build()
            manager.notify((System.currentTimeMillis() and 0x7fff).toInt(), notif)
            JSONObject().apply {
                put("ok", true)
                put("status", "success")
                put("action", "notify")
                put("message", "Notification displayed on Android companion.")
            }
        } catch (ex: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("status", "error")
                put("message", "Failed to show notification: ${ex.message ?: "unknown error"}")
            }
        }
    }

    private fun ensureTorchCallbackRegistered(cameraManager: CameraManager) {
        if (torchCallbackRegistered.compareAndSet(false, true)) {
            try {
                cameraManager.registerTorchCallback(
                    object : CameraManager.TorchCallback() {
                        override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
                            torchEnabled = enabled
                            lastTorchReadbackAt = System.currentTimeMillis()
                            if (enabled || torchReadbackCameraId == cameraId) {
                                torchReadbackCameraId = cameraId
                            }
                        }

                        override fun onTorchModeUnavailable(cameraId: String) {
                            if (torchReadbackCameraId == cameraId) {
                                torchReadbackCameraId = null
                            }
                        }
                    },
                    null
                )
            } catch (_: Exception) {
                torchCallbackRegistered.set(false)
            }
        }
    }

    private fun setTorchState(enable: Boolean): JSONObject {
        if (!hasPermission(Manifest.permission.CAMERA)) {
            return JSONObject().apply {
                put("ok", false)
                put("status", "error")
                put("action", if (enable) "android_torch_on" else "android_torch_off")
                put("message", "Hardware bridge not connected / permission not granted (Android CAMERA permission missing for torch).")
            }
        }
        return try {
            val cameraManager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            ensureTorchCallbackRegistered(cameraManager)
            val cameraId = cameraManager.cameraIdList.firstOrNull { id ->
                val chars = cameraManager.getCameraCharacteristics(id)
                chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
            }
            if (cameraId == null) {
                return JSONObject().apply {
                    put("ok", false)
                    put("status", "error")
                    put("message", "No hardware camera flash unit detected on this Android device.")
                }
            }
            val beforeTs = System.currentTimeMillis()
            cameraManager.setTorchMode(cameraId, enable)
            var observed = false
            val deadline = beforeTs + 1500L
            while (System.currentTimeMillis() < deadline) {
                if (lastTorchReadbackAt >= beforeTs && torchEnabled == enable) {
                    observed = true
                    break
                }
                try {
                    Thread.sleep(50L)
                } catch (_: InterruptedException) {
                    break
                }
            }
            if (!observed) {
                return JSONObject().apply {
                    put("ok", false)
                    put("status", "readback_unverified")
                    put("verified_readback", false)
                    put("action", if (enable) "android_torch_on" else "android_torch_off")
                    put("message", "Flashlight command was sent, but OS TorchCallback read-back did not confirm the requested state.")
                    put("data", JSONObject().put("torch_on", torchEnabled).put("verified_readback", false))
                }
            }
            JSONObject().apply {
                put("ok", true)
                put("status", "success")
                put("verified_readback", true)
                put("action", if (enable) "android_torch_on" else "android_torch_off")
                put("message", "Android hardware flashlight verified ${if (torchEnabled) "ON" else "OFF"} (no timeout, no camera stream).")
                put("data", JSONObject().put("torch_on", torchEnabled).put("verified_readback", true))
            }
        } catch (ex: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("status", "error")
                put("verified_readback", false)
                put("message", "Failed to toggle Android flashlight: ${ex.message ?: "hardware error"}")
            }
        }
    }

    private fun setVolumePercent(targetPct: Int?): JSONObject {
        return try {
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                ?: return JSONObject().apply {
                    put("ok", false)
                    put("status", "error")
                    put("verified_readback", false)
                    put("message", "AudioManager unavailable.")
                }
            val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val clampedPct = (targetPct ?: ((audio.getStreamVolume(AudioManager.STREAM_MUSIC) * 100) / max)).coerceIn(0, 100)
            val desiredIndex = Math.round((clampedPct / 100.0) * max).toInt().coerceIn(0, max)
            audio.setStreamVolume(AudioManager.STREAM_MUSIC, desiredIndex, 0)
            val actualIndex = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
            val actualPct = (actualIndex * 100) / max
            JSONObject().apply {
                put("ok", true)
                put("status", "success")
                put("verified_readback", true)
                put("action", "set_volume")
                put("message", "Android media volume read back at $actualPct%.")
                put("data", JSONObject().apply {
                    put("volume_pct", actualPct)
                    put("volume_index", actualIndex)
                    put("volume_max", max)
                    put("muted", actualIndex == 0)
                    put("verified_readback", true)
                })
            }
        } catch (ex: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("status", "error")
                put("verified_readback", false)
                put("message", "Failed to set Android volume: ${ex.message ?: "hardware error"}")
            }
        }
    }

    private fun setBrightnessPercent(targetPct: Int?): JSONObject {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !android.provider.Settings.System.canWrite(context)) {
                return JSONObject().apply {
                    put("ok", false)
                    put("status", "permission_required")
                    put("verified_readback", false)
                    put("action", "set_brightness")
                    put("message", "WRITE_SETTINGS permission is not granted on Android. No brightness change was executed.")
                }
            }
            val resolver = context.contentResolver
            val currentRaw = android.provider.Settings.System.getInt(resolver, android.provider.Settings.System.SCREEN_BRIGHTNESS, 128)
            val clampedPct = (targetPct ?: ((currentRaw * 100) / 255)).coerceIn(0, 100)
            val desiredRaw = Math.round((clampedPct / 100.0) * 255.0).toInt().coerceIn(0, 255)
            android.provider.Settings.System.putInt(
                resolver,
                android.provider.Settings.System.SCREEN_BRIGHTNESS_MODE,
                android.provider.Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
            )
            android.provider.Settings.System.putInt(
                resolver,
                android.provider.Settings.System.SCREEN_BRIGHTNESS,
                desiredRaw
            )
            val actualRaw = android.provider.Settings.System.getInt(resolver, android.provider.Settings.System.SCREEN_BRIGHTNESS, -1)
            val actualPct = if (actualRaw >= 0) (actualRaw * 100) / 255 else -1
            JSONObject().apply {
                put("ok", actualRaw >= 0)
                put("status", if (actualRaw >= 0) "success" else "readback_unverified")
                put("verified_readback", actualRaw >= 0)
                put("action", "set_brightness")
                put("message", "Android screen brightness read back at $actualPct%.")
                put("data", JSONObject().apply {
                    put("brightness_pct", actualPct)
                    put("brightness_raw", actualRaw)
                    put("verified_readback", actualRaw >= 0)
                })
            }
        } catch (ex: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("status", "error")
                put("verified_readback", false)
                put("message", "Failed to set Android brightness: ${ex.message ?: "hardware error"}")
            }
        }
    }

    private fun triggerVibration(durationMs: Long): JSONObject {
        return try {
            val safeMs = durationMs.coerceIn(50L, 1500L)
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? android.os.VibratorManager
                vm?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                context.getSystemService(Context.VIBRATOR_SERVICE) as? android.os.Vibrator
            }
            if (vibrator == null || !vibrator.hasVibrator()) {
                return JSONObject().apply {
                    put("ok", false)
                    put("status", "unsupported")
                    put("verified_readback", false)
                    put("action", "vibrate")
                    put("message", "No vibrator hardware is available on this device.")
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(
                    android.os.VibrationEffect.createOneShot(
                        safeMs,
                        android.os.VibrationEffect.DEFAULT_AMPLITUDE
                    )
                )
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(safeMs)
            }
            JSONObject().apply {
                put("ok", true)
                put("status", "success")
                put("verified_readback", false)
                put("action", "vibrate")
                put("message", "Vibration pulse dispatched (${safeMs}ms). Android does not provide a hardware vibration state read-back.")
                put("data", JSONObject().apply {
                    put("duration_ms", safeMs)
                    put("dispatched", true)
                    put("verified_readback", false)
                })
            }
        } catch (ex: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("status", "error")
                put("verified_readback", false)
                put("message", "Failed to trigger vibration: ${ex.message ?: "hardware error"}")
            }
        }
    }

    private fun readAirplaneModeState(requestedToggle: Boolean): JSONObject {
        return try {
            val isOn = android.provider.Settings.Global.getInt(
                context.contentResolver,
                android.provider.Settings.Global.AIRPLANE_MODE_ON,
                0
            ) == 1
            JSONObject().apply {
                put("ok", !requestedToggle)
                put("status", if (requestedToggle) "os_restricted" else "success")
                put("verified_readback", true)
                put("action", "airplane_mode")
                put(
                    "message",
                    if (requestedToggle) {
                        "Android blocks non-system apps from toggling Airplane Mode. Current OS state read back: ${if (isOn) "ON" else "OFF"}."
                    } else {
                        "Android Airplane Mode state read back: ${if (isOn) "ON" else "OFF"}."
                    }
                )
                put("data", JSONObject().apply {
                    put("airplane_mode", isOn)
                    put("verified_readback", true)
                    put("os_restricted_toggle", requestedToggle)
                })
            }
        } catch (ex: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("status", "error")
                put("verified_readback", false)
                put("message", "Failed to read Airplane Mode state: ${ex.message ?: "unknown error"}")
            }
        }
    }

    private fun readBatteryTelemetry(): Pair<Int, Boolean> {
        val intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val status = intent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val pct = if (level >= 0 && scale > 0) (level * 100) / scale else -1
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
            status == BatteryManager.BATTERY_STATUS_FULL
        return pct to charging
    }

    private fun readAudioTelemetry(): Pair<Int, Boolean> {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        val cur = audio?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: 0
        val max = audio?.getStreamMaxVolume(AudioManager.STREAM_MUSIC)?.coerceAtLeast(1) ?: 1
        return ((cur * 100) / max) to (cur == 0)
    }

    private fun hasPermission(permission: String): Boolean {
        return ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
    }

    private fun postDeviceTelemetry(deviceId: String) {
        val base = hudBaseUri.toString().trimEnd('/')
        val url = URL("$base/api/devices/${Uri.encode(deviceId)}/telemetry")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 6000
            readTimeout = 6000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("x-device-signature", getDeviceSignature())
            if (!bridgeToken.isNullOrBlank()) {
                setRequestProperty("Authorization", "Bearer $bridgeToken")
            }
        }
        val battery = readBatteryTelemetry()
        val body = JSONObject().apply {
            put("platform", "android")
            put("label", "Android Companion (${Build.MODEL})")
            put("battery_pct", battery.first)
            put("charging", battery.second)
            put("torch_on", torchEnabled)
            put("capability_flags", JSONObject().put("torch_supported", true))
        }.toString()
        conn.outputStream.use { it.write(body.toByteArray(StandardCharsets.UTF_8)) }
        conn.responseCode
        conn.disconnect()
    }

    private fun pollAndExecuteCommands(deviceId: String) {
        val base = hudBaseUri.toString().trimEnd('/')
        val url = URL("$base/api/devices/${Uri.encode(deviceId)}/commands")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 6000
            readTimeout = 6000
            setRequestProperty("x-device-signature", getDeviceSignature())
            if (!bridgeToken.isNullOrBlank()) {
                setRequestProperty("Authorization", "Bearer $bridgeToken")
            }
        }
        val code = conn.responseCode
        if (code !in 200..299) {
            conn.disconnect()
            return
        }
        val bodyText = conn.inputStream.bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
        conn.disconnect()
        val parsed = JSONObject(bodyText)
        val commands = parsed.optJSONArray("commands") ?: return
        for (i in 0 until commands.length()) {
            val item = commands.optJSONObject(i) ?: continue
            val reqId = item.optString("request_id", item.optString("id", ""))
            val cmd = item.optString("action", item.optString("command", "")).trim().lowercase()
            val message = item.optString("message", item.optString("text", ""))
            val cmdParams = (item.optJSONObject("params") ?: JSONObject()).apply {
                if (!has("value") && item.has("value") && !item.isNull("value")) {
                    put("value", item.opt("value"))
                }
            }
            val isConfirmed = if (item.has("confirmed")) item.optBoolean("confirmed", false) else true
            val res = executeAction(cmd, confirmed = isConfirmed, message = message.ifBlank { null }, params = cmdParams)
            sendCommandAck(deviceId, reqId, cmd, res)
        }
    }

    private fun sendCommandAck(deviceId: String, requestId: String, action: String, res: JSONObject) {
        val base = hudBaseUri.toString().trimEnd('/')
        val url = URL("$base/api/devices/${Uri.encode(deviceId)}/commands/ack")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 6000
            readTimeout = 6000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("x-device-signature", getDeviceSignature())
            if (!bridgeToken.isNullOrBlank()) {
                setRequestProperty("Authorization", "Bearer $bridgeToken")
            }
        }
        val payload = JSONObject().apply {
            put("request_id", requestId)
            put("command_id", requestId)
            put("device_id", deviceId)
            put("action", action)
            put("ok", res.optBoolean("ok", false))
            put("status", res.optString("status", "error"))
            put("message", res.optString("message", ""))
            if (res.has("data")) put("data", res.getJSONObject("data"))
        }.toString()
        conn.outputStream.use { it.write(payload.toByteArray(StandardCharsets.UTF_8)) }
        conn.responseCode
        conn.disconnect()
    }

    private fun connectAndLoop(deviceId: String) {
        val host = hudBaseUri.host ?: return
        val secure = hudBaseUri.scheme.equals("https", ignoreCase = true)
        val port = if (hudBaseUri.port > 0) hudBaseUri.port else if (secure) 443 else 80
        val socket: Socket = if (secure) {
            SSLSocketFactory.getDefault().createSocket(host, port)
        } else {
            Socket(host, port)
        }
        socket.use { sock ->
            sock.soTimeout = 30000
            val out = sock.getOutputStream()
            val input = sock.getInputStream()

            val keyBytes = ByteArray(16)
            random.nextBytes(keyBytes)
            val wsKey = Base64.getEncoder().encodeToString(keyBytes)
            val sig = getDeviceSignature()
            val headers = buildString {
                append("GET /ws/bridge?device_id=").append(Uri.encode(deviceId))
                append("&platform=android HTTP/1.1\r\n")
                append("Host: ").append(host).append(":").append(port).append("\r\n")
                append("Upgrade: websocket\r\n")
                append("Connection: Upgrade\r\n")
                append("Sec-WebSocket-Key: ").append(wsKey).append("\r\n")
                append("Sec-WebSocket-Version: 13\r\n")
                append("x-device-signature: ").append(sig).append("\r\n")
                if (!bridgeToken.isNullOrBlank()) {
                    append("Authorization: Bearer ").append(bridgeToken).append("\r\n")
                }
                append("\r\n")
            }
            out.write(headers.toByteArray(StandardCharsets.UTF_8))
            out.flush()

            val responseHeader = readHttpResponseHeader(input)
            if (!responseHeader.startsWith("HTTP/1.1 101")) return

            val registerPayload = JSONObject().apply {
                put("type", "register")
                put("device_id", deviceId)
                put("device_signature", sig)
                put("label", "Android Companion (${Build.MODEL})")
                put("device_type", "android_phone")
                put("capabilities", JSONArray(listOf("turn_on", "turn_off", "android_torch_on", "android_torch_off", "torch", "set_volume", "volume", "set_brightness", "brightness", "vibrate", "vibration", "airplane_mode", "read_state", "battery", "audio_status", "notify")))
                put("permission_tier", "confirm_required")
                put("permission_granted", hasPermission(Manifest.permission.CAMERA))
                put("bridge_type", "android_websocket")
            }
            sendMaskedTextFrame(out, registerPayload.toString())

            while (running.get()) {
                val frame = readTextOrControlFrame(input) ?: break
                val opcode = frame.first
                val payloadBytes = frame.second
                when (opcode) {
                    0x8 -> break
                    0x9 -> sendMaskedFrame(out, 0xA, payloadBytes)
                    0x1 -> {
                        val text = String(payloadBytes, StandardCharsets.UTF_8)
                        val msg = JSONObject(text)
                        val msgType = msg.optString("type").lowercase()
                        if (msgType == "command" || msgType == "device_command") {
                            val reqId = msg.optString("request_id")
                            val action = msg.optString("action", msg.optString("command", "")).trim().lowercase()
                            val note = msg.optString("message", "")
                            val wsParams = (msg.optJSONObject("params") ?: JSONObject()).apply {
                                if (!has("value") && msg.has("value") && !msg.isNull("value")) {
                                    put("value", msg.opt("value"))
                                }
                            }
                            val isConfirmed = if (msg.has("confirmed")) msg.optBoolean("confirmed", false) else true
                            val res = executeAction(action, confirmed = isConfirmed, message = note.ifBlank { null }, params = wsParams)
                            val ack = JSONObject().apply {
                                put("type", "ack")
                                put("request_id", reqId)
                                put("device_id", deviceId)
                                put("action", action)
                                put("ok", res.optBoolean("ok", false))
                                put("status", res.optString("status", "error"))
                                put("message", res.optString("message", ""))
                                if (res.has("data")) put("data", res.getJSONObject("data"))
                            }
                            sendMaskedTextFrame(out, ack.toString())
                        }
                    }
                }
            }
        }
    }

    private fun readHttpResponseHeader(input: InputStream): String {
        val baos = ByteArrayOutputStream()
        var state = 0
        while (baos.size() < 8192) {
            val b = input.read()
            if (b < 0) break
            baos.write(b)
            state = when {
                state == 0 && b == '\r'.code -> 1
                state == 1 && b == '\n'.code -> 2
                state == 2 && b == '\r'.code -> 3
                state == 3 && b == '\n'.code -> 4
                b == '\r'.code -> 1
                else -> 0
            }
            if (state == 4) break
        }
        return String(baos.toByteArray(), StandardCharsets.UTF_8)
    }

    private fun readTextOrControlFrame(input: InputStream): Pair<Int, ByteArray>? {
        val b0 = input.read()
        val b1 = input.read()
        if (b0 < 0 || b1 < 0) return null
        val opcode = b0 and 0x0f
        val masked = (b1 and 0x80) != 0
        var len = (b1 and 0x7f).toLong()
        if (len == 126L) {
            val hi = input.read()
            val lo = input.read()
            if (hi < 0 || lo < 0) return null
            len = ((hi shl 8) or lo).toLong()
        } else if (len == 127L) {
            var v = 0L
            for (i in 0 until 8) {
                val x = input.read()
                if (x < 0) return null
                v = (v shl 8) or (x.toLong() and 0xff)
            }
            len = v
        }
        if (len > 1024 * 1024) return null
        val maskKey = ByteArray(4)
        if (masked) {
            readExact(input, maskKey)
        }
        val data = ByteArray(len.toInt())
        readExact(input, data)
        if (masked) {
            for (i in data.indices) {
                data[i] = (data[i].toInt() xor maskKey[i % 4].toInt()).toByte()
            }
        }
        return opcode to data
    }

    private fun readExact(input: InputStream, buf: ByteArray) {
        var off = 0
        while (off < buf.size) {
            val n = input.read(buf, off, buf.size - off)
            if (n < 0) throw IllegalStateException("EOF")
            off += n
        }
    }

    private fun sendMaskedTextFrame(out: OutputStream, text: String) {
        sendMaskedFrame(out, 0x1, text.toByteArray(StandardCharsets.UTF_8))
    }

    private fun sendMaskedFrame(out: OutputStream, opcode: Int, payload: ByteArray) {
        val mask = ByteArray(4)
        random.nextBytes(mask)
        val baos = ByteArrayOutputStream()
        baos.write(0x80 or (opcode and 0x0f))
        val len = payload.size
        when {
            len < 126 -> baos.write(0x80 or len)
            len < 65536 -> {
                baos.write(0x80 or 126)
                baos.write((len shr 8) and 0xff)
                baos.write(len and 0xff)
            }
            else -> {
                baos.write(0x80 or 127)
                for (shift in 56 downTo 0 step 8) {
                    baos.write(((len.toLong() shr shift) and 0xff).toInt())
                }
            }
        }
        baos.write(mask)
        val maskedPayload = ByteArray(len)
        for (i in 0 until len) {
            maskedPayload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
        }
        baos.write(maskedPayload)
        synchronized(out) {
            out.write(baos.toByteArray())
            out.flush()
        }
    }

    companion object {
        private const val PREFS_NAME = "vision_assistant_prefs"
        private const val KEY_SERVER_BASE_URL = "server_base_url"
        private const val KEY_DEVICE_SIGNATURE = "device_signature_v1"
        private const val KEY_DEVICE_ID = "device_id_v1"
        private const val REMOTE_NOTIF_CHANNEL_ID = "vision_remote_commands"

        fun resolveConfiguredBaseUri(context: Context): Uri {
            val saved = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_SERVER_BASE_URL, null)
                ?.trim()
                .orEmpty()
            val raw = if (saved.startsWith("https://") || saved.startsWith("http://")) {
                saved
            } else {
                BuildConfig.HUD_BASE_URL
            }
            return Uri.parse(raw)
        }

        fun saveConfiguredBaseUrl(context: Context, url: String) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_SERVER_BASE_URL, url.trim().trimEnd('/'))
                .apply()
        }

        fun getOrCreateDeviceSignature(context: Context): String {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val existing = prefs.getString(KEY_DEVICE_SIGNATURE, null)?.trim()
            if (!existing.isNullOrBlank()) return existing
            val generated = "android_sig_${UUID.randomUUID().toString().replace("-", "").take(20)}"
            prefs.edit().putString(KEY_DEVICE_SIGNATURE, generated).apply()
            return generated
        }

        fun getOrCreateDeviceId(context: Context): String {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val existing = prefs.getString(KEY_DEVICE_ID, null)?.trim()
            if (!existing.isNullOrBlank()) return existing
            val generated = "android_${UUID.randomUUID().toString().replace("-", "").take(10)}"
            prefs.edit().putString(KEY_DEVICE_ID, generated).apply()
            return generated
        }
    }
}
