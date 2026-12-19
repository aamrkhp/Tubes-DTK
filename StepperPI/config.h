// Central configuration for the Stepper Motor PI Control System.
// Everything a different machine build needs to change lives in this file.
#pragma once

#include <Arduino.h>

#define FW_VERSION "1.0.0"

// ---------------------------------------------------------------------------
// Hardware pin map (ESP32 DevKit V1)
// ---------------------------------------------------------------------------
// ULN2003 stepper driver inputs
constexpr uint8_t PIN_MOTOR_IN1 = 18;
constexpr uint8_t PIN_MOTOR_IN2 = 19;
constexpr uint8_t PIN_MOTOR_IN3 = 23;
constexpr uint8_t PIN_MOTOR_IN4 = 25;

// Set to true if "CW" (increasing angle) physically rotates the wrong way on
// your build (depends on how the motor phases are wired / mounted).
constexpr bool MOTOR_INVERT_DIRECTION = false;

// AS5600 magnetic encoder on I2C
constexpr uint8_t PIN_I2C_SDA = 21;
constexpr uint8_t PIN_I2C_SCL = 22;
constexpr uint32_t I2C_CLOCK_HZ = 400000;
constexpr uint8_t AS5600_I2C_ADDRESS = 0x36;

// ---------------------------------------------------------------------------
// Wi-Fi
// ---------------------------------------------------------------------------
// Fill in your 2.4 GHz network credentials. If the SSID is left as the
// placeholder below (or the station connection fails within the timeout), the
// ESP32 boots its own access point instead:
//   SSID: AP_SSID   password: AP_PASSWORD   dashboard: http://192.168.4.1
#define WIFI_SSID "YOUR_WIFI_SSID"
#define WIFI_PASSWORD "YOUR_WIFI_PASSWORD"

constexpr char AP_SSID[] = "StepperCtrl";
constexpr char AP_PASSWORD[] = "stepper1234";  // minimum 8 characters - change it!
constexpr uint32_t WIFI_STA_TIMEOUT_MS = 15000;

constexpr char MDNS_HOSTNAME[] = "stepper";  // http://stepper.local (STA mode)
constexpr uint16_t HTTP_PORT = 80;
constexpr uint16_t WS_PORT = 81;

// ---------------------------------------------------------------------------
// Loop timing and safety supervision
// ---------------------------------------------------------------------------
constexpr uint32_t CONTROL_PERIOD_MS = 10;     // PI controller: 100 Hz fixed period
constexpr uint32_t TELEMETRY_PERIOD_MS = 100;  // telemetry broadcast: 10 Hz

// If no dashboard is connected over WebSocket for this long while the axis is
// armed, the motor is stopped and the drive is released (latched STOPPED).
// A reconnect never restarts the motor automatically: the operator must press
// APPLY SETPOINT again.
constexpr uint32_t WS_LINK_TIMEOUT_MS = 5000;

// AS5600 supervision (evaluated once per control tick = 10 ms)
constexpr uint8_t SENSOR_FAIL_THRESHOLD = 5;     // 50 ms of bad reads -> fault
constexpr uint8_t SENSOR_RECOVER_THRESHOLD = 3;  // 30 ms of good reads -> recovered

// ---------------------------------------------------------------------------
// Position model, travel limits and motor
// ---------------------------------------------------------------------------
constexpr float SETPOINT_MIN_DEG = 45.0f;
constexpr float SETPOINT_MAX_DEG = 220.0f;
constexpr float DEFAULT_SETPOINT_DEG = 90.0f;

// Soft mechanical travel limits in the calibrated frame (0..360, no wrap inside
// the window). Valid values: 0 <= min <= 45 and 220 <= max <= 360.
// Defaults assume the calibrated zero is the lower mechanical end stop and the
// mechanism has at least 240 degrees of travel. Adjust from the calibration
// dialog if your mechanics differ.
constexpr float DEFAULT_TRAVEL_MIN_DEG = 0.0f;
constexpr float DEFAULT_TRAVEL_MAX_DEG = 240.0f;

// Minimum step rate used whenever the PI output is non-zero (a 28BYJ-48 can
// hum without turning below ~40-60 half-steps/s). Capped by max_speed.
constexpr float MIN_SPEED_STEPS = 60.0f;  // half-steps/s

// 28BYJ-48 with half-step drive: ~4096 half-steps per output revolution
// (used only to display RPM, never to estimate position).
constexpr float STEPS_PER_REV_HALFSTEP = 4096.0f;

// ---------------------------------------------------------------------------
// PI defaults and allowed parameter ranges
// ---------------------------------------------------------------------------
constexpr float DEFAULT_KP = 10.0f;              // steps/s per degree
constexpr float DEFAULT_KI = 2.0f;               // steps/s per degree-second
constexpr float DEFAULT_DEADBAND_DEG = 1.0f;     // degrees
constexpr float DEFAULT_MAX_SPEED = 600.0f;      // half-steps/s
constexpr float DEFAULT_INTEGRAL_LIMIT = 150.0f; // max |Ki * integral|, steps/s

constexpr float KP_MIN = 0.0f, KP_MAX = 200.0f;
constexpr float KI_MIN = 0.0f, KI_MAX = 50.0f;
constexpr float DEADBAND_MIN_DEG = 0.1f, DEADBAND_MAX_DEG = 10.0f;
constexpr float MAX_SPEED_MIN = 100.0f, MAX_SPEED_MAX = 1200.0f;
constexpr float INTEGRAL_LIMIT_MIN = 0.0f, INTEGRAL_LIMIT_MAX = 600.0f;

// Travel limit validation bounds
constexpr float TRAVEL_MIN_LIMIT = 0.0f, TRAVEL_MIN_LIMIT_MAX = SETPOINT_MIN_DEG;
constexpr float TRAVEL_MAX_LIMIT_MIN = SETPOINT_MAX_DEG, TRAVEL_MAX_LIMIT_MAX = 360.0f;

// ---------------------------------------------------------------------------
// Persistent storage (NVS via Preferences)
// ---------------------------------------------------------------------------
constexpr char NVS_NAMESPACE[] = "stepperpi";

// Optional serial diagnostics (115200 baud)
constexpr bool ENABLE_SERIAL_LOG = true;
