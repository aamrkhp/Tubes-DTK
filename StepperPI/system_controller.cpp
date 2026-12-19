#include "system_controller.h"

namespace {

void serialLog(const char* tag, const char* message) {
  if (ENABLE_SERIAL_LOG) Serial.printf("[%s] %s\n", tag, message);
}

const char* limitsErrorText(float travelMin, float travelMax) {
  if (!isfinite(travelMin) || !isfinite(travelMax)) return "travel limits must be numbers";
  if (travelMin < TRAVEL_MIN_LIMIT || travelMin > TRAVEL_MIN_LIMIT_MAX) {
    return "travel min must be between 0 and 45 degrees";
  }
  if (travelMax < TRAVEL_MAX_LIMIT_MIN || travelMax > TRAVEL_MAX_LIMIT_MAX) {
    return "travel max must be between 220 and 360 degrees";
  }
  if (!(travelMin < travelMax)) return "travel min must be smaller than travel max";
  return nullptr;
}

}  // namespace

const char* stateName(SystemState state) {
  switch (state) {
    case SystemState::Uncalibrated: return "UNCALIBRATED";
    case SystemState::Idle: return "IDLE";
    case SystemState::Tracking: return "TRACKING";
    case SystemState::InPosition: return "IN_POSITION";
    case SystemState::Stopped: return "STOPPED";
    case SystemState::Calibrating: return "CALIBRATING";
    case SystemState::SensorError: return "SENSOR_ERROR";
    case SystemState::Limit: return "LIMIT";
  }
  return "UNKNOWN";
}

SystemController::SystemController() = default;

const char* SystemController::validatePiConfig(const PiConfig& c) {
  if (!isfinite(c.kp) || c.kp < KP_MIN || c.kp > KP_MAX) {
    return "kp must be between 0 and 200 steps/s per degree";
  }
  if (!isfinite(c.ki) || c.ki < KI_MIN || c.ki > KI_MAX) {
    return "ki must be between 0 and 50 steps/s per degree-second";
  }
  if (!isfinite(c.deadband) || c.deadband < DEADBAND_MIN_DEG || c.deadband > DEADBAND_MAX_DEG) {
    return "deadband must be between 0.1 and 10 degrees";
  }
  if (!isfinite(c.maxSpeed) || c.maxSpeed < MAX_SPEED_MIN || c.maxSpeed > MAX_SPEED_MAX) {
    return "max_speed must be between 100 and 1200 steps/s";
  }
  if (!isfinite(c.integralLimit) || c.integralLimit < INTEGRAL_LIMIT_MIN ||
      c.integralLimit > INTEGRAL_LIMIT_MAX) {
    return "integral_limit must be between 0 and 600 steps/s";
  }
  if (c.integralLimit > c.maxSpeed) {
    return "integral_limit must not exceed max_speed";
  }
  return nullptr;
}

// ---------------------------------------------------------------------------
// Initialisation and persistence
// ---------------------------------------------------------------------------
void SystemController::begin() {
  driver_.begin();  // all coils LOW: motor cannot move before it is armed

  loadPreferences();
  pi_.setConfig(piCfg_);

  const bool sensorProbe = sensor_.begin(Wire, PIN_I2C_SDA, PIN_I2C_SCL, I2C_CLOCK_HZ);
  const AS5600Reading first = sensor_.read();
  sensorLastReadOk_ = first.ok();
  if (first.i2cOk) rawAngle_ = first.angleDeg;

  sensorOk_ = first.ok();
  sensorFailCount_ = sensorOk_ ? 0 : SENSOR_FAIL_THRESHOLD;
  sensorOkCount_ = 0;

  actual_ = calibrated_ ? angle::wrap360(rawAngle_ - offsetDeg_) : rawAngle_;
  setpoint_ = DEFAULT_SETPOINT_DEG;
  speed_ = 0.0f;
  output_ = 0.0f;
  lastDirection_ = 1;

  if (!sensorOk_) {
    state_ = SystemState::SensorError;
  } else if (!calibrated_) {
    state_ = SystemState::Uncalibrated;
  } else {
    state_ = SystemState::Idle;
  }
  recomputeError();

  if (ENABLE_SERIAL_LOG) {
    Serial.printf("\n[BOOT] Stepper PI Control System FW %s\n", FW_VERSION);
    Serial.printf("[BOOT] AS5600 probe: %s (i2c=%s, md=%s, ml=%s, mh=%s)\n",
                  sensorProbe ? "magnet OK" : "no usable reading",
                  first.i2cOk ? "ok" : "fail", first.magnetDetected ? "1" : "0",
                  first.magnetWeak ? "1" : "0", first.magnetStrong ? "1" : "0");
    Serial.printf("[BOOT] Calibration: %s, offset=%.2f deg, travel=[%.1f, %.1f] deg\n",
                  calibrated_ ? "valid" : "not set", offsetDeg_, travelMin_, travelMax_);
    Serial.printf("[BOOT] PI: kp=%.2f ki=%.2f deadband=%.2f max=%.0f ilim=%.0f\n",
                  piCfg_.kp, piCfg_.ki, piCfg_.deadband, piCfg_.maxSpeed, piCfg_.integralLimit);
    Serial.printf("[BOOT] State: %s (drive released)\n", stateName(state_));
  }
}

void SystemController::loadPreferences() {
  piCfg_ = PiConfig{};  // struct defaults from config are applied below
  piCfg_.kp = DEFAULT_KP;
  piCfg_.ki = DEFAULT_KI;
  piCfg_.deadband = DEFAULT_DEADBAND_DEG;
  piCfg_.maxSpeed = DEFAULT_MAX_SPEED;
  piCfg_.integralLimit = DEFAULT_INTEGRAL_LIMIT;

  calibrated_ = false;
  offsetDeg_ = 0.0f;
  travelMin_ = DEFAULT_TRAVEL_MIN_DEG;
  travelMax_ = DEFAULT_TRAVEL_MAX_DEG;

  nvsReady_ = prefs_.begin(NVS_NAMESPACE, false);
  if (!nvsReady_) {
    serialLog("NVS", "Preferences unavailable - running with defaults, nothing will persist");
    return;
  }

  const float storedMin = prefs_.getFloat("tmin", travelMin_);
  const float storedMax = prefs_.getFloat("tmax", travelMax_);
  if (limitsErrorText(storedMin, storedMax) == nullptr) {
    travelMin_ = storedMin;
    travelMax_ = storedMax;
  }

  const float storedOffset = prefs_.getFloat("offset", 0.0f);
  const bool calOk = prefs_.getBool("cal_ok", false);
  if (calOk && isfinite(storedOffset) && storedOffset >= 0.0f && storedOffset < 360.0f) {
    calibrated_ = true;
    offsetDeg_ = angle::wrap360(storedOffset);
  }

  PiConfig loaded;
  loaded.kp = prefs_.getFloat("kp", piCfg_.kp);
  loaded.ki = prefs_.getFloat("ki", piCfg_.ki);
  loaded.deadband = prefs_.getFloat("db", piCfg_.deadband);
  loaded.maxSpeed = prefs_.getFloat("vmax", piCfg_.maxSpeed);
  loaded.integralLimit = prefs_.getFloat("ilim", piCfg_.integralLimit);
  if (validatePiConfig(loaded) == nullptr) {
    piCfg_ = loaded;
  }
}

bool SystemController::saveCalibration() {
  if (!nvsReady_) return false;
  bool ok = true;
  ok = prefs_.putFloat("offset", offsetDeg_) > 0 && ok;
  ok = prefs_.putFloat("tmin", travelMin_) > 0 && ok;
  ok = prefs_.putFloat("tmax", travelMax_) > 0 && ok;
  // Written last: a power loss before this point leaves the old calibration
  // state intact instead of half-applying a new offset.
  ok = prefs_.putBool("cal_ok", true) > 0 && ok;
  if (!ok) serialLog("NVS", "Failed to persist calibration");
  return ok;
}

bool SystemController::savePiConfig() {
  if (!nvsReady_) return false;
  bool ok = true;
  ok = prefs_.putFloat("kp", piCfg_.kp) > 0 && ok;
  ok = prefs_.putFloat("ki", piCfg_.ki) > 0 && ok;
  ok = prefs_.putFloat("db", piCfg_.deadband) > 0 && ok;
  ok = prefs_.putFloat("vmax", piCfg_.maxSpeed) > 0 && ok;
  ok = prefs_.putFloat("ilim", piCfg_.integralLimit) > 0 && ok;
  if (!ok) serialLog("NVS", "Failed to persist PI configuration");
  return ok;
}

// ---------------------------------------------------------------------------
// Sensor supervision
// ---------------------------------------------------------------------------
void SystemController::readSensorTick() {
  const AS5600Reading r = sensor_.read();
  sensorLastReadOk_ = r.ok();

  if (sensorLastReadOk_) {
    sensorFailCount_ = 0;
    rawAngle_ = r.angleDeg;
    actual_ = calibrated_ ? angle::wrap360(rawAngle_ - offsetDeg_) : rawAngle_;

    if (!sensorOk_) {
      // Recovering from a latched fault requires consecutive good reads.
      if (++sensorOkCount_ >= SENSOR_RECOVER_THRESHOLD) {
        sensorOkCount_ = 0;
        sensorOk_ = true;
        onSensorRecovered();
      }
    } else {
      sensorOkCount_ = 0;
    }
    return;
  }

  // Bad read: magnet missing or I2C failure.
  sensorOkCount_ = 0;
  if (sensorOk_) {
    if (++sensorFailCount_ >= SENSOR_FAIL_THRESHOLD) {
      onSensorFault(r);
    }
  } else {
    sensorFailCount_ = SENSOR_FAIL_THRESHOLD;
  }
}

void SystemController::onSensorFault(const AS5600Reading& r) {
  const bool wasArmed = isArmedState(state_);
  sensorOk_ = false;
  sensorFailCount_ = SENSOR_FAIL_THRESHOLD;

  // Fail-safe: release the motor immediately and clear the PI state.
  driver_.setSpeed(0.0f);
  driver_.deenergize();
  pi_.reset();
  speed_ = 0.0f;
  output_ = 0.0f;
  state_ = SystemState::SensorError;

  String text;
  if (!r.i2cOk) {
    text = "AS5600 I2C read failed";
  } else if (!r.magnetDetected) {
    text = "AS5600 magnet not detected";
  } else {
    text = "AS5600 fault";
  }
  if (ENABLE_SERIAL_LOG) Serial.printf("[SENSOR] FAULT: %s\n", text.c_str());
  if (wasArmed) emitEvent("warn", "motor_stopped", "Motor stopped: AS5600 fault");
  emitEvent("error", "sensor_error", text);
}

void SystemController::onSensorRecovered() {
  sensorFailCount_ = 0;
  pi_.reset();
  driver_.setSpeed(0.0f);
  speed_ = 0.0f;
  output_ = 0.0f;
  // Always latch in a safe, disarmed state after a sensor fault.
  state_ = calibrated_ ? SystemState::Stopped : SystemState::Uncalibrated;
  if (ENABLE_SERIAL_LOG) Serial.println("[SENSOR] recovered - drive stays released until a new set point is applied");
  emitEvent("info", "sensor_recovered",
            calibrated_ ? "AS5600 recovered - press APPLY SETPOINT to resume"
                        : "AS5600 recovered - zero calibration required");
}

void SystemController::recomputeError() {
  if (!calibrated_) {
    error_ = 0.0f;
    return;
  }
  error_ = angle::constrainedError(setpoint_, actual_, travelMin_, travelMax_);
}

void SystemController::emitEvent(const char* level, const char* code, const String& message) {
  if (ENABLE_SERIAL_LOG) Serial.printf("[EVENT] %s/%s: %s\n", level, code, message.c_str());
  if (eventSink_) eventSink_(level, code, message);
}

// ---------------------------------------------------------------------------
// Control tick (fixed 10 ms period)
// ---------------------------------------------------------------------------
void SystemController::controlTick() {
  readSensorTick();
  recomputeError();

  if (!sensorOk_) {
    // Drive is latched off by onSensorFault(). Keep outputs at zero.
    driver_.setSpeed(0.0f);
    speed_ = 0.0f;
    output_ = 0.0f;
    return;
  }

  if (!isArmedState(state_)) {
    // Idle / stopped / calibrating / uncalibrated: no drive.
    driver_.setSpeed(0.0f);
    speed_ = 0.0f;
    output_ = 0.0f;
    if (state_ != SystemState::Calibrating) pi_.reset();
    return;
  }

  if (!sensorLastReadOk_) {
    // Single transient bad read (below fault threshold): never drive blind.
    driver_.setSpeed(0.0f);
    speed_ = 0.0f;
    output_ = 0.0f;
    return;
  }

  const SystemState previous = state_;
  const float dtSec = static_cast<float>(CONTROL_PERIOD_MS) / 1000.0f;
  const float u = pi_.compute(error_, dtSec);
  output_ = u;

  float speed = 0.0f;
  SystemState next = SystemState::InPosition;

  if (u != 0.0f) {
    const float maxSpeed = piCfg_.maxSpeed;
    const float minSpeed = fminf(MIN_SPEED_STEPS, maxSpeed);
    float magnitude = fabsf(u);
    if (magnitude < minSpeed) magnitude = minSpeed;  // keep the stepper moving
    if (magnitude > maxSpeed) magnitude = maxSpeed;  // hard speed limit
    speed = (u > 0.0f) ? magnitude : -magnitude;

    if (!angle::directionAllowed(actual_, travelMin_, travelMax_, speed > 0.0f)) {
      // Soft travel limit: inhibit outward drive and drop the integrator.
      speed = 0.0f;
      output_ = 0.0f;
      pi_.reset();
      next = SystemState::Limit;
    } else {
      next = SystemState::Tracking;
    }
  }

  state_ = next;
  speed_ = speed;
  if (speed_ != 0.0f) lastDirection_ = (speed_ > 0.0f) ? 1 : -1;
  driver_.setSpeed(speed_);  // coils stay energised at speed 0 (holding torque)

  if (state_ == SystemState::Limit && previous != SystemState::Limit) {
    emitEvent("warn", "limit_reached", "Soft travel limit active - drive inhibited");
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------
CommandResult SystemController::applySetpoint(float angleDeg) {
  if (!isfinite(angleDeg)) {
    return CommandResult::failure("invalid_setpoint", "angle must be a finite number");
  }
  if (angleDeg < SETPOINT_MIN_DEG || angleDeg > SETPOINT_MAX_DEG) {
    return CommandResult::failure("out_of_range", "angle must be between 45 and 220 degrees");
  }
  if (!sensorOk_) {
    return CommandResult::failure("sensor_fault", "AS5600 fault: set point rejected");
  }
  if (!sensorLastReadOk_) {
    return CommandResult::failure("sensor_fault", "AS5600 read failed: set point rejected");
  }
  if (state_ == SystemState::Calibrating) {
    return CommandResult::failure("calibration_active", "finish or cancel calibration first");
  }
  if (!calibrated_) {
    return CommandResult::failure("uncalibrated", "zero calibration required first");
  }

  const bool wasArmed = isArmedState(state_);
  const bool changed = fabsf(angleDeg - setpoint_) > 0.001f;

  setpoint_ = angleDeg;
  pi_.reset();
  output_ = 0.0f;
  speed_ = 0.0f;
  driver_.energize();  // apply holding torque; stepping starts on the next control tick
  state_ = SystemState::Tracking;
  recomputeError();

  if (changed) {
    emitEvent("info", "setpoint_changed",
              "Set point set to " + String(setpoint_, 1) + " deg");
  }
  if (!wasArmed) {
    emitEvent("info", "motor_started",
              "Motor started toward " + String(setpoint_, 1) + " deg");
  }
  return CommandResult::success();
}

CommandResult SystemController::stop(const char* reason) {
  // STOP has the highest priority: always release the drive immediately.
  driver_.setSpeed(0.0f);
  driver_.deenergize();
  pi_.reset();
  speed_ = 0.0f;
  output_ = 0.0f;

  if (!sensorOk_) {
    // Fault is latched; drive is already released. State stays SENSOR_ERROR.
    return CommandResult::success();
  }
  if (!calibrated_) {
    state_ = SystemState::Uncalibrated;
    return CommandResult::success();
  }
  if (state_ == SystemState::Stopped) {
    return CommandResult::success();  // already latched
  }

  const bool wasCalibrating = (state_ == SystemState::Calibrating);
  state_ = SystemState::Stopped;
  recomputeError();

  if (reason != nullptr && strcmp(reason, "link_lost") == 0) {
    emitEvent("warn", "motor_stopped", "Dashboard link lost: motor stopped and drive disabled");
  } else if (wasCalibrating) {
    emitEvent("info", "motor_stopped", "Calibration aborted - motor stopped");
  } else {
    emitEvent("info", "motor_stopped", "Motor stopped by operator");
  }
  return CommandResult::success();
}

CommandResult SystemController::applyPiConfig(const PiConfig& config) {
  const char* problem = validatePiConfig(config);
  if (problem != nullptr) return CommandResult::failure("invalid_parameter", problem);

  piCfg_ = config;
  pi_.setConfig(piCfg_);
  savePiConfig();

  char text[180];
  snprintf(text, sizeof(text),
           "PI updated: Kp=%.2f, Ki=%.2f, deadband=%.2f deg, max=%.0f steps/s, integral limit=%.0f steps/s",
           piCfg_.kp, piCfg_.ki, piCfg_.deadband, piCfg_.maxSpeed, piCfg_.integralLimit);
  emitEvent("info", "pi_updated", text);
  return CommandResult::success();
}

CommandResult SystemController::beginCalibration() {
  if (!sensorOk_ || !sensorLastReadOk_) {
    return CommandResult::failure("sensor_fault", "AS5600 not ready for calibration");
  }
  if (state_ == SystemState::Calibrating) {
    return CommandResult::failure("already_calibrating", "calibration already in progress");
  }

  // Release the drive so the shaft can be positioned by hand.
  driver_.setSpeed(0.0f);
  driver_.deenergize();
  pi_.reset();
  speed_ = 0.0f;
  output_ = 0.0f;
  state_ = SystemState::Calibrating;
  recomputeError();

  emitEvent("info", "calibration_started",
            "Calibration mode: motor released - position the shaft and save the zero reference");
  return CommandResult::success();
}

CommandResult SystemController::commitCalibration(float travelMin, float travelMax) {
  if (state_ != SystemState::Calibrating) {
    return CommandResult::failure("not_calibrating", "begin calibration first");
  }
  if (!sensorOk_ || !sensorLastReadOk_) {
    return CommandResult::failure("sensor_fault", "AS5600 read failed: calibration not saved");
  }
  const char* problem = limitsErrorText(travelMin, travelMax);
  if (problem != nullptr) return CommandResult::failure("invalid_limits", problem);

  offsetDeg_ = angle::wrap360(rawAngle_);
  travelMin_ = travelMin;
  travelMax_ = travelMax;
  calibrated_ = true;

  // The current mechanical position is now 0.0 deg by definition.
  actual_ = calibrated_ ? angle::wrap360(rawAngle_ - offsetDeg_) : rawAngle_;
  pi_.reset();
  driver_.setSpeed(0.0f);
  driver_.deenergize();
  speed_ = 0.0f;
  output_ = 0.0f;
  state_ = SystemState::Idle;
  recomputeError();
  saveCalibration();

  char text[180];
  snprintf(text, sizeof(text), "Zero reference saved: sensor offset %.2f deg, travel limits %.1f..%.1f deg",
           offsetDeg_, travelMin_, travelMax_);
  emitEvent("info", "calibrated", text);
  return CommandResult::success();
}

CommandResult SystemController::cancelCalibration() {
  if (state_ != SystemState::Calibrating) {
    return CommandResult::failure("not_calibrating", "no calibration in progress");
  }
  state_ = calibrated_ ? SystemState::Idle : SystemState::Uncalibrated;
  recomputeError();
  emitEvent("info", "calibration_cancelled", "Calibration cancelled - zero reference unchanged");
  return CommandResult::success();
}

void SystemController::handleLinkLoss() {
  if (!isArmed()) return;
  stop("link_lost");
}

// ---------------------------------------------------------------------------
// Snapshot for telemetry / HTTP
// ---------------------------------------------------------------------------
TelemetrySnapshot SystemController::snapshot() const {
  TelemetrySnapshot s;
  s.state = state_;
  s.calibrated = calibrated_;
  s.sensorOk = sensorOk_;
  s.armed = isArmedState(state_);
  s.moving = s.armed && (speed_ != 0.0f);
  s.directionSign = lastDirection_;
  s.setpoint = setpoint_;
  s.actual = actual_;
  s.error = error_;
  s.rawAngle = rawAngle_;
  s.speed = speed_;
  s.output = output_;
  s.uptimeMs = millis();
  return s;
}
