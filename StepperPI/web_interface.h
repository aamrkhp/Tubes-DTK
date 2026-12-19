// Network layer: Wi-Fi (STA with AP fallback), static file server on port 80
// (LittleFS files when present, otherwise the built-in gzip copy of web/ from
// web_assets.h) and the JSON WebSocket API on port 81 (links2004/WebSockets).
// The wire protocol is documented in docs/PROTOCOL.md.
#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <LittleFS.h>
#include <WebServer.h>
#include <WebSocketsServer.h>

#include "system_controller.h"

class WebInterface {
 public:
  explicit WebInterface(SystemController& controller);

  // Mounts LittleFS, joins Wi-Fi (or starts the fallback AP), starts HTTP + WS.
  void begin();

  // Call from every loop() iteration (HTTP, WS, link supervision, telemetry).
  void update();

  // Called by the controller for every event; broadcast to all WS clients.
  void broadcastEvent(const char* level, const char* code, const String& message);

  String ipAddress() const { return ip_; }
  String wifiModeName() const { return apMode_ ? "AP" : "STA"; }
  bool accessPointMode() const { return apMode_; }

  // Latest telemetry JSON (also used for the optional HTTP debug endpoint).
  String buildTelemetry() const;

 private:
  void startWifi();
  void startAccessPoint();
  bool mountFilesystem();
  void configureHttp();
  void handleStaticFile();

  void handleWebSocketEvent(uint8_t num, WStype_t type, uint8_t* payload, size_t length);
  void handleClientMessage(uint8_t num, const uint8_t* payload, size_t length);
  void sendAck(uint8_t num, JsonVariantConst id, const char* action, const CommandResult& result);
  void sendErrorTo(uint8_t num, const char* code, const char* message);

  String buildHello() const;
  String buildConfig() const;
  String buildCalibration() const;

  void sendJsonTo(uint8_t num, JsonDocument& doc);
  void sendRawTo(uint8_t num, const String& json);
  void broadcastRaw(const String& json);
  void sendHello(uint8_t num);
  void sendConfig(uint8_t num);
  void sendCalibration(uint8_t num);
  void sendTelemetryTo(uint8_t num);
  void broadcastConfig();
  void broadcastCalibration();
  void broadcastTelemetry();

  SystemController& controller_;
  WebServer server_{HTTP_PORT};
  WebSocketsServer ws_{WS_PORT};

  bool fsReady_ = false;
  bool apMode_ = false;
  bool networkUp_ = false;
  String ip_;
  uint32_t lastTelemetryMs_ = 0;
  uint32_t lastClientSeenMs_ = 0;
};
