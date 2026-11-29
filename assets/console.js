/* Trace – console. Holds the dossier, renders the stream, builds the PDF. */
(() => {
  'use strict';

  const T = window.Trace;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const LS = 'trace:dossiers';
  const LS_LAST = 'trace:last';

  let code = null;
  let stream = null;
  let map = null;
  let marker = null;
  let meMarker = null;
  let trail = null;
  let data = {};          // merged field values
  let events = [];        // {t, k, text}
  let firstAt = null;
  let lastAt = null;
  let cover = 'delivery';
  let follow = true;

  /* ---------- storage ---------- */

  function dossiers() {
    try { return JSON.parse(localStorage.getItem(LS) || '{}'); } catch (e) { return {}; }
  }
  function saveDossier(c) {
    const all = dossiers();
    all[c] = all[c] || { created: Date.now() };
    localStorage.setItem(LS, JSON.stringify(all));
    localStorage.setItem(LS_LAST, c);
  }

  /* ---------- formatting ---------- */

  const FMT = {
    model: v => v,
    platform: v => v,
    osv: v => v,
    arch: v => v,
    cores: v => v + ' threads',
    mem: v => v + ' GB',
    touch: v => v === 0 ? 'none (desktop)' : v + ' points',
    batt: v => v + ' %',
    charging: v => v ? 'charging' : 'on battery',
    gpu: v => v,
    audio: v => v + ' Hz',
    ip: v => v,
    isp: v => v,
    asn: v => 'AS' + v,
    city: v => v,
    region: v => v,
    country: v => v,
    net: v => v,
    down: v => v + ' Mb/s',
    rtt: v => v + ' ms',
    screen: v => v,
    avail: v => v,
    dpr: v => v + '×',
    depth: v => v + ' bit',
    orient: v => v,
    win: v => v,
    ua: v => v,
    vendor: v => v,
    lang: v => v,
    tz: v => v,
    inapp: v => v ? 'yes' : 'no',
    stand: v => v,
    scheme: v => v,
    ref: v => v,
    storage: v => v,
    lat: v => Number(v).toFixed(6),
    lng: v => Number(v).toFixed(6),
    acc: v => '± ' + v + ' m',
    fixage: v => v,
    alt: v => v + ' m',
    head: v => v + '°',
    speed: v => v + ' km/h',
    address: v => v,
    fonts: v => v,
    brands: v => v,
    builds: v => v,
    mobile: v => v ? 'yes' : 'no',
    savedata: v => v ? 'on' : 'off'
  };

  function paint(key, raw) {
    $$(`[data-f="${key}"]`).forEach(dd => {
      const has = raw !== undefined && raw !== null && raw !== '';
      const f = FMT[key];
      dd.textContent = has ? (f ? f(raw) : String(raw)) : '–';
      dd.classList.toggle('missing', !has);
    });
    const group = $(`[data-group] [data-f="${key}"]`)?.closest('.group');
    if (group) group.classList.add('is-filled');
  }

  /* ---------- event log ---------- */

  function log(kind, text, t) {
    const at = t || Date.now();
    events.push({ t: at, k: kind, text });
    const box = $('[data-log]');
    if (!box) return;
    box.querySelector('.log-empty')?.remove();
    const row = document.createElement('div');
    row.className = 'log-row is-new';
    row.innerHTML = `<time>${new Date(at).toLocaleTimeString('en-GB')}</time><span>${text}</span>`;
    box.prepend(row);
    while (box.children.length > 60) box.lastElementChild.remove();
    setTimeout(() => row.classList.remove('is-new'), 1400);
    $('[data-events-count]').textContent = events.length + ' events';
    setTimeout(() => $('[data-events-count]').textContent = events.length + ' events', 0);
  }

  function setState(kind, text) {
    const chip = $('[data-state]');
    chip.className = 'chip ' + (kind === 'live' ? 'chip-live' : kind === 'off' ? 'chip-off' : 'chip-warn');
    chip.innerHTML = `<span class="dot ${kind === 'live' ? 'dot-live' : kind === 'off' ? 'dot-off' : 'dot-warn'}"></span>${text}`;
  }

  /* ---------- ingest ---------- */

  const LABELS = {
    open: 'Document opened', pos: 'Position received', beat: 'Page still open',
    bye: 'Page closed', hidden: 'Switched away', visible: 'Came back'
  };

  function ingest(e) {
    const k = e.k;
    if (!k) return;
    const t = e._t || Date.now();
    if (!firstAt) firstAt = t;
    if (t > (lastAt || 0)) lastAt = t;

    const keys = Object.keys(e).filter(x => !x.startsWith('_'));
    keys.forEach(key => {
      if (key === 'k') return;
      data[key] = e[key];
      paint(key, e[key]);
    });

    if (k === 'open') {
      log('open', LABELS.open, t);
      setState('live', 'Open');
      $('[data-place]').textContent = [e.city, e.region, e.country].filter(Boolean).join(', ') || 'Address unknown';
      if (e.ip_lat && e.ip_lng) {
        map.setView([e.ip_lat, e.ip_lng], 12);
        if (!marker) marker = L.marker([e.ip_lat, e.ip_lng], { icon: T.pin() }).addTo(map);
        else marker.setLatLng([e.ip_lat, e.ip_lng]);
      }
      if (!localStorage.getItem('trace:label:' + code) && e.model) {
        $('[data-label]').placeholder = e.model;
      }
    }

    if (k === 'pos') {
      data._posAt = t;
      log('pos', `Position ±${e.acc == null ? '?' : e.acc} m`, t);
      setState('live', 'Tracking');
      const ll = [e.lat, e.lng];
      if (!marker) marker = L.marker(ll, { icon: T.pin() }).addTo(map);
      else marker.setLatLng(ll);
      if (!trail) trail = L.polyline([ll], { color: '#b11226', weight: 2, opacity: .75 }).addTo(map);
      else trail.addLatLng(ll);
      if (follow) map.setView(ll, Math.max(map.getZoom(), 15));
      $('[data-pos]').textContent = 'live';
      $('[data-gps]').className = 'chip chip-live';
      $('[data-gps]').innerHTML = '<span class="dot dot-live"></span>Position';
      $('[data-acc]').textContent = 'accuracy ± ' + (e.acc == null ? '?' : e.acc) + ' m';
      T.place(e.lat, e.lng).then(n => {
        if (!n) return;
        $('[data-place]').textContent = n;
        paint('address', n);
      });
      paint('lat', e.lat); paint('lng', e.lng);
      paint('fixage', 'just now');
    }

    if (k === 'bye') {
      log('bye', LABELS.bye, t);
      setState('off', 'Closed');
      $('[data-gps]').className = 'chip chip-off';
      $('[data-gps]').innerHTML = '<span class="dot dot-off"></span>Last known';
    }

    if (k === 'hidden' || k === 'visible') log(k, LABELS[k], t);

    renderTimes();
  }

  function renderTimes() {
    $('[data-first]').textContent = firstAt ? new Date(firstAt).toLocaleTimeString('en-GB') : '–';
    $('[data-last]').textContent = lastAt ? T.ago(Date.now() - lastAt) + ' ago' : '–';
    $('[data-dwell]').textContent = firstAt && lastAt ? T.ago(Math.max(0, lastAt - firstAt)) : '–';
  }

  /* ---------- dossier lifecycle ---------- */

  function open(c) {
    code = c;
    saveDossier(c);
    data = {}; events = []; firstAt = null; lastAt = null; follow = true;
    try { history.replaceState(null, '', '?d=' + c); } catch (e) {}

    $('[data-empty]').hidden = true;
    $('[data-app]').hidden = false;
    $('[data-ref]').textContent = c;
    $('[data-pdf]').disabled = false;
    setState('off', 'Waiting');
    $('[data-log]').innerHTML = '<p class="log-empty">Waiting for the document to be opened.</p>';

    $$('[data-f]').forEach(dd => { dd.textContent = '–'; dd.classList.add('missing'); });
    $$('.group').forEach(g => g.classList.remove('is-filled'));

    if (!map) {
      map = T.map($('#map'));
      map.on('dragstart', () => { follow = false; });
    }

    const label = localStorage.getItem('trace:label:' + c);
    if (label) $('[data-label]').value = label;
    $('[data-title]').textContent = label || 'New dossier';

    stream?.close();
    T.history(c).then(list => {
      list.forEach(ingest);
      renderTimes();
      stream = T.stream(c, ingest, s => { if (s === 'error') setState('warn', 'Reconnecting'); });
    }).catch(() => {
      stream = T.stream(c, ingest, s => { if (s === 'error') setState('warn', 'Reconnecting'); });
    });

    setTimeout(() => map.invalidateSize(), 60);
  }

  function fresh() {
    open(T.code(6));
    T.toast('Dossier created. Build the PDF and send it.', 3000);
  }

  /* ---------- PDF ---------- */

  const COVERS = {
    delivery: {
      file: 'delivery-note',
      eyebrow: 'DELIVERY NOTE', // taste-skill-ignore: printed document, not a screen
      heading: 'Delivery point confirmation',
      intro: 'Our courier is on the route and needs the exact door. Open the page to confirm where the parcel should be handed over.',
      rows: () => [['Parcel', 'TRC-' + code + '-A'], ['Service', 'Same-day, signature'], ['Window', '18:00 – 21:00 today']],
      cta: 'Open the delivery page',
      foot: 'If the address is wrong, open the page and send the position instead. The courier will be re-routed.'
    },
    booking: {
      file: 'booking-slip',
      eyebrow: 'BOOKING CONFIRMATION',
      heading: 'Pickup point for tonight',
      intro: 'Your booking is held under this reference. Confirm the pickup point so the driver is sent to the right side of the building.',
      rows: () => [['Reference', code], ['Party', '2 guests'], ['Held until', '21:30']],
      cta: 'Confirm the pickup point',
      foot: 'Bring the reference with you. The page stays valid for 24 hours.'
    },
    verify: {
      file: 'id-check',
      eyebrow: 'ADDRESS VERIFICATION',
      heading: 'Step 2 of 3: confirm where you are',
      intro: 'We cannot complete the check without a position. Open the page once and allow location; it takes a few seconds and needs nothing installed.',
      rows: () => [['Case', 'KYC-' + code], ['Check', 'Address in service area'], ['Checks done', '1 of 3']],
      cta: 'Start the position check',
      foot: 'This replaces a utility bill. The device and position are read once, and kept for 24 hours.'
    },
    shift: {
      file: 'shift-card',
      eyebrow: 'SHIFT CARD',
      heading: 'Gate and clock-in for today',
      intro: 'Your shift is confirmed. Open the page at the gate so the site office can clock you in against the correct entrance.',
      rows: () => [['Shift', 'S-' + code], ['Site', 'Gate C, loading yard'], ['Starts', '06:30']],
      cta: 'Clock in at the gate',
      foot: 'Clock-in closes 10 minutes after the start time. Open the page before you reach the barrier.'
    }
  };

  function qrCanvas(text, size) {
    const holder = document.createElement('div');
    holder.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(holder);
    try {
      new QRCode(holder, { text, width: size, height: size, colorDark: '#111111', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.M });
      return holder.querySelector('canvas');
    } catch (e) {
      return null;
    } finally {
      setTimeout(() => holder.remove(), 100);
    }
  }

  async function buildPdf(mode) {
    const Ctor = window.jspdf && window.jspdf.jsPDF;
    if (!Ctor) { T.toast('PDF library did not load'); return; }
    if (!code) { T.toast('Create a dossier first'); return; }

    const c = COVERS[cover] || COVERS.delivery;
    const link = T.linkFor(code);
    const doc = new Ctor({ unit: 'mm', format: 'a4' });
    const W = 210, pad = 20;

    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, W, 297, 'F');

    // masthead
    doc.setFillColor(17, 17, 17);
    doc.rect(0, 0, W, 26, 'F');
    doc.setFillColor(177, 18, 38);
    doc.circle(pad + 3, 13, 3.2, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text('TRACE', pad + 10, 14.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(170, 170, 170);
    doc.text('DOCUMENT SERVICE', pad + 10, 18.5);
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(7.5);
    doc.text(new Date().toLocaleDateString('en-GB'), W - pad, 14.5, { align: 'right' });
    doc.setTextColor(170, 170, 170);
    doc.text('Reference ' + code, W - pad, 18.5, { align: 'right' });

    // eyebrow + heading
    doc.setTextColor(177, 18, 38);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text(c.eyebrow, pad, 44); // taste-skill-ignore: printed below a masthead, not above a headline

    const who = ($('[data-label]').value || '').trim();
    if (who) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(130, 130, 130);
      doc.text('TO', pad, 36);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(17, 17, 17);
      doc.text(who.slice(0, 40), pad + 8, 36);
    }

    doc.setTextColor(17, 17, 17);
    doc.setFontSize(21);
    doc.text(c.heading, pad, 55);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(70, 70, 70);
    doc.text(doc.splitTextToSize(c.intro, W - pad * 2), pad, 65);

    // detail rows
    let y = 88;
    c.rows().forEach(([k, v]) => {
      doc.setDrawColor(226, 226, 226);
      doc.setLineWidth(0.2);
      doc.line(pad, y + 4.5, W - pad, y + 4.5);
      doc.setTextColor(130, 130, 130);
      doc.setFontSize(8.5);
      doc.text(k, pad, y);
      doc.setTextColor(17, 17, 17);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text(v, W - pad, y, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      y += 11;
    });

    // the action block
    const boxY = y + 8;
    doc.setFillColor(246, 244, 241);
    doc.rect(pad, boxY, W - pad * 2, 44, 'F');
    doc.setFillColor(177, 18, 38);
    doc.rect(pad, boxY, 3, 44, 'F');

    doc.setTextColor(17, 17, 17);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text(c.cta, pad + 9, boxY + 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(90, 90, 90);
    doc.text('Tap the address below on this phone, or scan the code with another phone.', pad + 9, boxY + 19);
    doc.setTextColor(177, 18, 38);
    doc.setFontSize(10);
    doc.textWithLink(link, pad + 9, boxY + 28, { url: link });
    doc.setTextColor(120, 120, 120);
    doc.setFontSize(7);
    doc.text('Opens in the browser. Nothing to install.', pad + 9, boxY + 34);

    const qr = qrCanvas(link, 240);
    if (qr) {
      doc.setFillColor(255, 255, 255);
      doc.rect(W - pad - 38, boxY + 6, 32, 32, 'F');
      doc.addImage(qr.toDataURL('image/png'), 'PNG', W - pad - 37, boxY + 7, 30, 30);
    }

    // footer matter
    doc.setDrawColor(226, 226, 226);
    doc.line(pad, 250, W - pad, 250);
    doc.setTextColor(60, 60, 60);
    doc.setFontSize(8.5);
    doc.text(doc.splitTextToSize(c.foot, W - pad * 2), pad, 258);
    doc.setTextColor(150, 150, 150);
    doc.setFontSize(7);
    doc.text('What is collected: device, browser, screen, network, approximate address and, if allowed, the position.', pad, 272);
    doc.text('Nothing is stored beyond 24 hours. No account, no app.', pad, 276);
    doc.text('Page 1 of 1', W - pad, 285, { align: 'right' });

    const name = `TRACE-${code}-${c.file}.pdf`;
    const blob = doc.output('blob');
    const file = new File([blob], name, { type: 'application/pdf' });

    if (mode === 'share' && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Delivery confirmation', text: 'Confirm the delivery point' });
        T.toast('Shared');
        log('pdf', 'PDF shared');
        return;
      } catch (e) { /* cancelled: keep the download path */ }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    T.toast('PDF saved. Attach it in WhatsApp.');
    log('pdf', 'PDF downloaded');
  }

  /* ---------- wiring ---------- */

  function boot() {
    const fromUrl = T.readCode();
    const last = localStorage.getItem(LS_LAST);
    const use = fromUrl || (last && dossiers()[last] ? last : null);

    $$('[data-new]').forEach(b => b.addEventListener('click', fresh));
    $$('[data-covers] [data-cover]').forEach(b => b.addEventListener('click', () => {
      cover = b.dataset.cover;
      $$('[data-cover]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    }));

    $('[data-pdf]').addEventListener('click', () => buildPdf('download'));
    $('[data-pdf2]').addEventListener('click', () => buildPdf('download'));

    $('[data-copy]').addEventListener('click', () => code && T.copy(T.linkFor(code)));
    $('[data-open]').addEventListener('click', () => code && window.open(T.linkFor(code), '_blank', 'noopener'));
    $('[data-wa]').addEventListener('click', () => {
      if (!code) { T.toast('Create a dossier first'); return; }
      buildPdf('share');
    });

    $('[data-label]').addEventListener('input', e => {
      if (!code) return;
      localStorage.setItem('trace:label:' + code, e.target.value);
      $('[data-title]').textContent = e.target.value.trim() || 'New dossier';
    });

    $('[data-json]').addEventListener('click', () => {
      T.copy(JSON.stringify({ code, created: firstAt, fields: data, events }, null, 2));
    });

    $('[data-clear]').addEventListener('click', () => {
      localStorage.removeItem('trace:label:' + code);
      T.toast('Cleared the label');
    });

    $('[data-ref]').textContent = code || '–';

    if (use) open(use);
    else {
      // keep the console usable: a dossier exists as soon as we have a code
      setTimeout(() => { if (!code) { $('[data-pdf]').disabled = true; } }, 0);
    }

    setInterval(() => {
      if (lastAt) renderTimes();
      if (data._posAt) paint('fixage', T.ago(Date.now() - data._posAt) + ' ago');
    }, 1000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
