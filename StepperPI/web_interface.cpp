#include "web_interface.h"

#include <ESPmDNS.h>
#include <WiFi.h>
#include <math.h>

#include "embedded/web_assets.h"  // generated from web/ by tools/build_web_assets.js

namespace {

// Text protocol: WebSocket heartbeat keeps half-open browser connections from
// lingering and blocking the link-loss safety timer.
constexpr uint32_t WS_PING_INTERVAL_MS = 4000;
constexpr uint32_t WS_PONG_TIMEOUT_MS = 2000;
constexpr uint8_t WS_PONG_MISS_LIMIT = 2;

const char* contentTypeFor(const String& path) {
  if (path.endsWith(".html") || path.endsWith(".htm")) return "text/html; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
  if (path.endsWith(".ico")) return "image/x-icon";
  if (path.endsWith(".woff2")) return "font/woff2";
  if (path.endsWith(".woff")) return "font/woff";
  if (path.endsWith(".txt") || path.endsWith(".csv")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

bool readJsonFloat(JsonObjectConst obj, const char* key, float& out) {
  JsonVariantConst value = obj[key];
  if (!value.is<double>()) return false;
  out = value.as<float>();
  return true;
}

}  // namespace

WebInterface::WebInterface(SystemController& controller) : controller_(controller) {}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
void WebInterface::begin() {
  fsReady_ = mountFilesystem();
  startWifi();

  if (MDNS.begin(MDNS_HOSTNAME)) {
    MDNS.addService("http", "tcp", HTTP_PORT);
  }

  configureHttp();
  server_.begin();

  ws_.begin();
  ws_.onEvent([this](uint8_t num, WStype_t type, uint8_t* payload, size_t length) {
    handleWebSocketEvent(num, type, payload, length);
  });
  ws_.enableHeartbeat(WS_PING_INTERVAL_MS, WS_PONG_TIMEOUT_MS, WS_PONG_MISS_LIMIT);

  lastTelemetryMs_ = millis();
  lastClientSeenMs_ = millis();

  if (ENABLE_SERIAL_LOG) {
    Serial.printf("[WEB] LittleFS: %s | built-in web assets: %u files\n",
                  fsReady_ ? "mounted (files override built-in assets)" : "not mounted (using built-in assets)",
                  static_cast<unsigned>(kWebAssetCount));
    Serial.printf("[WEB] Wi-Fi %s, IP %s\n", wifiModeName().c_str(), ip_.c_str());
    Serial.printf("[WEB] Dashboard: http://%s/  |  mDNS: http://%s.local/ (STA mode)\n",
                  ip_.c_str(), MDNS_HOSTNAME);
    Serial.printf("[WEB] WebSocket: ws://%s:%u/\n", ip_.c_str(), WS_PORT);
    if (apMode_) {
      Serial.printf("[WEB] Access point SSID '%s' password '%s'\n", AP_SSID, AP_PASSWORD);
    }
  }
}

void WebInterface::startWifi() {
  const String ssid = WIFI_SSID;
  const bool placeholder = (ssid.length() == 0 || ssid == "YOUR_WIFI_SSID");

  if (placeholder) {
    if (ENABLE_SERIAL_LOG) Serial.println("[WIFI] No station credentials configured - starting access point");
    startAccessPoint();
    return;
  }

  WiFi.mode(WIFI_STA);
  WiFi.setHostname(MDNS_HOSTNAME);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  if (ENABLE_SERIAL_LOG) Serial.printf("[WIFI] Connecting to '%s'", WIFI_SSID);
  const uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - start) < WIFI_STA_TIMEOUT_MS) {
    delay(100);
    if (ENABLE_SERIAL_LOG) Serial.print('.');
  }
  if (ENABLE_SERIAL_LOG) Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    apMode_ = false;
    networkUp_ = true;
    ip_ = WiFi.localIP().toString();
    if (ENABLE_SERIAL_LOG) Serial.printf("[WIFI] Station connected, RSSI %d dBm\n", WiFi.RSSI());
    return;
  }

  // Station connection failed: fall back to a self-hosted access point so the
  // dashboard remains reachable at 192.168.4.1 without reflashing.
  if (ENABLE_SERIAL_LOG) Serial.println("[WIFI] Station connection failed - falling back to access point");
  WiFi.disconnect(true);
  WiFi.mode(WIFI_OFF);
  delay(150);
  startAccessPoint();
}

void WebInterface::startAccessPoint() {
  WiFi.mode(WIFI_AP);
  WiFi.setSleep(false);
  const bool ok = WiFi.softAP(AP_SSID, AP_PASSWORD);
  apMode_ = true;
  networkUp_ = ok;
  ip_ = ok ? WiFi.softAPIP().toString() : String("0.0.0.0");
  if (ENABLE_SERIAL_LOG) {
    Serial.printf("[WIFI] Access point '%s': %s\n", AP_SSID, ok ? "up" : "FAILED (check AP_PASSWORD >= 8 chars)");
  }
}

bool WebInterface::mountFilesystem() {
  // formatOnFail = false: never wipe an existing filesystem automatically.
  // LittleFS is optional: when it is not mounted (e.g. an Arduino IDE upload
  // with no filesystem image) the dashboard is served from the built-in,
  // gzip-compressed copy in web_assets.h.
  if (!LittleFS.begin(false)) {
    if (ENABLE_SERIAL_LOG) Serial.println("[FS] LittleFS not mounted - serving built-in web UI");
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// HTTP static file server (LittleFS if present, else built-in gzip assets)
// ---------------------------------------------------------------------------
void WebInterface::configureHttp() {
  server_.onNotFound([this]() { handleStaticFile(); });
}

void WebInterface::handleStaticFile() {
  if (server_.method() != HTTP_GET) {
    server_.send(405, "text/plain", "Method Not Allowed");
    return;
  }

  String path = server_.uri();
  const int query = path.indexOf('?');
  if (query >= 0) path.remove(query);
  if (path.length() == 0 || path == "/") path = "/index.html";

  if (!path.startsWith("/") || path.indexOf("..") >= 0) {
    server_.send(400, "text/plain", "Bad Request");
    return;
  }

  // Convenience endpoint for quick health checks from a browser or curl.
  if (path == "/api/telemetry") {
    server_.sendHeader("Cache-Control", "no-store");
    server_.send(200, "application/json", buildTelemetry());
    return;
  }

  // 1) Files on LittleFS take precedence (PlatformIO 'uploadfs' can override
  //    individual files without rebuilding the firmware).
  if (fsReady_ && LittleFS.exists(path)) {
    File file = LittleFS.open(path, "r");
    if (file && !file.isDirectory()) {
      server_.sendHeader("Cache-Control", path.endsWith(".html") ? "no-store" : "no-cache");
      server_.sendHeader("X-Content-Type-Options", "nosniff");
      server_.streamFile(file, contentTypeFor(path));
      file.close();
      return;
    }
    if (file) file.close();
  }

  // 2) Built-in copy of web/ (gzip): lets a single firmware upload (Arduino
  //    IDE, or PlatformIO without 'uploadfs') serve the complete dashboard.
  const WebAsset* asset = findWebAsset(path.c_str());
  if (asset == nullptr) {
    server_.send(404, "text/plain", "Not found");
    return;
  }
  server_.sendHeader("Cache-Control", path.endsWith(".html") ? "no-store" : "no-cache");
  server_.sendHeader("X-Content-Type-Options", "nosniff");
  server_.sendHeader("Content-Encoding", "gzip");
  server_.sendHeader("Vary", "Accept-Encoding");
  server_.send_P(200, asset->mime, reinterpret_cast<PGM_P>(asset->data), asset->size);
}

// ---------------------------------------------------------------------------
// WebSocket plumbing
// ---------------------------------------------------------------------------
void WebInterface::sendJsonTo(uint8_t num, JsonDocument& doc) {
  String out;
  serializeJson(doc, out);
  sendRawTo(num, out);
}

void WebInterface::sendRawTo(uint8_t num, const String& json) {
  ws_.sendTXT(num, json.c_str(), json.length());
}

void WebInterface::broadcastRaw(const String& json) {
  if (ws_.connectedClients() <= 0) return;
  ws_.broadcastTXT(json.c_str(), json.length());
}

// ---------------------------------------------------------------------------
// Outgoing messages
// ---------------------------------------------------------------------------
String WebInterface::buildHello() const {
  JsonDocument doc;
  doc["type"] = "hello";
  doc["device"] = "esp32-devkit-v1";
  doc["firmware"] = FW_VERSION;
  doc["ip"] = ip_;
  doc["wifi_mode"] = wifiModeName();
  doc["http_port"] = HTTP_PORT;
  doc["ws_port"] = WS_PORT;
  doc["telemetry_hz"] = 1000 / TELEMETRY_PERIOD_MS;
  doc["control_hz"] = 1000 / CONTROL_PERIOD_MS;
  doc["setpoint_min"] = SETPOINT_MIN_DEG;
  doc["setpoint_max"] = SETPOINT_MAX_DEG;
  doc["step_rate_unit"] = "half-steps/s";
  doc["steps_per_rev"] = STEPS_PER_REV_HALFSTEP;
  String out;
  serializeJson(doc, out);
  return out;
}

String WebInterface::buildConfig() const {
  const PiConfig& c = controller_.piConfig();
  JsonDocument doc;
  doc["type"] = "config";
  doc["kp"] = c.kp;
  doc["ki"] = c.ki;
  doc["deadband"] = c.deadband;
  doc["max_speed"] = c.maxSpeed;
  doc["integral_limit"] = c.integralLimit;
  doc["min_speed"] = MIN_SPEED_STEPS;
  String out;
  serializeJson(doc, out);
  return out;
}

String WebInterface::buildCalibration() const {
  JsonDocument doc;
  doc["type"] = "calibration";
  doc["calibrated"] = controller_.calibrated();
  doc["offset"] = controller_.offsetDeg();
  doc["travel_min"] = controller_.travelMin();
  doc["travel_max"] = controller_.travelMax();
  String out;
  serializeJson(doc, out);
  return out;
}

String WebInterface::buildTelemetry() const {
  const TelemetrySnapshot s = controller_.snapshot();
  const bool wifiConnected = networkUp_ && (apMode_ || WiFi.status() == WL_CONNECTED);
  const int rssi = apMode_ ? 0 : WiFi.RSSI();
  const float speedAbs = fabsf(s.speed);

  char buf[640];
  snprintf(buf, sizeof(buf),
           "{\"type\":\"telemetry\","
           "\"setpoint\":%.2f,\"actual\":%.2f,\"error\":%.2f,\"raw_angle\":%.2f,"
           "\"direction\":\"%s\",\"speed\":%.1f,\"speed_rpm\":%.2f,"
           "\"sensor_ok\":%s,\"motor_active\":%s,\"moving\":%s,\"in_position\":%s,"
           "\"wifi_connected\":%s,\"wifi_rssi\":%d,"
           "\"state\":\"%s\",\"calibrated\":%s,\"uptime_ms\":%lu}",
           s.setpoint, s.actual, s.error, s.rawAngle,
           (s.directionSign >= 0) ? "CW" : "CCW", speedAbs,
           angle::stepsPerSecToRpm(speedAbs, STEPS_PER_REV_HALFSTEP),
           s.sensorOk ? "true" : "false", s.armed ? "true" : "false",
           s.moving ? "true" : "false",
           (s.state == SystemState::InPosition) ? "true" : "false",
           wifiConnected ? "true" : "false", rssi, stateName(s.state),
           s.calibrated ? "true" : "false", static_cast<unsigned long>(s.uptimeMs));
  return String(buf);
}

void WebInterface::sendHello(uint8_t num) { sendRawTo(num, buildHello()); }
void WebInterface::sendConfig(uint8_t num) { sendRawTo(num, buildConfig()); }
void WebInterface::sendCalibration(uint8_t num) { sendRawTo(num, buildCalibration()); }
void WebInterface::sendTelemetryTo(uint8_t num) { sendRawTo(num, buildTelemetry()); }

void WebInterface::broadcastConfig() { broadcastRaw(buildConfig()); }
void WebInterface::broadcastCalibration() { broadcastRaw(buildCalibration()); }
void WebInterface::broadcastTelemetry() {
  if (ws_.connectedClients() <= 0) return;
  broadcastRaw(buildTelemetry());
}

void WebInterface::broadcastEvent(const char* level, const char* code, const String& message) {
  if (ws_.connectedClients() <= 0) return;
  JsonDocument doc;
  doc["type"] = "event";
  doc["ts"] = millis();
  doc["level"] = level;
  doc["code"] = code;
  doc["message"] = message;
  String out;
  serializeJson(doc, out);
  broadcastRaw(out);
}

void WebInterface::sendAck(uint8_t num, JsonVariantConst id, const char* action,
                           const CommandResult& result) {
  JsonDocument doc;
  doc["type"] = "ack";
  if (!id.isNull()) doc["id"] = id;
  doc["action"] = action;
  doc["ok"] = result.ok;
  if (!result.ok) {
    doc["error"] = result.error != nullptr ? result.error : "error";
    doc["message"] = result.message != nullptr ? result.message : "";
  }
  sendJsonTo(num, doc);
}

void WebInterface::sendErrorTo(uint8_t num, const char* code, const char* message) {
  JsonDocument doc;
  doc["type"] = "error";
  doc["error"] = code;
  doc["message"] = message;
  sendJsonTo(num, doc);
}

// ---------------------------------------------------------------------------
// Incoming messages
// ---------------------------------------------------------------------------
void WebInterface::handleWebSocketEvent(uint8_t num, WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED: {
      const String remote = ws_.remoteIP(num).toString();
      lastClientSeenMs_ = millis();
      if (ENABLE_SERIAL_LOG) Serial.printf("[WS] client #%u connected from %s\n", num, remote.c_str());
      // Bring the new dashboard fully up to date. The motor stays disarmed.
      sendHello(num);
      sendConfig(num);
      sendCalibration(num);
      sendTelemetryTo(num);
      break;
    }
    case WStype_DISCONNECTED:
      if (ENABLE_SERIAL_LOG) Serial.printf("[WS] client #%u disconnected\n", num);
      break;
    case WStype_TEXT:
      handleClientMessage(num, payload, length);
      break;
    case WStype_ERROR:
      if (ENABLE_SERIAL_LOG) Serial.printf("[WS] error on client #%u\n", num);
      break;
    default:
      break;
  }
}

void WebInterface::handleClientMessage(uint8_t num, const uint8_t* payload, size_t length) {
  JsonDocument doc;
  const DeserializationError err = deserializeJson(doc, payload, length);
  if (err) {
    sendErrorTo(num, "invalid_json", "message is not valid JSON");
    return;
  }
  if (!doc.is<JsonObject>()) {
    sendErrorTo(num, "invalid_json", "message must be a JSON object");
    return;
  }

  JsonObjectConst msg = doc.as<JsonObjectConst>();
  JsonVariantConst id = msg["id"];
  const char* type = msg["type"] | "";
  const char* action = msg["action"] | "";

  // ---------------- setpoint ----------------
  if (strcmp(type, "setpoint") == 0) {
    float angle = 0.0f;
    if (!readJsonFloat(msg, "angle", angle)) {
      sendAck(num, id, "setpoint",
              CommandResult::failure("invalid_setpoint", "angle must be a number"));
      return;
    }
    const CommandResult result = controller_.applySetpoint(angle);
    sendAck(num, id, "setpoint", result);
    if (result.ok) broadcastTelemetry();
    return;
  }

  // ---------------- pi_config ----------------
  if (strcmp(type, "pi_config") == 0) {
    PiConfig config = controller_.piConfig();
    struct Field {
      const char* key;
      float* target;
    };
    const Field fields[] = {{"kp", &config.kp},
                            {"ki", &config.ki},
                            {"deadband", &config.deadband},
                            {"max_speed", &config.maxSpeed},
                            {"integral_limit", &config.integralLimit}};

    bool any = false;
    for (const Field& field : fields) {
      if (msg[field.key].isNull()) continue;
      if (!readJsonFloat(msg, field.key, *field.target)) {
        sendAck(num, id, "pi_config",
                CommandResult::failure("invalid_parameter",
                                       "PI parameters must all be numbers"));
        return;
      }
      any = true;
    }
    if (!any) {
      sendAck(num, id, "pi_config",
              CommandResult::failure("invalid_parameter", "no PI parameters supplied"));
      return;
    }

    const CommandResult result = controller_.applyPiConfig(config);
    sendAck(num, id, "pi_config", result);
    if (result.ok) broadcastConfig();
    return;
  }

  // ---------------- command ----------------
  if (strcmp(type, "command") == 0) {
    if (strcmp(action, "stop") == 0) {
      const CommandResult result = controller_.stop("user");
      sendAck(num, id, "stop", result);
      broadcastTelemetry();
      return;
    }

    if (strcmp(action, "calibration_begin") == 0) {
      const CommandResult result = controller_.beginCalibration();
      sendAck(num, id, "calibration_begin", result);
      if (result.ok) broadcastTelemetry();
      return;
    }

    if (strcmp(action, "calibration_commit") == 0) {
      float travelMin = controller_.travelMin();
      float travelMax = controller_.travelMax();
      JsonVariantConst limitsVar = msg["limits"];
      if (!limitsVar.isNull()) {
        if (!limitsVar.is<JsonObjectConst>()) {
          sendAck(num, id, "calibration_commit",
                  CommandResult::failure("invalid_limits", "limits must be an object"));
          return;
        }
        JsonObjectConst limits = limitsVar.as<JsonObjectConst>();
        if (!readJsonFloat(limits, "travel_min", travelMin) ||
            !readJsonFloat(limits, "travel_max", travelMax)) {
          sendAck(num, id, "calibration_commit",
                  CommandResult::failure("invalid_limits",
                                         "limits.travel_min and limits.travel_max must be numbers"));
          return;
        }
      }
      const CommandResult result = controller_.commitCalibration(travelMin, travelMax);
      sendAck(num, id, "calibration_commit", result);
      if (result.ok) {
        broadcastCalibration();
        broadcastTelemetry();
      }
      return;
    }

    if (strcmp(action, "calibration_cancel") == 0) {
      const CommandResult result = controller_.cancelCalibration();
      sendAck(num, id, "calibration_cancel", result);
      if (result.ok) broadcastTelemetry();
      return;
    }

    sendAck(num, id, "command",
            CommandResult::failure("unknown_action", "unsupported command action"));
    return;
  }

  sendErrorTo(num, "unknown_type", "unsupported message type");
}

// ---------------------------------------------------------------------------
// Periodic update
// ---------------------------------------------------------------------------
void WebInterface::update() {
  server_.handleClient();
  ws_.loop();

  const uint32_t now = millis();
  const int clients = ws_.connectedClients();

  if (clients > 0) {
    lastClientSeenMs_ = now;
  } else if (controller_.isArmed() && (now - lastClientSeenMs_) > WS_LINK_TIMEOUT_MS) {
    // Safety policy: an armed axis must never keep running without a dashboard
    // watching it. Stop and latch; reconnecting does not restart the motor.
    controller_.handleLinkLoss();
  }

  if (clients > 0 && (now - lastTelemetryMs_) >= TELEMETRY_PERIOD_MS) {
    lastTelemetryMs_ = now;
    broadcastTelemetry();
  }
}
