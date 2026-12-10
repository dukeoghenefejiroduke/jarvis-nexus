package com.vision.mindscape.assistant

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.PowerManager

/**
 * Monitors screen power and lock-screen (keyguard) transitions so wake-word
 * standby operates ONLY while the device screen is ON and unlocked.
 */
class ScreenStateReceiver(
    private val onUnlockedStateChanged: (isUnlockedAndInteractive: Boolean) -> Unit = {}
) : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        when (action) {
            Intent.ACTION_SCREEN_OFF -> onUnlockedStateChanged(false)
            Intent.ACTION_USER_PRESENT,
            Intent.ACTION_SCREEN_ON -> {
                onUnlockedStateChanged(isDeviceUnlockedAndInteractive(context))
            }
        }
    }

    companion object {
        fun isDeviceUnlockedAndInteractive(context: Context): Boolean {
            val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val keyguardManager = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
            val isInteractive = powerManager?.isInteractive ?: false
            val isLocked = keyguardManager?.isKeyguardLocked ?: true
            return isInteractive && !isLocked
        }
    }
}
