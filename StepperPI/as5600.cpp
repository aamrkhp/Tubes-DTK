#include "as5600.h"

namespace {
constexpr uint8_t REG_STATUS = 0x0B;
constexpr uint8_t STATUS_MD = 0x20;  // magnet detected
constexpr uint8_t STATUS_ML = 0x10;  // magnet too weak
constexpr uint8_t STATUS_MH = 0x08;  // magnet too strong
constexpr uint8_t BURST_LEN = 5;     // STATUS, RAW hi/lo, ANGLE hi/lo
}  // namespace

bool AS5600::begin(TwoWire& wire, uint8_t sdaPin, uint8_t sclPin, uint32_t clockHz) {
  wire_ = &wire;
  wire_->begin(sdaPin, sclPin, clockHz);
  wire_->setTimeOut(20);  // ms; keeps a missing sensor from stalling the loop
  return read().ok();
}

AS5600Reading AS5600::read() {
  AS5600Reading r;
  if (wire_ == nullptr) return r;

  wire_->beginTransmission(address_);
  wire_->write(REG_STATUS);
  if (wire_->endTransmission(false) != 0) return r;

  const uint8_t received = wire_->requestFrom(address_, BURST_LEN);
  if (received != BURST_LEN) {
    while (wire_->available() > 0) wire_->read();
    return r;
  }

  uint8_t buf[BURST_LEN];
  for (uint8_t i = 0; i < BURST_LEN; ++i) buf[i] = wire_->read();

  r.i2cOk = true;
  r.magnetDetected = (buf[0] & STATUS_MD) != 0;
  r.magnetWeak = (buf[0] & STATUS_ML) != 0;
  r.magnetStrong = (buf[0] & STATUS_MH) != 0;
  r.raw = static_cast<uint16_t>(((buf[1] & 0x0F) << 8) | buf[2]);
  const uint16_t scaled = static_cast<uint16_t>(((buf[3] & 0x0F) << 8) | buf[4]);
  r.angleDeg = static_cast<float>(scaled) * 360.0f / 4096.0f;
  return r;
}
