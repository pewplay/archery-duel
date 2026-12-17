'use strict';
/* Archery Duel by PewPlay — original turn-based archery game.
   Two archers take turns shooting at a shared formation of targets.
   Modes: vs Computer, 2 players on one device, Online (common lobby).
   Online is turn-based: the host resolves every shot with the same fixed-step
   simulation used for the local animation and broadcasts the resulting state,
   so both screens always agree. No realtime netcode is needed.
   HUD senza barre: modalità alto-sinistra, punteggio grande alto-centro,
   fullscreen rosso alto-destra anche in menu, connessione mini
   basso-sinistra solo online. Niente pillole, niente chip. */
(function () {
  var GAME_ID = 'archery-duel';
  var W = 960, H = 540, GROUND = 472, CX = 480, CY = 258;
  var TARGET_SCORE = 30, ARROWS_PER_ROUND = 3;
  var BOW_X = [150, 810], BOW_Y = 374, FEET_X = [104, 856];
  var GRAVITY = 540;

  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var startEl = document.getElementById('start');
  var overlayEl = document.getElementById('overlay');
  var hudModeEl = document.getElementById('hud-mode');
  var scoreEl = document.getElementById('scoreboard');
  var hintEl = document.getElementById('hint');
  var pingEl = document.getElementById('ping'), pingMs = document.getElementById('ping-ms');
  var btnPause = document.getElementById('btn-pause');
  var recordEl = document.getElementById('record');
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function store(k, v) { try { if (v === undefined) return localStorage.getItem(GAME_ID + ':' + k); localStorage.setItem(GAME_ID + ':' + k, v); } catch (e) { return null; } }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }

  /* ---------- sound (generated, no files) ---------- */
  var audio = null, muted = store('muted') === '1';
  function beep(freq, dur, type, vol, slideTo) {
    if (muted) return;
    try {
      if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      var o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      g.gain.setValueAtTime(vol || 0.12, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* no audio */ }
  }
  var sShoot = function () { beep(620, 0.22, 'triangle', 0.07, 180); };
  var sHit = function (gold) { beep(gold ? 1180 : 340, gold ? 0.28 : 0.14, gold ? 'sine' : 'square', 0.09, gold ? 1560 : 220); };
  var sClick = function () { beep(520, 0.06, 'triangle', 0.06); };
  var sWin = function () { [523, 659, 784, 1046].forEach(function (f, i) { setTimeout(function () { beep(f, 0.3, 'triangle', 0.1); }, i * 130); }); };

  /* ---------- palettes ---------- */
  var PAL = {
    light: { sky1: '#bfe3f2', sky2: '#eef7ee', hill: '#9fd0ae', hill2: '#7dbb92', ground: '#58a06b', ground2: '#47885a', line: 'rgba(255,255,255,.55)', ink: '#1c2b33', cream: '#fff8ea', ring: '#d9482f', gold: '#f2c14e', gold2: '#d99a26', p: ['#0f766e', '#d9482f'], pSoft: ['#99ddd5', '#ffc3b3'], skin: ['#f2c49b', '#c98a5e'], wood: '#7a4a2b', banner: 'rgba(22,22,34,.82)' },
    dark: { sky1: '#10222e', sky2: '#1d3a4a', hill: '#233d4d', hill2: '#1b3140', ground: '#1d5c4d', ground2: '#174a3e', line: 'rgba(255,255,255,.28)', ink: '#f2f2f7', cream: '#f4ecdf', ring: '#ff6b5e', gold: '#f2c14e', gold2: '#d99a26', p: ['#2ea8a0', '#ff6b5e'], pSoft: ['#bfeeea', '#ffd2cb'], skin: ['#f2c49b', '#c98a5e'], wood: '#a06a3f', banner: 'rgba(10,10,20,.85)' }
  };
  var theme = (window.PewPlayTheme && PewPlayTheme.get()) || 'dark';
  window.addEventListener('pewplay-theme', function (e) { theme = e.detail || theme; });

  /* ---------- state ---------- */
  var mode = 'cpu';            // cpu | duo | online
  var level = clamp(parseInt(store('level') || '1', 10) || 0, 0, 2);
  var playing = false, paused = false, panelOpen = false, resolving = false;
  var S = null;                // match state
  var anim = null;             // arrow in flight
  var aiming = null;           // pointer aim
  var kbAim = null;            // keyboard aim {angle, power}
  var timers = [];             // {t, fn} game-clock timers (pause-aware offline)
  var particles = [], banner = null, displayPhase = 0;
  var counted = false;

  /* online */
  var room = null, mySlot = 0, stateSeq = 0, appliedSeq = 0, animatedShotId = 0;
  var pendingSnapshot = null, waitingConfirm = false;
  var againMe = false, againPeer = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;

  function rng(seed) { var a = seed >>> 0; return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

  function formation(seed, round) {
    var r = rng(seed), type = (round - 1) % 5, pts = [], i, a;
    if (type === 0) {            // ring + golden centre
      for (i = 0; i < 10; i++) { a = i / 10 * Math.PI * 2; pts.push([Math.cos(a) * 138, Math.sin(a) * 138]); }
      pts.push([0, 0]);
    } else if (type === 1) {     // cross
      pts = [[0, -148], [0, -74], [0, 74], [0, 148], [-148, 0], [-74, 0], [74, 0], [148, 0], [-74, -74], [74, 74], [0, 0]];
    } else if (type === 2) {     // diamond
      pts = [[0, -154], [-70, -77], [70, -77], [-140, 0], [0, 0], [140, 0], [-70, 77], [70, 77], [0, 154], [-70, 0], [70, 0]];
    } else if (type === 3) {     // three columns
      for (var c = -1; c <= 1; c++) for (var q = 0; q < 4; q++) pts.push([c * 96, -138 + q * 92 + (c === 0 ? 0 : 24)]);
      pts.push([0, 0]);
    } else {                     // two arcs
      for (i = 0; i < 6; i++) { a = Math.PI * (0.15 + i * 0.14); pts.push([Math.cos(a) * 152, -Math.sin(a) * 132 + 38]); }
      for (i = 0; i < 5; i++) { a = Math.PI * (1.18 + i * 0.16); pts.push([Math.cos(a) * 116, -Math.sin(a) * 104 + 12]); }
      pts.push([0, 6]);
    }
    return pts.map(function (p, idx) {
      var gold = idx === pts.length - 1;
      return {
        id: idx, bx: p[0] + (gold ? 0 : (r() - 0.5) * 14), by: p[1] + (gold ? 0 : (r() - 0.5) * 14),
        r: gold ? 23 : 27, gold: gold, value: gold ? 2 : 1, hit: false
      };
    });
  }

  function targetPos(t, phase) {
    var type = (S.round - 1) % 5, x = t.bx, y = t.by;
    if (type === 0 || type === 2) {
      var a = phase * (type === 0 ? 0.11 : -0.08), cos = Math.cos(a), sin = Math.sin(a);
      x = t.bx * cos - t.by * sin; y = t.bx * sin + t.by * cos;
    } else if (type === 3) {
      x = t.bx + Math.sin(phase * 0.9) * 26;
    } else if (type === 1) {
      var b = phase * 0.06, c2 = Math.cos(b), s2 = Math.sin(b);
      x = t.bx * c2 - t.by * s2; y = t.bx * s2 + t.by * c2;
    } else {
      y = t.by + Math.sin(phase * 1.1 + t.id) * 10;
    }
    return { x: CX + x, y: CY + y };
  }

  function newRound(seed) {
    S.seed = seed;
    S.targets = formation(seed, S.round);
    S.wind = Math.round((rng(seed ^ 0x9e37)() * 6) - 3);   // -3..3
    S.shots = [0, 0];
    S.phase = 0; displayPhase = 0;
    S.turn = (S.round - 1) % 2;
    showBanner('Round ' + S.round);
  }
  function resetMatch(seed) {
    S = { round: 1, scores: [0, 0], shots: [0, 0], turn: 0, wind: 0, seed: seed, targets: [], phase: 0, over: false, winner: -1, shotSeq: 0, lastShot: null };
    anim = null; aiming = null; kbAim = null; particles = []; timers = []; resolving = false;
    pendingSnapshot = null; waitingConfirm = false; counted = false;
    newRound(seed);
    updateHud();
  }

  /* ---------- shot simulation (fixed step, identical everywhere) ---------- */
  function simulate(player, angleDeg, power) {
    var rad = angleDeg * Math.PI / 180, facing = player === 0 ? 1 : -1;
    var speed = 300 + power * 560;
    var x = BOW_X[player] + facing * Math.cos(rad) * 36;
    var y = BOW_Y - Math.sin(rad) * 36;
    var vx = facing * Math.cos(rad) * speed, vy = -Math.sin(rad) * speed;
    var dt = 1 / 240, t = 0, path = [{ x: x, y: y }], hits = [], hitTimes = [], seen = {};
    var pos = S.targets.map(function (tg) { return targetPos(tg, S.phase); });
    while (t < 3.2) {
      var px = x, py = y;
      vy += GRAVITY * dt; vx += S.wind * 26 * dt;
      x += vx * dt; y += vy * dt; t += dt;
      for (var i = 0; i < S.targets.length; i++) {
        var tg = S.targets[i];
        if (tg.hit || seen[tg.id]) continue;
        var c = pos[i], dx = x - c.x, dy = y - c.y;
        if (dx * dx + dy * dy <= tg.r * tg.r) { seen[tg.id] = 1; hits.push(tg.id); hitTimes.push(t); }
      }
      if (Math.round(t / dt) % 4 === 0) path.push({ x: x, y: y });
      if (y >= GROUND || x < -50 || x > W + 50 || y > H + 40) break;
      void px; void py;
    }
    path.push({ x: x, y: Math.min(y, GROUND) });
    var score = hits.reduce(function (s, id) { return s + S.targets[id].value; }, 0);
    return { path: path, hits: hits, hitTimes: hitTimes, score: score, dur: Math.max(0.35, t) };
  }

  function names() {
    if (mode === 'cpu') return ['You', 'CPU'];
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    return mySlot === 0 ? ['You', 'Rival'] : ['Rival', 'You'];
  }
  function humanTurn() {
    if (!playing || !S || S.over || anim || resolving || paused || panelOpen) return false;
    if (mode === 'cpu') return S.turn === 0;
    if (mode === 'duo') return true;
    return S.turn === mySlot && !waitingConfirm;
  }
  var LEVELS = ['Easy', 'Normal', 'Hard'];
  var coarsePointer = window.matchMedia('(pointer: coarse)').matches;
  function updateHud() {
    if (!S) return;
    var n = names(), order = mode === 'online' && mySlot === 1 ? [1, 0] : [0, 1];
    document.getElementById('hud-mode-name').textContent =
      mode === 'cpu' ? 'vs Computer' : mode === 'duo' ? '2 Players' : 'Online';
    document.getElementById('hud-mode-sub').textContent =
      (mode === 'cpu' ? LEVELS[level] + ' · ' : '') + 'First to 30 · 3 arrows each';
    var sides = [document.getElementById('sb-left'), document.getElementById('sb-right')];
    var nameEls = [document.getElementById('sb-name-l'), document.getElementById('sb-name-r')];
    var scoreEls = [document.getElementById('sb-score-l'), document.getElementById('sb-score-r')];
    var arrowEls = [document.getElementById('sb-arrows-l'), document.getElementById('sb-arrows-r')];
    for (var i = 0; i < 2; i++) {
      var pl = order[i];
      sides[i].setAttribute('data-player', String(pl));
      sides[i].classList.toggle('turn', !S.over && S.turn === pl);
      nameEls[i].textContent = n[pl];
      scoreEls[i].textContent = S.scores[pl];
      var left = ARROWS_PER_ROUND - S.shots[pl] - (anim && anim.player === pl ? 1 : 0);
      var pips = arrowEls[i].children;
      for (var j = 0; j < pips.length; j++) pips[j].className = j < left ? 'on' : '';
    }
    var turnText;
    if (S.over) turnText = 'Match over';
    else if (anim || resolving) turnText = 'Arrow in flight…';
    else if (mode === 'online' && waitingConfirm) turnText = 'Arrow away…';
    else if (mode === 'cpu') turnText = S.turn === 0 ? 'Your turn' : 'CPU to shoot';
    else if (mode === 'duo') turnText = n[S.turn] + ' to shoot';
    else turnText = S.turn === mySlot ? 'Your turn' : "Rival's turn";
    document.getElementById('sb-turn').textContent = turnText;
    var w = S.wind;
    document.getElementById('sb-wind').textContent =
      'Round ' + S.round + ' · ' + (w === 0 ? 'Calm' : 'Wind ' + (w > 0 ? '→'.repeat(w) : '←'.repeat(-w)));
    hintEl.textContent = S.over ? '' :
      humanTurn() ? (coarsePointer ? 'Drag back and release to shoot' : 'Drag back and release to shoot — or use arrow keys + Space') :
      mode === 'cpu' && S.turn === 1 ? 'The computer is aiming…' :
      mode === 'online' ? "Waiting for your rival's arrow…" : 'Arrow in flight…';
    canvas.setAttribute('aria-label', 'Archery field. ' + n[order[0]] + ' ' + S.scores[order[0]] +
      ', ' + n[order[1]] + ' ' + S.scores[order[1]] + '. ' + turnText + '. Round ' + S.round +
      ', wind ' + (S.wind === 0 ? 'calm' : Math.abs(S.wind) + (S.wind > 0 ? ' to the right' : ' to the left')) + '.');
  }
  function showHud(on) {
    hudModeEl.classList.toggle('hidden', !on);
    scoreEl.classList.toggle('hidden', !on);
    hintEl.classList.toggle('hidden', !on);
    btnPause.classList.toggle('hidden', !on);
    if (!on) pingEl.classList.add('hidden');
  }
  function showBanner(text) { banner = { text: text, until: performance.now() + 1400 }; }
  function after(sec, fn) { timers.push({ t: sec, fn: fn }); }

  /* ---------- shooting ---------- */
  function launch(player, angle, power, predicted) {
    var sim = simulate(player, angle, power);
    anim = { player: player, angle: angle, power: power, sim: sim, t: 0, shownHits: 0, predicted: !!predicted };
    aiming = null; kbAim = null;
    sShoot(); updateHud();
  }
  function finishAnim() {
    var a = anim; anim = null;
    if (mode === 'online' && !room.isHost && a.predicted) {
      waitingConfirm = true; updateHud();
      if (pendingSnapshot) { var snap = pendingSnapshot; pendingSnapshot = null; applySnapshot(snap, true); }
      return;
    }
    applyShotResult(a);
  }
  function applyShotResult(a) {
    resolving = true;
    a.sim.hits.forEach(function (id) { S.targets[id].hit = true; });
    S.scores[a.player] += a.sim.score;
    S.shots[a.player]++;
    S.phase++;
    S.shotSeq++;
    animatedShotId = S.shotSeq;
    S.lastShot = { id: S.shotSeq, player: a.player, angle: a.angle, power: a.power, hits: a.sim.hits, score: a.sim.score };
    if (a.sim.score > 0) showBanner('+' + a.sim.score + (a.sim.hits.length > 1 ? ' — ' + a.sim.hits.length + ' targets!' : ''));
    updateHud();
    after(0.55, nextStep);
  }
  function nextStep() {
    resolving = false;
    var allHit = S.targets.every(function (t) { return t.hit; });
    if (allHit || (S.shots[0] >= ARROWS_PER_ROUND && S.shots[1] >= ARROWS_PER_ROUND)) {
      if (Math.max(S.scores[0], S.scores[1]) >= TARGET_SCORE && S.scores[0] !== S.scores[1]) {
        S.over = true; S.winner = S.scores[0] > S.scores[1] ? 0 : 1;
        updateHud(); matchOver();
        if (mode === 'online' && room && room.isHost) broadcast();
        return;
      }
      S.round++;
      newRound((Math.random() * 1e9) | 0);
    } else {
      S.turn = 1 - S.turn;
    }
    updateHud();
    if (mode === 'online' && room && room.isHost) broadcast();
    maybeCpu();
  }
  function matchOver() {
    var n = names(), youWon = mode === 'duo' ? null : (mode === 'cpu' ? S.winner === 0 : S.winner === mySlot);
    if (mode === 'cpu' && !counted) {
      counted = true;
      var w = parseInt(store('wins') || '0', 10) || 0, l = parseInt(store('losses') || '0', 10) || 0;
      if (youWon) store('wins', String(w + 1)); else store('losses', String(l + 1));
      updateRecord();
    }
    if (youWon) sWin();
    var title = mode === 'duo' ? n[S.winner] + ' wins!' : youWon ? 'You win!' : (mode === 'cpu' ? 'CPU wins' : 'Rival wins');
    showPanel('Match over', title + '  ' + S.scores[0] + ' — ' + S.scores[1] + (mode === 'online' ? '\nPlay again if your rival agrees too.' : ''),
      'Play again', function () { hidePanel(); if (mode === 'online') requestRematch(); else startLocal(mode); },
      'Main menu', openMenu);
  }
  function maybeCpu() {
    if (mode !== 'cpu' || !playing || S.over || S.turn !== 1 || anim) return;
    after(0.8, function () {
      if (mode !== 'cpu' || S.turn !== 1 || S.over || anim || resolving || paused) { if (!paused) maybeCpu(); return; }
      var shot = cpuShot();
      launch(1, shot.angle, shot.power, false);
    });
  }
  function cpuShot() {
    var best = null;
    for (var ang = 2; ang <= 62; ang += 2) {
      for (var pow = 0.35; pow <= 1.001; pow += 0.05) {
        var sim = simulate(1, ang, pow);
        var jitter = level === 0 ? Math.random() * 3.5 : level === 1 ? Math.random() * 1.0 : Math.random() * 0.15;
        var value = sim.score + jitter;
        if (!best || value > best.value) best = { angle: ang, power: pow, value: value };
      }
    }
    var errA = [10, 4.5, 1.2][level], errP = [0.16, 0.08, 0.025][level];
    return {
      angle: clamp(best.angle + (Math.random() * 2 - 1) * errA, -10, 68),
      power: clamp(best.power + (Math.random() * 2 - 1) * errP, 0.15, 1)
    };
  }
  function humanShoot(angle, power) {
    if (!humanTurn()) return;
    angle = clamp(angle, -15, 68); power = clamp(power, 0.12, 1);
    if (mode === 'online' && room && !room.isHost) {
      var msg = { k: 'shot', angle: angle, power: power, seq: appliedSeq };
      if (!room.sendDirect(msg, { reliable: true })) room.send('shot', msg);
      launch(mySlot, angle, power, true);
    } else {
      launch(S.turn, angle, power, false);
    }
  }

  /* ---------- online ---------- */
  function snapshot() {
    return {
      seq: ++stateSeq, round: S.round, scores: S.scores, shots: S.shots, turn: S.turn,
      wind: S.wind, seed: S.seed, phase: S.phase, shotSeq: S.shotSeq,
      hitIds: S.targets.filter(function (t) { return t.hit; }).map(function (t) { return t.id; }),
      over: S.over, winner: S.winner, lastShot: S.lastShot
    };
  }
  function broadcast() { if (room) room.replaceState(snapshot()); }
  // Firebase RTDB drops null and empty arrays/objects and stores arrays as
  // numeric-keyed objects: normalize everything received in relay.
  function asArray(v) {
    var out = [];
    if (Array.isArray(v)) return v.slice();
    if (v && typeof v === 'object') {
      Object.keys(v).forEach(function (k) {
        if (/^\d+$/.test(k)) out[+k] = v[k];
      });
    }
    return out;
  }
  function normalizeSnapshot(snap) {
    snap.scores = asArray(snap.scores);
    snap.shots = asArray(snap.shots);
    snap.hitIds = asArray(snap.hitIds);
    if (snap.scores[0] == null) snap.scores[0] = 0;
    if (snap.scores[1] == null) snap.scores[1] = 0;
    if (snap.shots[0] == null) snap.shots[0] = 0;
    if (snap.shots[1] == null) snap.shots[1] = 0;
    if (snap.lastShot === undefined) snap.lastShot = null;
    if (snap.lastShot) snap.lastShot.hits = asArray(snap.lastShot.hits);
    if (snap.over === undefined) snap.over = false;
    if (snap.winner === undefined) snap.winner = -1;
    return snap;
  }
  function applySnapshot(snap, afterAnim) {
    if (!snap || snap.seq <= appliedSeq) return;
    snap = normalizeSnapshot(snap);
    if (room && room.isHost) { appliedSeq = snap.seq; return; }  // host is authoritative: ignore own echoes
    // A rival shot we have not seen: animate it from the current (pre-shot) field first.
    if (!afterAnim && snap.lastShot && snap.lastShot.id > animatedShotId && snap.lastShot.player !== mySlot && !anim) {
      pendingSnapshot = snap;
      animatedShotId = snap.lastShot.id;
      var sim = simulate(snap.lastShot.player, snap.lastShot.angle, snap.lastShot.power);
      anim = { player: snap.lastShot.player, angle: snap.lastShot.angle, power: snap.lastShot.power, sim: sim, t: 0, shownHits: 0, rival: true };
      sShoot();
      return;
    }
    if (anim && !afterAnim) { pendingSnapshot = snap; return; }
    appliedSeq = snap.seq;
    var wasOver = S && S.over;
    var roundChanged = !S || S.round !== snap.round || S.seed !== snap.seed;
    S = {
      round: snap.round, scores: snap.scores.slice(), shots: snap.shots.slice(), turn: snap.turn,
      wind: snap.wind, seed: snap.seed, phase: snap.phase, shotSeq: snap.shotSeq,
      targets: formation(snap.seed, snap.round), over: snap.over, winner: snap.winner, lastShot: snap.lastShot
    };
    snap.hitIds.forEach(function (id) { if (S.targets[id]) S.targets[id].hit = true; });
    if (snap.lastShot) animatedShotId = Math.max(animatedShotId, snap.lastShot.id);
    waitingConfirm = false; resolving = false;
    if (roundChanged && !snap.over) { displayPhase = S.phase; showBanner('Round ' + S.round); }
    updateHud();
    if (snap.over && !wasOver) matchOver();
    if (!snap.over && panelOpen && againMe) hidePanel();   // rematch started
    if (!snap.over) { againMe = false; againPeer = false; }
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Match over', 'Waiting for your rival to accept the rematch…', 'Waiting…', function () {}, 'Leave match', openMenu);
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel();
    resetMatch((Math.random() * 1e9) | 0);
    broadcast();
  }
  function startOnline(r) {
    room = r; mode = 'online'; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; againMe = false; againPeer = false;
    stateSeq = 0; appliedSeq = 0; animatedShotId = 0; waitingShown = false;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    startEl.classList.add('hidden'); showHud(true);
    hidePanel();
    resetMatch((Math.random() * 1e9) | 0);
    if (r.isHost) broadcast();
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s, false); });
    r.on('event', function (e) {
      if (e.mine) return;
      lastPeerSeen = performance.now();
      if (e.type === 'shot') hostReceiveShot(e.d);
      else if (e.type === 'again') { againPeer = true; checkRematch(); }
    });
    r.on('direct-message', function (msg) {
      lastPeerSeen = performance.now();
      if (msg.k === 'shot') hostReceiveShot(msg);
      else if (msg.k === 'again') { againPeer = true; checkRematch(); }
    });
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the match.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The match was closed.'); });
    updateHud();
  }
  function hostReceiveShot(d) {
    if (!room || !room.isHost || !d || S.over || anim || S.turn !== 1) return;
    var angle = clamp(+d.angle || 0, -15, 68), power = clamp(+d.power || 0, 0.12, 1);
    launch(1, angle, power, false);
  }
  function leftAlone(text) {
    if (!playing || mode !== 'online') return;
    showPanel('Online', text, 'Main menu', openMenu, 'Main menu', openMenu);
  }
  function leaveOnline() {
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }

  /* ---------- screens ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, text, primary, pf, secondary, sf) {
    document.getElementById('ov-title').textContent = eyebrow;
    document.getElementById('ov-text').textContent = text;
    var p = document.getElementById('ov-primary'), s = document.getElementById('ov-secondary');
    p.textContent = primary; s.textContent = secondary;
    primaryFn = pf; secondaryFn = sf;
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    overlayEl.classList.remove('hidden'); panelOpen = true;
    p.focus();
  }
  function hidePanel() { overlayEl.classList.add('hidden'); panelOpen = false; paused = false; }
  document.getElementById('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  document.getElementById('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function startLocal(m) {
    leaveOnline();
    mode = m; playing = true; paused = false;
    startEl.classList.add('hidden'); showHud(true);
    hidePanel();
    resetMatch((Math.random() * 1e9) | 0);
    maybeCpu();
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false; anim = null; aiming = null; kbAim = null; timers = [];
    hidePanel();
    showHud(false);
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function updateRecord() {
    var w = parseInt(store('wins') || '0', 10) || 0, l = parseInt(store('losses') || '0', 10) || 0;
    recordEl.textContent = (w + l) ? 'Against the computer: ' + w + ' win' + (w === 1 ? '' : 's') + ' · ' + l + ' loss' + (l === 1 ? '' : 'es') : '';
  }
  function pauseGame() {
    if (!playing || panelOpen || (S && S.over)) return;
    if (mode === 'online') {
      showPanel('Paused', 'Online matches keep going — your rival can still shoot.', 'Resume', hidePanel, 'Leave match', openMenu);
    } else {
      paused = true;
      showPanel('Paused', names()[0] + ' ' + S.scores[0] + ' — ' + S.scores[1] + ' ' + names()[1] + ' · Round ' + S.round,
        'Resume', hidePanel, 'Main menu', openMenu);
    }
  }

  /* ---------- input ---------- */
  var view = { scale: 1, ox: 0, oy: 0, vw: 0, vh: 0 };
  function resize() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    view.vw = window.innerWidth; view.vh = window.innerHeight;
    canvas.width = Math.round(view.vw * dpr); canvas.height = Math.round(view.vh * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var portrait = view.vh > view.vw;
    var top = portrait ? 158 : (view.vh <= 520 ? 84 : 122), bottom = 54;
    view.scale = Math.min((view.vw - 28) / W, (view.vh - top - bottom) / H);
    view.ox = (view.vw - W * view.scale) / 2;
    view.oy = portrait ? top + Math.max(0, (view.vh - top - bottom - H * view.scale) / 2)
                       : top + Math.max(0, (view.vh - top - bottom - H * view.scale) / 2);
    var hintTop = Math.min(view.oy + H * view.scale + 10, view.vh - 44);
    hintEl.style.top = Math.round(hintTop) + 'px';
    hintEl.style.bottom = 'auto';
  }
  window.addEventListener('resize', resize); resize();

  canvas.addEventListener('pointerdown', function (e) {
    if (!humanTurn()) return;
    canvas.setPointerCapture(e.pointerId);
    aiming = { id: e.pointerId, sx: e.clientX, sy: e.clientY, angle: 28, power: 0, active: false };
    kbAim = null;
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!aiming || e.pointerId !== aiming.id) return;
    var dx = e.clientX - aiming.sx, dy = e.clientY - aiming.sy;
    var len = Math.hypot(dx, dy);
    aiming.active = len > 14;
    if (!aiming.active) { aiming.power = 0; return; }
    var facing = S.turn === 0 ? 1 : -1;
    var dirx = -dx / len, diry = -dy / len;               // slingshot: shoot opposite the drag
    var elev = Math.atan2(-diry, dirx * facing) * 180 / Math.PI;
    if (dirx * facing < 0) elev = diry < 0 ? 68 : -15;
    aiming.angle = clamp(elev, -15, 68);
    aiming.power = clamp(len / (240 * Math.max(0.45, view.scale)), 0, 1);
  });
  function endAim(e, fire) {
    if (!aiming || e.pointerId !== aiming.id) return;
    var a = aiming; aiming = null;
    if (fire && a.active && a.power >= 0.12) humanShoot(a.angle, a.power);
    else updateHud();
  }
  canvas.addEventListener('pointerup', function (e) { endAim(e, true); });
  canvas.addEventListener('pointercancel', function (e) { endAim(e, false); });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
      if (e.key === 'Escape' && fsElement()) return; // Esc esce dal fullscreen, niente pausa
      if (panelOpen && paused) { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if (!humanTurn()) return;
    var keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '];
    if (keys.indexOf(e.key) < 0) return;
    e.preventDefault();
    if (!kbAim) kbAim = { angle: 28, power: 0.55 };
    if (e.key === 'ArrowUp') kbAim.angle = clamp(kbAim.angle + 2, -15, 68);
    else if (e.key === 'ArrowDown') kbAim.angle = clamp(kbAim.angle - 2, -15, 68);
    else if (e.key === 'ArrowRight') kbAim.power = clamp(kbAim.power + 0.04, 0.12, 1);
    else if (e.key === 'ArrowLeft') kbAim.power = clamp(kbAim.power - 0.04, 0.12, 1);
    else if (e.key === ' ') { var a = kbAim; kbAim = null; humanShoot(a.angle, a.power); }
  });

  document.querySelectorAll('.seg-btn').forEach(function (b) {
    b.setAttribute('aria-pressed', String(+b.dataset.level === level));
    if (+b.dataset.level === level) b.classList.add('on');
    b.addEventListener('click', function () {
      level = +b.dataset.level; store('level', String(level)); sClick();
      document.querySelectorAll('.seg-btn').forEach(function (x) {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-pressed', String(x === b));
      });
      b.blur();
    });
  });
  document.getElementById('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu'); });
  document.getElementById('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo'); });
  document.getElementById('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Archery Duel', onReady: startOnline, onCancel: openMenu });
  });
  document.getElementById('btn-pause').addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  var soundBtn = document.getElementById('btn-sound');
  function syncSound() { soundBtn.setAttribute('aria-pressed', String(!muted)); soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on'); }
  soundBtn.addEventListener('click', function (e) { e.currentTarget.blur(); muted = !muted; store('muted', muted ? '1' : '0'); syncSound(); if (!muted) sClick(); });
  /* fullscreen: pulsante rosso dentro il gioco, anche in menu.
     Safari iPhone non ha il fullscreen degli elementi: nascosto.
     Se la richiesta viene rifiutata si nasconde. */
  var btnFs = document.getElementById('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  for (var bi = 0; bi < 3; bi++) {
    [btnFs, btnPause, soundBtn][bi].addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  }

  /* connessione mini basso-sinistra, solo online: ms se il collegamento
     diretto li misura, altrimenti "relay" (a turni non serve di più) */
  setInterval(function () {
    if (mode !== 'online' || !room || !playing) { pingEl.classList.add('hidden'); return; }
    pingEl.classList.remove('hidden');
    if (room.netStats) {
      room.netStats().then(function (st) {
        if (mode !== 'online' || !room) return;
        if (st && st.rtt != null) {
          pingMs.textContent = st.rtt + ' ms';
          pingEl.className = st.rtt <= 100 ? '' : st.rtt <= 200 ? 'warn' : 'bad';
        } else {
          pingMs.textContent = 'relay';
          pingEl.className = 'warn';
        }
      }).catch(function () {});
    }
  }, 2000);

  syncSound(); updateRecord();

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && mode !== 'online' && !panelOpen && !(S && S.over)) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- drawing ---------- */
  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function drawArcher(p, pal, aimAngle, isTurn) {
    var facing = p === 0 ? 1 : -1, fx = FEET_X[p], gy = GROUND;
    var col = pal.p[p];
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.18)';
    ctx.beginPath(); ctx.ellipse(fx, gy + 6, 34, 7, 0, 0, Math.PI * 2); ctx.fill();
    // legs
    ctx.strokeStyle = '#33304a'; ctx.lineWidth = 11; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(fx, gy - 62); ctx.lineTo(fx - facing * 16, gy - 2);
    ctx.moveTo(fx, gy - 62); ctx.lineTo(fx + facing * 20, gy - 2); ctx.stroke();
    // tunic
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(fx - 17, gy - 118); ctx.lineTo(fx + 17, gy - 118); ctx.lineTo(fx + 21, gy - 52); ctx.lineTo(fx - 21, gy - 52);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = pal.pSoft[p]; ctx.fillRect(fx - 18, gy - 84, 36, 7);
    // head + cap
    ctx.fillStyle = pal.skin[p];
    ctx.beginPath(); ctx.arc(fx, gy - 136, 16, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(fx, gy - 140, 17, Math.PI, Math.PI * 2); ctx.fill();
    ctx.fillRect(fx - 17, gy - 142, 34, 5);
    // badge: circle for player 1, square for player 2 (readable without colour)
    ctx.fillStyle = '#fff';
    if (p === 0) { ctx.beginPath(); ctx.arc(fx, gy - 102, 8, 0, Math.PI * 2); ctx.fill(); }
    else ctx.fillRect(fx - 8, gy - 110, 16, 16);
    ctx.fillStyle = '#161622'; ctx.font = '800 11px system-ui,sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(p + 1), fx, gy - 101);
    // bow arm + bow
    var bx = BOW_X[p], by = BOW_Y, rad = aimAngle * Math.PI / 180;
    ctx.strokeStyle = pal.skin[p]; ctx.lineWidth = 9;
    ctx.beginPath(); ctx.moveTo(fx + facing * 8, gy - 108); ctx.lineTo(bx, by); ctx.stroke();
    ctx.save();
    ctx.translate(bx, by); ctx.scale(facing, 1); ctx.rotate(-rad);
    ctx.strokeStyle = pal.wood; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.arc(0, 0, 52, -1.25, 1.25); ctx.stroke();
    var tx = Math.cos(1.25) * 52, ty = Math.sin(1.25) * 52;
    ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(tx, -ty); ctx.lineTo(isTurn && !anim ? -14 : tx, 0); ctx.lineTo(tx, ty); ctx.stroke();
    if (isTurn && !anim && playing && !S.over) drawArrowShape(-14, 0, 64, col);
    ctx.restore();
    // arrows left pips
    if (S && playing) {
      var left = ARROWS_PER_ROUND - S.shots[p] - (anim && anim.player === p ? 1 : 0);
      for (var i = 0; i < ARROWS_PER_ROUND; i++) {
        ctx.fillStyle = i < left ? pal.gold : 'rgba(128,128,140,.35)';
        ctx.save(); ctx.translate(fx - 22 + i * 22, gy + 24); ctx.rotate(-0.5);
        ctx.fillRect(-2, -11, 4, 22);
        ctx.beginPath(); ctx.moveTo(0, -17); ctx.lineTo(5, -9); ctx.lineTo(-5, -9); ctx.closePath(); ctx.fill();
        ctx.restore();
      }
    }
    ctx.restore();
  }
  function drawArrowShape(x, y, len, col) {
    ctx.strokeStyle = '#e8dcc4'; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + len, y); ctx.stroke();
    ctx.fillStyle = '#d7dde8';
    ctx.beginPath(); ctx.moveTo(x + len + 12, y); ctx.lineTo(x + len, y - 6); ctx.lineTo(x + len, y + 6); ctx.closePath(); ctx.fill();
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - 12, y - 8); ctx.lineTo(x - 8, y); ctx.lineTo(x - 12, y + 8); ctx.closePath(); ctx.fill();
  }
  function drawTarget(t, pal, flash) {
    var pos = targetPos(t, displayPhase);
    ctx.save();
    ctx.globalAlpha = t.hit ? 0.32 : 1;
    ctx.fillStyle = 'rgba(0,0,0,.16)';
    ctx.beginPath(); ctx.ellipse(pos.x, GROUND + 8, t.r * 0.8, 5, 0, 0, Math.PI * 2); ctx.fill();
    var rings = t.gold ? [pal.gold, pal.cream, pal.gold2, pal.cream] : [pal.cream, pal.ring, pal.cream, pal.gold];
    var radii = [1, 0.74, 0.48, 0.24];
    for (var i = 0; i < 4; i++) {
      ctx.fillStyle = rings[i];
      ctx.beginPath(); ctx.arc(pos.x, pos.y, t.r * radii[i] * (flash ? 1.12 : 1), 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = 'rgba(22,22,34,.25)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(pos.x, pos.y, t.r, 0, Math.PI * 2); ctx.stroke();
    if (t.gold && !t.hit) {
      ctx.fillStyle = '#7a5200'; ctx.font = '800 13px system-ui,sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('2', pos.x, pos.y + 1);
    }
    if (t.hit) {
      ctx.strokeStyle = '#161622'; ctx.lineWidth = 4; ctx.lineCap = 'round';
      var d = t.r * 0.45;
      ctx.beginPath();
      ctx.moveTo(pos.x - d, pos.y - d); ctx.lineTo(pos.x + d, pos.y + d);
      ctx.moveTo(pos.x + d, pos.y - d); ctx.lineTo(pos.x - d, pos.y + d);
      ctx.stroke();
    }
    ctx.restore();
    return pos;
  }
  function draw() {
    var pal = PAL[theme] || PAL.dark;
    ctx.clearRect(0, 0, view.vw, view.vh);
    /* scena a tutto schermo: cielo, colline e prato riempiono anche
       fuori dal campo di gioco, niente bande vuote ai lati */
    var groundY = view.oy + GROUND * view.scale;
    var skyFull = ctx.createLinearGradient(0, 0, 0, Math.max(groundY, 1));
    skyFull.addColorStop(0, pal.sky1); skyFull.addColorStop(1, pal.sky2);
    ctx.fillStyle = skyFull; ctx.fillRect(0, 0, view.vw, view.vh);
    ctx.fillStyle = pal.hill;
    ctx.beginPath(); ctx.moveTo(0, groundY);
    ctx.quadraticCurveTo(view.vw * 0.2, groundY - 130 * view.scale, view.vw * 0.42, groundY);
    ctx.quadraticCurveTo(view.vw * 0.62, groundY - 112 * view.scale, view.vw * 0.8, groundY);
    ctx.quadraticCurveTo(view.vw * 0.92, groundY - 84 * view.scale, view.vw, groundY);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = pal.ground; ctx.fillRect(0, groundY, view.vw, view.vh - groundY);
    ctx.fillStyle = pal.ground2; ctx.fillRect(0, groundY, view.vw, Math.max(3, 6 * view.scale));
    /* ciuffi d'erba nel prato in primo piano */
    ctx.strokeStyle = pal.ground2; ctx.lineWidth = 2; ctx.lineCap = 'round';
    for (var gi = 0; gi < 42; gi++) {
      var gx = ((gi * 173) % 997) / 997 * view.vw;
      var gy = groundY + 14 + ((gi * 89) % 211) / 211 * Math.max(0, view.vh - groundY - 20);
      ctx.beginPath();
      ctx.moveTo(gx, gy); ctx.lineTo(gx - 3, gy - 8);
      ctx.moveTo(gx + 4, gy); ctx.lineTo(gx + 5, gy - 10);
      ctx.moveTo(gx + 8, gy); ctx.lineTo(gx + 12, gy - 7);
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(view.ox, view.oy); ctx.scale(view.scale, view.scale);
    // sun / moon + hills
    ctx.fillStyle = theme === 'dark' ? '#f4ecdf' : '#ffd970';
    ctx.beginPath(); ctx.arc(852, 74, 30, 0, Math.PI * 2); ctx.fill();
    if (theme === 'dark') { ctx.fillStyle = '#16303f'; ctx.beginPath(); ctx.arc(866, 64, 26, 0, Math.PI * 2); ctx.fill(); }
    ctx.fillStyle = pal.hill2;
    ctx.beginPath(); ctx.moveTo(0, GROUND);
    ctx.quadraticCurveTo(300, 392, 520, GROUND); ctx.quadraticCurveTo(760, 402, W, GROUND);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = pal.line; ctx.lineWidth = 3; ctx.setLineDash([10, 12]);
    ctx.beginPath(); ctx.moveTo(CX, 96); ctx.lineTo(CX, GROUND); ctx.stroke(); ctx.setLineDash([]);
    // wind flag
    if (S && playing) {
      ctx.strokeStyle = pal.ink; ctx.lineWidth = 4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(CX, GROUND); ctx.lineTo(CX, GROUND - 64); ctx.stroke();
      if (S.wind !== 0) {
        var dir = S.wind > 0 ? 1 : -1, len = 16 + Math.abs(S.wind) * 12;
        ctx.fillStyle = pal.gold;
        ctx.beginPath(); ctx.moveTo(CX, GROUND - 64); ctx.lineTo(CX + dir * len, GROUND - 55); ctx.lineTo(CX, GROUND - 46); ctx.closePath(); ctx.fill();
      }
    }
    if (S) {
      var aim = aiming && aiming.active ? aiming : kbAim;
      var aimAngle = [18, 18];
      if (playing && !S.over) aimAngle[S.turn] = aim ? aim.angle : 24;
      if (anim) aimAngle[anim.player] = anim.angle;
      S.targets.forEach(function (t) {
        var flash = anim && anim.sim.hits.indexOf(t.id) >= 0 && anim.shownHits > anim.sim.hits.indexOf(t.id);
        drawTarget(t, pal, flash && !t.hit);
      });
      drawArcher(0, pal, aimAngle[0], playing && S.turn === 0);
      drawArcher(1, pal, aimAngle[1], playing && S.turn === 1);
      // trajectory preview
      if (aim && humanTurn()) {
        var sim = simulate(S.turn, aim.angle, Math.max(0.12, aim.power));
        ctx.fillStyle = pal.ink;
        for (var i = 2; i < Math.min(sim.path.length, 34); i += 2) {
          ctx.globalAlpha = 0.75 - i / 60;
          ctx.beginPath(); ctx.arc(sim.path[i].x, sim.path[i].y, 4, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
        // power meter
        var mx = BOW_X[S.turn], my = BOW_Y - 96;
        ctx.fillStyle = 'rgba(22,22,34,.35)'; rr(mx - 46, my, 92, 12, 3); ctx.fill();
        ctx.fillStyle = aim.power > 0.85 ? '#ef5b3a' : pal.gold;
        rr(mx - 46, my, 92 * clamp(aim.power, 0, 1), 12, 3); ctx.fill();
      }
      // arrow in flight
      if (anim) {
        var path = anim.sim.path;
        var f = clamp(anim.t / anim.sim.dur, 0, 1) * (path.length - 1);
        var i0 = Math.floor(f), i1 = Math.min(path.length - 1, i0 + 1), fr = f - i0;
        var ax = lerp(path[i0].x, path[i1].x, fr), ay = lerp(path[i0].y, path[i1].y, fr);
        var ang = Math.atan2(path[i1].y - path[i0].y, path[i1].x - path[i0].x);
        ctx.save(); ctx.translate(ax, ay); ctx.rotate(ang);
        drawArrowShape(-52, 0, 52, pal.p[anim.player]);
        ctx.restore();
      }
      particles.forEach(function (pt) {
        ctx.globalAlpha = clamp(pt.life, 0, 1); ctx.fillStyle = pt.col;
        ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2); ctx.fill();
      });
      ctx.globalAlpha = 1;
    }
    if (banner && performance.now() < banner.until && playing) {
      ctx.font = '800 40px system-ui,sans-serif';
      var tw = ctx.measureText(banner.text).width;
      ctx.fillStyle = pal.banner; rr(CX - tw / 2 - 24, 34, tw + 48, 58, 9); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(banner.text, CX, 64);
    }
    ctx.restore();
  }

  /* ---------- main loop ---------- */
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    var frozen = paused || (!playing);
    if (!frozen) {
      for (var i = timers.length - 1; i >= 0; i--) {
        timers[i].t -= dt;
        if (timers[i].t <= 0) { var fn = timers[i].fn; timers.splice(i, 1); fn(); }
      }
      if (anim) {
        anim.t += dt;
        while (anim.shownHits < anim.sim.hitTimes.length && anim.t >= anim.sim.hitTimes[anim.shownHits]) {
          var id = anim.sim.hits[anim.shownHits], tg = S.targets[id];
          sHit(tg.gold);
          if (!reduced) {
            var pos = targetPos(tg, displayPhase);
            for (var q = 0; q < 12; q++) {
              var a = Math.random() * Math.PI * 2, sp = 60 + Math.random() * 150;
              particles.push({ x: pos.x, y: pos.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, r: 3 + Math.random() * 3, life: 0.7, col: tg.gold ? '#f2c14e' : '#ff6b5e' });
            }
          }
          anim.shownHits++;
        }
        if (anim.t >= anim.sim.dur + 0.12) {
          if (anim.rival && pendingSnapshot) {
            var snap = pendingSnapshot; pendingSnapshot = null; anim = null;
            applySnapshot(snap, true);
          } else finishAnim();
        }
      }
      if (S) displayPhase = reduced ? S.phase : lerp(displayPhase, S.phase, Math.min(1, dt * 5));
      particles = particles.filter(function (pt) {
        pt.life -= dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 420 * dt;
        return pt.life > 0;
      });
      if (mode === 'online' && room && playing) {
        beatTimer -= dt;
        if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} }
        var silent = (now - lastPeerSeen) / 1000;
        if (silent > 30 && !S.over) { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
        else if (silent > 9 && !panelOpen && !S.over && !waitingShown) {
          waitingShown = true;
          showPanel('Online', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave match', openMenu);
        }
        if (silent <= 9) waitingShown = false;
        if (hiddenSince && now - hiddenSince > 15000) { openMenu(); }
      }
    }
    draw();
  }
  // idle field behind the start screen
  resetMatch(20261213);
  playing = false;
  requestAnimationFrame(frame);
})();
