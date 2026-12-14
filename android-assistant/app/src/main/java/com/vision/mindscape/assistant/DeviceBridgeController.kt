package com.vision.mindscape.assistant

import android.Manifest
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
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLSocketFactory
import kotlin.concurrent.thread

/**
 * Honest permission-gated Android hardware bridge for W.I.Z.E.Y.
 * Exposes both a WebView JavascriptInterface (`AndroidDeviceBridge`) and a
 * background RFC 6455 WebSocket client to `/ws/bridge`.
 */
class DeviceBridgeController(
    private val context: Context,
    private val hudBaseUri: Uri,
    private val bridgeToken: String? = null
) {
    private val running = AtomicBoolean(false)
    private val random = SecureRandom()
    @Volatile
    private var torchEnabled = false

    fun startWebSocketBridge(deviceId: String = "android_device_torch") {
        if (!running.compareAndSet(false, true)) return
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
    }

    fun stopWebSocketBridge() {
        running.set(false)
    }

    @JavascriptInterface
    fun getDeviceTelemetryJson(): String {
        val battery = readBatteryTelemetry()
        val audio = readAudioTelemetry()
        val root = JSONObject().apply {
            put("device_id", "android_device_torch")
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

    fun executeAction(action: String, confirmed: Boolean): JSONObject {
        if (!confirmed) {
            return JSONObject().apply {
                put("ok", false)
                put("status", "confirmation_required")
                put("requires_confirmation", true)
                put("action", action)
                put("message", "Operator confirmation required before executing Android device action '$action'.")
            }
        }

        return when (action) {
            "turn_on", "torch_on", "flashlight_on" -> setTorchState(true)
            "turn_off", "torch_off", "flashlight_off" -> setTorchState(false)
            "status", "battery", "audio_status" -> {
                val battery = readBatteryTelemetry()
                val audio = readAudioTelemetry()
                JSONObject().apply {
                    put("ok", true)
                    put("status", "success")
                    put("action", action)
                    put("message", "Android telemetry read (battery ${battery.first}%, volume ${audio.first}%).")
                    put("data", JSONObject().apply {
                        put("torch_on", torchEnabled)
                        put("battery_pct", battery.first)
                        put("charging", battery.second)
                        put("volume_pct", audio.first)
                        put("muted", audio.second)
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

    private fun setTorchState(enable: Boolean): JSONObject {
        if (!hasPermission(Manifest.permission.CAMERA)) {
            return JSONObject().apply {
                put("ok", false)
                put("status", "error")
                put("action", if (enable) "turn_on" else "turn_off")
                put("message", "Hardware bridge not connected / permission not granted (Android CAMERA permission missing for torch).")
            }
        }
        return try {
            val cameraManager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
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
            cameraManager.setTorchMode(cameraId, enable)
            torchEnabled = enable
            JSONObject().apply {
                put("ok", true)
                put("status", "success")
                put("action", if (enable) "turn_on" else "turn_off")
                put("message", "Android hardware flashlight turned ${if (enable) "ON" else "OFF"}.")
                put("data", JSONObject().put("torch_on", enable))
            }
        } catch (ex: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("status", "error")
                put("message", "Failed to toggle Android flashlight: ${ex.message ?: "hardware error"}")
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
            val headers = buildString {
                append("GET /ws/bridge HTTP/1.1\r\n")
                append("Host: ").append(host).append(":").append(port).append("\r\n")
                append("Upgrade: websocket\r\n")
                append("Connection: Upgrade\r\n")
                append("Sec-WebSocket-Key: ").append(wsKey).append("\r\n")
                append("Sec-WebSocket-Version: 13\r\n")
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
                put("label", "Android Companion (${Build.MODEL})")
                put("device_type", "android_phone")
                put("capabilities", JSONArray(listOf("turn_on", "turn_off", "torch", "battery", "audio_status")))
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
                        if (msg.optString("type") == "command") {
                            val reqId = msg.optString("request_id")
                            val action = msg.optString("action")
                            val res = executeAction(action, confirmed = true)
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
}
