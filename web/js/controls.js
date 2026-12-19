/* ==========================================================================
   controls.js — set point + PI configuration forms: validation, draft state
   and bindings. It never fakes device state: "applied" values come only from
   telemetry / config messages sent by the ESP32.
   ========================================================================== */
(function () {
  'use strict';

  const S = (window.Stepper = window.Stepper || {});

  const SETPOINT_MIN = 45;
  const SETPOINT_MAX = 220;

  const PI_FIELDS = [
    { key: 'kp', el: 'pi-kp', err: 'pi-kp-err', min: 0, max: 200, label: 'Kp' },
    { key: 'ki', el: 'pi-ki', err: 'pi-ki-err', min: 0, max: 50, label: 'Ki' },
    { key: 'deadband', el: 'pi-deadband', err: 'pi-deadband-err', min: 0.1, max: 10, label: 'Deadband' },
    { key: 'max_speed', el: 'pi-max-speed', err: 'pi-max-speed-err', min: 100, max: 1200, label: 'Max speed' },
    { key: 'integral_limit', el: 'pi-integral-limit', err: 'pi-integral-limit-err', min: 0, max: 600, label: 'Integral limit' },
  ];

  const $ = (id) => document.getElementById(id);

  function mount(callbacks) {
    const cb = callbacks || {};

    const els = {
      number: $('setpoint-number'),
      slider: $('setpoint-slider'),
      presets: Array.from(document.querySelectorAll('.preset')),
      apply: $('btn-apply'),
      applyLabel: $('btn-apply-label'),
      stop: $('btn-stop'),
      reset: $('btn-reset'),
      setpointError: $('setpoint-error'),
      draftTag: $('draft-tag'),
      spApplied: $('sp-applied'),
      piForm: $('pi-form'),
      applyPi: $('btn-apply-pi'),
      applyPiLabel: $('btn-apply-pi-label'),
      revertPi: $('btn-revert-pi'),
      piTag: $('pi-dirty-tag'),
      piMsg: $('pi-msg'),
    };

    let connected = false;
    let draft = 90;
    let draftValid = true;
    let draftDirty = false;
    let deviceSetpoint = null;
    let setpointBusy = false;

    let devicePi = null;
    let piValues = null;
    let piValid = true;
    let piErrors = {};
    let piBusy = false;
    let lastPiError = '';

    // ---------------------------------------------------------------- helpers
    function setTag(el, text, tone) {
      if (!el) return;
      el.textContent = text;
      el.setAttribute('data-tone', tone);
    }

    function setMsg(el, text, tone) {
      if (!el) return;
      el.textContent = text;
      el.setAttribute('data-tone', tone || 'muted');
    }

    function paintRange() {
      const min = Number(els.slider.min);
      const max = Number(els.slider.max);
      const v = Number(els.slider.value);
      const pct = ((v - min) / (max - min)) * 100;
      els.slider.style.setProperty('--fill', pct.toFixed(2) + '%');
    }

    // Size the big numeric field to its content so the degree sign always sits
    // right next to the digits (number inputs ignore CSS field-sizing).
    let measureCtx = null;
    function fitSetpointInput() {
      const raw = els.number.value || '';
      if (!raw) return;
      try {
        if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
        const cs = window.getComputedStyle(els.number);
        measureCtx.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
        const width = measureCtx.measureText(raw).width;
        els.number.style.width = Math.max(36, Math.ceil(width) + 10) + 'px';
      } catch (_) {
        /* keep the CSS fallback width */
      }
    }
    window.addEventListener('resize', fitSetpointInput);

    // --------------------------------------------------------------- setpoint
    function updateSetpointUI() {
      // Keep slider + number + presets in sync with the draft when valid.
      if (draftValid) {
        if (document.activeElement !== els.number) els.number.value = String(Number(draft.toFixed(1)));
        els.slider.value = String(Math.max(SETPOINT_MIN, Math.min(SETPOINT_MAX, draft)));
      }
      paintRange();
      fitSetpointInput();
      els.presets.forEach((btn) => {
        const p = Number(btn.dataset.preset);
        btn.classList.toggle('is-selected', draftValid && Math.abs(draft - p) < 0.05);
      });
      els.number.classList.toggle('is-invalid', !draftValid);
      els.number.setAttribute('aria-invalid', draftValid ? 'false' : 'true');

      let tagText = 'OFFLINE';
      let tagTone = 'muted';
      if (connected) {
        if (!draftValid) {
          tagText = 'INVALID';
          tagTone = 'warn';
        } else if (deviceSetpoint == null) {
          tagText = 'READY';
          tagTone = 'muted';
        } else if (Math.abs(draft - deviceSetpoint) <= 0.05) {
          tagText = 'SYNCED';
          tagTone = 'good';
        } else {
          tagText = 'MODIFIED';
          tagTone = 'warn';
        }
      }
      setTag(els.draftTag, tagText, tagTone);

      els.apply.disabled = !connected || !draftValid || setpointBusy;

      if (deviceSetpoint == null) {
        els.spApplied.textContent = '--';
      } else {
        els.spApplied.textContent = Number(deviceSetpoint).toFixed(1) + '°';
      }

      // Disabled controls follow connection state.
      els.slider.disabled = !connected;
      els.number.disabled = !connected;
      els.presets.forEach((btn) => { btn.disabled = !connected; });
      els.stop.disabled = !connected;
      els.reset.disabled = !connected;
    }

    function setDraftFromUser(rawValue) {
      const value = typeof rawValue === 'number' ? rawValue : parseFloat(String(rawValue).replace(',', '.'));
      if (!isFinite(value)) {
        draftValid = false;
        draft = NaN;
        els.setpointError.textContent = 'Enter a numeric angle between 45° and 220°.';
        els.setpointError.hidden = false;
        draftDirty = true;
        updateSetpointUI();
        return;
      }
      if (value < SETPOINT_MIN || value > SETPOINT_MAX) {
        draft = value;
        draftValid = false;
        els.setpointError.textContent = 'Out of range: set point must be between 45° and 220°.';
        els.setpointError.hidden = false;
        draftDirty = true;
        updateSetpointUI();
        return;
      }
      draft = Math.round(value * 10) / 10;
      draftValid = true;
      els.setpointError.hidden = true;
      els.setpointError.textContent = '';
      draftDirty = deviceSetpoint == null || Math.abs(draft - deviceSetpoint) > 0.05;
      if (document.activeElement === els.number) els.number.value = String(draft);
      updateSetpointUI();
    }

    els.slider.addEventListener('input', () => {
      els.setpointError.hidden = true;
      setDraftFromUser(parseFloat(els.slider.value));
    });

    els.number.addEventListener('input', () => {
      // Do not auto-rewrite the field while the operator is typing.
      fitSetpointInput();
      const raw = els.number.value.trim();
      if (raw === '') {
        draftValid = false;
        draftDirty = true;
        els.setpointError.textContent = 'Enter an angle between 45° and 220°.';
        els.setpointError.hidden = false;
        updateSetpointUI();
        return;
      }
      const value = parseFloat(raw);
      if (!isFinite(value) || value < SETPOINT_MIN || value > SETPOINT_MAX) {
        draftValid = false;
        draftDirty = true;
        els.setpointError.textContent = 'Out of range: set point must be between 45° and 220°.';
        els.setpointError.hidden = false;
        els.slider.value = String(Math.max(SETPOINT_MIN, Math.min(SETPOINT_MAX, isFinite(value) ? value : SETPOINT_MIN)));
        paintRange();
        els.presets.forEach((btn) => btn.classList.remove('is-selected'));
        els.setpointError.hidden = false;
        els.number.classList.add('is-invalid');
        setTag(els.draftTag, connected ? 'INVALID' : 'OFFLINE', connected ? 'warn' : 'muted');
        els.apply.disabled = true;
        return;
      }
      draft = Math.round(value * 10) / 10;
      draftValid = true;
      draftDirty = deviceSetpoint == null || Math.abs(draft - deviceSetpoint) > 0.05;
      els.setpointError.hidden = true;
      els.setpointError.textContent = '';
      els.slider.value = String(Math.max(SETPOINT_MIN, Math.min(SETPOINT_MAX, draft)));
      paintRange();
      fitSetpointInput();
      els.presets.forEach((btn) => {
        btn.classList.toggle('is-selected', Math.abs(draft - Number(btn.dataset.preset)) < 0.05);
      });
      els.number.classList.remove('is-invalid');
      let tagText = 'MODIFIED';
      let tagTone = 'warn';
      if (deviceSetpoint != null && Math.abs(draft - deviceSetpoint) <= 0.05) {
        tagText = 'SYNCED';
        tagTone = 'good';
      }
      setTag(els.draftTag, tagText, tagTone);
      els.apply.disabled = !connected || setpointBusy;
    });

    els.number.addEventListener('blur', () => {
      if (draftValid) els.number.value = String(Number(draft.toFixed(1)));
    });

    els.number.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter') {
        evt.preventDefault();
        if (!els.apply.disabled) els.apply.click();
      }
    });

    els.presets.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        els.setpointError.hidden = true;
        const p = Number(btn.dataset.preset);
        els.number.value = String(p);
        setDraftFromUser(p);
      });
    });

    els.apply.addEventListener('click', () => {
      if (els.apply.disabled) return;
      const value = Number(draft);
      if (!isFinite(value) || value < SETPOINT_MIN || value > SETPOINT_MAX) {
        setDraftFromUser(els.number.value);
        return;
      }
      if (typeof cb.onApplySetpoint === 'function') cb.onApplySetpoint(Math.round(value * 10) / 10);
    });

    els.stop.addEventListener('click', () => {
      if (els.stop.disabled) return;
      if (typeof cb.onStop === 'function') cb.onStop();
    });

    els.reset.addEventListener('click', () => {
      if (els.reset.disabled) return;
      if (typeof cb.onResetPosition === 'function') cb.onResetPosition();
    });

    // --------------------------------------------------------------------- PI
    function readPiField(field) {
      const input = $(field.el);
      const raw = input.value.trim();
      const value = parseFloat(raw.replace(',', '.'));
      if (raw === '' || !isFinite(value)) {
        return { ok: false, value: NaN, message: field.label + ' must be a number.' };
      }
      if (value < field.min || value > field.max) {
        return {
          ok: false,
          value,
          message: field.label + ' must be between ' + field.min + ' and ' + field.max + '.',
        };
      }
      return { ok: true, value, message: '' };
    }

    function validatePi() {
      const values = {};
      const errors = {};
      PI_FIELDS.forEach((field) => {
        const res = readPiField(field);
        values[field.key] = res.value;
        if (!res.ok) errors[field.key] = res.message;
      });
      if (!errors.integral_limit && !errors.max_speed && values.integral_limit > values.max_speed) {
        errors.integral_limit = 'Integral limit must not exceed max motor speed (' + values.max_speed + ').';
      }
      PI_FIELDS.forEach((field) => {
        const input = $(field.el);
        const errEl = $(field.err);
        const message = errors[field.key];
        input.classList.toggle('is-invalid', !!message);
        input.setAttribute('aria-invalid', message ? 'true' : 'false');
        if (errEl) {
          errEl.textContent = message || '';
          errEl.hidden = !message;
        }
      });
      piErrors = errors;
      piValues = values;
      piValid = Object.keys(errors).length === 0;
      return piValid;
    }

    function piDirty() {
      if (!devicePi) return false;
      return PI_FIELDS.some((field) => {
        const v = piValues ? piValues[field.key] : NaN;
        return !isFinite(v) || Math.abs(v - Number(devicePi[field.key])) > 1e-6;
      });
    }

    function updatePiUI() {
      const dirty = piDirty();
      let tagText = 'OFFLINE';
      let tagTone = 'muted';
      if (connected) {
        if (!piValid) {
          tagText = 'INVALID';
          tagTone = 'warn';
        } else if (!devicePi) {
          tagText = 'LOADING';
          tagTone = 'muted';
        } else if (dirty) {
          tagText = 'MODIFIED';
          tagTone = 'warn';
        } else {
          tagText = 'SYNCED';
          tagTone = 'good';
        }
      }
      setTag(els.piTag, tagText, tagTone);
      PI_FIELDS.forEach((field) => { $(field.el).disabled = !connected; });
      els.applyPi.disabled = !connected || !piValid || piBusy;
      els.revertPi.disabled = !connected || !dirty || piBusy;
    }

    PI_FIELDS.forEach((field) => {
      $(field.el).addEventListener('input', () => {
        validatePi();
        updatePiUI();
      });
    });

    function populatePi(config) {
      devicePi = {
        kp: Number(config.kp),
        ki: Number(config.ki),
        deadband: Number(config.deadband),
        max_speed: Number(config.max_speed),
        integral_limit: Number(config.integral_limit),
      };
      PI_FIELDS.forEach((field) => {
        $(field.el).value = String(Number(Number(devicePi[field.key]).toFixed(3)));
      });
      validatePi();
      updatePiUI();
    }

    els.revertPi.addEventListener('click', () => {
      if (!devicePi || els.revertPi.disabled) return;
      PI_FIELDS.forEach((field) => {
        $(field.el).value = String(Number(Number(devicePi[field.key]).toFixed(3)));
      });
      validatePi();
      updatePiUI();
      setMsg(els.piMsg, 'Reverted to values stored on the ESP32.', 'muted');
    });

    els.piForm.addEventListener('submit', (evt) => {
      evt.preventDefault();
      if (els.applyPi.disabled) return;
      if (!validatePi()) {
        setMsg(els.piMsg, 'Fix the highlighted fields before applying.', 'error');
        updatePiUI();
        return;
      }
      if (typeof cb.onApplyPi === 'function') {
        cb.onApplyPi({
          kp: piValues.kp,
          ki: piValues.ki,
          deadband: piValues.deadband,
          max_speed: piValues.max_speed,
          integral_limit: piValues.integral_limit,
        });
      }
    });

    // ------------------------------------------------------------- public API
    const api = {
      setConnected(isConnected) {
        connected = !!isConnected;
        if (!connected) {
          setpointBusy = false;
          piBusy = false;
          els.apply.classList.remove('is-busy');
          els.stop.classList.remove('is-busy');
          els.applyPi.classList.remove('is-busy');
        }
        if (connected && !draftValid && isFinite(draft)) {
          // Re-check a value the operator had typed before the link returned.
          updateSetpointUI();
        } else {
          updateSetpointUI();
        }
        updatePiUI();
        if (!connected) {
          setMsg(els.piMsg, 'ESP32 disconnected. Parameters cannot be changed.', 'muted');
        } else if (els.piMsg.textContent.indexOf('ESP32 disconnected') === 0) {
          setMsg(els.piMsg, 'Parameters are stored in ESP32 NVS.', 'muted');
        }
      },

      setCalibrated(isCalibrated) {
        els.reset.title = isCalibrated
          ? 'Re-run the zero reference procedure (drive released)'
          : 'No zero reference stored yet: run the calibration procedure first';
      },

      applyTelemetry(t) {
        if (!t) return;
        if (typeof t.setpoint === 'number' && isFinite(t.setpoint)) {
          deviceSetpoint = t.setpoint;
          if (!draftDirty && document.activeElement !== els.number) {
            draft = Math.round(t.setpoint * 10) / 10;
            draftValid = true;
            draftDirty = false;
            els.setpointError.hidden = true;
            els.number.classList.remove('is-invalid');
          } else if (draftValid && Math.abs(draft - deviceSetpoint) <= 0.05) {
            draftDirty = false;
          }
        }
        updateSetpointUI();
      },

      populatePi,

      setSetpointBusy(busy, label) {
        setpointBusy = !!busy;
        els.apply.classList.toggle('is-busy', setpointBusy);
        if (els.applyLabel) els.applyLabel.textContent = label || (setpointBusy ? 'APPLYING…' : 'APPLY SETPOINT');
        updateSetpointUI();
      },

      setStopBusy(busy) {
        els.stop.classList.toggle('is-busy', !!busy);
      },

      setPiBusy(busy, label) {
        piBusy = !!busy;
        els.applyPi.classList.toggle('is-busy', piBusy);
        if (els.applyPiLabel) els.applyPiLabel.textContent = label || (piBusy ? 'APPLYING…' : 'APPLY PARAMETERS');
        if (!piBusy) {
          updatePiUI();
        } else {
          els.applyPi.disabled = true;
          els.revertPi.disabled = true;
        }
      },

      setPiMessage(text, tone) {
        lastPiError = text || '';
        setMsg(els.piMsg, text || 'Parameters are stored in ESP32 NVS.', tone || 'muted');
      },

      getPiMessage() {
        return lastPiError;
      },

      /**
       * Called when the device rejected a PI config (ACK ok=false or timeout).
       * Restores the device's last known good values so the form never drifts
       * from what is actually running on the ESP32.
       */
      rejectPi(restore) {
        piBusy = false;
        els.applyPi.classList.remove('is-busy');
        if (els.applyPiLabel) els.applyPiLabel.textContent = 'APPLY PARAMETERS';
        if (restore && devicePi) {
          PI_FIELDS.forEach((field) => {
            $(field.el).value = String(Number(Number(devicePi[field.key]).toFixed(3)));
          });
          validatePi();
        }
        updatePiUI();
      },

      refresh() {
        updateSetpointUI();
        updatePiUI();
      },

      getDraft() {
        return { value: draft, valid: draftValid, dirty: draftDirty };
      },
    };

    validatePi();
    updateSetpointUI();
    updatePiUI();
    return api;
  }

  S.controls = { mount };
})();
