/* Hub · cliente del panel.
   JS deliberadamente "clásico" (sin ?. ni ??) para funcionar en Chrome/WebView antiguos de Android. */
(function () {
  'use strict';

  var HISTORY = 80;          // puntos de cada sparkline (~2 min a 1.5 s)
  var STALE_MS = 6000;       // sin datos durante este tiempo => conexión sospechosa
  var BURNIN_EVERY_MS = 45000;

  var $ = function (id) { return document.getElementById(id); };
  var app = $('app');

  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* modo privado */ } }
  };

  var state = {
    burnin: store.get('burnin', '1') === '1',
    dim: store.get('dim', '0') === '1',
    theme: store.get('theme', 'op'),
    gear: 0,
    lastAt: 0,
    intervalMs: 1500,
    coresBuilt: 0
  };
  var hist = { cpu: [], ram: [], rx: [], tx: [] };
  var lastMetrics = null;

  // ------------------------------------------------------------------ formato
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function lvl(v, warn, crit) { return v >= crit ? 'crit' : v >= warn ? 'warn' : ''; }

  function bytes(b) {
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return { v: (b < 10 && i > 0) ? b.toFixed(1) : String(Math.round(b)), u: u[i] };
  }
  function gb(b) { return (b / 1073741824).toFixed(b >= 107374182400 ? 0 : 1); }
  function duration(s) {
    var d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + 'h ' + m + 'm';
    return m + 'm';
  }
  function setText(el, txt) { if (el.textContent !== txt) el.textContent = txt; }
  function setClass(el, base, extra) { var c = extra ? base + ' ' + extra : base; if (el.className !== c) el.className = c; }

  function push(arr, v) { arr.push(v); if (arr.length > HISTORY) arr.shift(); }

  // ------------------------------------------------------------------ sparklines
  function hexToRgba(hex, a) {
    var n = parseInt(hex.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function drawSpark(canvas, series, fixedMax) {
    var dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    var W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var max = fixedMax;
    if (!max) {
      max = 1;
      series.forEach(function (s) { s.data.forEach(function (v) { if (v > max) max = v; }); });
      max *= 1.15;
    }

    // líneas guía al 50 % y base
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(h / 2) + 0.5); ctx.lineTo(w, Math.round(h / 2) + 0.5);
    ctx.moveTo(0, h - 0.5); ctx.lineTo(w, h - 0.5);
    ctx.stroke();

    var padY = 3, step = w / (HISTORY - 1);
    series.forEach(function (s) {
      var d = s.data, n = d.length;
      if (n < 2) return;
      var x0 = w - (n - 1) * step;
      var y = function (v) { return h - padY - (Math.min(v, max) / max) * (h - padY * 2); };
      var trace = function () {
        ctx.beginPath();
        ctx.moveTo(x0, y(d[0]));
        for (var i = 1; i < n; i++) ctx.lineTo(x0 + i * step, y(d[i]));
      };
      if (s.fill) {
        trace();
        ctx.lineTo(x0 + (n - 1) * step, h);
        ctx.lineTo(x0, h);
        ctx.closePath();
        var g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, hexToRgba(s.color, 0.35));
        g.addColorStop(1, hexToRgba(s.color, 0));
        ctx.fillStyle = g;
        ctx.fill();
      }
      trace();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = Math.max(2, h / 40);
      ctx.lineJoin = 'round';
      ctx.stroke();
    });
  }

  /** Los colores de las gráficas salen de las variables CSS del tema activo. */
  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return /^#[0-9a-f]{6}$/i.test(v) ? v : fallback;
  }

  function drawAll() {
    var COLORS = {
      cpu: cssVar('--cpu', '#33d1ff'), ram: cssVar('--ram', '#b78bff'),
      down: cssVar('--down', '#3fe383'), up: cssVar('--up', '#ffb648')
    };
    drawSpark($('cpuSpark'), [{ data: hist.cpu, color: COLORS.cpu, fill: true }], 100);
    drawSpark($('ramSpark'), [{ data: hist.ram, color: COLORS.ram, fill: true }], 100);
    drawSpark($('netSpark'), [
      { data: hist.rx, color: COLORS.down, fill: true },
      { data: hist.tx, color: COLORS.up, fill: false }
    ]);
  }

  // ------------------------------------------------------------------ arte del Gear
  // Sombrero de paja propio con un efecto por nivel. Si existen /icons/gears/gearN.(gif|png|webp|svg)
  // se usan esas imágenes en su lugar (ver icons/gears/LEEME.txt).
  var HAT_SVG =
    '<svg viewBox="0 0 100 100">' +
      '<g class="fx rays">' + (function () {
        var out = '';
        for (var i = 0; i < 12; i++) {
          var a = i * Math.PI / 6, x1 = 50 + Math.cos(a) * 30, y1 = 56 + Math.sin(a) * 30,
              x2 = 50 + Math.cos(a) * 47, y2 = 56 + Math.sin(a) * 47;
          out += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '"/>';
        }
        return out;
      })() + '</g>' +
      '<g class="fx impact"><path d="M8 40l10 6M6 58h12M10 76l10-6M92 40l-10 6M94 58H82M90 76l-10-6"/></g>' +
      '<g class="fx steam"><circle cx="34" cy="28" r="7"/><circle cx="52" cy="20" r="9"/><circle cx="68" cy="30" r="6"/></g>' +
      '<g class="hatg">' +
        '<ellipse class="brim" cx="50" cy="68" rx="42" ry="11"/>' +
        '<path class="dome" d="M27 67C27 36 73 36 73 67Z"/>' +
        '<path class="band" d="M27.6 59C36 56.6 64 56.6 72.4 59L72.9 66.4C64 64 36 64 27.1 66.4Z"/>' +
      '</g>' +
    '</svg>';
  var gearImages = {};
  var GEAR_EXTS = ['webp', 'gif', 'png', 'svg'];
  function probeGearImage(g, i) {
    if (i >= GEAR_EXTS.length) return;
    var img = new Image();
    img.onload = function () {
      gearImages[g] = img.src;
      if (state.gear === g) renderGearArt(g, true);
    };
    img.onerror = function () { probeGearImage(g, i + 1); };
    img.src = '/icons/gears/gear' + g + '.' + GEAR_EXTS[i];
  }
  function probeMissingGearImages() {
    for (var gi = 1; gi <= 5; gi++) if (!gearImages[gi]) probeGearImage(gi, 0);
  }
  probeMissingGearImages();
  // Si añades imágenes con el panel abierto, aparecen solas sin recargar.
  setInterval(probeMissingGearImages, 30000);

  /** Fundido cruzado: la imagen nueva aparece sobre la anterior y la anterior se desvanece. */
  function crossfadeTo(el, src) {
    if (el.className.indexOf('has-img') < 0) { el.innerHTML = ''; el.className = 'gear-art op-only has-img'; }
    var old = el.getElementsByTagName('img');
    var prev = old.length ? old[old.length - 1] : null;
    if (prev && prev.getAttribute('src') === src) return;
    var img = new Image();
    img.alt = '';
    img.className = 'enter';
    img.onload = function () {
      el.appendChild(img);
      void img.offsetWidth;            // fuerza el estado inicial antes de animar
      img.className = '';
      for (var i = 0; i < old.length; i++) if (old[i] !== img) old[i].className = 'leave';
      setTimeout(function () {         // limpia las que ya se desvanecieron
        var all = el.getElementsByTagName('img');
        for (var j = all.length - 1; j >= 0; j--) if (all[j] !== img) el.removeChild(all[j]);
      }, 700);
    };
    img.src = src;
  }

  function renderGearArt(g, force) {
    var el = $('gearArt');
    if (state.gear === g && !force) return;
    var changed = state.gear !== 0 && state.gear !== g;
    state.gear = g;
    el.setAttribute('data-gear', String(g));
    if (gearImages[g]) {
      crossfadeTo(el, gearImages[g]);
      return;
    }
    el.className = 'gear-art op-only';
    if (!el.querySelector('svg')) el.innerHTML = HAT_SVG;
    if (changed) { // pequeño "estallido" al transformarse (solo el sombrero)
      el.classList.remove('pop');
      void el.offsetWidth;
      el.classList.add('pop');
    }
  }

  // ------------------------------------------------------------------ render
  function buildCores(n) {
    var el = $('cores'), html = '';
    for (var i = 0; i < n; i++) html += '<i><b></b></i>';
    el.innerHTML = html;
    state.coresBuilt = n;
  }

  function renderMetrics(m) {
    lastMetrics = m;

    // CPU
    if (m.cpu) {
      var c = Math.round(m.cpu.total);
      $('cpuVal').innerHTML = c + '<small>%</small>';
      setClass($('cpuVal'), 'big', lvl(c, 70, 90));
      var gear = c >= 90 ? 5 : c >= 70 ? 4 : c >= 45 ? 3 : c >= 20 ? 2 : 1;
      setText($('gear'), 'Gear ' + gear);
      setClass($('gear'), 'gear op-only', 'g' + gear);
      renderGearArt(gear);
      push(hist.cpu, m.cpu.total);
      if (state.coresBuilt !== m.cpu.cores.length) buildCores(m.cpu.cores.length);
      var bars = $('cores').getElementsByTagName('b');
      for (var i = 0; i < bars.length; i++) {
        var v = m.cpu.cores[i] || 0;
        bars[i].style.transform = 'scaleY(' + (Math.max(0, Math.min(100, v)) / 100) + ')';
        setClass(bars[i], '', lvl(v, 70, 90));
      }
    }

    // RAM
    if (m.mem) {
      var r = Math.round(m.mem.percent);
      $('ramVal').innerHTML = r + '<small>%</small>';
      setClass($('ramVal'), 'big', lvl(r, 75, 90));
      setText($('ramSub'), gb(m.mem.used) + ' / ' + gb(m.mem.total) + ' GB');
      push(hist.ram, m.mem.percent);
    }

    // Red
    if (m.net) {
      var rx = bytes(m.net.rx), tx = bytes(m.net.tx);
      setText($('rxVal'), rx.v); setText($('rxUnit'), rx.u + '/s');
      setText($('txVal'), tx.v); setText($('txUnit'), tx.u + '/s');
      setText($('iface'), m.net.iface);
      push(hist.rx, m.net.rx); push(hist.tx, m.net.tx);
    }

    // Disco
    if (m.disk) {
      var dp = Math.round(m.disk.percent);
      setText($('diskVal'), dp + '%');
      setClass($('diskVal'), 'val', lvl(dp, 80, 92));
      $('diskBar').style.width = dp + '%';
      setClass($('diskBar'), '', lvl(dp, 80, 92));
      setText($('diskSub'), gb(m.disk.used) + ' / ' + gb(m.disk.total) + ' GB');
    }

    // Opcionales
    var t = m.temp && m.temp.celsius;
    setText($('tempVal'), typeof t === 'number' ? Math.round(t) + '°' : 'n/d');
    setClass($('tempVal'), 'val', typeof t === 'number' ? lvl(t, 75, 90) : '');
    $('tempVal').title = m.temp ? m.temp.source : '';
    var g = m.gpu && m.gpu.util;
    setText($('gpuVal'), typeof g === 'number' ? Math.round(g) + '%' : 'n/d');
    setClass($('gpuVal'), 'val', typeof g === 'number' ? lvl(g, 75, 92) : '');
    $('gpuVal').title = m.gpu ? m.gpu.source : '';

    // Uptime y batería
    setText($('uptime'), (state.theme === 'op' ? '⚓ ' : '⏱ ') + duration(m.uptime));
    var bEl = $('battery');
    if (m.battery) {
      var b = m.battery;
      var icon = b.charging ? '⚡' : (b.ac ? '🔌' : '🔋');
      var left = (!b.ac && b.minutesLeft) ? ' · ' + duration(b.minutesLeft * 60) : '';
      setText(bEl, icon + ' ' + b.percent + '%' + left);
      setClass(bEl, 'chip', (!b.ac && b.percent <= 15) ? 'crit' : '');
    } else {
      setClass(bEl, 'chip', 'hidden');
    }

    renderProcs();
    drawAll();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function procList(list, fmt) {
    var html = '';
    for (var i = 0; i < list.length; i++) {
      html += '<li><span>' + escapeHtml(list[i].name) + '</span><span>' + fmt(list[i]) + '</span></li>';
    }
    return html;
  }

  function renderProcs() {
    if (!lastMetrics || !lastMetrics.procs) return;
    $('procsCpu').innerHTML = procList(lastMetrics.procs.byCpu, function (p) { return Math.round(p.cpu) + '%'; });
    $('procsMem').innerHTML = procList(lastMetrics.procs.byMem, function (p) {
      return p.memMB >= 1024 ? (p.memMB / 1024).toFixed(1) + ' GB' : p.memMB + ' MB';
    });
  }

  function renderHello(h) {
    if (!h) return;
    setText($('hostname'), h.hostname);
    setText($('hostmeta'), h.os + ' · ' + h.cpu);
  }

  // ------------------------------------------------------------------ conexión
  var conn = $('conn');
  var ws = null, retry = 0, retryTimer = null, countdownTimer = null;

  var CONN_TEXT = {
    classic: { connecting: 'Conectando…', ok: 'En línea', retry: 'Reconectando', stale: 'Sin datos' },
    op: { connecting: 'Zarpando…', ok: 'Navegando', retry: 'Buscando rumbo', stale: 'A la deriva' }
  };
  var connSuffix = '';
  function setConn(st, suffix) {
    connSuffix = suffix || '';
    conn.setAttribute('data-state', st);
    var texts = CONN_TEXT[state.theme] || CONN_TEXT.classic;
    setText(conn.getElementsByTagName('b')[0], texts[st] + (connSuffix ? ' ' + connSuffix : ''));
  }

  function wsUrl() {
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  }

  function connect() {
    clearTimeout(retryTimer); clearInterval(countdownTimer);
    retryTimer = null;
    setConn('connecting');
    var sock;
    try { sock = new WebSocket(wsUrl()); } catch (e) { scheduleReconnect(); return; }
    ws = sock;
    sock.onopen = function () { retry = 0; state.lastAt = Date.now(); setConn('ok'); };
    sock.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      state.lastAt = Date.now();
      app.classList.remove('stale');
      if (conn.getAttribute('data-state') !== 'ok') setConn('ok');
      if (msg.type === 'hello') {
        state.intervalMs = msg.intervalMs || 1500;
        renderHello(msg.host);
      } else if (msg.type === 'metrics' && msg.data) {
        renderMetrics(msg.data);
      }
    };
    sock.onerror = function () { try { sock.close(); } catch (e) { /* ignore */ } };
    sock.onclose = function () {
      if (ws !== sock) return; // ya se reemplazó
      ws = null;
      app.classList.add('stale');
      scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    clearTimeout(retryTimer); clearInterval(countdownTimer);
    var delay = Math.min(10000, Math.round(1000 * Math.pow(1.6, retry++)));
    var until = Date.now() + delay;
    var tickDown = function () {
      setConn('retry', Math.max(1, Math.ceil((until - Date.now()) / 1000)) + 's');
    };
    tickDown();
    countdownTimer = setInterval(tickDown, 1000);
    retryTimer = setTimeout(connect, delay);
  }

  function reconnectNow() {
    if (ws && ws.readyState <= 1) return;
    retry = 0;
    connect();
  }

  // Vigilante: si el socket parece abierto pero no llegan datos, se fuerza la reconexión.
  setInterval(function () {
    if (ws && ws.readyState === 1 && Date.now() - state.lastAt > STALE_MS) {
      app.classList.add('stale');
      setConn('stale');
      try { ws.close(); } catch (e) { /* ignore */ }
    }
  }, 1000);

  window.addEventListener('online', reconnectNow);

  // ------------------------------------------------------------------ reloj
  var DAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  function clock() {
    var d = new Date();
    setText($('clock'), pad2(d.getHours()) + ':' + pad2(d.getMinutes()));
    setText($('date'), DAYS[d.getDay()] + ' ' + d.getDate());
  }
  clock();
  setInterval(clock, 1000);

  // ------------------------------------------------------------------ anti burn-in y atenuado
  function burnShift() {
    if (!state.burnin) { app.style.transform = ''; return; }
    var x = Math.round((Math.random() * 2 - 1) * 6);
    var y = Math.round((Math.random() * 2 - 1) * 4);
    app.style.transform = 'translate(' + x + 'px,' + y + 'px)';
  }
  setInterval(burnShift, BURNIN_EVERY_MS);

  // ------------------------------------------------------------------ wake lock
  var wakeLock = null;
  function requestWakeLock() {
    if (!('wakeLock' in navigator) || document.visibilityState !== 'visible' || wakeLock) return;
    navigator.wakeLock.request('screen').then(function (lock) {
      wakeLock = lock;
      lock.addEventListener('release', function () { wakeLock = null; });
    }).catch(function () { /* requiere contexto seguro (localhost/https) o gesto del usuario */ });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') { requestWakeLock(); reconnectNow(); }
  });
  // Algunos navegadores solo lo conceden tras una interacción.
  document.addEventListener('pointerdown', requestWakeLock, { passive: true });

  // ------------------------------------------------------------------ menú desplegable
  var menuBtn = $('menuBtn'), menuPanel = $('menuPanel'), menuTimer = null;
  function setMenu(open) {
    menuPanel.classList.toggle('hidden', !open);
    menuBtn.classList.toggle('on', open);
    menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    clearTimeout(menuTimer);
    if (open) menuTimer = setTimeout(function () { setMenu(false); }, 10000); // se cierra solo
  }
  menuBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    setMenu(menuPanel.classList.contains('hidden'));
  });
  menuPanel.addEventListener('click', function (e) {
    e.stopPropagation();
    if (e.target.id !== 'btnQr') setMenu(e.target.id !== 'btnFull'); // los interruptores dejan el menú abierto
  });
  document.addEventListener('click', function () { setMenu(false); });

  // ------------------------------------------------------------------ opciones
  function refreshButtons() {
    $('btnBurn').classList.toggle('on', state.burnin);
    $('btnBurn').setAttribute('aria-checked', state.burnin ? 'true' : 'false');
    $('btnDim').classList.toggle('on', state.dim);
    $('btnDim').setAttribute('aria-checked', state.dim ? 'true' : 'false');
    $('btnTheme').classList.toggle('on', state.theme === 'op');
    $('btnTheme').setAttribute('aria-checked', state.theme === 'op' ? 'true' : 'false');
    document.documentElement.classList.toggle('op', state.theme === 'op');
    document.body.classList.toggle('dim', state.dim);
    var fs = !!(document.fullscreenElement || document.webkitFullscreenElement);
    setText($('btnFull'), fs ? 'Salir de completa' : 'Pantalla completa');
  }

  $('btnBurn').addEventListener('click', function () {
    state.burnin = !state.burnin;
    store.set('burnin', state.burnin ? '1' : '0');
    refreshButtons(); burnShift();
  });
  $('btnTheme').addEventListener('click', function () {
    state.theme = state.theme === 'op' ? 'classic' : 'op';
    store.set('theme', state.theme);
    refreshButtons();
    setConn(conn.getAttribute('data-state'), connSuffix); // re-pinta el texto con el tema nuevo
    if (lastMetrics) setText($('uptime'), (state.theme === 'op' ? '⚓ ' : '⏱ ') + duration(lastMetrics.uptime));
    drawAll();
  });
  $('btnDim').addEventListener('click', function () {
    state.dim = !state.dim;
    store.set('dim', state.dim ? '1' : '0');
    refreshButtons();
  });
  $('btnFull').addEventListener('click', function () {
    var d = document, el = d.documentElement;
    if (d.fullscreenElement || d.webkitFullscreenElement) {
      (d.exitFullscreen || d.webkitExitFullscreen).call(d);
      return;
    }
    var req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!req) return;
    var p = req.call(el);
    var lockLandscape = function () {
      if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(function () {});
    };
    if (p && p.then) p.then(lockLandscape).catch(function () {}); else lockLandscape();
  });
  document.addEventListener('fullscreenchange', refreshButtons);
  document.addEventListener('webkitfullscreenchange', refreshButtons);

  // ------------------------------------------------------------------ QR para abrir en el móvil
  // La IP se pide al servidor en cada apertura: si el router la cambia, el QR sale ya actualizado.
  function showQr() {
    setMenu(false);
    var modal = $('qrModal');
    modal.classList.remove('hidden');
    $('qrImg').removeAttribute('src');
    setText($('qrUrl'), 'Buscando dirección…');
    setText($('qrOthers'), '');
    fetch('/api/connect', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (info) {
      if (!info.lan) {
        setText($('qrUrl'), 'Solo accesible desde este equipo');
        setText($('qrHint'), 'Arranca el servidor en modo LAN (HUB_LAN=1) para abrirlo desde el móvil.');
        return;
      }
      if (!info.primary) {
        setText($('qrUrl'), 'Sin red local');
        setText($('qrHint'), 'Conecta el ordenador a la wifi y vuelve a abrir esta ventana.');
        return;
      }
      $('qrImg').src = '/api/connect/qr.svg?t=' + Date.now();
      setText($('qrUrl'), info.primary.replace(/^http:\/\//, ''));
      setText($('qrHint'), 'Escanéalo con la cámara del móvil (misma wifi).');
      var others = info.addresses.slice(1).map(function (a) { return a.url.replace(/^http:\/\//, '') + ' (' + a.iface + ')'; });
      setText($('qrOthers'), others.length ? 'Otras: ' + others.join(' · ') : '');
    }).catch(function () {
      setText($('qrUrl'), 'Servidor no disponible');
    });
  }
  function hideQr() { $('qrModal').classList.add('hidden'); }
  $('btnQr').addEventListener('click', showQr);
  $('qrClose').addEventListener('click', hideQr);
  $('qrModal').addEventListener('click', function (e) { if (e.target === $('qrModal')) hideQr(); });

  // ------------------------------------------------------------------ acciones protegidas (preparado)
  /** Llama a POST /api/actions/<id>. El token se guarda en localStorage('hubToken'). */
  window.hubAction = function (id, params) {
    return fetch('/api/actions/' + encodeURIComponent(id), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + store.get('hubToken', '') },
      body: JSON.stringify(params || {})
    }).then(function (r) { return r.json(); });
  };

  // ------------------------------------------------------------------ arranque
  window.addEventListener('resize', drawAll);
  refreshButtons();
  burnShift();
  requestWakeLock();
  connect();

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  }
})();
