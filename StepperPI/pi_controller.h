// Discrete PI position controller (pure logic, no Arduino dependencies).
//
// Input : signed position error in degrees (set point - actual).
// Output: signed speed command in half-steps per second (+ = CW).
//
// Features required by the specification:
//   * deadband            - no drive inside +/- deadband, integral is bled off
//   * output saturation   - |u| <= maxSpeed
//   * anti-windup         - conditional integration + clamp of the integral
//                           contribution (ki * integral) to +/- integralLimit
#pragma once

#include <math.h>

struct PiConfig {
  float kp = 10.0f;            // steps/s per degree of error
  float ki = 2.0f;             // steps/s per degree-second
  float deadband = 1.0f;       // degrees
  float maxSpeed = 600.0f;     // steps/s (output saturation)
  float integralLimit = 150.0f;  // max |ki * integral| contribution, steps/s
};

class PiController {
 public:
  PiController() = default;
  explicit PiController(const PiConfig& config);

  void setConfig(const PiConfig& config);  // also clears the integrator
  const PiConfig& config() const { return config_; }

  void reset();  // clear integrator

  // Advance one control period. dtSec must be > 0.
  float compute(float errorDeg, float dtSec);

  float integralContribution() const { return config_.ki * integral_; }
  float integralState() const { return integral_; }

 private:
  PiConfig config_{};
  float integral_ = 0.0f;
};
