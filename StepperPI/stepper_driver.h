// 28BYJ-48 + ULN2003 direct phase driver using half-step (8-step) commutation.
// The driver only produces step pulses at a requested rate; it never keeps a
// step count for position feedback (the AS5600 is the sole position source).
#pragma once

#include <Arduino.h>

class StepperDriver {
 public:
  StepperDriver(uint8_t in1, uint8_t in2, uint8_t in3, uint8_t in4, bool invertDirection);
  void begin();

  void energize();    // apply the current phase (coils energized, holding torque)
  void deenergize();  // all coils off (shaft free, no heating)
  bool energized() const { return energized_; }

  // Signed step rate in half-steps/s. Positive = CW = increasing angle on the
  // AS5600 (unless MOTOR_INVERT_DIRECTION is set). 0 stops stepping but keeps
  // the coils energized if the driver was energized.
  void setSpeed(float stepsPerSec);
  float commandedSpeed() const { return speed_; }

  // Call from every loop() iteration. Issues phase changes according to the
  // time elapsed since the previous call.
  void update(uint32_t nowUs);

  uint32_t stepCount() const { return stepCount_; }

 private:
  void applyPhase(uint8_t index);

  uint8_t in_[4];
  bool invertDirection_;
  bool energized_ = false;
  uint8_t phase_ = 0;  // index into the 8-step half-step sequence
  float speed_ = 0.0f; // half-steps/s (signed)
  float stepAccumulator_ = 0.0f;
  uint32_t lastUpdateUs_ = 0;
  uint32_t stepCount_ = 0;
};
