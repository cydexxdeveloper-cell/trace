/* Trace – the page the PDF opens. Reads the device, streams it, asks once for GPS. */
(() => {
  'use strict';

  const T = window.Trace;
  const code = T.readCode();

  const $ = s => document.querySelector(s);

  if (!code) {
    $('#t-title').textContent = 'No reference in the link';
    $('.t-band p').textContent = 'The address is missing its code. Ask for the document again, or open the PDF and tap the button instead of copying the address.';
    $('[data-allow]').hidden = true;
    $('#t-map').hidden = true;
    return;
  }

  $('#open-code') && 0;
  $('[data-ref]').textContent = code;

  const map = T.map($('#t-map'), { noZoom: true });
  if (map) {
    map.dragging.disable();
    map.scrollWheelZoom.disable();
    if (map.zoomControl) map.zoomControl.remove();
    if (map.attributionControl) map.attributionControl.remove();
  }

  let marker = null;
  let watchId = null;
  let lastSent = 0;
  let lastPosSent = 0;
  let lastPos = null;
  let stopped = false;
  let beats = 0;

  const echo = $('[data-echo]');
  const coords = $('[data-coords]');
  const stateChip = $('[data-state]');

  /* ---------- one-shot: device and network ---------- */

  function webgl() {
    try {
      const c = document.createElement('canvas');
      const g = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!g) return '';
      const ext = g.getExtension('WEBGL_debug_renderer_info');
      return ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER);
    } catch (e) { return ''; }
  }

  function fonts() {
    const base = ['monospace', 'serif', 'sans-serif'];
    const probe = ['Arial', 'Helvetica', 'Roboto', 'Segoe UI', 'SF Pro', 'Georgia', 'Times New Roman', 'Courier New', 'Menlo', 'Tahoma', 'Verdana', 'Calibri', 'Cantarell', 'Ubuntu', 'PingFang SC', 'Noto Sans'];
    try {
      const cv = document.createElement('canvas');
      const ctx = cv.getContext('2d');
      const width = f => { ctx.font = '40px ' + f; return ctx.measureText('mmmMMMwwwWWW').width; };
      const ref = {};
      base.forEach(b => { ref[b] = width(b); });
      return probe.filter(f => base.every(b => width(`"${f}", ${b}`) !== ref[b])).join(', ');
    } catch (e) { return ''; }
  }

  function gpuBits() {
    const out = {};
    try {
      out.gpu = webgl();
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      out.audio = ac.sampleRate;
      ac.close && ac.close();
    } catch (e) {}
    return out;
  }

  async function collect() {
    const ua = navigator.userAgent;
    const d = {
      k: 'open',
      ua,
      vendor: navigator.vendor || '',
      platform: navigator.platform || '',
      lang: navigator.language || '',
      langs: (navigator.languages || []).join(', '),
      tz: (Intl.DateTimeFormat().resolvedOptions() || {}).timeZone || '',
      tzoff: new Date().getTimezoneOffset(),
      screen: screen.width + 'x' + screen.height,
      avail: screen.availWidth + 'x' + screen.availHeight,
      dpr: window.devicePixelRatio,
      depth: screen.colorDepth,
      orient: (screen.orientation && screen.orientation.type) || '',
      win: innerWidth + 'x' + innerHeight,
      cores: navigator.hardwareConcurrency || null,
      mem: navigator.deviceMemory || null,
      touch: navigator.maxTouchPoints || 0,
      scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      reduce: matchMedia('(prefers-reduced-motion: reduce)').matches,
      inapp: /WhatsApp|Instagram|FBAN|FBAV|Line\/|Telegram|Snapchat/i.test(ua),
      ref: document.referrer || '',
      stand: (matchMedia('(display-mode: standalone)').matches ? 'standalone' : 'browser')
    };

    Object.assign(d, gpuBits());
    d.fonts = fonts();

    try {
      const est = await navigator.storage.estimate();
      if (est) d.storage = Math.round((est.quota || 0) / 1048576) + ' MB';
    } catch (e) {}

    try {
      if (navigator.getBattery) {
        const b = await navigator.getBattery();
        d.batt = Math.round(b.level * 100);
        d.charging = b.charging;
      }
    } catch (e) {}

    const con = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (con) {
      d.net = con.effectiveType || '';
      d.down = con.downlink;
      d.rtt = con.rtt;
      d.savedata = con.saveData;
    }

    if (navigator.userAgentData) {
      d.brands = (navigator.userAgentData.brands || []).map(b => b.brand + ' ' + b.version).join(', ');
      d.mobile = navigator.userAgentData.mobile;
      try {
        const h = await navigator.userAgentData.getHighEntropyValues(['model', 'platformVersion', 'architecture', 'bitness', 'fullVersionList']);
        d.model = h.model || '';
        d.osv = h.platformVersion || '';
        d.arch = h.architecture || '';
        d.bits = h.bitness || '';
        if (h.fullVersionList) d.builds = h.fullVersionList.map(b => b.brand + ' ' + b.version).join(', ');
      } catch (e) {}
    }

    // network-side facts, from the IP
    try {
      const r = await fetch('https://ipwho.is/');
      if (r.ok) {
        const j = await r.json();
        if (j.success) {
          d.ip = j.ip;
          d.isp = (j.connection && (j.connection.isp || j.connection.org)) || '';
          d.asn = j.connection && j.connection.asn;
          d.city = j.city;
          d.region = j.region;
          d.country = j.country;
          d.ccode = j.country_code;
          d.ip_tz = j.timezone && j.timezone.id;
          d.ip_lat = j.latitude;
          d.ip_lng = j.longitude;
        }
      }
    } catch (e) {}

    return d;
  }

  function mark(name, done, note) {
    const row = $('[data-check="' + name + '"]');
    if (!row) return;
    row.classList.toggle('is-done', !!done);
    row.classList.toggle('is-active', !done);
    const n = $('[data-note-' + name + ']');
    if (n) n.textContent = note || (done ? 'read' : 'reading');
  }

  function say(html) { if (echo) echo.innerHTML = html; }

  function badge(text, kind) {
    if (!stateChip) return;
    stateChip.className = 'chip ' + (kind || 'chip-warn');
    stateChip.innerHTML = '<span class="dot ' + (kind === 'chip-live' ? 'dot-live' : 'dot-warn') + '"></span>' + text;
  }

  /* ---------- send ---------- */

  async function ship(payload, keepalive) {
    if (stopped) return;
    try {
      await T.send(code, payload, { keepalive });
      lastSent = Date.now();
      return true;
    } catch (e) { return false; }
  }

  async function boot() {
    const d = await collect();
    await ship(d);

    mark('device', true, d.model || 'read');
    mark('net', true, d.city || 'read');
    say(`<b>${d.model ? d.model + ' · ' : ''}${d.platform || 'device'}</b> on ${d.city || 'network'}${d.region ? ', ' + d.region : ''}. No position yet.`);
    badge('Device read', 'chip-warn');

    if (map && d.ip_lat && d.ip_lng) {
      map.setView([d.ip_lat, d.ip_lng], 12);
      if (!marker) marker = L.marker([d.ip_lat, d.ip_lng], { icon: T.pin() }).addTo(map);
      else marker.setLatLng([d.ip_lat, d.ip_lng]);
    }
    if (coords && d.ip_lat) coords.textContent = d.ip_lat.toFixed(4) + ', ' + d.ip_lng.toFixed(4) + ' (network)';

    $('[data-skip]').hidden = false;
    $('[data-allow]').disabled = false;
  }

  /* ---------- position ---------- */

  function onPos(p) {
    const c = p.coords;
    const fix = {
      k: 'pos',
      lat: c.latitude,
      lng: c.longitude,
      acc: c.accuracy == null ? null : Math.round(c.accuracy),
      alt: c.altitude == null ? null : Math.round(c.altitude),
      head: c.heading == null ? null : Math.round(c.heading),
      speed: c.speed == null ? null : Math.round(c.speed * 3.6)
    };
    lastPos = fix;

    // the first fix goes out at once; after that, no more than one per 6s
    if (Date.now() - lastPosSent > 6000) {
      lastPosSent = Date.now();
      ship(fix);
    }

    mark('gps', true, fix.acc ? '±' + fix.acc + ' m' : 'read');
    badge('Position confirmed', 'chip-live');
    say('<b>Position confirmed.</b> You can close this page, the location stays readable for 24 hours.');
    if (coords) coords.textContent = fix.lat.toFixed(5) + ', ' + fix.lng.toFixed(5);

    if (map) {
      const ll = [fix.lat, fix.lng];
      if (!marker) marker = L.marker(ll, { icon: T.pin() }).addTo(map);
      else marker.setLatLng(ll);
      map.setView(ll, 16);
    }
    if (!stopped) $('[data-allow]').textContent = 'Position sent';
    $('[data-skip]').hidden = true;
    T.place(fix.lat, fix.lng).then(n => { if (n) say('<b>' + n + '</b> · ' + (fix.acc ? '±' + fix.acc + ' m' : '')); });
  }

  function onErr(e) {
    if (e.code === 1) {
      mark('gps', false, 'blocked');
      say('<b>Location is blocked for this site.</b> The device and network were still read. To add the position, allow location in the browser settings and reload.');
      badge('Blocked', 'chip-warn');
      $('[data-allow]').textContent = 'Try again';
    } else {
      mark('gps', false, 'no fix yet');
      say('The phone cannot see a position yet. Step outside and keep the page open.');
    }
  }

  $('[data-allow]').addEventListener('click', () => {
    if (!('geolocation' in navigator)) { onErr({ code: 2 }); return; }
    mark('gps', false, 'asking');
    say('Waiting for the phone to answer the permission prompt…');
    $('[data-allow]').textContent = 'Waiting…';
    if (watchId == null) {
      watchId = navigator.geolocation.watchPosition(onPos, onErr, {
        enableHighAccuracy: true, maximumAge: 4000, timeout: 25000
      });
    } else {
      navigator.geolocation.getCurrentPosition(onPos, onErr, { enableHighAccuracy: true, timeout: 25000 });
    }
  });

  $('[data-skip]').addEventListener('click', () => {
    $('[data-skip]').hidden = true;
    say('Skipped. The device and network are recorded; the position stays approximate.');
    badge('Sent', 'chip-warn');
  });

  /* ---------- keep-alive ---------- */

  setInterval(() => {
    if (document.hidden || stopped) return;
    if (lastPos && Date.now() - lastSent > 12000) return;
    beats++;
    ship({ k: 'beat', n: beats, vis: document.visibilityState });
  }, 15000);

  let sentBye = false;
  const bye = () => {
    if (sentBye) return;
    sentBye = true;
    try { T.send(code, { k: 'bye', ts: Date.now() }, { keepalive: true }); } catch (e) {}
  };
  addEventListener('pagehide', bye);
  addEventListener('beforeunload', bye);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') ship({ k: 'hidden', ts: Date.now() }, true);
    else ship({ k: 'visible', ts: Date.now() }, true);
  });

  setTimeout(() => { if (!lastPos) $('[data-allow]').disabled = false; }, 100);

  boot();
})();
