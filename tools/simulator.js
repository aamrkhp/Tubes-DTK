#!/usr/bin/env node
/* ==========================================================================
 * tools/simulator.js — DEVELOPMENT ONLY
 * --------------------------------------------------------------------------
 * A software stand-in for the ESP32 firmware so the dashboard can be tested
 * without hardware. It speaks the same JSON WebSocket protocol (see
 * docs/PROTOCOL.md), runs a 100 Hz PI loop against a simple single-turn plant
 * and can also serve web/ over HTTP for convenience.
 *
 * This file is NOT flashed to the ESP32 and is NOT loaded by the dashboard.
 *
 *   cd tools && npm install
 *   node simulator.js                    # WS :8181, HTTP :8080
 *   node simulator.js --ws-port 8181 --http-port 8080
 *
 * Open http://localhost:8080/ — the served index.html gets a small injected
 * <script> that points the dashboard at this simulator's WebSocket port
 * (the real web/index.html on LittleFS is untouched and uses port 81).
 * A ?ws=ws%3A%2F%2Fhost%3Aport%2F query still overrides the URL manually.
 *
 * Simulator-only test hooks (never sent by the dashboard, absent on the
 * real firmware):
 *   {"type":"sim_rotate","delta":12.5}  rotate shaft by hand while disarmed
 *   {"type":"sim_sensor","ok":false}    inject / clear an AS5600 fault
 *   {"type":"sim_reset"}                factory reset (uncalibrated)
 * ========================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------
function argValue(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}
const WS_PORT = Number(argValue('--ws-port', process.env.WS_PORT || 8181));
const HTTP_PORT = Number(argValue('--http-port', process.env.HTTP_PORT || 8080));
const QUIET = process.argv.includes('--quiet');
const WEB_ROOT = path.resolve(__dirname, '..', 'web');

// ---------------------------------------------------------------------------
// Constants mirroring firmware/include/config.h
// ---------------------------------------------------------------------------
const FW_VERSION = '1.0.0';
const CONTROL_PERIOD_MS = 10;
const TELEMETRY_PERIOD_MS = 100;
const WS_LINK_TIMEOUT_MS = 5000;
const MIN_SPEED_STEPS = 60;
const STEPS_PER_REV_HALFSTEP = 4096;
const DEG_PER_STEP = 360 / STEPS_PER_REV_HALFSTEP;
const SETPOINT_MIN_DEG = 45;
const SETPOINT_MAX_DEG = 220;
const DEFAULT_PI = { kp: 10, ki: 2, deadband: 1, max_speed: 600, integral_limit: 150 };

// ---------------------------------------------------------------------------
// Controller state (software model of the firmware)
// ---------------------------------------------------------------------------
const sim = {
  startedAt: Date.now(),
  calibrated: false,
  offset: 0,
  travelMin: 0,
  travelMax: 240,
  pi: Object.assign({}, DEFAULT_PI),
  integral: 0,
  setpoint: 90,
  rawAngle: 47.3,
  actual: 47.3,
  error: 0,
  output: 0,
  speed: 0, // signed half-steps/s
  lastDirection: 1,
  state: 'UNCALIBRATED',
  sensorOk: true,
  motorActive: false, // coils energised (armed = TRACKING / IN_POSITION / LIMIT)
  stepAccumulator: 0,
  lastClientSeen: Date.now(),
};

function wrap360(deg) {
  if (!Number.isFinite(deg)) return 0;
  let d = deg % 360;
  if (d < 0) d += 360;
  if (d >= 360) d -= 360;
  return d;
}

function isArmedState(state) {
  return state === 'TRACKING' || state === 'IN_POSITION' || state === 'LIMIT';
}

function recomputeError() {
  if (!sim.calibrated) {
    sim.error = 0;
    return;
  }
  const setpoint = wrap360(sim.setpoint);
  const actual = wrap360(sim.actual);
  const tmin = sim.travelMin;
  const tmax = sim.travelMax;
  if (actual >= tmin && actual <= tmax) {
    sim.error = setpoint - actual;
    return;
  }
  const cwToMin = wrap360(tmin - actual);
  const ccwToMax = wrap360(actual - tmax);
  if (cwToMin <= ccwToMax) sim.error = cwToMin + (setpoint - tmin);
  else sim.error = -(ccwToMax + (tmax - setpoint));
}

function directionAllowed(actual, positive, eps) {
  const e = eps == null ? 0.02 : eps;
  actual = wrap360(actual);
  if (actual >= sim.travelMin && actual <= sim.travelMax) {
    return positive ? actual < sim.travelMax - e : actual > sim.travelMin + e;
  }
  const cwToMin = wrap360(sim.travelMin - actual);
  const ccwToMax = wrap360(actual - sim.travelMax);
  const recoverPositive = cwToMin <= ccwToMax;
  return positive === recoverPositive;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function computePi(errorDeg, dtSec) {
  const cfg = sim.pi;
  if (!Number.isFinite(errorDeg) || !Number.isFinite(dtSec) || dtSec <= 0) return 0;
  if (Math.abs(errorDeg) <= cfg.deadband) {
    sim.integral = 0;
    return 0;
  }
  const proportional = cfg.kp * errorDeg;
  if (cfg.ki > 0 && cfg.integral_limit > 0) {
    const maxIntegral = cfg.integral_limit / cfg.ki;
    sim.integral = clamp(sim.integral, -maxIntegral, maxIntegral);
    const candidate = clamp(sim.integral + errorDeg * dtSec, -maxIntegral, maxIntegral);
    const unsaturated = proportional + cfg.ki * candidate;
    const pushingHigh = unsaturated > cfg.max_speed && errorDeg > 0;
    const pushingLow = unsaturated < -cfg.max_speed && errorDeg < 0;
    if (!pushingHigh && !pushingLow) sim.integral = candidate;
  } else {
    sim.integral = 0;
  }
  const output = proportional + cfg.ki * sim.integral;
  return clamp(output, -cfg.max_speed, cfg.max_speed);
}

// ---------------------------------------------------------------------------
// WebSocket plumbing
// ---------------------------------------------------------------------------
const clients = new Set();
const wss = new WebSocketServer({ port: WS_PORT, path: '/' });

function log(...args) {
  if (!QUIET) console.log('[sim]', ...args);
}

function sendJson(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function broadcast(obj) {
  if (!clients.size) return;
  const text = JSON.stringify(obj);
  for (const ws of clients) {
    if (ws.readyState === 1) ws.send(text);
  }
}

function emitEvent(level, code, message) {
  log('event', level + '/' + code + ':', message);
  broadcast({ type: 'event', ts: Date.now() - sim.startedAt, level, code, message });
}

function buildHello() {
  return {
    type: 'hello',
    device: 'simulator',
    firmware: FW_VERSION,
    ip: '127.0.0.1',
    wifi_mode: 'STA',
    http_port: HTTP_PORT,
    ws_port: WS_PORT,
    telemetry_hz: Math.round(1000 / TELEMETRY_PERIOD_MS),
    control_hz: Math.round(1000 / CONTROL_PERIOD_MS),
    setpoint_min: SETPOINT_MIN_DEG,
    setpoint_max: SETPOINT_MAX_DEG,
    step_rate_unit: 'half-steps/s',
    steps_per_rev: STEPS_PER_REV_HALFSTEP,
  };
}

function buildConfig() {
  return {
    type: 'config',
    kp: sim.pi.kp,
    ki: sim.pi.ki,
    deadband: sim.pi.deadband,
    max_speed: sim.pi.max_speed,
    integral_limit: sim.pi.integral_limit,
    min_speed: MIN_SPEED_STEPS,
  };
}

function buildCalibration() {
  return {
    type: 'calibration',
    calibrated: sim.calibrated,
    offset: sim.offset,
    travel_min: sim.travelMin,
    travel_max: sim.travelMax,
  };
}

function buildTelemetry() {
  const speedAbs = Math.abs(sim.speed);
  return {
    type: 'telemetry',
    setpoint: +sim.setpoint.toFixed(2),
    actual: +sim.actual.toFixed(2),
    error: +sim.error.toFixed(2),
    raw_angle: +sim.rawAngle.toFixed(2),
    direction: sim.lastDirection >= 0 ? 'CW' : 'CCW',
    speed: +speedAbs.toFixed(1),
    speed_rpm: +((speedAbs / STEPS_PER_REV_HALFSTEP) * 60).toFixed(2),
    sensor_ok: sim.sensorOk,
    motor_active: sim.motorActive,
    moving: sim.motorActive && sim.speed !== 0,
    in_position: sim.state === 'IN_POSITION',
    wifi_connected: true,
    wifi_rssi: -52,
    state: sim.state,
    calibrated: sim.calibrated,
    uptime_ms: Date.now() - sim.startedAt,
  };
}

function broadcastTelemetry() {
  if (clients.size) broadcast(buildTelemetry());
}

function ack(ws, id, action, result) {
  const doc = { type: 'ack', action, ok: result.ok };
  if (id != null) doc.id = id;
  if (!result.ok) {
    doc.error = result.error || 'error';
    doc.message = result.message || '';
  }
  sendJson(ws, doc);
}

function sendProtocolError(ws, code, message) {
  sendJson(ws, { type: 'error', error: code, message });
}

const ok = () => ({ ok: true });
const fail = (error, message) => ({ ok: false, error, message });

// ---------------------------------------------------------------------------
// Commands (mirror system_controller.cpp validation)
// ---------------------------------------------------------------------------
function doStop(reason) {
  sim.speed = 0;
  sim.output = 0;
  sim.integral = 0;
  sim.motorActive = false;
  if (!sim.sensorOk) return ok(); // fault latched, state stays SENSOR_ERROR
  if (!sim.calibrated) {
    sim.state = 'UNCALIBRATED';
    return ok();
  }
  if (sim.state === 'STOPPED') return ok();
  const wasCalibrating = sim.state === 'CALIBRATING';
  sim.state = 'STOPPED';
  recomputeError();
  if (reason === 'link_lost') emitEvent('warn', 'motor_stopped', 'Dashboard link lost: motor stopped and drive disabled');
  else if (wasCalibrating) emitEvent('info', 'motor_stopped', 'Calibration aborted - motor stopped');
  else emitEvent('info', 'motor_stopped', 'Motor stopped by operator');
  return ok();
}

function applySetpoint(angle) {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return fail('invalid_setpoint', 'angle must be a number');
  if (angle < SETPOINT_MIN_DEG || angle > SETPOINT_MAX_DEG) return fail('out_of_range', 'angle must be between 45 and 220 degrees');
  if (!sim.sensorOk) return fail('sensor_fault', 'AS5600 fault: set point rejected');
  if (sim.state === 'CALIBRATING') return fail('calibration_active', 'finish or cancel calibration first');
  if (!sim.calibrated) return fail('uncalibrated', 'zero calibration required first');

  const wasArmed = isArmedState(sim.state);
  const changed = Math.abs(angle - sim.setpoint) > 0.001;
  sim.setpoint = angle;
  sim.integral = 0;
  sim.output = 0;
  sim.speed = 0;
  sim.motorActive = true;
  sim.state = 'TRACKING';
  recomputeError();
  if (changed) emitEvent('info', 'setpoint_changed', 'Set point set to ' + angle.toFixed(1) + ' deg');
  if (!wasArmed) emitEvent('info', 'motor_started', 'Motor started toward ' + angle.toFixed(1) + ' deg');
  return ok();
}

function validatePi(cfg) {
  const finite = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!finite(cfg.kp) || cfg.kp < 0 || cfg.kp > 200) return 'kp must be between 0 and 200 steps/s per degree';
  if (!finite(cfg.ki) || cfg.ki < 0 || cfg.ki > 50) return 'ki must be between 0 and 50 steps/s per degree-second';
  if (!finite(cfg.deadband) || cfg.deadband < 0.1 || cfg.deadband > 10) return 'deadband must be between 0.1 and 10 degrees';
  if (!finite(cfg.max_speed) || cfg.max_speed < 100 || cfg.max_speed > 1200) return 'max_speed must be between 100 and 1200 steps/s';
  if (!finite(cfg.integral_limit) || cfg.integral_limit < 0 || cfg.integral_limit > 600) return 'integral_limit must be between 0 and 600 steps/s';
  if (cfg.integral_limit > cfg.max_speed) return 'integral_limit must not exceed max_speed';
  return null;
}

function applyPiConfig(next) {
  const problem = validatePi(next);
  if (problem) return fail('invalid_parameter', problem);
  sim.pi = Object.assign({}, next);
  sim.integral = 0;
  emitEvent(
    'info',
    'pi_updated',
    'PI updated: Kp=' + next.kp.toFixed(2) + ', Ki=' + next.ki.toFixed(2) + ', deadband=' + next.deadband.toFixed(2) +
      ' deg, max=' + next.max_speed.toFixed(0) + ' steps/s, integral limit=' + next.integral_limit.toFixed(0) + ' steps/s'
  );
  return ok();
}

function beginCalibration() {
  if (!sim.sensorOk) return fail('sensor_fault', 'AS5600 not ready for calibration');
  if (sim.state === 'CALIBRATING') return fail('already_calibrating', 'calibration already in progress');
  sim.speed = 0;
  sim.output = 0;
  sim.integral = 0;
  sim.motorActive = false;
  sim.state = 'CALIBRATING';
  recomputeError();
  emitEvent('info', 'calibration_started', 'Calibration mode: motor released - position the shaft and save the zero reference');
  return ok();
}

function validateLimits(min, max) {
  if (typeof min !== 'number' || typeof max !== 'number' || !Number.isFinite(min) || !Number.isFinite(max)) {
    return 'travel limits must be numbers';
  }
  if (min < 0 || min > 45) return 'travel_min must be between 0 and 45 degrees';
  if (max < 220 || max > 360) return 'travel_max must be between 220 and 360 degrees';
  if (min >= max) return 'travel_min must be smaller than travel_max';
  return null;
}

function commitCalibration(min, max) {
  if (sim.state !== 'CALIBRATING') return fail('not_calibrating', 'begin calibration first');
  if (!sim.sensorOk) return fail('sensor_fault', 'AS5600 read failed: calibration not saved');
  const problem = validateLimits(min, max);
  if (problem) return fail('invalid_limits', problem);
  sim.offset = wrap360(sim.rawAngle);
  sim.travelMin = min;
  sim.travelMax = max;
  sim.calibrated = true;
  sim.actual = wrap360(sim.rawAngle - sim.offset);
  sim.integral = 0;
  sim.speed = 0;
  sim.output = 0;
  sim.motorActive = false;
  sim.state = 'IDLE';
  recomputeError();
  emitEvent('info', 'calibrated', 'Zero reference saved: offset=' + sim.offset.toFixed(2) + ' deg, travel=' + min.toFixed(1) + '..' + max.toFixed(1) + ' deg');
  return ok();
}

function cancelCalibration() {
  if (sim.state !== 'CALIBRATING') return fail('not_calibrating', 'no calibration in progress');
  sim.state = sim.calibrated ? 'IDLE' : 'UNCALIBRATED';
  recomputeError();
  emitEvent('info', 'calibration_cancelled', 'Calibration cancelled - zero reference unchanged');
  return ok();
}

// ---------------------------------------------------------------------------
// Sensor + control loop
// ---------------------------------------------------------------------------
function setSensor(okState) {
  if (okState === sim.sensorOk) return;
  if (!okState) {
    const wasArmed = isArmedState(sim.state);
    sim.sensorOk = false;
    sim.speed = 0;
    sim.output = 0;
    sim.integral = 0;
    sim.motorActive = false;
    sim.state = 'SENSOR_ERROR';
    if (wasArmed) emitEvent('warn', 'motor_stopped', 'Motor stopped: AS5600 fault');
    emitEvent('error', 'sensor_error', 'AS5600 magnet not detected');
  } else {
    sim.sensorOk = true;
    sim.integral = 0;
    sim.speed = 0;
    sim.output = 0;
    sim.motorActive = false;
    sim.state = sim.calibrated ? 'STOPPED' : 'UNCALIBRATED';
    recomputeError();
    emitEvent('info', 'sensor_recovered', sim.calibrated ? 'AS5600 recovered - press APPLY SETPOINT to resume' : 'AS5600 recovered - zero calibration required');
  }
}

function controlTick() {
  if (sim.sensorOk) {
    sim.actual = sim.calibrated ? wrap360(sim.rawAngle - sim.offset) : sim.rawAngle;
  }
  recomputeError();

  if (!sim.sensorOk) {
    sim.speed = 0;
    sim.output = 0;
    return;
  }
  if (!isArmedState(sim.state)) {
    sim.speed = 0;
    sim.output = 0;
    if (sim.state !== 'CALIBRATING') sim.integral = 0;
    return;
  }

  const previous = sim.state;
  const dtSec = CONTROL_PERIOD_MS / 1000;
  const u = computePi(sim.error, dtSec);
  sim.output = u;

  let speed = 0;
  let next = 'IN_POSITION';
  if (u !== 0) {
    const maxSpeed = sim.pi.max_speed;
    const minSpeed = Math.min(MIN_SPEED_STEPS, maxSpeed);
    let magnitude = Math.abs(u);
    if (magnitude < minSpeed) magnitude = minSpeed;
    if (magnitude > maxSpeed) magnitude = maxSpeed;
    speed = u > 0 ? magnitude : -magnitude;
    if (!directionAllowed(sim.actual, speed > 0)) {
      speed = 0;
      sim.output = 0;
      sim.integral = 0;
      next = 'LIMIT';
    } else {
      next = 'TRACKING';
    }
  }
  sim.state = next;
  sim.speed = speed;
  if (speed !== 0) sim.lastDirection = speed > 0 ? 1 : -1;
  sim.motorActive = true;

  if (sim.state === 'LIMIT' && previous !== 'LIMIT') {
    emitEvent('warn', 'limit_reached', 'Soft travel limit active - drive inhibited');
  }

  // Plant: move the shaft by the commanded step rate.
  if (speed !== 0) {
    sim.stepAccumulator += speed * dtSec;
    const whole = Math.trunc(sim.stepAccumulator);
    if (whole !== 0) {
      sim.stepAccumulator -= whole;
      sim.rawAngle = wrap360(sim.rawAngle + whole * DEG_PER_STEP);
      sim.actual = sim.calibrated ? wrap360(sim.rawAngle - sim.offset) : sim.rawAngle;
    }
  }
}

// ---------------------------------------------------------------------------
// Incoming messages
// ---------------------------------------------------------------------------
function readNumber(obj, key) {
  return typeof obj[key] === 'number' && Number.isFinite(obj[key]) ? obj[key] : null;
}

function handleMessage(ws, raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch (_) {
    sendProtocolError(ws, 'invalid_json', 'message is not valid JSON');
    return;
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    sendProtocolError(ws, 'invalid_json', 'message must be a JSON object');
    return;
  }
  const id = msg.id != null ? msg.id : null;
  const type = typeof msg.type === 'string' ? msg.type : '';
  const action = typeof msg.action === 'string' ? msg.action : '';

  if (type === 'setpoint') {
    const angle = readNumber(msg, 'angle');
    const result = angle == null ? fail('invalid_setpoint', 'angle must be a number') : applySetpoint(angle);
    ack(ws, id, 'setpoint', result);
    if (result.ok) broadcastTelemetry();
    return;
  }

  if (type === 'pi_config') {
    const next = Object.assign({}, sim.pi);
    let any = false;
    for (const key of ['kp', 'ki', 'deadband', 'max_speed', 'integral_limit']) {
      if (msg[key] == null) continue;
      const value = readNumber(msg, key);
      if (value == null) {
        ack(ws, id, 'pi_config', fail('invalid_parameter', 'PI parameters must all be numbers'));
        return;
      }
      next[key] = value;
      any = true;
    }
    if (!any) {
      ack(ws, id, 'pi_config', fail('invalid_parameter', 'no PI parameters supplied'));
      return;
    }
    const result = applyPiConfig(next);
    ack(ws, id, 'pi_config', result);
    if (result.ok) broadcast(buildConfig());
    return;
  }

  if (type === 'command') {
    if (action === 'stop') {
      ack(ws, id, 'stop', doStop('user'));
      broadcastTelemetry();
      return;
    }
    if (action === 'calibration_begin') {
      const result = beginCalibration();
      ack(ws, id, 'calibration_begin', result);
      if (result.ok) broadcastTelemetry();
      return;
    }
    if (action === 'calibration_commit') {
      let min = sim.travelMin;
      let max = sim.travelMax;
      if (msg.limits != null) {
        if (typeof msg.limits !== 'object' || Array.isArray(msg.limits)) {
          ack(ws, id, 'calibration_commit', fail('invalid_limits', 'limits must be an object'));
          return;
        }
        const a = readNumber(msg.limits, 'travel_min');
        const b = readNumber(msg.limits, 'travel_max');
        if (a == null || b == null) {
          ack(ws, id, 'calibration_commit', fail('invalid_limits', 'limits.travel_min and limits.travel_max must be numbers'));
          return;
        }
        min = a;
        max = b;
      }
      const result = commitCalibration(min, max);
      ack(ws, id, 'calibration_commit', result);
      if (result.ok) {
        broadcast(buildCalibration());
        broadcastTelemetry();
      }
      return;
    }
    if (action === 'calibration_cancel') {
      const result = cancelCalibration();
      ack(ws, id, 'calibration_cancel', result);
      if (result.ok) broadcastTelemetry();
      return;
    }
    ack(ws, id, 'command', fail('unknown_action', 'unsupported command action'));
    return;
  }

  // ---- Simulator-only hooks ----------------------------------------------
  if (type === 'sim_rotate') {
    const delta = readNumber(msg, 'delta') || 0;
    if (isArmedState(sim.state)) {
      ack(ws, id, 'sim_rotate', fail('armed', 'release the drive before rotating the shaft by hand'));
      return;
    }
    sim.rawAngle = wrap360(sim.rawAngle + delta);
    sim.actual = sim.calibrated ? wrap360(sim.rawAngle - sim.offset) : sim.rawAngle;
    recomputeError();
    ack(ws, id, 'sim_rotate', ok());
    broadcastTelemetry();
    return;
  }
  if (type === 'sim_sensor') {
    setSensor(msg.ok !== false);
    ack(ws, id, 'sim_sensor', ok());
    broadcastTelemetry();
    return;
  }
  if (type === 'sim_reset') {
    sim.calibrated = false;
    sim.offset = 0;
    sim.travelMin = 0;
    sim.travelMax = 240;
    sim.pi = Object.assign({}, DEFAULT_PI);
    sim.integral = 0;
    sim.setpoint = 90;
    sim.rawAngle = 47.3;
    sim.actual = 47.3;
    sim.error = 0;
    sim.output = 0;
    sim.speed = 0;
    sim.lastDirection = 1;
    sim.sensorOk = true;
    sim.motorActive = false;
    sim.state = 'UNCALIBRATED';
    ack(ws, id, 'sim_reset', ok());
    broadcast(buildConfig());
    broadcast(buildCalibration());
    broadcastTelemetry();
    return;
  }

  sendProtocolError(ws, 'unknown_type', 'unsupported message type');
}

wss.on('connection', (ws) => {
  clients.add(ws);
  sim.lastClientSeen = Date.now();
  log('client connected (' + clients.size + ' total)');
  sendJson(ws, buildHello());
  sendJson(ws, buildConfig());
  sendJson(ws, buildCalibration());
  sendJson(ws, buildTelemetry());

  ws.on('message', (data) => {
    sim.lastClientSeen = Date.now();
    handleMessage(ws, data.toString());
  });
  ws.on('close', () => {
    clients.delete(ws);
    log('client disconnected (' + clients.size + ' total)');
  });
  ws.on('error', () => {
    clients.delete(ws);
  });
});

// Telemetry at 10 Hz while clients are connected.
setInterval(() => {
  const now = Date.now();
  if (clients.size > 0) sim.lastClientSeen = now;
  else if (isArmedState(sim.state) && now - sim.lastClientSeen > WS_LINK_TIMEOUT_MS) {
    doStop('link_lost');
  }
  broadcastTelemetry();
}, TELEMETRY_PERIOD_MS);

// Fixed-period control loop.
setInterval(controlTick, CONTROL_PERIOD_MS);

// ---------------------------------------------------------------------------
// Static HTTP server for web/ (development convenience)
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

if (HTTP_PORT > 0) {
  http
    .createServer((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain' });
        res.end('Method Not Allowed');
        return;
      }
      let uri = decodeURIComponent((req.url || '/').split('?')[0]);
      if (uri === '/' || uri === '') uri = '/index.html';
      const filePath = path.normalize(path.join(WEB_ROOT, uri));
      if (!filePath.startsWith(WEB_ROOT + path.sep) && filePath !== WEB_ROOT) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not found');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        if (ext === '.html') {
          // Dev-only convenience: point the dashboard at the simulator's WS
          // port unless the operator passed an explicit ?ws= override.
          const inject =
            '<script>if (!new URLSearchParams(location.search).get("ws")) {' +
            ' window.STEPPER_WS_URL = (location.protocol === "https:" ? "wss://" : "ws://") +' +
            ' location.hostname + ":' + WS_PORT + '/"; }</script>';
          data = Buffer.from(
            data.toString('utf8').replace(/<\/head>/i, inject + '\n</head>'),
            'utf8'
          );
        }
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
          'Content-Length': data.length,
        });
        res.end(req.method === 'HEAD' ? undefined : data);
      });
    })
    .listen(HTTP_PORT, () => {
      log('HTTP  http://localhost:' + HTTP_PORT + '/');
    });
}

log('simulator ready — WebSocket ws://localhost:' + WS_PORT + '/  (Ctrl+C to stop)');
