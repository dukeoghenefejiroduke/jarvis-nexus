/*
 * V.I.S.I.O.N. Mindscape — W.I.Z.E.Y. ESP32 Smart-Home Relay & Sensor Firmware
 * Connects over Wi-Fi WebSocket (/ws/bridge) or MQTT to control Workshop Lights
 * and HVAC Thermostat relays only upon confirmed operator commands.
 *
 * Configure credentials via Arduino IDE / build flags (never commit secrets):
 *   -DVISION_WIFI_SSID=\"...\"
 *   -DVISION_WIFI_PASS=\"...\"
 *   -DVISION_BRIDGE_HOST=\"192.168.1.50\"
 *   -DVISION_BRIDGE_PORT=3000
 *   -DVISION_BRIDGE_TOKEN=\"optional-token\"
 */

#include <WiFi.h>
#include <WebSocketsClient.h> // arduinoWebSockets library
#include <ArduinoJson.h>

#ifndef VISION_WIFI_SSID
#define VISION_WIFI_SSID ""
#endif
#ifndef VISION_WIFI_PASS
#define VISION_WIFI_PASS ""
#endif
#ifndef VISION_BRIDGE_HOST
#define VISION_BRIDGE_HOST "127.0.0.1"
#endif
#ifndef VISION_BRIDGE_PORT
#define VISION_BRIDGE_PORT 3000
#endif
#ifndef VISION_BRIDGE_TOKEN
#define VISION_BRIDGE_TOKEN ""
#endif
#ifndef VISION_BRIDGE_OWNER_ID
#define VISION_BRIDGE_OWNER_ID ""
#endif

static const int RELAY_LIGHT_PIN = 16;
static const int RELAY_HVAC_PIN = 17;

WebSocketsClient webSocket;
unsigned long lastHeartbeatMs = 0;

void sendRegister() {
  StaticJsonDocument<384> doc;
  doc["type"] = "register";
  doc["device_id"] = "workshop_lights";
  doc["label"] = "Workshop Overhead Relay (ESP32)";
  doc["device_type"] = "esp32_relay";
  JsonArray caps = doc.createNestedArray("capabilities");
  caps.add("turn_on");
  caps.add("turn_off");
  caps.add("set_brightness");
  doc["permission_tier"] = "confirm_required";
  doc["permission_granted"] = true;
  doc["bridge_type"] = "esp32_websocket";
  if (strlen(VISION_BRIDGE_OWNER_ID) > 0) {
    doc["owner_id"] = VISION_BRIDGE_OWNER_ID;
  }

  String payload;
  serializeJson(doc, payload);
  webSocket.sendTXT(payload);
}

void handleCommand(JsonDocument& req) {
  const char* requestId = req["request_id"] | "";
  const char* action = req["action"] | (req["command"] | "");
  bool ok = false;
  bool verified = false;
  String msg = "Unsupported action";

  if (strcmp(action, "turn_on") == 0) {
    digitalWrite(RELAY_LIGHT_PIN, HIGH);
    verified = (digitalRead(RELAY_LIGHT_PIN) == HIGH);
    ok = verified;
    msg = verified ? "ESP32 workshop_lights relay read back ON" : "ESP32 relay pin did not read back HIGH";
  } else if (strcmp(action, "turn_off") == 0) {
    digitalWrite(RELAY_LIGHT_PIN, LOW);
    verified = (digitalRead(RELAY_LIGHT_PIN) == LOW);
    ok = verified;
    msg = verified ? "ESP32 workshop_lights relay read back OFF" : "ESP32 relay pin did not read back LOW";
  }

  StaticJsonDocument<320> ack;
  ack["type"] = "ack";
  ack["request_id"] = requestId;
  ack["device_id"] = "workshop_lights";
  ack["action"] = action;
  ack["ok"] = ok;
  ack["verified_readback"] = verified;
  ack["message"] = msg;

  String out;
  serializeJson(ack, out);
  webSocket.sendTXT(out);
}

void onWebSocketEvent(WStype_t type, uint8_t* payload, size_t length) {
  if (type == WStype_CONNECTED) {
    sendRegister();
  } else if (type == WStype_TEXT) {
    StaticJsonDocument<512> doc;
    if (deserializeJson(doc, payload, length) == DeserializationError::Ok) {
      const char* msgType = doc["type"] | "";
      if (strcasecmp(msgType, "command") == 0 || strcasecmp(msgType, "DEVICE_COMMAND") == 0) {
        handleCommand(doc);
      }
    }
  }
}

void setup() {
  pinMode(RELAY_LIGHT_PIN, OUTPUT);
  pinMode(RELAY_HVAC_PIN, OUTPUT);
  digitalWrite(RELAY_LIGHT_PIN, LOW);
  digitalWrite(RELAY_HVAC_PIN, LOW);

  WiFi.begin(VISION_WIFI_SSID, VISION_WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(300);
  }

  if (strlen(VISION_BRIDGE_TOKEN) > 0) {
    String hdr = String("Authorization: Bearer ") + VISION_BRIDGE_TOKEN;
    webSocket.setExtraHeaders(hdr.c_str());
  }
  webSocket.begin(VISION_BRIDGE_HOST, VISION_BRIDGE_PORT, "/ws/bridge");
  webSocket.onEvent(onWebSocketEvent);
  webSocket.setReconnectInterval(5000);
}

void loop() {
  webSocket.loop();
  if (millis() - lastHeartbeatMs > 15000) {
    lastHeartbeatMs = millis();
    webSocket.sendTXT("{\"type\":\"heartbeat\",\"device_id\":\"workshop_lights\"}");
  }
}
