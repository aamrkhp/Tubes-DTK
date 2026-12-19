/* ==========================================================================
   chart.js — Chart.js real-time trend (Set Point, Actual, Error vs time).
   Session history only: data comes from live telemetry, CLEAR GRAPH empties it.
   ========================================================================== */
(function () {
  'use strict';

  const S = (window.Stepper = window.Stepper || {});
  const MAX_POINTS = 2400; // ~4 minutes at 10 Hz
  const TRIM_CHUNK = 60;

  const COLORS = {
    setpoint: '#fbbf24',
    actual: '#22d3ee',
    error: '#f87171',
    grid: 'rgba(120, 150, 185, 0.10)',
    border: 'rgba(120, 150, 185, 0.22)',
    tick: '#7f90a7',
    tooltipBg: 'rgba(7, 12, 20, 0.96)',
    tooltipBorder: 'rgba(120, 160, 200, 0.35)',
  };

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatClock(ms) {
    const d = new Date(ms);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function create(canvas) {
    let chart = null;
    let count = 0;
    let dirty = false;
    let known = false;
    let lastSample = null;
    const onChange = [];

    function build() {
      if (typeof Chart === 'undefined') {
        console.error('[chart] Chart.js failed to load (vendor/chart.umd.min.js)');
        return null;
      }
      Chart.defaults.font.family = "'JetBrains Mono', ui-monospace, monospace";
      Chart.defaults.font.size = 10;
      Chart.defaults.color = COLORS.tick;

      chart = new Chart(canvas.getContext('2d'), {
        type: 'line',
        data: {
          datasets: [
            {
              label: 'Set Point',
              data: [],
              borderColor: COLORS.setpoint,
              backgroundColor: COLORS.setpoint,
              borderWidth: 1.8,
              pointRadius: 0,
              pointHitRadius: 8,
              tension: 0.12,
              spanGaps: false,
            },
            {
              label: 'Actual Position',
              data: [],
              borderColor: COLORS.actual,
              backgroundColor: COLORS.actual,
              borderWidth: 2.1,
              pointRadius: 0,
              pointHitRadius: 8,
              tension: 0.18,
              spanGaps: false,
            },
            {
              label: 'Position Error',
              data: [],
              borderColor: COLORS.error,
              backgroundColor: COLORS.error,
              borderWidth: 1.5,
              borderDash: [5, 4],
              pointRadius: 0,
              pointHitRadius: 8,
              tension: 0.12,
              spanGaps: false,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          normalized: true,
          parsing: false,
          interaction: { mode: 'nearest', axis: 'x', intersect: false },
          layout: { padding: { top: 4, right: 8, bottom: 0, left: 0 } },
          scales: {
            x: {
              type: 'linear',
              min: 0,
              max: 1,
              grid: { color: COLORS.grid, drawTicks: false, tickLength: 0 },
              border: { color: COLORS.border },
              ticks: {
                maxRotation: 0,
                autoSkip: true,
                maxTicksLimit: 6,
                padding: 8,
                callback(value) {
                  if (!known || !value) return '';
                  return formatClock(value);
                },
              },
              afterBuildTicks(axis) {
                // Keep tick values on a clean time grid (10 s) when possible.
                if (!known || !axis.max || axis.max <= axis.min) return;
                const span = axis.max - axis.min;
                const step = span <= 20000 ? 2000 : span <= 60000 ? 5000 : span <= 180000 ? 10000 : 30000;
                const ticks = [];
                const first = Math.ceil(axis.min / step) * step;
                for (let t = first; t <= axis.max + 1; t += step) ticks.push({ value: t });
                axis.ticks = ticks;
              },
            },
            y: {
              grid: { color: COLORS.grid, drawTicks: false, tickLength: 0 },
              border: { color: COLORS.border },
              ticks: {
                padding: 8,
                maxTicksLimit: 8,
                callback(value) {
                  return Number(value).toFixed(0) + '°';
                },
              },
              title: {
                display: true,
                text: 'Angle (degrees)',
                color: COLORS.tick,
                font: { size: 10 },
                padding: { top: 2, bottom: 4 },
              },
              grace: '8%',
            },
          },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: COLORS.tooltipBg,
              borderColor: COLORS.tooltipBorder,
              borderWidth: 1,
              titleColor: '#e8eef6',
              bodyColor: '#b8c5d6',
              padding: 10,
              cornerRadius: 6,
              displayColors: true,
              boxWidth: 8,
              boxHeight: 8,
              titleFont: { size: 10.5 },
              bodyFont: { size: 10.5 },
              callbacks: {
                title(items) {
                  if (!items || !items.length) return '';
                  return formatClock(items[0].parsed.x);
                },
                label(ctx) {
                  const y = ctx.parsed.y;
                  const unit = ctx.dataset.label === 'Position Error' ? '°' : '°';
                  const sign = ctx.dataset.label === 'Position Error' && y > 0 ? '+' : '';
                  return ' ' + ctx.dataset.label + ': ' + sign + y.toFixed(2) + unit;
                },
              },
            },
          },
        },
      });
      return chart;
    }

    function refreshAxisBounds() {
      if (!chart) return;
      const data = chart.data.datasets[1].data; // actual carries the same x values
      const xAxis = chart.options.scales.x;
      if (!data.length) {
        xAxis.min = 0;
        xAxis.max = 1;
        chart.options.scales.y.min = undefined;
        chart.options.scales.y.max = undefined;
        return;
      }
      const x0 = data[0].x;
      const x1 = data[data.length - 1].x;
      // Keep a fixed window of the most recent 60 s (or the full session if shorter).
      const windowMs = 60000;
      if (x1 - x0 > windowMs) {
        xAxis.min = x1 - windowMs;
        xAxis.max = x1 + 250;
      } else {
        xAxis.min = x0 - 500;
        xAxis.max = x1 + 1500;
      }
      // Y auto-range from all visible data (actual/setpoint/error), with small padding.
      let lo = Infinity;
      let hi = -Infinity;
      for (const ds of chart.data.datasets) {
        const start = ds.data.findIndex((p) => p.x >= xAxis.min);
        for (let i = Math.max(0, start); i < ds.data.length; i++) {
          const y = ds.data[i].y;
          if (y < lo) lo = y;
          if (y > hi) hi = y;
        }
      }
      if (isFinite(lo) && isFinite(hi)) {
        const pad = Math.max(6, (hi - lo) * 0.12);
        let yMin;
        if (lo >= 0) {
          // Angles are non-negative: do not show a negative band unless the
          // error trace actually dips below zero.
          yMin = Math.max(0, Math.floor(lo - pad));
        } else if (lo >= -pad) {
          // Tiny negative error around zero: keep the axis mostly positive.
          yMin = Math.floor(lo) - 2;
        } else {
          yMin = Math.floor(lo - pad);
        }
        chart.options.scales.y.min = yMin;
        chart.options.scales.y.max = Math.ceil(hi + pad);
      }
    }

    function scheduleRender() {
      if (dirty) return;
      dirty = true;
      window.requestAnimationFrame(() => {
        dirty = false;
        if (!chart) return;
        refreshAxisBounds();
        chart.update('none');
        onChange.forEach((fn) => fn(count));
      });
    }

    function push(sample) {
      if (!chart) return;
      const ts = sample.ts;
      const sp = sample.setpoint;
      const ac = sample.actual;
      const er = sample.error;
      if (![ts, sp, ac, er].every((v) => typeof v === 'number' && isFinite(v))) return;

      known = true;
      chart.data.datasets[0].data.push({ x: ts, y: sp });
      chart.data.datasets[1].data.push({ x: ts, y: ac });
      chart.data.datasets[2].data.push({ x: ts, y: er });
      count += 1;
      lastSample = sample;

      if (count > MAX_POINTS) {
        const excess = count - MAX_POINTS + TRIM_CHUNK;
        for (const ds of chart.data.datasets) ds.data.splice(0, excess);
        count -= excess;
      }
      scheduleRender();
    }

    function clear() {
      if (!chart) return;
      for (const ds of chart.data.datasets) ds.data.length = 0;
      count = 0;
      known = false;
      lastSample = null;
      refreshAxisBounds();
      chart.update('none');
      onChange.forEach((fn) => fn(count));
    }

    function resize() {
      if (chart) chart.resize();
    }

    build();

    return {
      push,
      clear,
      resize,
      getCount: () => count,
      getLast: () => lastSample,
      isKnown: () => known,
      onChange: (fn) => onChange.push(fn),
    };
  }

  S.chart = { mount: create, formatClock };
})();
