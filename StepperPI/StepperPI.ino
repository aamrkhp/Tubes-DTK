// ===========================================================================
// Stepper Motor PI Position Control — ESP32 DevKit V1
// 28BYJ-48 + ULN2003 + AS5600 (I2C) + Wi-Fi dashboard (HTTP + WebSocket)
// ---------------------------------------------------------------------------
// ARDUINO IDE — file utama (tab paling kiri di Arduino IDE)
//
//  1) Board   : Tools > Board > esp32 > "ESP32 Dev Module"
//               (Boards Manager: install "esp32 by Espressif Systems";
//                diuji dengan core versi 2.0.17)
//  2) Library : Tools > Manage Libraries >
//                 - "WebSockets"  by Markus Sattler (links2004)  (diuji 2.7.2)
//                 - "ArduinoJson" by Benoit Blanchon, versi 7.x   (diuji 7.4.3)
//  3) Wi-Fi   : buka tab "config.h" di sebelah file ini, isi WIFI_SSID dan
//               WIFI_PASSWORD (harus jaringan 2.4 GHz), lalu simpan (Ctrl+S).
//               Jika dibiarkan placeholder / gagal konek dalam 15 detik,
//               ESP32 membuat Wi-Fi sendiri: SSID "StepperCtrl",
//               password "stepper1234", dashboard di http://192.168.4.1/
//  4) Upload  : pilih port (Tools > Port), klik Upload (->). Cukup SEKALI:
//               dashboard web sudah tertanam di firmware (embedded/web_assets.h).
//  5) Buka Serial Monitor 115200 baud -> catat baris "[WEB] Dashboard:
//               http://<IP>/" lalu buka alamat itu di browser laptop/HP.
//
// Semua file tab di folder ini (config.h, angle_math.h, web_interface.*,
// system_controller.*, pi_controller.*, as5600.*, stepper_driver.*) adalah
// bagian dari firmware yang sama. File ini juga dipakai oleh PlatformIO
// (platformio.ini di folder ini) — source-nya satu, tidak ada duplikat.
//
// Wiring lengkap & dokumentasi: README.md di folder induk proyek.
// ===========================================================================
#include <Arduino.h>

#include "config.h"
#include "system_controller.h"
#include "web_interface.h"

SystemController controller;
WebInterface web(controller);

static uint32_t g_lastControlMs = 0;

void setup() {
  if (ENABLE_SERIAL_LOG) {
    Serial.begin(115200);
    delay(200);
  }

  // Sensor, driver, NVS and PI defaults. Motor stays de-energised here.
  controller.begin();

  // Controller events (motor started/stopped, sensor fault, ...) are pushed to
  // every connected dashboard as JSON "event" messages.
  controller.setEventSink([](const char* level, const char* code, const String& message) {
    web.broadcastEvent(level, code, message);
  });

  // LittleFS (optional), Wi-Fi (STA or fallback AP), HTTP :80 and WebSocket :81.
  // The dashboard is served from the built-in gzip assets in embedded/web_assets.h.
  web.begin();

  g_lastControlMs = millis();
}

void loop() {
  const uint32_t nowMs = millis();

  // ---- Fixed-period PI control tick (100 Hz) ----
  if (nowMs - g_lastControlMs >= CONTROL_PERIOD_MS) {
    const uint32_t behind = nowMs - g_lastControlMs;
    if (behind > CONTROL_PERIOD_MS * 5) {
      // A long stall (e.g. flash write) happened: resynchronise instead of
      // firing a burst of control ticks. The integrator is not affected
      // because the PI always integrates with the nominal period.
      g_lastControlMs = nowMs;
    } else {
      g_lastControlMs += CONTROL_PERIOD_MS;
    }
    controller.controlTick();
  }

  // ---- Step pulse generation (time based, runs every loop iteration) ----
  controller.stepperTick(micros());

  // ---- HTTP, WebSocket, telemetry and link-loss supervision ----
  web.update();
}
