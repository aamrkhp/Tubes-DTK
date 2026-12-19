#include "pi_controller.h"

namespace {

inline float clampf(float value, float low, float high) {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

}  // namespace

PiController::PiController(const PiConfig& config) { setConfig(config); }

void PiController::setConfig(const PiConfig& config) {
  config_ = config;
  reset();
}

void PiController::reset() { integral_ = 0.0f; }

float PiController::compute(float errorDeg, float dtSec) {
  if (!isfinite(errorDeg) || !isfinite(dtSec) || dtSec <= 0.0f) return 0.0f;

  // Deadband: stop driving and discharge the integrator so the axis does not
  // creep around the target.
  if (fabsf(errorDeg) <= config_.deadband) {
    integral_ = 0.0f;
    return 0.0f;
  }

  const float proportional = config_.kp * errorDeg;

  if (config_.ki > 0.0f && config_.integralLimit > 0.0f) {
    // Integrator state is bounded so that |ki * integral| <= integralLimit.
    const float maxIntegral = config_.integralLimit / config_.ki;
    integral_ = clampf(integral_, -maxIntegral, maxIntegral);

    const float candidate = clampf(integral_ + errorDeg * dtSec, -maxIntegral, maxIntegral);
    const float unsaturated = proportional + config_.ki * candidate;

    // Conditional integration: do not integrate further into saturation.
    const bool pushingHigh = unsaturated > config_.maxSpeed && errorDeg > 0.0f;
    const bool pushingLow = unsaturated < -config_.maxSpeed && errorDeg < 0.0f;
    if (!pushingHigh && !pushingLow) {
      integral_ = candidate;
    }
  } else {
    integral_ = 0.0f;
  }

  const float output = proportional + config_.ki * integral_;
  return clampf(output, -config_.maxSpeed, config_.maxSpeed);
}
