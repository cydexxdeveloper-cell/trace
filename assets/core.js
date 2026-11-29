/* Trace — shared transport, codes, formatting. */
(function (global) {
  'use strict';

  const NTFY = 'https://ntfy.sh';
  const PREFIX = 'tr-';
  const CACHE = '24h';
  const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

  function code(len) {
    const b = new Uint8Array(len || 6);
    crypto.getRandomValues(b);
    return Array.from(b, x => ALPHABET[x % ALPHABET.length]).join('');
  }

  function topic(c) { return PREFIX + c.toLowerCase(); }

  function base() {
    if (location.protocol === 'file:') return location.href.split('?')[0].split('#')[0];
    return location.origin + location.pathname.replace(/[^/]*$/, '');
  }

  function linkFor(c) { return `${base()}t.html?c=${c}`; }

  function readCode() {
    const q = new URLSearchParams(location.search);
    const c = (q.get('c') || q.get('d') || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    return c.length >= 4 ? c : null;
  }

  async function send(c, payload, opts) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), (opts && opts.timeout) || 12000);
    try {
      const res = await fetch(`${NTFY}/${topic(c)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
        keepalive: !!(opts && opts.keepalive)
      });
      if (!res.ok) throw new Error('http ' + res.status);
      return true;
    } catch (e) {
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  function stream(c, onEvent, onState) {
    let src = null;
    try {
      src = new EventSource(`${NTFY}/${topic(c)}/sse?since=${CACHE}`);
    } catch (e) {
      onState && onState('error');
      return { close() {} };
    }
    src.addEventListener('open', () => onState && onState('open'));
    src.addEventListener('error', () => onState && onState('error'));
    src.addEventListener('message', ev => {
      let env;
      try { env = JSON.parse(ev.data); } catch (e) { return; }
      if (!env || env.event !== 'message' || !env.message) return;
      let body;
      try { body = JSON.parse(env.message); } catch (e) { return; }
      body._t = (env.time ? env.time * 1000 : Date.now());
      body._id = env.id;
      onEvent(body);
    });
    return { close() { src.close(); } };
  }

  async function history(c) {
    const res = await fetch(`${NTFY}/${topic(c)}/json?poll=1&since=${CACHE}`);
    if (!res.ok) return [];
    const text = await res.text();
    return text.trim().split('\n').filter(Boolean).map(line => {
      try {
        const env = JSON.parse(line);
        const body = JSON.parse(env.message);
        body._t = (env.time || 0) * 1000;
        body._id = env.id;
        return body;
      } catch (e) { return null; }
    }).filter(Boolean);
  }

  function fmt(n, d) {
    if (n == null || Number.isNaN(n)) return '—';
    return Number(n).toLocaleString('en-GB', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }

  function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 3) return 'now';
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm ' + (s % 60) + 's';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h ' + (m % 60) + 'm';
    return Math.floor(h / 24) + 'd';
  }

  function dist(a, b) {
    const R = 6371000, rad = d => d * Math.PI / 180;
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lng - a.lng);
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  function distLabel(m) {
    if (m < 1000) return Math.round(m / 5) * 5 + ' m';
    return (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km';
  }

  function toast(msg, ms) {
    const el = document.querySelector('[data-toast]');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('is-on'));
    clearTimeout(toast._t);
    toast._t = setTimeout(() => {
      el.classList.remove('is-on');
      setTimeout(() => { el.hidden = true; }, 200);
    }, ms || 2200);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('Copied'); } catch (e2) { toast('Copy failed'); }
      ta.remove();
    }
  }

  /* map helpers */
  function map(el, opts) {
    if (!el || typeof L === 'undefined') return null;
    const m = L.map(el, {
      zoomControl: !(opts && opts.noZoom),
      attributionControl: true,
      zoomSnap: .5,
      worldCopyJump: true
    }).setView([48.8566, 2.3522], 12);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      subdomains: 'abcd', maxZoom: 20,
      attribution: '&copy; OpenStreetMap &copy; CARTO'
    }).addTo(m);
    return m;
  }

  function pin() { return L.divIcon({ className: '', html: '<div class="lp-dot"></div>', iconSize: [14, 14], iconAnchor: [7, 7] }); }
  function mePin() { return L.divIcon({ className: '', html: '<div class="lp-me"></div>', iconSize: [10, 10], iconAnchor: [5, 5] }); }

  /* tiles composited for a PDF page */
  const tiles = new Map();
  function tile(z, x, y) {
    const k = z + '/' + x + '/' + y;
    if (tiles.has(k)) return tiles.get(k);
    const p = fetch(`https://a.basemaps.cartocdn.com/dark_all/${z}/${x}/${y}.png`, { mode: 'cors' })
      .then(r => r.ok ? r.blob() : Promise.reject())
      .then(b => new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = rej;
        img.src = URL.createObjectURL(b);
      }))
      .catch(() => null);
    tiles.set(k, p);
    return p;
  }

  async function snapshot(lat, lng, zoom, w, h) {
    const world = 256 * 2 ** zoom;
    const px = (lng + 180) / 360 * world;
    const s = Math.sin(lat * Math.PI / 180);
    const py = (.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world;
    const left = px - w / 2, top = py - h / 2;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#101010'; ctx.fillRect(0, 0, w, h);
    const max = 2 ** zoom;
    const jobs = [];
    for (let x = Math.floor(left / 256); x <= Math.floor((left + w) / 256); x++) {
      for (let y = Math.floor(top / 256); y <= Math.floor((top + h) / 256); y++) {
        if (y < 0 || y >= max) continue;
        const wx = ((x % max) + max) % max;
        jobs.push(tile(zoom, wx, y).then(img => {
          if (img) ctx.drawImage(img, x * 256 - left, y * 256 - top);
        }));
      }
    }
    await Promise.all(jobs);
    const cx = w / 2, cy = h / 2;
    ctx.beginPath(); ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(177,18,38,.22)'; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#b11226'; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = '#0a0a0a'; ctx.stroke();
    return cv;
  }

  /* reverse geocode */
  const places = new Map();
  function place(lat, lng) {
    const k = lat.toFixed(2) + ',' + lng.toFixed(2);
    if (places.has(k)) return places.get(k);
    const p = fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`)
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d) return '';
        return [...new Set([d.locality || d.city, d.principalSubdivision, d.countryName].filter(Boolean))].join(', ');
      })
      .catch(() => '');
    places.set(k, p);
    return p;
  }

  global.Trace = { code, linkFor, readCode, send, stream, history, fmt, ago, dist, distLabel, toast, copy, map, pin, mePin, snapshot, place, base };
})(window);
