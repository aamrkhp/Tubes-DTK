/* ==========================================================================
   app.js — dashboard orchestration. Everything shown as device data comes
   from WebSocket messages sent by the ESP32; when the link is down the UI
   shows "--" / OFFLINE and disables controls instead of inventing values.
   ========================================================================== */
(function () {
  'use strict';

  const S = (window.Stepper = window.Stepper || {});
  const $ = (id) => document.getElementById(id);

  const STATE_META = {
    UNCALIBRATED: { label: 'UNCALIBRATED', tone: 'warn' },
    IDLE: { label: 'IDLE', tone: 'idle' },
    TRACKING: { label: 'TRACKING', tone: 'active' },
    IN_POSITION: { label: 'IN POSITION', tone: 'ok' },
    STOPPED: { label: 'STOPPED', tone: 'danger' },
    CALIBRATING: { label: 'CALIBRATING', tone: 'warn' },
    SENSOR_ERROR: { label: 'SENSOR ERROR', tone: 'danger' },
    LIMIT: { label: 'TRAVEL LIMIT', tone: 'warn' },
  };

  const MAX_LOG_ENTRIES = 200;
  const TELEMETRY_STALE_MS = 1500;

  // ---- module state -------------------------------------------------------
  let connected = false;
  let hello = null;
  let deviceConfig = null;
  let calibration = { calibrated: false, offset: 0, travel_min: 0, travel_max: 240 };
  let lastTelemetry = null;
  let lastTelemetryAt = 0; // performance.now()
  let stale = false;
  let gauge = null;
  let chart = null;
  let controls = null;
  let logCount = 0;
  let calSaving = false;
  let stopBusy = false;
  let hadConnection = false;

  // ==========================================================================
  // Small utilities
  // ==========================================================================
  function signed(v, decimals) {
    const n = Number(v);
    if (!isFinite(n)) return '--';
    const s = n > 0.0001 ? '+' : n < -0.0001 ? '−' : '';
    return s + Math.abs(n).toFixed(decimals == null ? 2 : decimals);
  }

  function formatClock(ms) {
    const d = new Date(ms);
    const p = (n, w) => String(n).padStart(w || 2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function formatUptime(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '—';
    const total = Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function setPill(el, label, tone) {
    if (!el) return;
    el.textContent = label;
    el.setAttribute('data-tone', tone);
  }

  function setTone(el, tone) {
    if (el) el.setAttribute('data-tone', tone);
  }

  // ==========================================================================
  // Toasts
  // ==========================================================================
  const TOAST_ICONS = { ok: 'i-check', error: 'i-x-circle', warn: 'i-alert', info: 'i-info' };

  function toast(title, detail, tone) {
    const container = $('toasts');
    if (!container) return;
    const t = tone || 'info';
    while (container.children.length >= 4) container.removeChild(container.firstChild);

    const node = document.createElement('div');
    node.className = 'toast';
    node.setAttribute('data-tone', t);
    node.setAttribute('role', t === 'error' ? 'alert' : 'status');

    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('class', 'icon');
    icon.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + (TOAST_ICONS[t] || TOAST_ICONS.info));
    icon.appendChild(use);
    node.appendChild(icon);

    const body = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = title;
    body.appendChild(strong);
    if (detail) {
      const span = document.createElement('span');
      span.textContent = detail;
      body.appendChild(span);
    }
    node.appendChild(body);

    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      node.classList.add('is-leaving');
      setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, 220);
    };
    node.addEventListener('click', remove);
    container.appendChild(node);
    setTimeout(remove, t === 'error' ? 6500 : 4200);
  }

  // ==========================================================================
  // Event log
  // ==========================================================================
  const LOG_LEVEL_LABEL = { info: 'INFO', ok: 'OK', warn: 'WARN', error: 'ERROR' };

  function addLogEntry(level, text, code) {
    const list = $('event-log');
    if (!list) return;
    const empty = $('log-empty');
    if (empty && empty.parentNode) empty.parentNode.removeChild(empty);

    const lv = LOG_LEVEL_LABEL[level] ? level : 'info';
    const li = document.createElement('li');
    li.className = 'log-entry';
    li.setAttribute('data-level', lv);
    if (code) li.setAttribute('data-code', code);

    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = formatClock(Date.now());

    const badge = document.createElement('span');
    badge.className = 'log-level';
    badge.textContent = LOG_LEVEL_LABEL[lv];

    const msg = document.createElement('span');
    msg.className = 'log-msg';
    msg.textContent = text;

    li.appendChild(time);
    li.appendChild(badge);
    li.appendChild(msg);
    list.appendChild(li);
    logCount += 1;

    while (list.children.length > MAX_LOG_ENTRIES) {
      list.removeChild(list.firstChild);
    }
    list.scrollTop = list.scrollHeight;
    $('log-count').textContent = logCount + (logCount === 1 ? ' EVENT' : ' EVENTS');
    $('btn-clear-log').disabled = false;
  }

  function clearLog() {
    const list = $('event-log');
    if (!list) return;
    list.textContent = '';
    const empty = document.createElement('li');
    empty.className = 'log-empty';
    empty.id = 'log-empty';
    empty.textContent = 'No events yet. Connection, set point, PI and motor activity will appear here.';
    list.appendChild(empty);
    logCount = 0;
    $('log-count').textContent = '0 EVENTS';
  }

  // ==========================================================================
  // Chart overlay / freshness
  // ==========================================================================
  function updateChartOverlay() {
    const overlay = $('chart-overlay');
    const text = $('chart-overlay-text');
    if (!overlay || !text) return;
    if (!connected) {
      text.textContent = 'Waiting for ESP32 connection…';
      overlay.classList.remove('is-hidden');
    } else if (!lastTelemetry || stale) {
      text.textContent = 'Waiting for telemetry from ESP32…';
      overlay.classList.remove('is-hidden');
    } else {
      overlay.classList.add('is-hidden');
    }
  }

  function markStale(isStale) {
    if (stale === isStale) return;
    stale = isStale;
    const tag = $('live-tag');
    const liveText = $('live-text');
    if (isStale) {
      tag.classList.remove('is-live');
      tag.classList.add('is-stale');
      liveText.textContent = 'STALE';
      addLogEntry('warn', 'Telemetry stalled — no data from ESP32', 'telemetry_stale');
    } else if (connected) {
      tag.classList.remove('is-stale');
      tag.classList.add('is-live');
      liveText.textContent = 'LIVE';
    }
    updateChartOverlay();
  }

  function tickFreshness() {
    if (connected && lastTelemetryAt > 0) {
      const age = performance.now() - lastTelemetryAt;
      $('sys-update-age').textContent = '· ' + (age / 1000).toFixed(1) + ' s ago';
      if (age > TELEMETRY_STALE_MS && !stale) markStale(true);
    }
  }

  // ==========================================================================
  // Connection state
  // ==========================================================================
  function setConnectionUI(state, detail, url) {
    const body = document.body;
    const label = $('conn-label');
    const sub = $('conn-sub');

    if (state === 'connected') {
      body.setAttribute('data-connection', 'connected');
      label.textContent = 'CONNECTED';
      sub.textContent = url || 'WebSocket link active';
    } else if (state === 'connecting') {
      body.setAttribute('data-connection', 'connecting');
      label.textContent = 'DISCONNECTED';
      sub.textContent = detail || 'Connecting…';
    } else {
      body.setAttribute('data-connection', 'disconnected');
      label.textContent = 'DISCONNECTED';
      sub.textContent = detail || 'Reconnecting…';
    }
  }

  function goOffline(reason) {
    connected = false;
    lastTelemetry = null;
    lastTelemetryAt = 0;
    stale = false;
    stopBusy = false;
    document.body.setAttribute('data-motion', 'false');

    setConnectionUI('disconnected', reason || 'Reconnecting…', '');
    controls.setConnected(false);
    controls.setSetpointBusy(false);
    controls.setPiBusy(false);
    controls.setStopBusy(false);
    $('btn-stop-mobile').disabled = true;

    // Monitoring readouts
    $('m-actual').textContent = '--';
    $('m-target').textContent = '--';
    $('m-error').textContent = '--';
    $('m-direction').textContent = '--';
    $('m-speed').textContent = '--';
    $('m-rpm').textContent = '-- rpm';
    ['m-actual', 'm-target', 'm-error', 'm-direction', 'm-speed'].forEach((id) => setTone($(id), 'idle'));
    const dirIcon = $('m-dir-icon');
    dirIcon.removeAttribute('data-dir');
    setPill($('m-pi-state'), 'OFFLINE', 'idle');
    setPill($('m-sensor'), 'OFFLINE', 'idle');
    setPill($('qb-state'), 'OFFLINE', 'idle');
    $('qb-actual').textContent = '--.-°';

    const liveTag = $('live-tag');
    liveTag.classList.remove('is-live', 'is-stale');
    $('live-text').textContent = 'OFFLINE';

    // Legend + gauge
    $('legend-setpoint').textContent = '--';
    $('legend-actual').textContent = '--';
    $('legend-error').textContent = '--';
    gauge.update({ known: false });

    // Wi-Fi chip
    $('wifi-chip').classList.remove('is-on');
    $('wifi-mode').textContent = 'Wi-Fi —';
    $('wifi-rssi').textContent = 'not connected';
    Array.from(document.querySelectorAll('#signal-bars span')).forEach((b) => b.classList.remove('is-on'));
    const wifiUse = $('wifi-icon').querySelector('use');
    if (wifiUse) wifiUse.setAttribute('href', '#i-wifi-off');

    // System info
    setTextTone('sys-conn', 'OFFLINE', 'idle');
    setTextTone('sys-ip', '—', 'idle');
    setTextTone('sys-sensor', '—', 'idle');
    setTextTone('sys-driver', '—', 'idle');
    setTextTone('sys-mode', '—', 'idle');
    setTextTone('sys-uptime', '—', 'idle');
    $('sys-update').textContent = '—';
    $('sys-update-age').textContent = '';

    setTextTone('control-msg', 'ESP32 disconnected. Controls locked until the link returns.', 'error');
    if (hello) $('sys-fw').textContent = 'FW ' + hello.firmware;

    // Calibration dialog: keep it open only if the operator may retry after reconnect
    const dialog = $('cal-dialog');
    if (dialog && dialog.open) {
      setCalError('Connection lost — wait for reconnect to save or cancel calibration.');
      setCalSaving(true);
    }
    updateChartOverlay();
  }

  function setTextTone(id, text, tone) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.setAttribute('data-tone', tone || 'idle');
  }

  function onSocketOpen(info) {
    connected = true;
    stale = false;
    lastTelemetry = null;
    lastTelemetryAt = 0;
    setConnectionUI('connected', '', info && info.url);
    controls.setConnected(true);
    $('btn-stop-mobile').disabled = false;
    setTextTone('sys-conn', 'CONNECTED · WebSocket', 'ok');
    const liveTag = $('live-tag');
    liveTag.classList.remove('is-stale', 'is-live');
    $('live-text').textContent = 'WAITING';
    addLogEntry('ok', 'Dashboard connected to ESP32' + (info && info.url ? ' at ' + info.url : ''), 'connected');
    updateChartOverlay();
  }

  function onSocketClosed(info) {
    const isFirst = !hadConnection;
    hadConnection = true;
    const reason = info && info.reason ? info.reason : 'Connection lost';
    goOffline('Reconnecting…');
    addLogEntry('error', 'Connection to ESP32 lost (' + reason + ')', 'disconnected');
    toast('ESP32 disconnected', 'Controls are locked. Trying to reconnect…', 'error');
    return isFirst;
  }

  // ==========================================================================
  // Telemetry rendering
  // ==========================================================================
  function handleTelemetry(t) {
    if (!connected) return;
    if (typeof t.setpoint !== 'number' || typeof t.actual !== 'number') return;
    lastTelemetry = t;
    lastTelemetryAt = performance.now();
    if (stale) markStale(false);
    else if ($('live-text').textContent !== 'LIVE') {
      const liveTag = $('live-tag');
      liveTag.classList.remove('is-stale');
      liveTag.classList.add('is-live');
      $('live-text').textContent = 'LIVE' + (hello ? ' · ' + hello.telemetry_hz + ' Hz' : '');
    }

    const deadband = deviceConfig ? Number(deviceConfig.deadband) : 1;
    const absErr = Math.abs(t.error);
    const fault = !t.sensor_ok || t.state === 'SENSOR_ERROR';
    const meta = STATE_META[t.state] || { label: t.state || 'UNKNOWN', tone: 'idle' };

    // --- Monitoring values
    $('m-actual').textContent = Number(t.actual).toFixed(1);
    setTone($('m-actual'), t.moving ? 'active' : 'idle');
    $('m-target').textContent = Number(t.setpoint).toFixed(1);
    setTone($('m-target'), 'active');
    $('m-error').textContent = signed(t.error, 2);
    setTone($('m-error'), fault ? 'danger' : absErr <= deadband ? 'ok' : (t.state === 'STOPPED' || t.state === 'IDLE' ? 'warn' : 'active'));

    const dir = t.direction === 'CCW' ? 'CCW' : 'CW';
    $('m-direction').textContent = dir;
    $('m-dir-icon').setAttribute('data-dir', dir);
    setTone($('m-direction'), t.moving ? 'active' : 'idle');

    $('m-speed').textContent = Math.round(Number(t.speed) || 0);
    setTone($('m-speed'), t.moving ? 'active' : 'idle');
    $('m-rpm').textContent = (Number(t.speed_rpm) || 0).toFixed(1) + ' rpm';

    setPill($('m-pi-state'), meta.label, fault ? 'danger' : meta.tone);
    setPill($('m-sensor'), t.sensor_ok ? 'OK · AS5600' : 'ERROR · NO SIGNAL', t.sensor_ok ? 'ok' : 'danger');

    // --- Gauge
    gauge.update({
      known: true,
      actual: Number(t.actual),
      setpoint: Number(t.setpoint),
      error: Number(t.error),
      deadband: deadband,
      tone: fault || t.state === 'STOPPED' ? 'danger' : undefined,
      fault: fault,
    });

    // --- Set point + PI forms
    controls.setCalibrated(!!t.calibrated);
    controls.applyTelemetry(t);

    // --- Legend + quick bar
    $('legend-setpoint').textContent = Number(t.setpoint).toFixed(1) + '°';
    $('legend-actual').textContent = Number(t.actual).toFixed(1) + '°';
    $('legend-error').textContent = signed(t.error, 2) + '°';
    $('qb-actual').textContent = Number(t.actual).toFixed(1) + '°';
    setPill($('qb-state'), meta.label, fault ? 'danger' : meta.tone);
    document.body.setAttribute('data-motion', t.moving ? 'true' : 'false');

    // --- Header Wi-Fi chip
    updateWifiChip(t);

    // --- System information
    const ip = hello && hello.ip ? hello.ip : '—';
    setTextTone('sys-conn', 'CONNECTED · WS :' + (hello ? hello.ws_port : 81), 'ok');
    setTextTone('sys-ip', ip + (hello && hello.wifi_mode ? ' · ' + hello.wifi_mode : ''), t.wifi_connected ? 'ok' : 'warn');
    setTextTone('sys-sensor', t.sensor_ok ? 'OK · I²C 0x36' : 'FAULT · no response', t.sensor_ok ? 'ok' : 'danger');
    let driverText = 'DE-ENERGIZED';
    let driverTone = 'idle';
    if (fault) {
      driverText = 'LOCKED · SENSOR FAULT';
      driverTone = 'danger';
    } else if (t.state === 'STOPPED') {
      driverText = 'STOPPED · DE-ENERGIZED';
      driverTone = 'danger';
    } else if (t.motor_active && t.moving) {
      driverText = 'ENERGIZED · STEPPING';
      driverTone = 'active';
    } else if (t.motor_active) {
      driverText = 'ENERGIZED · HOLDING';
      driverTone = 'ok';
    }
    setTextTone('sys-driver', driverText, driverTone);
    setTextTone('sys-mode', t.calibrated ? 'PI CLOSED-LOOP · ' + (hello ? hello.control_hz : 100) + ' Hz' : 'UNCALIBRATED · DRIVE LOCKED', t.calibrated ? 'active' : 'warn');
    setTextTone('sys-uptime', formatUptime(Number(t.uptime_ms)), 'idle');
    $('sys-update').textContent = formatClock(Date.now());
    setTone($('sys-update'), 'idle');
    $('sys-update-age').textContent = '· 0.0 s ago';

    // --- Contextual status message in the control panel
    updateControlMessage(t, absErr, deadband);

    // --- Calibration live data
    updateCalibrationDialog(t);

    // --- Chart sample (session history, receive timestamp as time base)
    chart.push({
      ts: Date.now(),
      setpoint: Number(t.setpoint),
      actual: Number(t.actual),
      error: Number(t.error),
    });

    updateChartOverlay();
  }

  function updateWifiChip(t) {
    const chip = $('wifi-chip');
    const use = $('wifi-icon').querySelector('use');
    const bars = Array.from(document.querySelectorAll('#signal-bars span'));
    const isAp = hello && hello.wifi_mode === 'AP';
    const on = !!t.wifi_connected;
    chip.classList.toggle('is-on', on);
    if (use) use.setAttribute('href', on ? '#i-wifi' : '#i-wifi-off');
    $('wifi-mode').textContent = on ? (isAp ? 'Wi-Fi AP' : 'Wi-Fi STA') : 'Wi-Fi —';

    let lit = 0;
    if (on) {
      if (isAp) {
        $('wifi-rssi').textContent = 'AP · ' + (hello.ip || '192.168.4.1');
        lit = 4;
      } else {
        const rssi = Number(t.wifi_rssi);
        if (isFinite(rssi) && rssi < 0) {
          $('wifi-rssi').textContent = rssi + ' dBm';
          lit = rssi >= -55 ? 4 : rssi >= -67 ? 3 : rssi >= -78 ? 2 : 1;
        } else {
          $('wifi-rssi').textContent = 'STA mode';
          lit = 2;
        }
      }
    } else {
      $('wifi-rssi').textContent = 'not connected';
    }
    bars.forEach((b, i) => b.classList.toggle('is-on', i < lit));
  }

  function updateControlMessage(t, absErr, deadband) {
    if (!t.sensor_ok || t.state === 'SENSOR_ERROR') {
      setTextTone('control-msg', 'AS5600 sensor fault — motor drive locked. Check the I²C wiring (SDA 21 / SCL 22).', 'error');
    } else if (t.state === 'CALIBRATING') {
      setTextTone('control-msg', 'Calibration mode: drive released, motor de-energized.', 'active');
    } else if (t.state === 'UNCALIBRATED' || !t.calibrated) {
      setTextTone('control-msg', 'Calibration required: press RESET POSITION to set the zero reference before applying a set point.', 'warn');
    } else if (t.state === 'STOPPED') {
      setTextTone('control-msg', 'Motor stopped and latched (drive released). Press APPLY SETPOINT to re-arm.', 'warn');
    } else if (t.state === 'LIMIT') {
      setTextTone('control-msg', 'Soft travel limit reached — recovering into the legal travel window.', 'warn');
    } else if (t.state === 'IN_POSITION') {
      setTextTone('control-msg', 'In position — target reached, holding torque applied.', 'ok');
    } else if (t.state === 'TRACKING') {
      setTextTone('control-msg', 'Tracking set point — error ' + signed(t.error, 2) + '° (deadband ±' + Number(deadband).toFixed(1) + '°).', 'active');
    } else if (t.state === 'IDLE') {
      setTextTone('control-msg', 'Drive released. Apply a set point to start closed-loop control.', 'muted');
    } else {
      setTextTone('control-msg', 'State: ' + t.state, 'muted');
    }
    void absErr;
  }

  // ==========================================================================
  // Commands
  // ==========================================================================
  async function handleApplySetpoint(angle) {
    if (!connected) return;
    controls.setSetpointBusy(true);
    try {
      const ack = await S.ws.send({ type: 'setpoint', angle: angle });
      controls.setSetpointBusy(false);
      if (!ack.ok) {
        const message = ack.message || ack.error || 'Set point rejected by firmware';
        toast('Set point rejected', message, 'error');
        addLogEntry('warn', 'Set point ' + angle + '° rejected: ' + message, ack.error || 'setpoint_rejected');
      }
    } catch (err) {
      controls.setSetpointBusy(false);
      toast('Set point not sent', err.message || 'No acknowledgement from ESP32', 'error');
      addLogEntry('error', 'Set point not sent: ' + (err.message || 'no acknowledgement'), 'setpoint_send_failed');
    }
  }

  async function handleStop() {
    if (!connected || stopBusy) return;
    stopBusy = true;
    controls.setStopBusy(true);
    const mobileBtn = $('btn-stop-mobile');
    mobileBtn.disabled = true;
    try {
      const ack = await S.ws.send({ type: 'command', action: 'stop' });
      if (!ack.ok) {
        toast('STOP not acknowledged', ack.message || ack.error || 'Unknown error', 'error');
      }
    } catch (err) {
      toast('STOP not sent', err.message || 'No acknowledgement from ESP32', 'error');
      addLogEntry('error', 'STOP command not acknowledged: ' + (err.message || 'timeout'), 'stop_failed');
    } finally {
      stopBusy = false;
      controls.setStopBusy(false);
      mobileBtn.disabled = !connected;
    }
  }

  async function handleApplyPi(config) {
    if (!connected) return;
    controls.setPiBusy(true);
    controls.setPiMessage('Sending parameters to ESP32…', 'active');
    try {
      const ack = await S.ws.send(Object.assign({ type: 'pi_config' }, config));
      controls.setPiBusy(false);
      if (ack.ok) {
        controls.setPiMessage('Parameters applied and stored in NVS.', 'ok');
        toast('PI parameters applied', 'Kp ' + config.kp + ' · Ki ' + config.ki + ' · DB ' + config.deadband + '° · Vmax ' + config.max_speed + ' steps/s', 'ok');
      } else {
        const message = ack.message || ack.error || 'Rejected by firmware';
        controls.rejectPi(true);
        controls.setPiMessage('Rejected: ' + message, 'error');
        toast('PI parameters rejected', message, 'error');
        addLogEntry('warn', 'PI parameters rejected: ' + message, ack.error || 'pi_rejected');
      }
    } catch (err) {
      controls.setPiBusy(false);
      controls.rejectPi(true);
      controls.setPiMessage('Not applied: ' + (err.message || 'no acknowledgement from ESP32'), 'error');
      toast('PI parameters not applied', err.message || 'No acknowledgement from ESP32', 'error');
      addLogEntry('error', 'PI configuration not acknowledged: ' + (err.message || 'timeout'), 'pi_send_failed');
    }
  }

  // ==========================================================================
  // Calibration dialog
  // ==========================================================================
  function setCalError(text) {
    const el = $('cal-error');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }

  function setCalSaving(busy) {
    calSaving = !!busy;
    $('cal-save').disabled = calSaving || !connected;
    $('cal-save').classList.toggle('is-busy', calSaving);
    $('cal-save-label').textContent = calSaving ? 'SAVING…' : 'SET ZERO & SAVE';
    $('cal-tmin').disabled = calSaving;
    $('cal-tmax').disabled = calSaving;
  }

  function validateCalLimits() {
    const minRaw = $('cal-tmin').value.trim();
    const maxRaw = $('cal-tmax').value.trim();
    const min = parseFloat(minRaw.replace(',', '.'));
    const max = parseFloat(maxRaw.replace(',', '.'));
    let minErr = '';
    let maxErr = '';
    if (minRaw === '' || !isFinite(min)) minErr = 'Enter a number.';
    else if (min < 0 || min > 45) minErr = 'Travel min must be between 0° and 45°.';
    if (maxRaw === '' || !isFinite(max)) maxErr = 'Enter a number.';
    else if (max > 360 || max < 220) maxErr = 'Travel max must be between 220° and 360°.';
    if (!minErr && !maxErr && min >= max) {
      maxErr = 'Travel max must be greater than travel min.';
    }
    $('cal-tmin').classList.toggle('is-invalid', !!minErr);
    $('cal-tmax').classList.toggle('is-invalid', !!maxErr);
    $('cal-tmin-err').textContent = minErr;
    $('cal-tmin-err').hidden = !minErr;
    $('cal-tmax-err').textContent = maxErr;
    $('cal-tmax-err').hidden = !maxErr;
    return minErr || maxErr ? null : { min: Math.round(min * 10) / 10, max: Math.round(max * 10) / 10 };
  }

  function onCalLimitInput() {
    setCalError('');
    const ok = validateCalLimits();
    $('cal-save').disabled = calSaving || !connected || !ok || !$('cal-dialog').open;
  }

  async function handleResetPosition() {
    if (!connected) return;
    const dialog = $('cal-dialog');
    if (dialog.open) return;
    try {
      const ack = await S.ws.send({ type: 'command', action: 'calibration_begin' });
      if (!ack.ok) {
        const message = ack.message || ack.error || 'Calibration could not start';
        toast('Calibration unavailable', message, 'error');
        addLogEntry('warn', 'Calibration not started: ' + message, ack.error || 'calibration_rejected');
        return;
      }
    } catch (err) {
      toast('Calibration not started', err.message || 'No acknowledgement from ESP32', 'error');
      return;
    }

    $('cal-tmin').value = String(Number(Number(calibration.travel_min).toFixed(1)));
    $('cal-tmax').value = String(Number(Number(calibration.travel_max).toFixed(1)));
    $('cal-raw').textContent = lastTelemetry ? Number(lastTelemetry.raw_angle).toFixed(1) + '°' : '--.-°';
    setCalError('');
    validateCalLimits();
    setCalSaving(false);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    document.body.classList.add('modal-open');
    $('cal-raw').textContent = lastTelemetry ? Number(lastTelemetry.raw_angle).toFixed(1) + '°' : '--.-°';
  }

  async function handleCalCancel() {
    if (calSaving) return;
    setCalSaving(true);
    try {
      await S.ws.send({ type: 'command', action: 'calibration_cancel' });
    } catch (_) {
      /* the dialog still closes; firmware keeps CALIBRATING if the link is down */
    }
    closeCalDialog();
  }

  async function handleCalSave() {
    if (calSaving || !connected) return;
    setCalError('');
    const limits = validateCalLimits();
    if (!limits) {
      setCalError('Check the travel limits before saving.');
      return;
    }
    setCalSaving(true);
    try {
      const ack = await S.ws.send({
        type: 'command',
        action: 'calibration_commit',
        limits: { travel_min: limits.min, travel_max: limits.max },
      });
      if (ack.ok) {
        closeCalDialog();
        toast('Zero reference saved', 'Offset ' + Number(lastTelemetry ? lastTelemetry.raw_angle : calibration.offset).toFixed(1) + '° · travel window ' + limits.min + '°–' + limits.max + '°', 'ok');
      } else {
        const message = ack.message || ack.error || 'Firmware rejected the calibration';
        setCalSaving(false);
        setCalError(message);
        toast('Calibration not saved', message, 'error');
      }
    } catch (err) {
      setCalSaving(false);
      setCalError(err.message || 'No acknowledgement from ESP32');
      toast('Calibration not saved', err.message || 'No acknowledgement from ESP32', 'error');
    }
  }

  function closeCalDialog() {
    const dialog = $('cal-dialog');
    if (dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
    document.body.classList.remove('modal-open');
    setCalSaving(false);
    setCalError('');
  }

  function updateCalibrationDialog(t) {
    const dialog = $('cal-dialog');
    if (!dialog || !dialog.open) return;
    $('cal-raw').textContent = Number(t.raw_angle).toFixed(1) + '°';
    const pill = $('cal-state');
    if (t.state === 'CALIBRATING') {
      setPill(pill, 'CALIBRATING · DRIVE RELEASED', 'warn');
      if (!calSaving && connected) {
        const ok = validateCalLimits();
        $('cal-save').disabled = !ok;
      }
    } else if (!t.sensor_ok || t.state === 'SENSOR_ERROR') {
      setPill(pill, 'SENSOR ERROR', 'danger');
      setCalError('AS5600 sensor fault — calibration cannot be saved until the sensor responds.');
      $('cal-save').disabled = true;
    } else {
      // State changed externally (another client, sensor recovery, ...).
      setPill(pill, STATE_META[t.state] ? STATE_META[t.state].label : t.state, 'warn');
      closeCalDialog();
    }
  }

  // ==========================================================================
  // WebSocket message handlers
  // ==========================================================================
  function onHello(msg) {
    hello = msg;
    $('sys-fw').textContent = 'FW ' + (msg.firmware || '—');
    $('sys-ip').textContent = (msg.ip || '—') + (msg.wifi_mode ? ' · ' + msg.wifi_mode : '');
    $('sys-ip').setAttribute('data-tone', 'active');
    addLogEntry('info', 'ESP32 online · firmware ' + msg.firmware + ' · IP ' + msg.ip + ' · ' + msg.wifi_mode + ' mode · control ' + msg.control_hz + ' Hz', 'hello');
  }

  function onConfig(msg) {
    deviceConfig = msg;
    controls.populatePi(msg);
  }

  function onCalibration(msg) {
    calibration = {
      calibrated: !!msg.calibrated,
      offset: Number(msg.offset) || 0,
      travel_min: Number(msg.travel_min) || 0,
      travel_max: Number(msg.travel_max) || 240,
    };
    controls.setCalibrated(calibration.calibrated);
    gauge.setWindow(calibration.travel_min, calibration.travel_max);
  }

  function onDeviceEvent(msg) {
    if (!msg || typeof msg !== 'object') return;
    let level = ['info', 'warn', 'error'].includes(msg.level) ? msg.level : 'info';
    if (msg.code === 'calibrated' || msg.code === 'pi_updated' || msg.code === 'sensor_recovered') level = 'ok';
    const text = msg.message || msg.code || 'Device event';
    addLogEntry(level, text, msg.code);
    if (msg.level === 'error' || msg.level === 'warn' || msg.code === 'calibrated' || msg.code === 'sensor_recovered') {
      const tone = msg.level === 'error' ? 'error' : msg.level === 'warn' ? 'warn' : 'ok';
      toast(msg.code === 'motor_stopped' ? 'Motor stopped' : msg.code === 'calibrated' ? 'Calibration saved' : msg.code === 'sensor_error' ? 'Sensor error' : 'ESP32 event', text, tone);
    }
  }

  function onProtocolError(msg) {
    const text = (msg.message || msg.error || 'Unknown protocol error');
    addLogEntry('error', 'Protocol error: ' + text, msg.error || 'protocol_error');
    toast('ESP32 rejected a message', text, 'error');
  }

  // ==========================================================================
  // Init
  // ==========================================================================
  function init() {
    gauge = S.gauge.mount($('gauge-svg'));
    chart = S.chart.mount($('trend-chart'));
    chart.onChange((count) => {
      $('chart-count').textContent = count + (count === 1 ? ' SAMPLE' : ' SAMPLES');
    });

    controls = S.controls.mount({
      onApplySetpoint: handleApplySetpoint,
      onStop: handleStop,
      onResetPosition: handleResetPosition,
      onApplyPi: handleApplyPi,
    });

    // Buttons outside the forms
    $('btn-clear-chart').disabled = false;
    $('btn-clear-chart').addEventListener('click', () => {
      chart.clear();
      $('chart-count').textContent = '0 SAMPLES';
      updateChartOverlay();
    });
    $('btn-clear-log').addEventListener('click', clearLog);
    $('btn-stop-mobile').addEventListener('click', handleStop);

    // Dialog wiring
    $('cal-close').addEventListener('click', handleCalCancel);
    $('cal-cancel').addEventListener('click', handleCalCancel);
    $('cal-save').addEventListener('click', handleCalSave);
    $('cal-tmin').addEventListener('input', onCalLimitInput);
    $('cal-tmax').addEventListener('input', onCalLimitInput);
    $('cal-dialog').addEventListener('cancel', (evt) => {
      evt.preventDefault();
      handleCalCancel();
    });
    $('cal-dialog').addEventListener('close', () => {
      document.body.classList.remove('modal-open');
    });

    // WebSocket listeners
    S.ws.on('url', (url) => {
      $('footer-ws').textContent = 'WS ' + url;
    });
    S.ws.on('status', (info) => {
      setConnectionUI(info.state, info.detail, '');
    });
    S.ws.on('connected', onSocketOpen);
    S.ws.on('disconnected', onSocketClosed);
    S.ws.on('stale', () => {
      markStale(true);
    });
    S.ws.on('hello', onHello);
    S.ws.on('config', onConfig);
    S.ws.on('calibration', onCalibration);
    S.ws.on('telemetry', handleTelemetry);
    S.ws.on('event', onDeviceEvent);
    S.ws.on('error', onProtocolError);

    // Initial offline state
    setConnectionUI('connecting', 'Connecting…', '');
    controls.setConnected(false);
    gauge.update({ known: false });
    setInterval(tickFreshness, 400);

    S.ws.connect();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
