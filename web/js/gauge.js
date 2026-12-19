/* ==========================================================================
   gauge.js — hand-built SVG rotary gauge (no external dependencies).
   Maps the single-turn angle 0..360° onto a 270° dial and overlays:
     * travel window  [travelMin, travelMax]  (soft mechanical limits)
     * set point marker (amber)
     * actual position needle (cyan, red when out of tolerance / stopped)
   ========================================================================== */
(function () {
  'use strict';

  const S = (window.Stepper = window.Stepper || {});
  const NS = 'http://www.w3.org/2000/svg';

  const CX = 200;
  const CY = 194;
  const R_TRACK = 160;
  const R_TICK_OUT = 150;
  const R_TICK_MINOR = 143;
  const R_TICK_MAJOR = 136;
  const R_LABEL = 119;
  const SWEEP_START = -135; // degrees from 12 o'clock, clockwise
  const SWEEP_TOTAL = 270;

  function el(tag, attrs, parent) {
    const node = document.createElementNS(NS, tag);
    if (attrs) {
      for (const key in attrs) node.setAttribute(key, attrs[key]);
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  function valueToAngle(value) {
    const v = Math.max(0, Math.min(360, Number(value) || 0));
    return SWEEP_START + (v / 360) * SWEEP_TOTAL;
  }

  function polar(radius, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    return {
      x: CX + radius * Math.sin(rad),
      y: CY - radius * Math.cos(rad),
    };
  }

  function arcPath(radius, startValue, endValue) {
    const a0 = valueToAngle(startValue);
    const a1 = valueToAngle(endValue);
    const p0 = polar(radius, a0);
    const p1 = polar(radius, a1);
    const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
    return 'M ' + p0.x.toFixed(2) + ' ' + p0.y.toFixed(2) +
      ' A ' + radius + ' ' + radius + ' 0 ' + large + ' 1 ' + p1.x.toFixed(2) + ' ' + p1.y.toFixed(2);
  }

  function create(svg) {
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    // --- Static dial ------------------------------------------------------
    el('path', { class: 'g-track', d: arcPath(R_TRACK, 0, 360) }, svg);

    const windowArc = el('path', { class: 'g-window', d: arcPath(R_TRACK, 0, 240) }, svg);

    // Ticks + labels
    const ticks = el('g', { class: 'g-ticks' }, svg);
    for (let deg = 0; deg <= 360; deg += 15) {
      const major = deg % 45 === 0;
      const p0 = polar(R_TICK_OUT, valueToAngle(deg));
      const p1 = polar(major ? R_TICK_MAJOR : R_TICK_MINOR, valueToAngle(deg));
      el('line', {
        class: 'g-tick' + (major ? ' g-tick--major' : ''),
        x1: p0.x.toFixed(2), y1: p0.y.toFixed(2),
        x2: p1.x.toFixed(2), y2: p1.y.toFixed(2),
      }, ticks);
    }
    for (let deg = 0; deg <= 315; deg += 45) {
      const p = polar(R_LABEL, valueToAngle(deg));
      const label = el('text', {
        class: 'g-tick-label',
        x: p.x.toFixed(2), y: p.y.toFixed(2),
      }, ticks);
      label.textContent = String(deg);
    }

    // Set point pointer (rotated around the dial centre)
    const spGroup = el('g', {
      class: 'g-setpoint-pointer',
      style: 'transform-origin:' + CX + 'px ' + CY + 'px; transform-box: view-box; transition: transform 0.25s cubic-bezier(0.22,0.8,0.3,1);',
    }, svg);
    el('line', { x1: CX, y1: CY - R_TRACK - 2, x2: CX, y2: CY - R_TICK_OUT - 10 }, spGroup);
    el('circle', { cx: CX, cy: CY - R_TRACK - 9, r: 5.2 }, spGroup);

    // Center readouts (kept clear of the hub and the open bottom of the dial)
    const centerValue = el('text', { class: 'g-center-label', x: CX, y: CY - 22 }, svg);
    centerValue.textContent = '--';
    const centerUnit = el('tspan', { class: 'g-center-unit', dx: 4 }, centerValue);
    centerUnit.textContent = '°';
    const centerSub = el('text', { class: 'g-center-sub', x: CX, y: CY - 74 }, svg);
    centerSub.textContent = 'ACTUAL POSITION';

    // Needle (behind hub, above nothing else)
    const needle = el('g', {
      class: 'g-needle',
      style: 'transform-origin:' + CX + 'px ' + CY + 'px; transform-box: view-box; transform: rotate(-135deg);',
    }, svg);
    el('path', {
      class: 'g-needle-body',
      d: 'M ' + CX + ' ' + (CY - 134) +
        ' L ' + (CX + 8) + ' ' + (CY - 20) +
        ' L ' + (CX + 3.2) + ' ' + (CY - 10) +
        ' L ' + (CX - 3.2) + ' ' + (CY - 10) +
        ' L ' + (CX - 8) + ' ' + (CY - 20) + ' Z',
    }, needle);

    // Hub
    el('circle', { class: 'g-hub-outer', cx: CX, cy: CY, r: 15 }, svg);
    el('circle', { class: 'g-hub-inner', cx: CX, cy: CY, r: 5.5 }, svg);

    // Error readout in the open bottom gap of the dial
    const errorText = el('text', { class: 'g-center-error', x: CX, y: CY + 54, 'data-tone': 'idle' }, svg);
    errorText.textContent = 'ERROR --';

    const api = {
      windowArc,
      windowMin: 0,
      windowMax: 240,
      known: false,
      lastActual: 0,
      setWindow(min, max) {
        const lo = Math.max(0, Math.min(360, Number(min)));
        const hi = Math.max(0, Math.min(360, Number(max)));
        if (!isFinite(lo) || !isFinite(hi) || hi - lo < 1) return;
        api.windowMin = lo;
        api.windowMax = hi;
        windowArc.setAttribute('d', arcPath(R_TRACK, lo, hi));
      },
      update(state) {
        const known = !!state.known;
        api.known = known;
        if (!known) {
          centerValue.firstChild.nodeValue = '--';
          centerSub.textContent = 'ACTUAL POSITION';
          errorText.textContent = 'ERROR --';
          errorText.setAttribute('data-tone', 'idle');
          needle.style.transform = 'rotate(' + valueToAngle(0) + 'deg)';
          spGroup.style.transform = 'rotate(' + valueToAngle(90) + 'deg)';
          spGroup.style.opacity = '0.35';
          return;
        }
        const actual = Number(state.actual) || 0;
        const setpoint = Number(state.setpoint) || 0;
        const error = Number(state.error) || 0;
        api.lastActual = actual;

        centerValue.firstChild.nodeValue = actual.toFixed(1);
        needle.style.transform = 'rotate(' + valueToAngle(actual).toFixed(2) + 'deg)';
        spGroup.style.opacity = '1';
        spGroup.style.transform = 'rotate(' + valueToAngle(setpoint).toFixed(2) + 'deg)';

        const absErr = Math.abs(error);
        const sign = error > 0.005 ? '+' : error < -0.005 ? '−' : '';
        errorText.textContent = 'ERR ' + sign + absErr.toFixed(2) + '°';
        let tone = state.tone || 'warn';
        if (!state.tone) {
          if (state.fault) tone = 'danger';
          else if (absErr <= (state.deadband || 1)) tone = 'ok';
          else tone = 'warn';
        }
        errorText.setAttribute('data-tone', tone);
        needle.classList.toggle('g-needle--error', tone === 'danger');
      },
    };

    return api;
  }

  S.gauge = { mount: create };
})();
