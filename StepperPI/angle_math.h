// Angle helpers for a single-turn absolute sensor (AS5600, 0..360 degrees).
//
// Coordinate model
// ----------------
// * `actual`   = wrap360(rawSensorAngle - zeroOffset), always in [0, 360).
// * `setpoint` is expressed in the same frame and limited to 45..220 degrees.
// * The legal mechanical travel is a soft-limit window [travelMin, travelMax]
//   inside [0, 360] (no wrap-around inside the window).
// * Because the AS5600 is single-turn, the firmware never counts steps or
//   assumes multiple revolutions. Every position comes from the sensor.
#pragma once

#include <math.h>

namespace angle {

// Normalise any angle to [0, 360).
inline float wrap360(float deg) {
  if (!isfinite(deg)) return 0.0f;
  deg = fmodf(deg, 360.0f);
  if (deg < 0.0f) deg += 360.0f;
  if (deg >= 360.0f) deg -= 360.0f;  // guards against float rounding to 360.0
  return deg;
}

// Wrap to [-180, 180).
inline float wrap180(float deg) {
  if (!isfinite(deg)) return 0.0f;
  return wrap360(deg + 180.0f) - 180.0f;
}

// Signed position error = set point - actual, constrained to the legal travel
// window. It gives both the magnitude and the direction the controller must
// drive so the mechanism never takes an illegal shortcut through the excluded
// arc (which is what a naive fabs/wrap at the 0/360 seam would do).
//
// Case 1 - actual inside [travelMin, travelMax]:
//     error = setpoint - actual   (direct path inside the window)
// Case 2 - actual outside the window (in the excluded arc):
//     the mechanism is driven back to the nearest window edge and then on to
//     the set point. E.g. window [0, 240], actual = 355 (i.e. 5 deg below zero
//     after wrapping), setpoint = 45  ->  error = +50 (CW through 360/0 -> 45).
inline float constrainedError(float setpoint, float actual, float travelMin,
                              float travelMax) {
  setpoint = wrap360(setpoint);
  actual = wrap360(actual);

  if (actual >= travelMin && actual <= travelMax) {
    return setpoint - actual;
  }

  // Excluded arc runs clockwise (increasing angle) from travelMax to travelMin,
  // crossing the 0/360 seam. Pick the nearer edge to re-enter the window.
  const float cwToMin = wrap360(travelMin - actual);   // distance CW to travelMin
  const float ccwToMax = wrap360(actual - travelMax);  // distance CCW to travelMax
  if (cwToMin <= ccwToMax) {
    return cwToMin + (setpoint - travelMin);           // CW recovery
  }
  return -(ccwToMax + (travelMax - setpoint));         // CCW recovery
}

// True when driving in `positive` direction (positive = CW = increasing angle)
// is allowed at `actual` without leaving the travel window. Matches the
// recovery direction chosen by constrainedError().
inline bool directionAllowed(float actual, float travelMin, float travelMax,
                             bool positive, float eps = 0.02f) {
  actual = wrap360(actual);
  if (actual >= travelMin && actual <= travelMax) {
    return positive ? (actual < travelMax - eps) : (actual > travelMin + eps);
  }
  const float cwToMin = wrap360(travelMin - actual);
  const float ccwToMax = wrap360(actual - travelMax);
  const bool recoverPositive = (cwToMin <= ccwToMax);
  return positive == recoverPositive;
}

inline float stepsPerSecToRpm(float stepsPerSec, float stepsPerRev) {
  if (stepsPerRev <= 0.0f) return 0.0f;
  return (stepsPerSec / stepsPerRev) * 60.0f;
}

}  // namespace angle
