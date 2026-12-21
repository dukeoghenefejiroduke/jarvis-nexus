package com.vision.mindscape.assistant

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

/**
 * Fullscreen hardware-accelerated HUD container responding to Android ASSIST,
 * VOICE_COMMAND, launcher launches, and unlocked-screen WakeWordService triggers.
 */
class HudOverlayActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var standbyToggleBtn: Button
    private lateinit var statusLabel: TextView
    private lateinit var deviceBridgeController: DeviceBridgeController
    private var standbyActive = false

    private val hudBaseUri: Uri
        get() = if (::deviceBridgeController.isInitialized) {
            deviceBridgeController.getHudBaseUri()
        } else {
            DeviceBridgeController.resolveConfiguredBaseUri(this)
        }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        val micGranted = results[Manifest.permission.RECORD_AUDIO] == true ||
            hasPermission(Manifest.permission.RECORD_AUDIO)
        if (micGranted && WakeWordService.isStandbyPrefEnabled(this)) {
            standbyActive = true
            WakeWordService.sendServiceAction(this, WakeWordService.ACTION_START_STANDBY)
            // Keep WebView mic unblocked while Activity is in foreground.
            WakeWordService.sendServiceAction(this, WakeWordService.ACTION_PAUSE_FOR_HUD)
        }
        updateStandbyUi()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setupContentLayout()
        deviceBridgeController = DeviceBridgeController(
            this,
            DeviceBridgeController.resolveConfiguredBaseUri(this)
        )
        configureWebView()
        setupBackNavigation()
        requestRuntimePermissionsIfNeeded()
        deviceBridgeController.startWebSocketBridge()

        val initialUrl = buildHudUrlFromIntent(intent)
        webView.loadUrl(initialUrl, buildSignatureHeaders())
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val targetUrl = buildHudUrlFromIntent(intent)
        webView.loadUrl(targetUrl, buildSignatureHeaders())
    }

    private fun buildSignatureHeaders(): Map<String, String> {
        return mapOf("x-device-signature" to deviceBridgeController.getDeviceSignature())
    }

    private fun showServerUrlDialog() {
        val input = EditText(this).apply {
            setText(hudBaseUri.toString())
            hint = "https://your-app.onrender.com"
            setSingleLine(true)
        }
        AlertDialog.Builder(this)
            .setTitle("V.I.S.I.O.N. Server URL")
            .setMessage("Override the Render server base URL for WebView and background command polling.")
            .setView(input)
            .setPositiveButton("Save") { _, _ ->
                val raw = input.text?.toString()?.trim().orEmpty()
                val parsed = Uri.parse(raw)
                val scheme = parsed.scheme?.lowercase().orEmpty()
                if ((scheme == "https" || scheme == "http") && !parsed.host.isNullOrBlank()) {
                    deviceBridgeController.updateHudBaseUri(parsed)
                    webView.loadUrl(buildHudUrlFromIntent(intent), buildSignatureHeaders())
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    override fun onResume() {
        super.onResume()
        standbyActive = WakeWordService.isStandbyPrefEnabled(this)
        if (standbyActive && hasPermission(Manifest.permission.RECORD_AUDIO)) {
            WakeWordService.sendServiceAction(this, WakeWordService.ACTION_PAUSE_FOR_HUD)
        }
        updateStandbyUi()
    }

    override fun onPause() {
        if (WakeWordService.isStandbyPrefEnabled(this) &&
            hasPermission(Manifest.permission.RECORD_AUDIO)
        ) {
            WakeWordService.sendServiceAction(this, WakeWordService.ACTION_RESUME_AFTER_HUD)
        }
        super.onPause()
    }

    override fun onDestroy() {
        if (::deviceBridgeController.isInitialized) {
            deviceBridgeController.stopWebSocketBridge()
        }
        webView.stopLoading()
        webView.destroy()
        super.onDestroy()
    }

    private fun setupContentLayout() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#040914"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        val controlStrip = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#071021"))
            setPadding(dp(12), dp(6), dp(12), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        statusLabel = TextView(this).apply {
            text = "V.I.S.I.O.N. ASSIST"
            setTextColor(Color.parseColor("#38BDF8"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            layoutParams = LinearLayout.LayoutParams(
                0,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                1f
            )
        }

        standbyToggleBtn = Button(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setTextColor(Color.parseColor("#E0F2FE"))
            setBackgroundColor(Color.parseColor("#0F2442"))
            setPadding(dp(10), dp(4), dp(10), dp(4))
            minHeight = dp(32)
            minimumHeight = dp(32)
            setOnClickListener { toggleStandbyService() }
        }

        val reloadBtn = Button(this).apply {
            text = "Reload"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setTextColor(Color.parseColor("#CBD5E1"))
            setBackgroundColor(Color.parseColor("#0B172B"))
            setPadding(dp(10), dp(4), dp(10), dp(4))
            minHeight = dp(32)
            minimumHeight = dp(32)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                marginStart = dp(8)
            }
            setOnClickListener { webView.reload() }
        }

        val serverBtn = Button(this).apply {
            text = "Server"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setTextColor(Color.parseColor("#CBD5E1"))
            setBackgroundColor(Color.parseColor("#0B172B"))
            setPadding(dp(10), dp(4), dp(10), dp(4))
            minHeight = dp(32)
            minimumHeight = dp(32)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                marginStart = dp(8)
            }
            setOnClickListener { showServerUrlDialog() }
        }

        controlStrip.addView(statusLabel)
        controlStrip.addView(standbyToggleBtn)
        controlStrip.addView(serverBtn)
        controlStrip.addView(reloadBtn)

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#040914"))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }

        root.addView(controlStrip)
        root.addView(webView)
        setContentView(root)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(false)
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = "$userAgentString VisionAndroidAssistant/1.0"
        }
        webView.addJavascriptInterface(deviceBridgeController, "AndroidDeviceBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val uri = request?.url ?: return false
                val targetHost = uri.host
                val expectedHost = hudBaseUri.host
                if (uri.scheme.equals("https", ignoreCase = true) &&
                    targetHost != null &&
                    targetHost.equals(expectedHost, ignoreCase = true)
                ) {
                    return false
                }
                if (uri.scheme.equals("https", ignoreCase = true) ||
                    uri.scheme.equals("http", ignoreCase = true)
                ) {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val reqOrigin = request.origin
                val sameTrustedOrigin = reqOrigin != null &&
                    reqOrigin.scheme.equals(hudBaseUri.scheme, ignoreCase = true) &&
                    reqOrigin.host.equals(hudBaseUri.host, ignoreCase = true)

                if (!sameTrustedOrigin) {
                    request.deny()
                    return
                }

                val allowed = mutableListOf<String>()
                for (resource in request.resources) {
                    when (resource) {
                        PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
                            if (hasPermission(Manifest.permission.RECORD_AUDIO)) {
                                allowed.add(resource)
                            }
                        }
                        PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
                            if (hasPermission(Manifest.permission.CAMERA)) {
                                allowed.add(resource)
                            }
                        }
                    }
                }
                if (allowed.isNotEmpty()) {
                    request.grant(allowed.toTypedArray())
                } else {
                    request.deny()
                }
            }
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
    }

    private fun buildHudUrlFromIntent(intent: Intent?): String {
        val builder = hudBaseUri.buildUpon()
        val action = intent?.action
        val fromWakeWord = intent?.getBooleanExtra(EXTRA_FROM_WAKE_WORD, false) == true
        val isAssistLaunch = action == Intent.ACTION_ASSIST ||
            action == Intent.ACTION_VOICE_COMMAND ||
            fromWakeWord

        if (isAssistLaunch) {
            builder.appendQueryParameter("wake", "1")
        }

        val wakeAgent = intent?.getStringExtra(EXTRA_WAKE_AGENT)?.trim()?.lowercase().orEmpty()
        val rawCommand = intent?.getStringExtra(EXTRA_WAKE_COMMAND)?.trim().orEmpty()
        val effectiveCmd = buildEffectiveCommand(wakeAgent, rawCommand)
        if (effectiveCmd.isNotEmpty()) {
            builder.appendQueryParameter("cmd", effectiveCmd)
        }

        return builder.build().toString()
    }

    private fun buildEffectiveCommand(wakeAgent: String, rawCommand: String): String {
        val mentionPrefix = when (wakeAgent) {
            "jarvis" -> "@jarvis"
            "friday" -> "@friday"
            "edith" -> "@edith"
            "karen" -> "@karen"
            "wizey" -> "@wizey"
            "herbie" -> "@herbie"
            "tony" -> "@tony_stark_ai"
            else -> ""
        }
        return when {
            rawCommand.isNotEmpty() && mentionPrefix.isNotEmpty() &&
                !rawCommand.lowercase().startsWith(mentionPrefix) -> "$mentionPrefix $rawCommand"
            rawCommand.isNotEmpty() -> rawCommand
            mentionPrefix.isNotEmpty() -> mentionPrefix
            else -> ""
        }
    }

    private fun toggleStandbyService() {
        if (!hasPermission(Manifest.permission.RECORD_AUDIO)) {
            requestRuntimePermissionsIfNeeded()
            return
        }
        standbyActive = !WakeWordService.isStandbyPrefEnabled(this)
        WakeWordService.setStandbyPrefEnabled(this, standbyActive)
        if (standbyActive) {
            WakeWordService.sendServiceAction(this, WakeWordService.ACTION_START_STANDBY)
            WakeWordService.sendServiceAction(this, WakeWordService.ACTION_PAUSE_FOR_HUD)
        } else {
            WakeWordService.sendServiceAction(this, WakeWordService.ACTION_STOP_STANDBY)
        }
        updateStandbyUi()
    }

    private fun updateStandbyUi() {
        val micGranted = hasPermission(Manifest.permission.RECORD_AUDIO)
        standbyToggleBtn.text = if (standbyActive && micGranted) {
            getString(R.string.standby_on_label)
        } else {
            getString(R.string.standby_off_label)
        }
    }

    private fun requestRuntimePermissionsIfNeeded() {
        val needed = mutableListOf<String>()
        if (!hasPermission(Manifest.permission.RECORD_AUDIO)) {
            needed.add(Manifest.permission.RECORD_AUDIO)
        }
        if (!hasPermission(Manifest.permission.CAMERA)) {
            needed.add(Manifest.permission.CAMERA)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !hasPermission(Manifest.permission.POST_NOTIFICATIONS)
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }

        if (needed.isNotEmpty()) {
            permissionLauncher.launch(needed.toTypedArray())
        } else if (WakeWordService.isStandbyPrefEnabled(this)) {
            standbyActive = true
            WakeWordService.sendServiceAction(this, WakeWordService.ACTION_START_STANDBY)
            WakeWordService.sendServiceAction(this, WakeWordService.ACTION_PAUSE_FOR_HUD)
            updateStandbyUi()
        }
    }

    private fun hasPermission(permission: String): Boolean {
        return ContextCompat.checkSelfPermission(this, permission) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    companion object {
        const val EXTRA_FROM_WAKE_WORD = "extra_from_wake_word"
        const val EXTRA_WAKE_AGENT = "extra_wake_agent"
        const val EXTRA_WAKE_COMMAND = "extra_wake_command"
    }
}
