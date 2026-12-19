// Host-side unit tests for the pure control logic (no Arduino required).
// Build & run:  ./run_tests.sh   (uses g++, see script next to this file)
#include <cmath>
#include <cstdio>
#include <cstdlib>

#include "../../StepperPI/angle_math.h"
#include "../../StepperPI/pi_controller.h"

static int g_failures = 0;
static int g_checks = 0;

static void check(bool condition, const char* expression, int line) {
  ++g_checks;
  if (!condition) {
    ++g_failures;
    std::printf("FAIL line %d: %s\n", line, expression);
  }
}

static void checkNear(float actual, float expected, float tolerance, const char* what, int line) {
  ++g_checks;
  if (!(std::fabs(actual - expected) <= tolerance)) {
    ++g_failures;
    std::printf("FAIL line %d: %s -> got %.4f expected %.4f\n", line, what, actual, expected);
  }
}

#define CHECK(expr) check((expr), #expr, __LINE__)
#define CHECK_NEAR(actual, expected, tol) checkNear((actual), (expected), (tol), #actual, __LINE__)

static void testWrap() {
  CHECK_NEAR(angle::wrap360(-10.0f), 350.0f, 1e-4f);
  CHECK_NEAR(angle::wrap360(370.0f), 10.0f, 1e-4f);
  CHECK_NEAR(angle::wrap360(360.0f), 0.0f, 1e-4f);
  CHECK_NEAR(angle::wrap360(-0.001f), 359.999f, 1e-2f);
  CHECK_NEAR(angle::wrap360(720.0f), 0.0f, 1e-4f);
  CHECK_NEAR(angle::wrap180(190.0f), -170.0f, 1e-4f);
  CHECK_NEAR(angle::wrap180(-190.0f), 170.0f, 1e-4f);
  CHECK_NEAR(angle::wrap180(180.0f), -180.0f, 1e-4f);
  CHECK_NEAR(angle::wrap180(-10.0f), -10.0f, 1e-4f);
  CHECK_NEAR(angle::stepsPerSecToRpm(600.0f, 4096.0f), 8.7890625f, 1e-4f);
}

static void testConstrainedError() {
  // Inside the travel window: plain direct difference, even when wider than 180 deg.
  CHECK_NEAR(angle::constrainedError(220.0f, 10.0f, 0.0f, 240.0f), 210.0f, 1e-3f);
  CHECK_NEAR(angle::constrainedError(45.0f, 220.0f, 0.0f, 240.0f), -175.0f, 1e-3f);
  CHECK_NEAR(angle::constrainedError(220.0f, 10.0f, 0.0f, 300.0f), 210.0f, 1e-3f);
  CHECK_NEAR(angle::constrainedError(90.0f, 90.0f, 0.0f, 240.0f), 0.0f, 1e-3f);

  // Just below zero after wrapping: 359.5 is -0.5 deg, recover CW through the seam.
  CHECK_NEAR(angle::constrainedError(45.0f, 359.5f, 0.0f, 240.0f), 45.5f, 1e-3f);

  // 355 in a [0,240] window is nearest to the lower limit (5 deg below zero):
  // drive CW through 360/0 and continue to the target.
  CHECK_NEAR(angle::constrainedError(45.0f, 355.0f, 0.0f, 240.0f), 50.0f, 1e-3f);
  CHECK_NEAR(angle::constrainedError(220.0f, 355.0f, 0.0f, 240.0f), 225.0f, 1e-3f);

  // Above the upper limit: recover CCW back to travelMax and on to the target.
  CHECK_NEAR(angle::constrainedError(220.0f, 250.0f, 0.0f, 240.0f), -30.0f, 1e-3f);
  CHECK_NEAR(angle::constrainedError(45.0f, 250.0f, 0.0f, 240.0f), -205.0f, 1e-3f);

  // Equal distance to both edges (300 in [0,240] -> 60 either way): ties go CW.
  CHECK_NEAR(angle::constrainedError(45.0f, 300.0f, 0.0f, 240.0f), 105.0f, 1e-3f);

  // Window not anchored at zero: [10, 300].
  CHECK_NEAR(angle::constrainedError(45.0f, 5.0f, 10.0f, 300.0f), 40.0f, 1e-3f);
  CHECK_NEAR(angle::constrainedError(45.0f, 355.0f, 10.0f, 300.0f), 50.0f, 1e-3f);
  // actual=350 is 20 deg from the lower edge (via 360/0) and 50 deg from the
  // upper edge, so the controller must exit the forbidden arc through the
  // nearer lower edge (CW) even though the remaining travel to 220 is longer.
  CHECK_NEAR(angle::constrainedError(220.0f, 350.0f, 10.0f, 300.0f), 230.0f, 1e-3f);

  // Target band edges inside the default window.
  CHECK_NEAR(angle::constrainedError(220.0f, 45.0f, 0.0f, 240.0f), 175.0f, 1e-3f);
  CHECK_NEAR(angle::constrainedError(45.0f, 220.0f, 0.0f, 240.0f), -175.0f, 1e-3f);
}

static void testDirectionAllowed() {
  CHECK(angle::directionAllowed(0.0f, 0.0f, 240.0f, true));
  CHECK(!angle::directionAllowed(0.0f, 0.0f, 240.0f, false));
  CHECK(!angle::directionAllowed(240.0f, 0.0f, 240.0f, true));
  CHECK(angle::directionAllowed(240.0f, 0.0f, 240.0f, false));
  CHECK(angle::directionAllowed(120.0f, 0.0f, 240.0f, true));
  CHECK(angle::directionAllowed(120.0f, 0.0f, 240.0f, false));

  // Outside the window: only the recovery direction is allowed.
  CHECK(angle::directionAllowed(355.0f, 0.0f, 240.0f, true));
  CHECK(!angle::directionAllowed(355.0f, 0.0f, 240.0f, false));
  CHECK(!angle::directionAllowed(250.0f, 0.0f, 240.0f, true));
  CHECK(angle::directionAllowed(250.0f, 0.0f, 240.0f, false));
  CHECK(!angle::directionAllowed(5.0f, 10.0f, 300.0f, false));
  CHECK(angle::directionAllowed(5.0f, 10.0f, 300.0f, true));
}

static void testPiDeadband() {
  PiConfig cfg;
  cfg.kp = 10.0f;
  cfg.ki = 2.0f;
  cfg.deadband = 1.0f;
  cfg.maxSpeed = 600.0f;
  cfg.integralLimit = 150.0f;
  PiController pi(cfg);

  CHECK_NEAR(pi.compute(0.5f, 0.01f), 0.0f, 1e-6f);
  CHECK_NEAR(pi.integralState(), 0.0f, 1e-6f);
  CHECK_NEAR(pi.compute(-1.0f, 0.01f), 0.0f, 1e-6f);  // exactly on the deadband edge

  // Build integrator outside the band, then enter it: integrator must reset.
  for (int i = 0; i < 50; ++i) pi.compute(5.0f, 0.01f);
  CHECK(pi.integralContribution() > 0.0f);
  CHECK_NEAR(pi.compute(0.2f, 0.01f), 0.0f, 1e-6f);
  CHECK_NEAR(pi.integralState(), 0.0f, 1e-6f);
}

static void testPiProportionalAndSaturation() {
  PiConfig cfg;
  cfg.kp = 5.0f;
  cfg.ki = 0.0f;
  cfg.deadband = 0.5f;
  cfg.maxSpeed = 600.0f;
  cfg.integralLimit = 150.0f;
  PiController pi(cfg);

  CHECK_NEAR(pi.compute(10.0f, 0.01f), 50.0f, 1e-4f);
  CHECK_NEAR(pi.compute(-10.0f, 0.01f), -50.0f, 1e-4f);
  CHECK_NEAR(pi.integralState(), 0.0f, 1e-6f);  // ki = 0 -> no integration

  cfg.kp = 100.0f;
  pi.setConfig(cfg);
  CHECK_NEAR(pi.compute(20.0f, 0.01f), 600.0f, 1e-4f);   // clamped to +maxSpeed
  CHECK_NEAR(pi.compute(-20.0f, 0.01f), -600.0f, 1e-4f); // clamped to -maxSpeed
}

static void testPiAntiWindupClamp() {
  PiConfig cfg;
  cfg.kp = 0.0f;
  cfg.ki = 10.0f;
  cfg.deadband = 0.5f;
  cfg.maxSpeed = 600.0f;
  cfg.integralLimit = 100.0f;
  PiController pi(cfg);

  // Integral contribution saturates at integralLimit even if error persists.
  for (int i = 0; i < 2000; ++i) {
    const float out = pi.compute(2.0f, 0.01f);
    CHECK(out <= 100.0f + 1e-3f);
  }
  CHECK_NEAR(pi.integralContribution(), 100.0f, 1e-2f);
  CHECK_NEAR(pi.integralState(), 10.0f, 1e-3f);  // integralLimit / ki

  // Integrator unwinds normally in the opposite direction.
  const float first = pi.compute(-2.0f, 0.01f);
  CHECK(first < 100.0f);
  CHECK(pi.integralContribution() < 100.0f);

  // Negative clamp.
  for (int i = 0; i < 3000; ++i) pi.compute(-2.0f, 0.01f);
  CHECK_NEAR(pi.integralContribution(), -100.0f, 1e-2f);

  // integralLimit = 0 disables integration entirely.
  cfg.integralLimit = 0.0f;
  pi.setConfig(cfg);
  for (int i = 0; i < 100; ++i) pi.compute(2.0f, 0.01f);
  CHECK_NEAR(pi.integralState(), 0.0f, 1e-6f);
  CHECK_NEAR(pi.compute(2.0f, 0.01f), 0.0f, 1e-6f);
}

static void testPiConditionalIntegration() {
  PiConfig cfg;
  cfg.kp = 100.0f;  // P alone saturates for any error > 6 deg
  cfg.ki = 10.0f;
  cfg.deadband = 0.5f;
  cfg.maxSpeed = 600.0f;
  cfg.integralLimit = 150.0f;
  PiController pi(cfg);

  for (int i = 0; i < 500; ++i) {
    CHECK_NEAR(pi.compute(10.0f, 0.01f), 600.0f, 1e-3f);
  }
  // Output is saturated by P: conditional integration prevents wind-up.
  CHECK_NEAR(pi.integralState(), 0.0f, 1e-6f);

  // Small error (not saturated): integration is allowed.
  pi.reset();
  for (int i = 0; i < 100; ++i) pi.compute(2.0f, 0.01f);
  CHECK(pi.integralContribution() > 0.0f);
  CHECK(pi.integralContribution() <= 150.0f + 1e-3f);

  // Output never exceeds maxSpeed, even with the integral contribution added.
  CHECK_NEAR(pi.compute(5.9f, 0.01f), 600.0f, 1e-3f);

  // setConfig clears the integrator.
  pi.setConfig(cfg);
  CHECK_NEAR(pi.integralState(), 0.0f, 1e-6f);
}

static void testPiClosedLoop() {
  // Simple plant: angle integrates motor speed (1 half-step = 360/4096 deg).
  // With the real firmware's MIN_SPEED floor this should settle inside deadband
  // without overshooting by more than a couple of degrees.
  PiConfig cfg;
  cfg.kp = 10.0f;
  cfg.ki = 2.0f;
  cfg.deadband = 1.0f;
  cfg.maxSpeed = 600.0f;
  cfg.integralLimit = 150.0f;
  PiController pi(cfg);

  const float degPerStep = 360.0f / 4096.0f;
  float actual = 0.0f;
  const float setpoint = 135.0f;
  const float dt = 0.01f;
  float maxActual = 0.0f;
  bool settled = false;
  int settledAt = -1;

  for (int tick = 0; tick < 3000; ++tick) {  // 30 s simulated
    const float error = angle::constrainedError(setpoint, actual, 0.0f, 240.0f);
    const float u = pi.compute(error, dt);
    float speed = 0.0f;
    if (u != 0.0f) {
      speed = (u > 0.0f) ? 1.0f : -1.0f;
      speed *= fminf(fmaxf(fabsf(u), 60.0f), cfg.maxSpeed);
    }
    actual += speed * dt * degPerStep;
    if (actual > maxActual) maxActual = actual;
    if (settledAt < 0 && fabsf(error) <= cfg.deadband) {
      settled = true;
      settledAt = tick;
    }
    if (settled && fabsf(error) > cfg.deadband) settled = false;
  }

  CHECK(settled);
  CHECK(std::fabs(setpoint - actual) <= cfg.deadband + 0.35f);
  CHECK(maxActual < setpoint + 2.5f);  // small overshoot, no runaway
  CHECK(settledAt > 0 && settledAt < 1500);  // converges in well under 15 s
}

int main() {
  testWrap();
  testConstrainedError();
  testDirectionAllowed();
  testPiDeadband();
  testPiProportionalAndSaturation();
  testPiAntiWindupClamp();
  testPiConditionalIntegration();
  testPiClosedLoop();

  std::printf("%d checks, %d failure(s)\n", g_checks, g_failures);
  return g_failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
