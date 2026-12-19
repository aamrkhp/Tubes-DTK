#!/usr/bin/env bash
# Compile and run the host-side logic tests (angle math + PI controller).
set -euo pipefail
cd "$(dirname "$0")"
g++ -std=c++17 -Wall -Wextra -O2 -o /tmp/stepper_pi_logic_tests test_logic.cpp ../../StepperPI/pi_controller.cpp
/tmp/stepper_pi_logic_tests
