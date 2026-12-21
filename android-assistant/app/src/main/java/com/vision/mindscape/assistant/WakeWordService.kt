package com.vision.mindscape.assistant

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Unlocked-screen wake-word foreground service using Android's SpeechRecognizer.
 * Automatically pauses microphone capture whenever the screen locks/turns off
 * or while HudOverlayActivity holds foreground focus for WebView voice duplex.
 */
class WakeWordService : Service() {

    private val mainHandler = Handler(Looper.getMainLooper())
    private var speechRecognizer: SpeechRecognizer? = null
    private var screenStateReceiver: ScreenStateReceiver? = null

    private var userPaused = false
    private var hudOwnsMic = false
    private var isListening = false
    private var isLaunchingHud = false
    private var backgroundBridge: DeviceBridgeController? = null

    private val wakeRegex = Regex(
        pattern = """\b(?:hey\s+|ok\s+)?(vision|jarvis|friday|edith|karen|wizey|herbie|tony)\b[\s,.:;\-]*(.*)""",
        option = RegexOption.IGNORE_CASE
    )

    private val restartRunnable = Runnable {
        startRecognitionIfEligible()
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        startForegroundSafely(buildNotification(getStatusSummary()))
        registerScreenReceiver()
        backgroundBridge = DeviceBridgeController(this).also {
            it.startCommandPolling()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP_STANDBY -> {
                setStandbyPrefEnabled(this, false)
                mainHandler.post {
                    releaseSpeechRecognizer()
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
                return START_NOT_STICKY
            }
            ACTION_TOGGLE_PAUSE -> {
                userPaused = !userPaused
                if (userPaused) {
                    mainHandler.post { releaseSpeechRecognizer() }
                } else {
                    mainHandler.post { startRecognitionIfEligible() }
                }
                updateNotification()
            }
            ACTION_PAUSE_FOR_HUD -> {
                hudOwnsMic = true
                isLaunchingHud = false
                mainHandler.post { releaseSpeechRecognizer() }
                updateNotification()
            }
            ACTION_RESUME_AFTER_HUD -> {
                hudOwnsMic = false
                isLaunchingHud = false
                scheduleRestart(350L)
                updateNotification()
            }
            else -> {
                setStandbyPrefEnabled(this, true)
                hudOwnsMic = false
                isLaunchingHud = false
                mainHandler.post { startRecognitionIfEligible() }
                updateNotification()
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        releaseSpeechRecognizer()
        screenStateReceiver?.let {
            try {
                unregisterReceiver(it)
            } catch (_: IllegalArgumentException) {
            }
        }
        backgroundBridge?.stopWebSocketBridge()
        backgroundBridge = null
        screenStateReceiver = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun registerScreenReceiver() {
        val receiver = ScreenStateReceiver { isUnlockedAndInteractive ->
            mainHandler.post {
                if (isUnlockedAndInteractive) {
                    scheduleRestart(250L)
                } else {
                    releaseSpeechRecognizer()
                }
                updateNotification()
            }
        }
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_USER_PRESENT)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_SCREEN_OFF)
        }
        ContextCompat.registerReceiver(
            this,
            receiver,
            filter,
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
        screenStateReceiver = receiver
    }

    private fun hasRecordAudioPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun canListenRightNow(): Boolean {
        return !userPaused &&
            !hudOwnsMic &&
            !isLaunchingHud &&
            hasRecordAudioPermission() &&
            ScreenStateReceiver.isDeviceUnlockedAndInteractive(this) &&
            SpeechRecognizer.isRecognitionAvailable(this)
    }

    private fun scheduleRestart(delayMs: Long) {
        mainHandler.removeCallbacks(restartRunnable)
        mainHandler.postDelayed(restartRunnable, delayMs)
    }

    private fun startRecognitionIfEligible() {
        mainHandler.removeCallbacks(restartRunnable)
        if (!canListenRightNow()) {
            releaseSpeechRecognizer()
            updateNotification()
            return
        }
        if (isListening && speechRecognizer != null) {
            return
        }

        releaseSpeechRecognizer()

        try {
            val recognizer = SpeechRecognizer.createSpeechRecognizer(this)
            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    isListening = true
                }

                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}

                override fun onEndOfSpeech() {
                    isListening = false
                }

                override fun onError(error: Int) {
                    isListening = false
                    val delay = when (error) {
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> {
                            userPaused = true
                            releaseSpeechRecognizer()
                            updateNotification()
                            return
                        }
                        SpeechRecognizer.ERROR_RECOGNIZER_BUSY,
                        SpeechRecognizer.ERROR_AUDIO -> 900L
                        else -> 380L
                    }
                    if (canListenRightNow()) {
                        scheduleRestart(delay)
                    } else {
                        releaseSpeechRecognizer()
                        updateNotification()
                    }
                }

                override fun onResults(results: Bundle?) {
                    isListening = false
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    if (!handleCandidateTranscripts(matches)) {
                        scheduleRestart(250L)
                    }
                }

                override fun onPartialResults(partialResults: Bundle?) {
                    val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    handleCandidateTranscripts(matches)
                }

                override fun onEvent(eventType: Int, params: Bundle?) {}
            })

            val recognizerIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                )
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, packageName)
            }

            speechRecognizer = recognizer
            isListening = true
            recognizer.startListening(recognizerIntent)
        } catch (_: Exception) {
            releaseSpeechRecognizer()
            if (canListenRightNow()) {
                scheduleRestart(1200L)
            }
        }
    }

    private fun handleCandidateTranscripts(candidates: List<String>?): Boolean {
        if (candidates.isNullOrEmpty() || isLaunchingHud || hudOwnsMic) {
            return false
        }
        for (raw in candidates) {
            val text = raw.trim()
            if (text.isEmpty()) continue
            val match = wakeRegex.find(text) ?: continue
            val matchedWakeWord = match.groupValues.getOrNull(1)?.lowercase() ?: "vision"
            val trailingCommand = match.groupValues.getOrNull(2)?.trim().orEmpty()
            triggerHudWake(matchedWakeWord, trailingCommand)
            return true
        }
        return false
    }

    private fun triggerHudWake(wakeAgent: String, trailingCommand: String) {
        if (isLaunchingHud) return
        isLaunchingHud = true
        mainHandler.removeCallbacks(restartRunnable)
        // Strictly destroy SpeechRecognizer before foregrounding HUD WebView so audio hardware is free.
        releaseSpeechRecognizer()

        val launchIntent = Intent(this, HudOverlayActivity::class.java).apply {
            action = Intent.ACTION_ASSIST
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP
            )
            putExtra(HudOverlayActivity.EXTRA_FROM_WAKE_WORD, true)
            putExtra(HudOverlayActivity.EXTRA_WAKE_AGENT, wakeAgent)
            if (trailingCommand.isNotEmpty()) {
                putExtra(HudOverlayActivity.EXTRA_WAKE_COMMAND, trailingCommand)
            }
        }
        startActivity(launchIntent)
        updateNotification()
    }

    private fun releaseSpeechRecognizer() {
        isListening = false
        val current = speechRecognizer ?: return
        speechRecognizer = null
        try {
            current.cancel()
        } catch (_: Exception) {
        }
        try {
            current.destroy()
        } catch (_: Exception) {
        }
    }

    private fun getStatusSummary(): String {
        return when {
            userPaused -> "Standby Paused by Operator"
            hudOwnsMic -> getString(R.string.wake_notif_paused_hud)
            !ScreenStateReceiver.isDeviceUnlockedAndInteractive(this) ->
                getString(R.string.wake_notif_paused_locked)
            else -> getString(R.string.wake_notif_listening)
        }
    }

    private fun startForegroundSafely(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun updateNotification() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        manager.notify(NOTIFICATION_ID, buildNotification(getStatusSummary()))
    }

    private fun buildNotification(contentText: String): Notification {
        val summonIntent = PendingIntent.getActivity(
            this,
            101,
            Intent(this, HudOverlayActivity::class.java).apply {
                action = Intent.ACTION_ASSIST
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                putExtra(HudOverlayActivity.EXTRA_FROM_WAKE_WORD, true)
                putExtra(HudOverlayActivity.EXTRA_WAKE_AGENT, "vision")
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val toggleIntent = PendingIntent.getService(
            this,
            102,
            Intent(this, WakeWordService::class.java).apply { action = ACTION_TOGGLE_PAUSE },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = PendingIntent.getService(
            this,
            103,
            Intent(this, WakeWordService::class.java).apply { action = ACTION_STOP_STANDBY },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_hud_core)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(contentText)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(summonIntent)
            .addAction(0, getString(R.string.action_summon_now), summonIntent)
            .addAction(0, getString(R.string.action_pause_resume), toggleIntent)
            .addAction(0, getString(R.string.action_stop_service), stopIntent)
            .build()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.wake_channel_name),
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = getString(R.string.wake_channel_desc)
                setShowBadge(false)
            }
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.createNotificationChannel(channel)
        }
    }

    companion object {
        private const val CHANNEL_ID = "vision_wake_standby_channel"
        private const val NOTIFICATION_ID = 7042
        private const val PREFS_NAME = "vision_assistant_prefs"
        private const val KEY_STANDBY_ENABLED = "standby_enabled"

        const val ACTION_START_STANDBY = "com.vision.mindscape.assistant.ACTION_START_STANDBY"
        const val ACTION_TOGGLE_PAUSE = "com.vision.mindscape.assistant.ACTION_TOGGLE_PAUSE"
        const val ACTION_STOP_STANDBY = "com.vision.mindscape.assistant.ACTION_STOP_STANDBY"
        const val ACTION_PAUSE_FOR_HUD = "com.vision.mindscape.assistant.ACTION_PAUSE_FOR_HUD"
        const val ACTION_RESUME_AFTER_HUD = "com.vision.mindscape.assistant.ACTION_RESUME_AFTER_HUD"

        fun isStandbyPrefEnabled(context: Context): Boolean {
            return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_STANDBY_ENABLED, true)
        }

        fun setStandbyPrefEnabled(context: Context, enabled: Boolean) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_STANDBY_ENABLED, enabled)
                .apply()
        }

        fun sendServiceAction(context: Context, action: String) {
            val intent = Intent(context, WakeWordService::class.java).apply {
                this.action = action
            }
            if (action == ACTION_START_STANDBY) {
                ContextCompat.startForegroundService(context, intent)
            } else {
                context.startService(intent)
            }
        }
    }
}
