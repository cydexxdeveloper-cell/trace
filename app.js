/* LivePin: live location over a link.
   Transport: ntfy.sh public topics (SSE). No account, no server of our own.
   Position: browser Geolocation API. Map: Leaflet + CARTO dark tiles.
   PDF: jsPDF, with a real map snapshot composed from CARTO tiles. */

(() => {
  'use strict';

  const NTFY = 'https://ntfy.sh';
  const TOPIC_PREFIX = 'livepin-';
  const CACHE_WINDOW = '12h';          // ntfy keeps messages ~12h; we match that claim
  // ntfy.sh allows 250 messages per visitor per day, so the cadence is tuned to
  // stay inside it for a normal journey: ~8s while moving, 30s while still.
  const HEARTBEAT_MS = 30000;          // a fix every 30s even when standing still
  const MIN_SEND_MS = 8000;            // at most one send per 8s
  const MOVE_M = 15;                   // or sooner, if you moved this far
  const TRAIL_MAX = 80;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const fmt = (n, d = 0) => Number(n).toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });

  /* ---------- tiny utilities ---------- */

  function toast(msg) {
    const el = $('[data-toast]');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('is-on'));
    clearTimeout(toast._t);
    toast._t = setTimeout(() => {
      el.classList.remove('is-on');
      setTimeout(() => { el.hidden = true; }, 220);
    }, 2200);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied to the clipboard');
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('Copied to the clipboard'); }
      catch { toast('Copy it from the field'); }
      ta.remove();
    }
  }

  const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  function newCode(len = 6) {
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, b => ALPHABET[b % ALPHABET.length]).join('');
  }

  function baseUrl() {
    return location.origin === 'null'
      ? location.href.split('?')[0].split('#')[0]
      : location.origin + location.pathname;
  }

  function linkFor(code) {
    return `${baseUrl()}?w=${code}`;
  }

  function readCode() {
    const p = new URLSearchParams(location.search);
    let c = p.get('w') || p.get('c');
    if (!c && location.hash.length > 1) {
      const h = new URLSearchParams(location.hash.slice(1));
      c = h.get('w');
    }
    if (!c) return null;
    c = c.trim().toUpperCase().replace(/[^0-9A-Z]/g, '');
    return c.length >= 4 ? c : null;
  }

  function codeFromInput(value) {
    const v = value.trim();
    if (!v) return null;
    try {
      const u = new URL(v.includes('://') ? v : `https://x/?w=${v}`);
      const q = u.searchParams.get('w') || u.searchParams.get('c');
      if (q) return q.toUpperCase().replace(/[^0-9A-Z]/g, '');
      const last = u.pathname.split('/').filter(Boolean).pop();
      if (last) return last.toUpperCase().replace(/[^0-9A-Z]/g, '');
    } catch { /* fall through */ }
    return v.toUpperCase().replace(/[^0-9A-Z]/g, '') || null;
  }

  function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 5) return 'just now';
    if (s < 60) return `${s} s ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h} h ${m % 60} min ago`;
    return `${Math.floor(h / 24)} d ago`;
  }

  function distanceM(a, b) {
    const R = 6371000;
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLon = toRad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  function distanceLabel(m) {
    if (m < 1000) return `${fmt(Math.round(m / 5) * 5)} m`;
    if (m < 10000) return `${fmt(m / 1000, 1)} km`;
    return `${fmt(m / 1000, 0)} km`;
  }

  /* ---------- QR ---------- */

  function makeQR(container, text, size) {
    if (!container) return null;
    container.innerHTML = '';
    if (typeof QRCode === 'undefined') {
      container.textContent = 'QR';
      return null;
    }
    try {
      new QRCode(container, {
        text,
        width: size,
        height: size,
        colorDark: '#0a0a0a',
        colorLight: '#ffffff',
        correctLevel: QRCode.CorrectLevel.M
      });
    } catch { return null; }
    return container.querySelector('canvas');
  }

  /* ---------- transport ---------- */

  function topicFor(code) {
    return TOPIC_PREFIX + code.toLowerCase();
  }

  async function publish(code, payload) {
    const res = await fetch(`${NTFY}/${topicFor(code)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`ntfy ${res.status}`);
    return res;
  }

  // When the daily budget runs out, publish() fails; we back off rather than
  // hammering the endpoint, and say so in the status line.
  let failures = 0;
  function publishWithBackoff(code, payload) {
    if (failures > 3) return Promise.resolve(false);
    return publish(code, payload).then(() => { failures = 0; return true; })
      .catch(() => { failures++; return false; });
  }

  function subscribe(code, onFix, onState) {
    const url = `${NTFY}/${topicFor(code)}/sse?since=${CACHE_WINDOW}`;
    let src;
    try {
      src = new EventSource(url);
    } catch {
      onState && onState('error');
      return { close() {} };
    }
    src.addEventListener('open', () => onState && onState('open'));
    src.addEventListener('error', () => onState && onState('error'));
    src.addEventListener('message', ev => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (!m || m.event !== 'message' || !m.message) return;
      let d;
      try { d = JSON.parse(m.message); } catch { return; }
      if (d && d.stop) { onFix({ stopped: true, ts: m.time ? m.time * 1000 : Date.now() }); return; }
      if (typeof d.la === 'number' && typeof d.lo === 'number') {
        onFix({
          lat: d.la, lng: d.lo,
          acc: typeof d.ac === 'number' ? d.ac : null,
          name: typeof d.n === 'string' ? d.n.slice(0, 24) : '',
          ts: typeof d.ts === 'number' ? d.ts : (m.time ? m.time * 1000 : Date.now())
        });
      }
    });
    return { close() { src.close(); } };
  }

  /* ---------- maps ---------- */

  function makeMap(el) {
    if (!el || typeof L === 'undefined') return null;
    const map = L.map(el, {
      zoomControl: true,
      attributionControl: true,
      zoomSnap: 0.5,
      worldCopyJump: true
    }).setView([48.8566, 2.3522], 13);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      subdomains: 'abcd',
      maxZoom: 20,
      attribution: '&copy; OpenStreetMap &copy; CARTO'
    }).addTo(map);
    return map;
  }

  function pinIcon() {
    return L.divIcon({ className: '', html: '<div class="lp-dot"></div>', iconSize: [16, 16], iconAnchor: [8, 8] });
  }
  function meIcon() {
    return L.divIcon({ className: '', html: '<div class="lp-me"></div>', iconSize: [12, 12], iconAnchor: [6, 6] });
  }

  /* static map snapshot for the PDF: compose CARTO tiles on a canvas */
  const tileCache = new Map();
  function loadTile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (tileCache.has(key)) return tileCache.get(key);
    const p = fetch(`https://a.basemaps.cartocdn.com/dark_all/${z}/${x}/${y}.png`, { mode: 'cors' })
      .then(r => (r.ok ? r.blob() : Promise.reject(new Error('tile'))))
      .then(b => new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = rej;
        img.src = URL.createObjectURL(b);
      }))
      .catch(() => null);
    tileCache.set(key, p);
    return p;
  }

  async function staticMap(lat, lng, zoom, w, h) {
    const world = 256 * 2 ** zoom;
    const px = (lng + 180) / 360 * world;
    const s = Math.sin(lat * Math.PI / 180);
    const py = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world;
    const left = px - w / 2;
    const top = py - h / 2;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#101010';
    ctx.fillRect(0, 0, w, h);

    const x0 = Math.floor(left / 256), x1 = Math.floor((left + w) / 256);
    const y0 = Math.floor(top / 256), y1 = Math.floor((top + h) / 256);
    const max = 2 ** zoom;
    const jobs = [];
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        if (y < 0 || y >= max) continue;
        const wx = ((x % max) + max) % max;
        jobs.push(loadTile(zoom, wx, y).then(img => {
          if (img) ctx.drawImage(img, x * 256 - left, y * 256 - top);
        }));
      }
    }
    await Promise.all(jobs);

    // marker
    const cx = w / 2, cy = h / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 26, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(177,18,38,.20)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#b11226';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#0a0a0a';
    ctx.stroke();
    return canvas;
  }

  /* ---------- geocoding ---------- */

  const geoCache = new Map();
  async function placeName(lat, lng) {
    const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
    if (geoCache.has(key)) return geoCache.get(key);
    const p = fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (!d) return '';
        const parts = [d.locality || d.city, d.principalSubdivision, d.countryName].filter(Boolean);
        return [...new Set(parts)].join(', ');
      })
      .catch(() => '');
    geoCache.set(key, p);
    return p;
  }

  /* ---------- landing page ---------- */

  function initLanding() {
    const url = baseUrl();
    const heroLink = $('[data-hero-link]');
    if (heroLink) heroLink.textContent = url.replace(/^https?:\/\//, '');
    makeQR($('[data-hero-qr]'), url, 180);

    const wa = $('[data-hero-wa]');
    if (wa) {
      wa.addEventListener('click', () => {
        const text = `Open this on the phone you carry, then create your live location link:\n${url}`;
        window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
      });
    }
    const cp = $('[data-hero-copy]');
    if (cp) cp.addEventListener('click', () => copy(url));

    $$('[data-create]').forEach(a => a.addEventListener('click', ev => {
      ev.preventDefault();
      startSharing();
    }));

    const openBtn = $('[data-open-link]');
    const openForm = $('[data-open-form]');
    if (openBtn && openForm) {
      openBtn.addEventListener('click', () => {
        const show = openForm.hidden;
        openForm.hidden = !show;
        if (show) $('#open-code').focus();
      });
      openForm.addEventListener('submit', ev => {
        ev.preventDefault();
        const code = codeFromInput($('#open-code').value);
        if (!code) { toast('Paste the link or the code'); return; }
        location.href = linkFor(code);
      });
    }

    // hero map: a real map, centred on the visitor's rough area when we can get it
    const heroMap = makeMap($('#hero-map'));
    if (heroMap) {
      heroMap.dragging.disable();
      heroMap.scrollWheelZoom.disable();
      heroMap.doubleClickZoom.disable();
      heroMap.zoomControl.remove();
      heroMap.attributionControl.remove();
      fetch('https://ipwho.is/').then(r => r.ok ? r.json() : null).then(d => {
        if (d && d.success && d.latitude) heroMap.setView([d.latitude, d.longitude], 13, { animate: false });
      }).catch(() => {});
    }

    // the "what they see" panel map
    const panelMap = makeMap($('#panel-map'));
    if (panelMap) {
      panelMap.dragging.disable();
      panelMap.scrollWheelZoom.disable();
      panelMap.doubleClickZoom.disable();
      panelMap.zoomControl.remove();
      panelMap.attributionControl.remove();
      panelMap.setView([52.5035, 13.4199], 15, { animate: false });
      L.polyline([[52.5008, 13.4113], [52.5021, 13.4141], [52.5015, 13.4168], [52.5035, 13.4199]], {
        color: '#b11226', weight: 2, opacity: .8
      }).addTo(panelMap);
      L.marker([52.5035, 13.4199], { icon: pinIcon() }).addTo(panelMap);
    }

    // one moving picture: the night avenue clip, started when it is seen
    const vid = $('.world-video video');
    if (vid) {
      if ('IntersectionObserver' in window) {
        const vio = new IntersectionObserver(es => {
          es.forEach(e => {
            if (e.isIntersecting) { vid.play().catch(() => {}); vio.unobserve(vid); }
          });
        }, { threshold: 0.3 });
        vio.observe(vid);
      } else {
        vid.play().catch(() => {});
      }
    }

    revealOnScroll();
    crossfade();
  }

  /* ---------- reveal + crossfade (the signature move) ---------- */

  function revealOnScroll() {
    if (!('IntersectionObserver' in window)) return;
    const targets = [
      ...$$('.hero-copy > *'),
      ...$$('.world-head > *'),
      ...$$('.world-pair > *'),
      ...$$('.note'),
      ...$$('.faq-head > *'),
      ...$$('.faq-list details'),
      ...$$('.field-title, .field-art, .clause, .clause-sub')
    ];
    targets.forEach((el, i) => {
      el.style.transitionDelay = `${Math.min(i % 4, 3) * 70}ms`;
      el.setAttribute('data-reveal', '');
    });
    const io = new IntersectionObserver(entries => {
      entries.forEach(e => {
        if (e.isIntersecting) {
          e.target.classList.add('is-in');
          io.unobserve(e.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.06 });
    targets.forEach(el => io.observe(el));
    // anything already on screen should not wait
    requestAnimationFrame(() => {
      targets.forEach(el => {
        const r = el.getBoundingClientRect();
        if (r.top < innerHeight * 0.92) el.classList.add('is-in');
      });
    });
  }

  function crossfade() {
    const imgs = $$('[data-crossfade]');
    const cap = $('[data-world-caption]');
    const idx = $('[data-world-index]');
    if (imgs.length < 2) return;
    const captions = [
      'Berlin, 23:40. One link, and the person waiting knows the bus was late.',
      'The last stretch of road. Nobody has to call to ask how far.',
      'The walk from the stop to the door, watched until the key turns.'
    ];
    let i = 0;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;
    setInterval(() => {
      if (document.hidden) return;
      imgs[i].classList.remove('is-on');
      i = (i + 1) % imgs.length;
      imgs[i].classList.add('is-on');
      if (cap) cap.textContent = captions[i] || captions[0];
      if (idx) idx.textContent = String(i + 1);
    }, 6000);
  }

  /* ---------- share view (sender) ---------- */

  let sender = null;

  function startSharing() {
    const code = newCode();
    const url = linkFor(code);
    try { history.replaceState(null, '', url); } catch { /* file:// */ }
    try { sessionStorage.setItem('livepin:mine', code); } catch { /* private mode */ }
    openShare(code);
  }

  function openShare(code) {
    $('#site').hidden = true;
    $('#footer').hidden = true;
    $('#watch').hidden = true;
    $('#share').hidden = false;
    $('#watch').setAttribute('hidden', '');
    window.scrollTo(0, 0);
    document.body.classList.add('in-app');

    const url = linkFor(code);
    $$('[data-code]').forEach(el => el.textContent = code);
    const linkInput = $('[data-share-link]');
    if (linkInput) linkInput.value = url;
    const openA = $('[data-share-open]');
    if (openA) openA.href = url;
    makeQR($('[data-share-qr]'), url, 220);

    const wa = $('[data-share-wa]');
    const nameInput = $('#sender-name');
    const buildWa = () => {
      const name = (nameInput && nameInput.value.trim()) || 'I';
      const text = `${name === 'I' ? "I'm" : `${name} is`} sharing a live location. Open this to see where ${name === 'I' ? 'I am' : 'they are'} on a map:\n${url}`;
      wa.href = `https://wa.me/?text=${encodeURIComponent(text)}`;
    };
    buildWa();
    if (nameInput) {
      nameInput.addEventListener('input', () => {
        localStorage.setItem('livepin:name', nameInput.value);
        buildWa();
      });
      const saved = localStorage.getItem('livepin:name');
      if (saved) { nameInput.value = saved; buildWa(); }
    }

    $('[data-share-copy]')?.addEventListener('click', () => copy(url));
    $('[data-share-pdf]')?.addEventListener('click', () => {
      if (!sender || !sender.last) { toast('Waiting for your first position'); return; }
      exportPdf(sender.last, code, (nameInput && nameInput.value.trim()) || 'Live location');
    });
    $('[data-share-stop]')?.addEventListener('click', () => {
      if (sender) sender.stop();
      toast('Sharing stopped');
    });

    const map = makeMap($('#share-map'));
    sender = createSender(code, map);
    sender.start();
  }

  function createSender(code, map) {
    const state = {
      last: null,
      lastSent: 0,
      watchId: null,
      marker: null,
      accuracy: null,
      timer: null,
      stopped: false
    };

    const dot = $('[data-share-dot]');
    const status = $('[data-share-status]');
    const sub = $('[data-share-sub]');
    const coords = $('[data-share-coords]');

    function setStatus(kind, text, note) {
      if (dot) dot.className = 'dot ' + (kind === 'live' ? 'dot-live' : kind === 'warn' ? 'dot-warn' : 'dot-off');
      if (status) status.textContent = text;
      if (sub && note) sub.textContent = note;
    }

    function draw(pos) {
      if (!map) return;
      const ll = [pos.lat, pos.lng];
      if (!state.marker) {
        state.marker = L.marker(ll, { icon: pinIcon() }).addTo(map);
        map.setView(ll, 16);
      } else {
        state.marker.setLatLng(ll);
      }
      if (!state.accuracy) {
        state.accuracy = L.circle(ll, {
          radius: pos.acc || 30,
          color: '#b11226', weight: 1, opacity: 0.6,
          fillColor: '#b11226', fillOpacity: 0.10
        }).addTo(map);
      } else {
        state.accuracy.setLatLng(ll).setRadius(pos.acc || 30);
      }
    }

    function maybeSend(pos, force) {
      const now = Date.now();
      if (!force && now - state.lastSent < MIN_SEND_MS) return;
      // compare against the last position we actually published, not the one just stored
      const moved = !state.lastSentAt || distanceM(state.lastSentAt, pos) > MOVE_M;
      const due = now - state.lastSent >= HEARTBEAT_MS;
      if (!force && !moved && !due) return;
      state.lastSentAt = { lat: pos.lat, lng: pos.lng };

      const payload = {
        la: +pos.lat.toFixed(6),
        lo: +pos.lng.toFixed(6),
        ac: pos.acc ? Math.round(pos.acc) : null,
        ts: now,
        n: (($('#sender-name') && $('#sender-name').value.trim()) || '').slice(0, 24)
      };
      state.lastSent = now;
      publishWithBackoff(code, payload).then(ok => { if (!ok) setStatus('warn', 'Sharing, with a slow link', 'The position is being retried. Keep the page open.'); });
    }

    function onPosition(p) {
      if (state.stopped) return;
      const pos = {
        lat: p.coords.latitude,
        lng: p.coords.longitude,
        acc: p.coords.accuracy,
        ts: Date.now(),
        name: (($('#sender-name') && $('#sender-name').value.trim()) || '').slice(0, 24)
      };
      state.last = pos;
      draw(pos);
      setStatus('live', 'Sharing your location', 'The page is open, so it keeps sending. Leave it in a tab.');
      if (coords) {
        coords.textContent = `${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`;
        placeName(pos.lat, pos.lng).then(name => {
          if (name) coords.textContent = `${name} · ${pos.lat.toFixed(4)}, ${pos.lng.toFixed(4)}`;
        });
      }
      maybeSend(pos, !state.lastSent);
    }

    function onError(err) {
      const map = {
        1: ['warn', 'Location is blocked', 'Allow location for this site in your browser settings, then reload the page.'],
        2: ['warn', 'No position yet', 'The phone cannot see a satellite or network fix. Step outside and wait a moment.'],
        3: ['warn', 'Still waiting for a fix', 'This is taking longer than usual. Keep the page open.']
      };
      const [k, t, n] = map[err.code] || ['warn', 'Location problem', String(err.message || '')];
      setStatus(k, t, n);
    }

    return {
      get last() { return state.last; },
      start() {
        if (!('geolocation' in navigator)) {
          setStatus('warn', 'This browser has no location', 'Try Chrome on Android or Safari on iPhone.');
          return;
        }
        setStatus('warn', 'Waiting for location…', 'Allow location when your phone asks. It takes a second.');
        state.watchId = navigator.geolocation.watchPosition(onPosition, onError, {
          enableHighAccuracy: true,
          maximumAge: 4000,
          timeout: 20000
        });
        // keep sending while the position is unchanged
        state.timer = setInterval(() => {
          if (state.last && !state.stopped) maybeSend(state.last, false);
        }, 6000);
      },
      stop() {
        state.stopped = true;
        if (state.watchId != null) navigator.geolocation.clearWatch(state.watchId);
        clearInterval(state.timer);
        publish(code, { stop: true, ts: Date.now() }).catch(() => {});
        setStatus('off', 'Sharing stopped', 'The map holds your last position for twelve hours, then it is gone.');
      }
    };
  }

  /* ---------- watch view (receiver) ---------- */

  function openWatch(code) {
    $('#site').hidden = true;
    $('#footer').hidden = true;
    $('#share').hidden = true;
    $('#watch').hidden = false;
    window.scrollTo(0, 0);
    document.body.classList.add('in-app');

    const map = makeMap($('#watch-map'));
    const markerIcon = pinIcon();

    let marker = null;
    let accCircle = null;
    let meMarker = null;
    let follow = true;
    let last = null;
    let trail = [];
    let line = null;
    let me = null;
    let geoTried = false;

    const dot = $('[data-watch-dot]');
    const status = $('[data-watch-status]');
    const title = $('[data-watch-title]');
    const coords = $('[data-watch-coords]');
    const ageEl = $('[data-watch-age]');
    const timeEl = $('[data-watch-time]');
    const accEl = $('[data-watch-acc]');
    const distEl = $('[data-watch-dist]');
    const trailEl = $('[data-watch-trail]');
    const mapsA = $('[data-watch-maps]');
    const empty = $('[data-watch-empty]');

    function setStatus(kind, text) {
      if (dot) dot.className = 'dot ' + (kind === 'live' ? 'dot-live' : kind === 'warn' ? 'dot-warn' : 'dot-off');
      if (status) status.textContent = text;
    }

    function setMe(pos) {
      me = pos;
      if (!map) return;
      if (!meMarker) meMarker = L.marker([pos.lat, pos.lng], { icon: meIcon() }).addTo(map);
      else meMarker.setLatLng([pos.lat, pos.lng]);
      renderDistance();
    }

    function renderDistance() {
      if (!distEl) return;
      if (!me || !last) { distEl.textContent = '–'; return; }
      distEl.textContent = distanceLabel(distanceM(me, last));
    }

    function render() {
      if (!last || last.stopped) return;
      const now = Date.now();
      if (ageEl) ageEl.textContent = ago(now - last.ts);
      if (timeEl) timeEl.textContent = new Date(last.ts).toLocaleString();
      if (accEl) accEl.textContent = last.acc ? `± ${Math.round(last.acc)} m` : '—';
      if (title && last.name) title.textContent = last.name;
      if (mapsA) mapsA.href = `https://www.google.com/maps/search/?api=1&query=${last.lat},${last.lng}`;
      renderDistance();
      if (trail.length > 1) {
        const d = trail.reduce((sum, p, i) => (i ? sum + distanceM(trail[i - 1], p) : 0), 0);
        if (trailEl) trailEl.textContent = distanceLabel(d);
      } else if (trailEl) {
        trailEl.textContent = '–';
      }
    }

    function onFix(fix) {
      if (fix.stopped) {
        setStatus('off', 'Sharing stopped');
        if (empty) empty.textContent = 'The sender stopped sharing. This map keeps their last position for twelve hours.';
        return;
      }
      last = fix;
      trail.push({ lat: fix.lat, lng: fix.lng });
      if (trail.length > TRAIL_MAX) trail.shift();
      if (empty) empty.hidden = true;
      setStatus('live', `${fix.name ? fix.name + ' is' : 'They are'} sharing now`);

      if (map) {
        const ll = [fix.lat, fix.lng];
        if (!marker) {
          marker = L.marker(ll, { icon: markerIcon }).addTo(map);
          map.setView(ll, 16);
        } else marker.setLatLng(ll);
        if (!accCircle) {
          accCircle = L.circle(ll, {
            radius: fix.acc || 30, color: '#b11226', weight: 1, opacity: .55,
            fillColor: '#b11226', fillOpacity: .10
          }).addTo(map);
        } else accCircle.setLatLng(ll).setRadius(fix.acc || 30);

        if (!line) {
          line = L.polyline(trail, { color: '#b11226', weight: 2, opacity: .8 }).addTo(map);
        } else {
          line.setLatLngs(trail);
        }
        if (follow) map.panTo(ll, { animate: true, duration: .6 });
      }

      if (coords) {
        coords.textContent = `${fix.lat.toFixed(5)}, ${fix.lng.toFixed(5)}`;
        placeName(fix.lat, fix.lng).then(name => {
          if (name) coords.textContent = `${name} · ${fix.lat.toFixed(4)}, ${fix.lng.toFixed(4)}`;
        });
      }
      render();
    }

    subscribe(code, onFix, state => {
      if (state === 'error') setStatus('warn', 'Reconnecting…');
    });

    if (map) {
      map.on('dragstart', () => {
        follow = false;
        const b = $('[data-watch-follow]');
        if (b) { b.setAttribute('aria-pressed', 'false'); b.textContent = 'Follow'; }
      });
    }

    $('[data-watch-follow]')?.addEventListener('click', ev => {
      follow = !follow;
      ev.currentTarget.setAttribute('aria-pressed', String(follow));
      ev.currentTarget.textContent = follow ? 'Follow' : 'Follow off';
      if (follow && last && map) map.setView([last.lat, last.lng], Math.max(map.getZoom(), 15));
    });

    $('[data-watch-me]')?.addEventListener('click', () => {
      geoTried = true;
      navigator.geolocation.getCurrentPosition(
        p => setMe({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => toast('Could not get your location'),
        { enableHighAccuracy: true, timeout: 15000 }
      );
    });

    $('[data-watch-pdf]')?.addEventListener('click', () => {
      if (!last) { toast('Waiting for the first position'); return; }
      exportPdf(last, code, last.name || 'Live location');
    });

    // ticking clock for "x seconds ago"
    setInterval(render, 1000);

    // if the sender allowed location on this device too, offer the distance straight away
    if ('geolocation' in navigator && !geoTried) {
      navigator.geolocation.getCurrentPosition(
        p => setMe({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => {},
        { maximumAge: 60000, timeout: 8000 }
      );
    }

    setStatus('warn', 'Connecting…');
    if (empty) empty.hidden = false;

    setTimeout(() => {
      if (!last) setStatus('warn', 'Waiting for the sender to allow location');
    }, 4000);
  }

  /* ---------- PDF ---------- */

  async function exportPdf(fix, code, name) {
    const jsPDFCtor = window.jspdf && window.jspdf.jsPDF;
    if (!jsPDFCtor) { toast('The PDF library did not load'); return; }
    if (!fix || typeof fix.lat !== 'number' || typeof fix.lng !== 'number') { toast('No position yet'); return; }
    if (!Number.isFinite(fix.ts)) fix = { ...fix, ts: Date.now() };
    toast('Building the PDF…');

    const doc = new jsPDFCtor({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    const W = 210;
    const pad = 18;

    doc.setFillColor(10, 10, 10);
    doc.rect(0, 0, W, 297, 'F');
    doc.setTextColor(239, 239, 239);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    doc.text('LIVEPIN', pad, 22);
    doc.setTextColor(154, 154, 154);
    doc.setFontSize(9);
    doc.text('A live location, saved at a moment in time', pad, 28);

    doc.setTextColor(239, 239, 239);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(26);
    doc.text(String(name).slice(0, 34), pad, 48);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(154, 154, 154);
    doc.text(new Date(fix.ts).toLocaleString(), pad, 56);

    // map snapshot
    let mapImg = null;
    try {
      const canvas = await staticMap(fix.lat, fix.lng, 15, 1000, 620);
      mapImg = canvas.toDataURL('image/jpeg', 0.88);
    } catch { /* no map, still a valid document */ }

    const mapW = W - pad * 2;
    const mapH = mapW * 0.62;
    if (mapImg) {
      doc.addImage(mapImg, 'JPEG', pad, 66, mapW, mapH);
    } else {
      doc.setFillColor(21, 21, 21);
      doc.rect(pad, 66, mapW, mapH, 'F');
      doc.setTextColor(154, 154, 154);
      doc.setFontSize(10);
      doc.text('Map unavailable offline', pad + 8, 66 + mapH / 2);
    }

    // figures
    const y = 66 + mapH + 16;
    doc.setDrawColor(50, 50, 50);
    doc.setLineWidth(0.2);
    doc.line(pad, y - 6, W - pad, y - 6);

    const rows = [
      ['Latitude', fix.lat.toFixed(6)],
      ['Longitude', fix.lng.toFixed(6)],
      ['Accuracy', fix.acc ? `± ${Math.round(fix.acc)} m` : 'not reported'],
      ['Captured', new Date(fix.ts).toISOString()],
      ['Live link', linkFor(code)]
    ];
    let ry = y + 2;
    doc.setFontSize(10);
    rows.forEach(([k, v]) => {
      doc.setTextColor(154, 154, 154);
      doc.setFont('helvetica', 'normal');
      doc.text(k, pad, ry);
      doc.setTextColor(239, 239, 239);
      doc.setFont('helvetica', 'bold');
      doc.text(String(v), pad + 34, ry);
      ry += 8;
    });

    // QR to the live link
    let qrCanvas = null;
    try {
      const holder = document.createElement('div');
      holder.style.position = 'fixed';
      holder.style.left = '-9999px';
      document.body.appendChild(holder);
      qrCanvas = makeQR(holder, linkFor(code), 300);
      if (qrCanvas) {
        doc.setFillColor(255, 255, 255);
        doc.rect(W - pad - 38, y - 2, 38, 38, 'F');
        doc.addImage(qrCanvas.toDataURL('image/png'), 'PNG', W - pad - 36, y, 34, 34);
      }
      holder.remove();
    } catch { /* skip */ }

    doc.setFontSize(8);
    doc.setTextColor(120, 120, 120);
    doc.setFont('helvetica', 'normal');
    doc.text('Position reported by the sender\'s device. Accuracy is the radius of that fix, not a guarantee.', pad, 276);
    doc.text('Map © OpenStreetMap contributors, © CARTO.', pad, 282);

    doc.save(`livepin-${code}-${new Date(fix.ts).toISOString().slice(0, 16).replace(/[:T]/g, '')}.pdf`);
    toast('PDF saved');
  }

  /* ---------- boot ---------- */

  function boot() {
    const code = readCode();
    if (code) {
      // if this device created the link, a reload should resume sending, not watching
      let mine = null;
      try { mine = sessionStorage.getItem('livepin:mine'); } catch { /* private mode */ }
      if (mine === code) openShare(code);
      else openWatch(code);
    } else {
      initLanding();
    }
    // let the app views size their maps after fonts settle
    window.addEventListener('load', () => {
      $$('.map').forEach(el => {
        const m = el._leaflet_map;
        if (m) m.invalidateSize();
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
