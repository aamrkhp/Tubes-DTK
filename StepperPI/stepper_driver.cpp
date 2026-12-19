#include "stepper_driver.h"

namespace {
// Half-step sequence: A, AB, B, BC, C, CD, D, DA (IN1..IN4).
constexpr uint8_t kHalfStepSequence[8][4] = {
    {1, 0, 0, 0}, {1, 1, 0, 0}, {0, 1, 0, 0}, {0, 1, 1, 0},
    {0, 0, 1, 0}, {0, 0, 1, 1}, {0, 0, 0, 1}, {1, 0, 0, 1},
};

// Longest gap between two update() calls that is still integrated normally.
// Larger gaps (e.g. a flash write) are clamped so the motor never lurches.
constexpr uint32_t kMaxIntegrationUs = 100000UL;
constexpr float kMaxAccumulatedSteps = 8.0f;
}  // namespace

StepperDriver::StepperDriver(uint8_t in1, uint8_t in2, uint8_t in3, uint8_t in4,
                             bool invertDirection)
    : in_{in1, in2, in3, in4}, invertDirection_(invertDirection) {}

void StepperDriver::begin() {
  for (uint8_t i = 0; i < 4; ++i) {
    pinMode(in_[i], OUTPUT);
    digitalWrite(in_[i], LOW);
  }
  energized_ = false;
  phase_ = 0;
  speed_ = 0.0f;
  stepAccumulator_ = 0.0f;
  lastUpdateUs_ = micros();
}

void StepperDriver::applyPhase(uint8_t index) {
  const uint8_t* pattern = kHalfStepSequence[index & 0x07];
  for (uint8_t i = 0; i < 4; ++i) {
    digitalWrite(in_[i], pattern[i] ? HIGH : LOW);
  }
}

void StepperDriver::energize() {
  energized_ = true;
  applyPhase(phase_);
}

void StepperDriver::deenergize() {
  speed_ = 0.0f;
  stepAccumulator_ = 0.0f;
  energized_ = false;
  for (uint8_t i = 0; i < 4; ++i) digitalWrite(in_[i], LOW);
}

void StepperDriver::setSpeed(float stepsPerSec) {
  if (!isfinite(stepsPerSec) || stepsPerSec == 0.0f) {
    speed_ = 0.0f;
    stepAccumulator_ = 0.0f;
    return;
  }
  speed_ = stepsPerSec;
}

void StepperDriver::update(uint32_t nowUs) {
  const uint32_t elapsedUs = nowUs - lastUpdateUs_;
  lastUpdateUs_ = nowUs;

  if (!energized_ || speed_ == 0.0f) {
    stepAccumulator_ = 0.0f;
    return;
  }

  const uint32_t dtUs = (elapsedUs > kMaxIntegrationUs) ? kMaxIntegrationUs : elapsedUs;
  stepAccumulator_ += fabsf(speed_) * (static_cast<float>(dtUs) * 1e-6f);
  if (stepAccumulator_ > kMaxAccumulatedSteps) stepAccumulator_ = kMaxAccumulatedSteps;

  const int8_t logicalDir = (speed_ > 0.0f) ? 1 : -1;
  const int8_t physicalDir = invertDirection_ ? static_cast<int8_t>(-logicalDir) : logicalDir;

  while (stepAccumulator_ >= 1.0f) {
    stepAccumulator_ -= 1.0f;
    int8_t next = static_cast<int8_t>(phase_) + physicalDir;
    if (next > 7) next -= 8;
    if (next < 0) next += 8;
    phase_ = static_cast<uint8_t>(next);
    applyPhase(phase_);
    ++stepCount_;
  }
}
