# V.I.S.I.O.N. Mindscape — Android Unlocked-Screen Assistant Companion

Lightweight native Kotlin companion app (Android 9+ / API 28–34) that turns your deployed **V.I.S.I.O.N. Mindscape** HUD into your phone's system digital assistant and unlocked-screen hands-free companion.

## What It Does

1. **System Digital Assistant (`ASSIST` + `VOICE_COMMAND`)**: Long-pressing the Power button or swiping up from a bottom corner immediately summons the full-screen HUD at `/?wake=1`, plays the activation chime, delivers your ambient check-in, and enters live Duplex Voice.
2. **Unlocked-Screen Wake-Word Standby (`WakeWordService`)**:
   - Dynamically monitors screen & lock state via `ScreenStateReceiver` (`ACTION_USER_PRESENT`, `ACTION_SCREEN_ON`, `ACTION_SCREEN_OFF`).
   - Listens **only when your screen is ON and unlocked** using Android `SpeechRecognizer` (with offline preference enabled) for `"Vision"`, `"Jarvis"`, or `"Friday"`.
   - Automatically pauses when the screen locks/turns off or while the HUD WebView holds the microphone, preventing Android mic conflicts.
   - Hands off any trailing spoken words directly to `/?wake=1&cmd=...` (e.g., `"Jarvis activate workshop mode"`).
3. **Hardened WebView Bridge (`HudOverlayActivity`)**:
   - Pre-configured for `https://ais-pre-lnvekkvybdbrztj6qnavrh-661265825211.europe-west3.run.app`.
   - Bridges microphone (`RECORD_AUDIO`) and camera (`CAMERA`) permissions strictly for the configured `HUD_BASE_URL` origin.

---

## Option 1: Build APK Directly on Your Phone (AndroidIDE)

1. Copy the `android-assistant/` folder to your Android device (e.g., `/sdcard/AndroidIDEProjects/android-assistant`).
2. Open **AndroidIDE** and choose **Open Project** → select `android-assistant`.
3. Let Gradle sync (`compileSdk 34`, `minSdk 28`, Java 17).
4. Tap **Run / Build APK** (`assembleDebug`) and install the generated APK when prompted.

## Option 2: Cloud APK Build (Codemagic)

1. Push the repository (including `android-assistant/`) to GitHub/GitLab.
2. In **Codemagic**, create a new app and point it at `android-assistant/codemagic.yaml` (or run `gradle assembleDebug` inside `android-assistant/`).
3. Download `app-debug.apk` from Codemagic artifacts and install it on your phone.

### Changing the HUD URL (Dev vs. Shared Production URL)

By default, `gradle.properties` points to your shared production HUD:

```properties
VISION_HUD_URL=https://ais-pre-lnvekkvybdbrztj6qnavrh-661265825211.europe-west3.run.app
```

To target your AI Studio dev URL instead, update `VISION_HUD_URL` in `android-assistant/gradle.properties` before building.

---

## Setting V.I.S.I.O.N. as Your Default Digital Assistant (Android)

1. Open the installed **V.I.S.I.O.N. Mindscape** app once and grant **Microphone**, **Camera**, and **Notifications** permissions.
2. Open Android **Settings → Apps → Default apps → Digital assistant app**.
3. Tap **Default digital assistant app** and select **V.I.S.I.O.N. Mindscape**.
4. Test both triggers:
   - **Corner swipe / Power hold**: Opens `HudOverlayActivity` at `/?wake=1` into active Duplex Voice.
   - **Unlocked screen standby**: With **Wake Standby: ON** in the top bar, unlock your phone and say `"Vision, run protocol study"` or `"Jarvis, activate diagnostics"` to summon and execute immediately.
