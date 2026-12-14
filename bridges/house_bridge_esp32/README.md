# W.I.Z.E.Y. Hardware Bridges (Android, Desktop, ESP32 / MQTT)

V.I.S.I.O.N. Mindscape connects to physical devices over `/ws/bridge` (RFC 6455 WebSocket) or opt-in LAN HTTP/MQTT endpoints (`POST /api/mindscape/wizey/mqtt`). Commands never fake hardware execution: if no live bridge is connected or confirmation/permission is missing, W.I.S.I.O.N. reports `Hardware bridge not connected / permission not granted`.

## 1. Security & Authentication
- Optionally set `VISION_BRIDGE_TOKEN` on the server and companion devices; `/ws/bridge` verifies the Bearer/query token using `crypto.timingSafeEqual`.
- All actuation commands require explicit operator confirmation (`confirmed: true`) and per-device permission (`permission_granted: true`).

## 2. Desktop Workstation Bridge (`bridges/desktop_daemon.py`)
```bash
export VISION_BRIDGE_WS_URL="ws://127.0.0.1:3000/ws/bridge"
export VISION_BRIDGE_TOKEN="your-optional-bridge-token"
python3 bridges/desktop_daemon.py
```

## 3. ESP32 Smart Relay Bridge (`bridges/house_bridge_esp32/esp32_wizey_bridge.ino`)
1. Flash `esp32_wizey_bridge.ino` with your build flags (`VISION_WIFI_SSID`, `VISION_WIFI_PASS`, `VISION_BRIDGE_HOST`, `VISION_BRIDGE_PORT`, optional `VISION_BRIDGE_TOKEN`).
2. The node registers `workshop_lights` on `/ws/bridge` and acknowledges `turn_on` / `turn_off` commands over GPIO relay pins.

## 4. Android Companion (`android-assistant/`)
`DeviceBridgeController.kt` exposes `window.AndroidDeviceBridge` to the HUD WebView and maintains a `/ws/bridge` client for `android_device_torch` (permission-checked flashlight via `CameraManager`, live battery, and audio status).
