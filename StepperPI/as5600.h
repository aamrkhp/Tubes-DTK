// Minimal AS5600 magnetic rotary encoder driver (I2C, 12-bit, address 0x36).
// Only the registers needed for position read-back and magnet diagnostics are
// implemented; no EEPROM programming is done from the ESP32.
#pragma once

#include <Arduino.h>
#include <Wire.h>

struct AS5600Reading {
  bool i2cOk = false;         // all 5 register bytes were transferred
  bool magnetDetected = false;  // STATUS.MD
  bool magnetWeak = false;      // STATUS.ML
  bool magnetStrong = false;    // STATUS.MH
  uint16_t raw = 0;             // RAW ANGLE register (0..4095)
  float angleDeg = 0.0f;        // filtered ANGLE register converted to [0, 360)

  // A reading is usable only when the bus transfer succeeded and a magnet is
  // detected. Weak/strong flags are reported for diagnostics but do not by
  // themselves invalidate an otherwise readable angle.
  bool ok() const { return i2cOk && magnetDetected; }
};

class AS5600 {
 public:
  explicit AS5600(uint8_t address = 0x36) : address_(address) {}

  // Starts the I2C bus on the given pins. Returns true if the first read sees
  // a valid magnet (the sensor itself may still recover later if it was absent).
  bool begin(TwoWire& wire, uint8_t sdaPin, uint8_t sclPin, uint32_t clockHz);

  // Burst-read STATUS (0x0B), RAW ANGLE (0x0C..0x0D) and ANGLE (0x0E..0x0F).
  AS5600Reading read();

 private:
  TwoWire* wire_ = nullptr;
  uint8_t address_;
};
