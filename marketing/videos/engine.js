// Tiny deterministic timeline. Every visual state is a pure function of t (seconds),
// so the capture script can seek to any frame and screenshot it.
(function () {
  const tracks = new Map();
  const hooks = [];
  const ease = {
    linear: (p) => p,
    out: (p) => 1 - Math.pow(1 - p, 3),
    in: (p) => p * p * p,
    inout: (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
    back: (p) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); },
    spring: (p) => (p >= 1 ? 1 : 1 - Math.exp(-6 * p) * Math.cos(11 * p)),
  };
  const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const els = (sel) => (typeof sel === 'string' ? [...document.querySelectorAll(sel)] : Array.isArray(sel) ? sel : [sel]);
  const track = (el) => {
    if (!tracks.has(el)) tracks.set(el, { tweens: [], idles: [], walks: [], swaps: [], classes: [], base: el.textContent });
    return tracks.get(el);
  };

  // anim('.x', start, duration, { x:[0,100], y, s, r, o, w (% width), clip (% hidden from right), blur }, ease, stagger)
  function anim(sel, t0, dur, props, e = 'out', stagger = 0) {
    els(sel).forEach((el, i) => track(el).tweens.push({ t0: t0 + i * stagger, dur, props, e }));
  }
  const show = (sel, t0, dur = 0.6, dy = 30, stagger = 0) => anim(sel, t0, dur, { o: [0, 1], y: [dy, 0] }, 'out', stagger);
  const hide = (sel, t0, dur = 0.4, dy = -20, stagger = 0) => anim(sel, t0, dur, { o: [1, 0], y: [0, dy] }, 'in', stagger);
  const pop = (sel, t0, dur = 0.6, stagger = 0) => anim(sel, t0, dur, { o: [0, 1], s: [0.6, 1] }, 'back', stagger);
  // Continuous life: breathing, swaying from the feet, gentle bob.
  function idle(sel, o = {}) {
    els(sel).forEach((el, i) => track(el).idles.push({ breath: 0.008, sway: 0.8, bob: 0, period: 3.2, phase: i * 1.3, from: -1, to: 1e9, ...o }));
  }
  // Walk from x0 to x1 with a stepping bob.
  function walk(sel, t0, dur, x0, x1, steps) {
    els(sel).forEach((el) => {
      anim(el, t0, dur, { x: [x0, x1] }, 'linear');
      track(el).walks.push({ t0, dur, steps: steps || Math.max(2, Math.round(dur * 2.2)) });
    });
  }
  function swap(sel, t, text) { els(sel).forEach((el) => track(el).swaps.push({ t, text })); }
  function cls(sel, t, name, until = 1e9) { els(sel).forEach((el) => track(el).classes.push({ t, name, until })); }
  function at(t0, dur, fn, e = 'linear') { hooks.push({ t0, dur, fn, e }); }
  function type(sel, t0, cps = 28) {
    els(sel).forEach((el) => {
      const full = el.dataset.text || el.textContent;
      el.dataset.text = full;
      at(t0, full.length / cps, (p) => { el.textContent = full.slice(0, Math.round(p * full.length)); el.classList.toggle('typing', p > 0 && p < 1); });
    });
  }
  function count(sel, t0, dur, a, b, fmt) {
    els(sel).forEach((el) => at(t0, dur, (p) => { el.textContent = fmt(Math.round(a + (b - a) * p)); }, 'out'));
  }
  function scene(sel, tIn, tOut) {
    anim(sel, tIn, 0.5, { o: [0, 1] }, 'out');
    anim(sel, tOut - 0.5, 0.5, { o: [1, 0] }, 'in');
  }

  function render(t) {
    for (const [el, tr] of tracks) {
      const st = { x: 0, y: 0, s: 1, r: 0, o: 1 };
      const seen = {};
      for (const tw of tr.tweens) {
        const p = ease[tw.e](clamp(tw.dur > 0 ? (t - tw.t0) / tw.dur : t >= tw.t0 ? 1 : 0));
        for (const k in tw.props) {
          if (t >= tw.t0 || !seen[k]) { const [a, b] = tw.props[k]; st[k] = a + (b - a) * p; }
          seen[k] = true;
        }
      }
      let sx = 1, sy = 1, rot = 0, bob = 0;
      for (const id of tr.idles) {
        if (t < id.from || t > id.to) continue;
        const w = (2 * Math.PI * t) / id.period + id.phase;
        sy += Math.sin(w) * id.breath;
        rot += Math.sin(w * 0.5) * id.sway;
        bob += Math.sin(w) * id.bob;
      }
      for (const wk of tr.walks) {
        const p = (t - wk.t0) / wk.dur;
        if (p <= 0 || p >= 1) continue;
        const ph = Math.PI * wk.steps * p;
        bob -= Math.abs(Math.sin(ph)) * 14;
        rot += Math.sin(ph * 2) * 1.6;
      }
      el.style.transform = `translate(${st.x}px, ${st.y + bob}px) rotate(${st.r + rot}deg) scale(${st.s * sx}, ${st.s * sy})`;
      el.style.opacity = st.o;
      if (st.w !== undefined) el.style.width = st.w + '%';
      if (st.clip !== undefined) el.style.clipPath = `inset(0 ${st.clip}% 0 0)`;
      if (st.blur !== undefined) el.style.filter = `blur(${st.blur}px)`;
      if (tr.swaps.length) {
        let txt = null;
        for (const sw of tr.swaps) if (t >= sw.t) txt = sw.text;
        if (txt !== null) el.textContent = txt; else if (!el.dataset.text) el.textContent = tr.base;
      }
      for (const c of tr.classes) el.classList.toggle(c.name, t >= c.t && t < c.until);
    }
    for (const h of hooks) h.fn(ease[h.e](clamp(h.dur > 0 ? (t - h.t0) / h.dur : t >= h.t0 ? 1 : 0)), t);
  }

  window.TL = { anim, show, hide, pop, idle, walk, swap, cls, at, type, count, scene, render };
  window.render = render;

  // Live preview with a scrubber, unless the capture script is driving frames.
  window.addEventListener('load', () => {
    const q = new URLSearchParams(location.search);
    const stage = document.querySelector('.stage');
    const fit = () => { const k = Math.min(innerWidth / 1920, innerHeight / 1080); stage.style.transform = `scale(${k})`; };
    if (q.has('capture')) { render(0); return; }
    document.body.classList.add('preview');
    fit(); addEventListener('resize', fit);
    if (q.has('t')) { render(parseFloat(q.get('t'))); return; }
    const D = window.DURATION || 60;
    const bar = document.createElement('input');
    Object.assign(bar, { type: 'range', min: 0, max: D, step: 0.01, value: 0, className: 'scrub' });
    document.body.appendChild(bar);
    let t = 0, last = performance.now(), playing = true;
    bar.addEventListener('input', () => { t = parseFloat(bar.value); });
    addEventListener('keydown', (e) => {
      if (e.code === 'Space') playing = !playing;
      if (e.code === 'ArrowRight') t = Math.min(D, t + 2);
      if (e.code === 'ArrowLeft') t = Math.max(0, t - 2);
    });
    const loop = (now) => {
      if (playing) t += (now - last) / 1000;
      if (t > D) t = 0;
      last = now; bar.value = t; render(t);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
})();
