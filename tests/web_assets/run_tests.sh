#!/usr/bin/env bash
# Verify that StepperPI/embedded/web_assets.h matches the current web/ directory.
set -euo pipefail
cd "$(dirname "$0")"
g++ -std=c++17 -Wall -Wextra -O2 -o /tmp/stepper_web_assets_test test_web_assets.cpp -lz
/tmp/stepper_web_assets_test
