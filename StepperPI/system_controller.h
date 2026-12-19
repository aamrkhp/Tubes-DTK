// System controller: sensor supervision, PI positioning, safety interlocks,
// calibration and persistent configuration. No networking code lives here;
// WebInterface feeds commands in and turns snapshots/events into JSON.
#pragma once

#include <Arduino.h>
#include <Preferences.h>
#include <functional>

#include "angle_math.h"
#include "as5600.h"
#include "config.h"
#include "pi_controller.h"
#include "stepper_driver.h"

enum class SystemState : uint8_t {
  Uncalibrated,  // sensor OK, zero reference not set yet -> drive locked
  Idle,          // calibrated, drive released, waiting for APPLY SETPOINT
  Tracking,      // armed, PI driving toward the set point
  InPosition,    // armed, |error| <= deadband, coils energized (holding)
  Stopped,       // latched stop (operator STOP or lost dashboard link)
  Calibrating,   // drive released, waiting for zero reference + limits
  SensorError,   // AS5600 missing/faulty -> drive locked
  Limit,         // soft travel limit inhibited the requested direction
};

const char* stateName(SystemState state);

struct CommandResult {
  bool ok;                      // true when the command was accepted
  const char* error;            // machine-readable error code (nullptr when ok)
  const char* message;          // human-readable detail

  CommandResult() : ok(true), error(nullptr), message("") {}
  CommandResult(bool ok_, const char* error_, const char* message_)
      : ok(ok_), error(error_), message(message_) {}

  static CommandResult success() { return CommandResult(true, nullptr, ""); }
  static CommandResult failure(const char* code, const char* text) {
    return CommandResult(false, code, text);
  }
};

struct TelemetrySnapshot {
  SystemState state = SystemState::Uncalibrated;
  bool calibrated = false;
  bool sensorOk = false;
  bool armed = false;    // controller engaged, coils energized
  bool moving = false;   // step pulses currently being issued
  int8_t directionSign = 1;  // last drive direction: +1 = CW, -1 = CCW
  float setpoint = 0.0f;     // degrees
  float actual = 0.0f;       // degrees (0..360, calibrated frame)
  float error = 0.0f;        // degrees, signed (set point - actual, constrained)
  float rawAngle = 0.0f;     // AS5600 angle before zero offset, degrees
  float speed = 0.0f;        // signed commanded step rate, half-steps/s
  float output = 0.0f;       // signed PI output, half-steps/s
  uint32_t uptimeMs = 0;
};

// level: "info" | "warn" | "error"; code: see docs/PROTOCOL.md
using EventSink = std::function<void(const char* level, const char* code, const String& message)>;

class SystemController {
 public:
  SystemController();

  // Initialises driver (de-energised), AS5600 and NVS. Never moves the motor.
  void begin();

  // Fixed-rate control step (call every CONTROL_PERIOD_MS).
  void controlTick();

  // Fast stepping scheduler (call every loop iteration).
  void stepperTick(uint32_t nowUs) { driver_.update(nowUs); }

  // ---- Commands (all validated here, regardless of what the UI sends) ----
  CommandResult applySetpoint(float angleDeg);
  CommandResult stop(const char* reason = "user");
  CommandResult applyPiConfig(const PiConfig& config);
  CommandResult beginCalibration();
  CommandResult commitCalibration(float travelMin, float travelMax);
  CommandResult cancelCalibration();
  void handleLinkLoss();

  // ---- Queries ----
  TelemetrySnapshot snapshot() const;
  bool isArmed() const { return isArmedState(state_); }
  bool sensorOk() const { return sensorOk_; }
  bool calibrated() const { return calibrated_; }
  SystemState state() const { return state_; }
  const PiConfig& piConfig() const { return piCfg_; }
  float offsetDeg() const { return offsetDeg_; }
  float travelMin() const { return travelMin_; }
  float travelMax() const { return travelMax_; }
  float setpoint() const { return setpoint_; }
  float actual() const { return actual_; }

  void setEventSink(EventSink sink) { eventSink_ = std::move(sink); }

 private:
  static bool isArmedState(SystemState s) {
    return s == SystemState::Tracking || s == SystemState::InPosition || s == SystemState::Limit;
  }
  static const char* validatePiConfig(const PiConfig& config);

  void loadPreferences();
  bool saveCalibration();
  bool savePiConfig();

  void readSensorTick();
  void onSensorFault(const AS5600Reading& reading);
  void onSensorRecovered();
  void recomputeError();
  void emitEvent(const char* level, const char* code, const String& message);

  AS5600 sensor_{AS5600_I2C_ADDRESS};
  StepperDriver driver_{PIN_MOTOR_IN1, PIN_MOTOR_IN2, PIN_MOTOR_IN3, PIN_MOTOR_IN4,
                        MOTOR_INVERT_DIRECTION};
  Preferences prefs_;
  PiController pi_;
  PiConfig piCfg_{};

  SystemState state_ = SystemState::Uncalibrated;
  bool nvsReady_ = false;

  bool calibrated_ = false;
  float offsetDeg_ = 0.0f;   // raw AS5600 angle that corresponds to 0.0 deg
  float travelMin_ = DEFAULT_TRAVEL_MIN_DEG;
  float travelMax_ = DEFAULT_TRAVEL_MAX_DEG;

  bool sensorOk_ = false;          // confirmed healthy (debounced)
  bool sensorLastReadOk_ = false;  // last single read in this control tick
  uint8_t sensorFailCount_ = 0;
  uint8_t sensorOkCount_ = 0;

  float setpoint_ = DEFAULT_SETPOINT_DEG;
  float actual_ = 0.0f;
  float rawAngle_ = 0.0f;
  float error_ = 0.0f;
  float speed_ = 0.0f;   // signed commanded step rate
  float output_ = 0.0f;  // signed PI output
  int8_t lastDirection_ = 1;

  EventSink eventSink_;
};
