// Fallback ear, by loudness only: counts syllable peaks and notices pauses.
function makeEar() {
  const TAU = .022, UP = 2, DOWN = 3, GAP = .09, HOLD = .4, WIN = 5;
  let env = null, floor = -60, valley = 0, peak = -200, rising = false, lastSyl = -9, lastLoud = -9, talk = 0, lastT = null;
  const hits = [];
  return { feed(db, t) {
    const dt = lastT === null ? .016 : Math.min(.1, t - lastT); lastT = t;
    if (env === null) env = valley = floor = db;
    if (db < -95) db = Math.max(db, floor - 6); // start-up zeros are not the room
    env += (db - env) * (1 - Math.exp(-dt / TAU));
    floor += (env - floor) * (1 - Math.exp(-dt / (env < floor ? .15 : 25)));
    const gate = Math.max(floor + 10, -80);
    if (env > gate) lastLoud = t;
    const speaking = t - lastLoud < HOLD;
    if (speaking) talk += dt;
    if (rising) {
      if (env > peak) peak = env;
      else if (env < peak - DOWN) {
        if (peak > gate && t - lastSyl > GAP) { hits.push(talk); lastSyl = t; }
        rising = false; valley = env;
      }
    } else if (env < valley) valley = env;
    else if (env > valley + UP) { rising = true; peak = env; }
    while (hits.length && hits[0] < talk - WIN) hits.shift();
    return { speaking, rate: talk < 1.5 ? null : hits.length / Math.min(WIN, talk), level: Math.max(0, Math.min(1, (env - floor) / 40)) };
  } };
}

const $ = id => document.getElementById(id), B = document.body, KEY = 'prompter.v1';
const SAMPLE = `This is a sample script. Press play and read along with the red marker.

Drag this window by its top edge until it sits right under your webcam. The closer the words are to the lens, the more it looks like you are talking to people instead of reading to them.

If the text runs ahead of you, slow it down with the slider. If you are waiting for it, speed it up. You can also scroll by hand at any moment, and it carries on from there.

When you are ready, choose Paste script and drop in your own words.`;
const app = window.prompter, isMac = app.mac, MOD = isMac ? '⌘' : 'Ctrl+';

// ---------- saved on this computer
const S = { script: SAMPLE, wpm: 140, trim: 100, voice: false, size: 40, tint: 55, float: true };
const L = { pos: 0, mic: '', way: 0 };
const load = o => { for (const k in S) if (o && typeof o[k] === typeof S[k]) S[k] = o[k]; };
try { const o = JSON.parse(localStorage.getItem(KEY) || 'null'); load(o?.s); Object.assign(L, o?.l); } catch {}
const keep = () => { try { localStorage.setItem(KEY, JSON.stringify({ s: S, l: L })); } catch {} };
const save = keep;

// ---------- script layout
let spans = [], tokens = [], english = true, at = 0, hist = [], live = [], gen = 0, said = 0, box = [];
let words = 0, spw = 1.4, height = 0, lineY = 60, pos = 0;
const countWords = s => (s.match(/\S+/g) || []).length;
const syllables = w => { w = w.toLowerCase().replace(/[^a-z]/g, ''); return w.length < 4 ? 1 : Math.max(1, (w.replace(/(?:[^laeiouy]es|[^td]ed|[^l]e)$/, x => x[0]).match(/[aeiouy]+/g) || []).length); };
function build() {
  $('text').replaceChildren(...S.script.replace(/\r/g, '').trim().split('\n').map(l => { const p = document.createElement('p'); if (l.trim()) for (const w of l.trim().split(/\s+/)) { const i = document.createElement('i'); i.textContent = w; p.append(i, ' '); } else p.className = 'gap'; return p; }));
  spans = [...$('text').querySelectorAll('i')];
  const list = spans.map(e => e.textContent); words = list.length; tokens = tokenize(list); at = 0; hist = []; live = []; english = tokens.length >= words * .6; gen++;
  spw = /[a-z]/i.test(S.script) && words ? list.reduce((a, w) => a + syllables(w), 0) / words : 1.5;
  measure();
}
function measure() { height = $('text').offsetHeight; const lh = S.size * 1.28; const vh = $('view').clientHeight; lineY = Math.min(Math.max(lh * 1.1, Math.min(vh * .36, 260)), Math.max(lh * .6, vh - lh * .75)); const wide = $('text').clientWidth - 66; box = spans.map(e => [e.offsetTop, (e.offsetLeft - 40) / wide, (e.offsetLeft - 40 + e.offsetWidth) / wide]); $('mark').style.top = lineY + 'px'; }
// Keep the same words on the reading line when the text rewraps.
function rewrap(change) {
  const ps = [...$('text').children], p = ps.find(e => e.offsetTop + e.offsetHeight > pos) || ps.at(-1);
  const f = p ? (pos - p.offsetTop) / (p.offsetHeight || 1) : 0;
  change?.(); measure(); if (p) pos = p.offsetTop + f * p.offsetHeight; draw();
}
const draw = () => { pos = Math.max(0, Math.min(height, pos)); $('text').style.transform = `translate3d(0,${lineY - S.size * .64 - pos}px,0)`; };

// ---------- scrolling
let holding = false, holdT, playing = false, v = 0, last = 0, heard = null, micOn = null, micBad = false, startId = 0, shown = '';
// 'words' follows what is said; 'pace' follows only how fast it is said, where words can't be recognised; 'timed' uses the slider.
const mode = () => !S.voice || micBad ? 'timed' : reader.failed || !english ? 'pace' : 'words';
const following = () => mode() === 'pace' && micOn;
let quiet = 0;
const pace = () => following() ? Math.max(50, Math.min(320, heard ?? S.wpm)) * (S.trim / 100) : S.wpm;
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function status() {
  let s;
  if (!words) s = 'No script yet';
  else if (playing && mode() === 'words') s = !reader.ready ? (reader.part < 1 ? `Getting voice ready, ${Math.round(reader.part * 100)}%` : 'Getting voice ready') : !micOn ? 'Starting the microphone' : at >= tokens.length ? 'End of script' : micOn.silent ? 'No sound from the microphone' : performance.now() - heardAt < 1500 && heardAt ? (matched ? 'Following your words' : 'Hearing you, finding your place') : micOn.speaking ? 'Hearing you' : 'Listening, start reading';
  else if (playing && following()) s = micOn.speaking ? `Following you, ${Math.round(pace())} wpm` : 'Waiting for your voice';
  else { const left = words * (1 - pos / (height || 1)) / S.wpm * 60; s = pos >= height - 1 ? 'End of script' : `${playing ? '' : 'Paused, '}${clock(left)} left`; }
  if (s !== shown) $('stateText').textContent = shown = s;
}
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(.1, (now - last) / 1000 || 0); last = now;
  if (playing && micOn) micOn.tick(now / 1000, dt);
  if (mode() === 'words') {
    v = 0;
    if (playing && micOn && !holding) { const goal = place(rest()), d = goal - pos; if (Math.abs(d) > .3) { pos += d * (1 - Math.exp(-dt / .38)); draw(); } }
    return status();
  }
  // Going quiet must never strand the reader: ease on for another line and a half, then wait.
  quiet = !following() || micOn.speaking ? 0 : quiet + v * dt;
  const go = playing && words && (quiet < S.size * 1.9 && (!following() || micOn.speaking || pos > 0));
  const target = go ? pace() / 60 * height / words : 0;
  v += (target - v) * (1 - Math.exp(-dt / (following() ? .35 : .18)));
  if (!playing) v = 0;
  if (v > .01) { pos += v * dt; draw(); if (pos >= height) stop(); }
  status();
}
async function play() {
  if (!$('editor').hidden) useScript();
  if (!words) return openEditor();
  if (pos >= height - 1 || (tokens.length && at >= tokens.length)) { pos = 0; seek(); draw(); }
  const id = ++startId; playing = true; $('more').hidden = true; $('moreBtn').ariaExpanded = 'false'; paint(); rewrap();
  quiet = 0; tries = 0; heardAt = 0; matched = 0;
  if (mode() !== 'timed') {
    if (mode() === 'words') reader.load();
    const m = await openMic(); if (id !== startId || !playing) return m?.close(); micOn = m; heard = null; paint();
    if (!m) stop();
  }
}
function stop() { startId++; playing = false; micOn?.close(); micOn = null; $('dot').style.boxShadow = ''; L.pos = pos / (height || 1); keep(); paint(); rewrap(); }
const toggle = () => playing ? stop() : play();
function nudge(d) {
  if (mode() === 'words') { // your voice sets the speed, so the keys step a line up or down
    const top = box[Math.min(tokens[Math.min(at, tokens.length - 1)]?.i ?? 0, box.length - 1)]?.[0] ?? 0, tops = [...new Set(box.map(b => b[0]))], k = Math.max(0, Math.min(tops.length - 1, tops.indexOf(top) - d));
    pos = tops[k]; seek(); draw(); flash(d > 0 ? 'Up a line' : 'Down a line'); return;
  }
  if (mode() === 'pace') { S.trim = Math.max(60, Math.min(160, S.trim + d * 5)); flash(`${S.trim}% of your pace`); }
  else { S.wpm = Math.max(60, Math.min(260, S.wpm + d * 5)); flash(`${S.wpm} wpm`); }
  save(); paint();
}

// ---------- following the words
const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' '), TENS = '- - twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const say = n => n < 20 ? ONES[n] : n < 100 ? TENS[n / 10 | 0] + (n % 10 ? ' ' + ONES[n % 10] : '') : n < 1000 ? `${ONES[n / 100 | 0]} hundred${n % 100 ? ' ' + say(n % 100) : ''}` : n > 1099 && n < 2100 && n % 1000 > 9 ? `${say(n / 100 | 0)} ${n % 100 < 10 ? 'oh ' : ''}${say(n % 100)}` : n < 1e6 ? `${say(n / 1000 | 0)} thousand${n % 1000 ? ' ' + say(n % 1000) : ''}` : n < 1e9 ? `${say(n / 1e6 | 0)} million${n % 1e6 ? ' ' + say(n % 1e6) : ''}` : String(n).split('').map(c => ONES[c]).join(' ');
// Script words as they are spoken, each pointing back at its place on screen.
function tokenize(list) {
  const out = [];
  list.forEach((w, i) => {
    let t = w.toLowerCase().replace(/[’‘]/g, "'").replace(/(\d),(?=\d{3})/g, '$1');
    t = t.replace(/\$(\d+(?:\.\d+)?)/g, '$1 dollars').replace(/%/g, ' percent').replace(/&/g, ' and ').replace(/(\d)\.(\d+)/g, (_, a, b) => `${a} point ${b.split('').join(' ')}`).replace(/\d+/g, n => ` ${n.length > 9 ? n.split('').map(c => ONES[c]).join(' ') : say(+n)} `);
    for (const x of t.split(/[^a-z']+/)) { const c = x.replace(/^'+|'+$/g, ''); if (c) out.push({ w: c, i }); }
  });
  return out;
}
// Where in the script do these last spoken words end? Returns the next token to expect, or null when unsure.
function locate(tokens, at, spoken) {
  const tail = spoken.slice(-8); if (!tail.length) return null;
  const last = tail.at(-1); let best = null, top = 0;
  for (let e = 0; e < tokens.length; e++) {
    if (tokens[e].w !== last) continue;
    let hit = 1, i = e, miss = 0;
    for (let k = tail.length - 2; k >= 0; k--) {
      let j = i - 1; while (j >= Math.max(0, i - 3) && tokens[j].w !== tail[k]) j--;
      if (j >= Math.max(0, i - 3) && j >= 0) { hit++; miss += i - 1 - j; i = j; } else miss++;
    }
    const step = e + 1 - at, need = step >= 0 && step <= 2 ? 1 : step > 0 && step <= 8 ? 2 : step > 0 && step <= 25 || step < 0 && step >= -6 ? 3 : 5;
    if (hit < need || (need > 1 && miss > hit)) continue;
    const score = hit - miss * .3 - Math.min(3, Math.abs(step) * .04) - (step < 0 ? 1 : 0);
    if (best === null || score > top) { best = e + 1; top = score; }
  }
  return best;
}
// Scroll offset for a token: the line rests while its first half is read, then the next one glides in.
function place(k) {
  if (!box.length || !tokens.length) return pos;
  if (k >= tokens.length) return box.at(-1)[0] + S.size * .3;
  const i = tokens[k].i, [top, left] = box[i]; let n = i; while (n < box.length && box[n][0] === top) n++;
  const next = n < box.length ? box[n][0] : top, end = box[n - 1][2] || 1, f = Math.max(0, Math.min(1, (left / end - .45) / .5));
  return top + Math.min((next - top) * f * f * (3 - 2 * f), Math.max(0, lineY - S.size * .64 - 14)); // never push out a line still being read
}
// Gone quiet with only a word or two left on the line? Those were probably said and missed: show the next line.
function rest() {
  if (at < 1 || at >= tokens.length || micOn.speaking || performance.now() - heardAt < 700) return at;
  const top = box[tokens[at].i][0]; if (box[tokens[at - 1].i][0] !== top) return at;
  let k = at; while (k < tokens.length && k - at < 3 && box[tokens[k].i][0] === top) k++;
  return k < tokens.length && box[tokens[k].i][0] !== top ? k : at;
}
function mark() { const n = at >= tokens.length ? spans.length : tokens[at].i; while (said < n) spans[said++]?.classList.add('said'); while (said > n) spans[--said]?.classList.remove('said'); }
// Start again from whatever line is at the marker, after a manual scroll.
function seek() { const k = tokens.findIndex(t => box[t.i][0] + S.size * .64 > pos); at = k < 0 ? tokens.length : k; hist = []; live = []; mark(); }
let tries = 0, heardAt = 0, matched = 0;
function heardWords(text, done) {
  const now = text.split(' ').filter(w => w && w !== '[unk]');
  if (now.join(' ') !== live.join(' ')) { if (now.length > live.length) heardAt = performance.now(); live = now; const k = locate(tokens, at, hist.concat(now)); if (k !== null && k !== at && (done || k < at || micOn?.speaking || !micOn?.everSpoke)) { matched++; at = k; mark(); } } // no guessing ahead in a pause
  if (done) { hist = hist.concat(now).slice(-8); live = []; }
}
// The recogniser: a worker beside this page, given only this script's words to listen for. Sound never leaves the computer.
const reader = {
  worker: null, ready: false, failed: false, part: 0, made: -1, id: 0,
  load() {
    if (this.failed || !english) return;
    if (this.worker) { if (this.loaded) this.prime(); return; }
    const bad = why => { if (this.failed) return; console.warn('voice', why); clearTimeout(t); this.failed = true; this.ready = false; this.worker?.terminate(); paint(); if (playing) stop(); note('Word following couldn’t load here, so the scroll will match your talking speed instead. Press play to carry on.'); };
    const t = setTimeout(() => bad('slow'), 60000);
    try { this.worker = new Worker('voice/worker.js'); } catch (e) { return bad(e); }
    this.worker.onerror = e => bad(e.message);
    this.worker.onmessage = ({ data: m }) => {
      if (!m) { if (this.pending && !this.ready) { this.ready = true; this.pending = false; paint(); } return; } // answer to 'create'
      if (m.event === 'progress') { this.part = m.part; status(); }
      else if (m.event === 'load') { clearTimeout(t); this.part = 1; this.loaded = true; this.prime(); }
      else if (m.event === 'error') { if (!this.ready || ++this.fails > 20) { this.loaded = true; bad(m.error); } }
      else if (playing && m.recognizerId === 'r' + this.id && this.ready) { if (m.result?.partial != null) heardWords(m.result.partial, false); else if (m.result?.text != null) heardWords(m.result.text, true); }
    };
    this.worker.postMessage({ action: 'load', modelUrl: new URL('voice/', document.baseURI).href });
  },
  prime() { // one listening vocabulary per script
    if (this.made === gen) return;
    if (this.made >= 0) this.worker.postMessage({ action: 'remove', recognizerId: 'r' + this.id });
    this.made = gen; this.ready = false; this.pending = true; this.id++;
    const lines = []; for (let i = 0; i < tokens.length; i += 12) lines.push(tokens.slice(i, i + 16).map(t => t.w).join(' '));
    this.worker.postMessage({ action: 'create', recognizerId: 'r' + this.id, sampleRate: 16000, grammar: JSON.stringify([...lines, '[unk]']) });
  },
  fails: 0,
  hear(buf, rate) { if (!this.ready) return; const data = Float32Array.from(buf, x => x * 32768); this.worker.postMessage({ action: 'audioChunk', recognizerId: 'r' + this.id, data, sampleRate: rate }, [data.buffer]); },
  pause() { hist = []; live = []; if (this.ready) this.worker.postMessage({ action: 'retrieveFinalResult', recognizerId: 'r' + this.id }); }
};

// ---------- microphone
// Another call can leave one kind of capture silent on a Mac, so there is a second and third way to ask.
const WAYS = [{ echoCancellation: false, noiseSuppression: false, autoGainControl: true }, { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, { echoCancellation: false, noiseSuppression: false, autoGainControl: false }];
async function listMics() {
  try {
    const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.label);
    if (!all.length) return;
    $('mic').replaceChildren(new Option('Computer’s default', ''), ...all.map(d => new Option(d.label, d.deviceId)));
    $('mic').value = all.some(d => d.deviceId === L.mic) ? L.mic : '';
  } catch {}
}
async function openMic() {
  if (!await app.micAllowed()) { micBad = true; seek(); paint(); note('This app isn’t allowed to use the microphone. Turn it on in System Settings, then quit and open the app again.', isMac ? 'Open settings' : '', app.micSettings); return null; }
  let stream, ctx;
  const ask = () => navigator.mediaDevices.getUserMedia({ audio: { ...WAYS[L.way % 3], ...(L.mic ? { deviceId: { exact: L.mic } } : {}) } });
  try {
    try { stream = await ask(); } catch (e) { if (!L.mic || e.name === 'NotAllowedError') throw e; L.mic = ''; stream = await ask(); } // the chosen mic was unplugged
    ctx = new AudioContext(); await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 1200))]);
    if (ctx.state !== 'running') throw Object.assign(new Error(), { name: 'Click' });
  } catch (e) {
    stream?.getTracks().forEach(t => t.stop()); ctx?.close();
    if (e.name === 'Click') note('Click the play button once so the app can start listening.');
    else { micBad = true; seek(); paint(); note(e.name === 'NotFoundError' ? 'No microphone found, so voice is off for now. Press play to scroll at your set speed.' : 'The microphone isn’t available here, so voice is off for now. Press play to scroll at your set speed.'); }
    return null;
  }
  listMics();
  const track = stream.getAudioTracks()[0], from = performance.now();
  const hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 300 }), lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 2500 });
  const an = new AnalyserNode(ctx, { fftSize: 1024 }), buf = new Float32Array(1024), ear = makeEar();
  const src = ctx.createMediaStreamSource(stream); src.connect(hp).connect(lp).connect(an);
  track.onended = () => { if (playing && micOn === m) { stop(); note('The microphone was disconnected. Press play to try again.'); } };
  let tap = null;
  if (mode() === 'words') { // hand the sound to the recogniser on this computer
    const soft = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 7000 });
    tap = ctx.createScriptProcessor(4096, 1, 1); src.connect(soft).connect(tap); tap.connect(ctx.destination); tap.soft = soft;
    let loudest = .004, carry = 0;
    tap.onaudioprocess = e => {
      const x = e.inputBuffer.getChannelData(0), step = ctx.sampleRate / 16000, out = new Float32Array(Math.ceil((x.length - carry) / step)); let n = 0, top = 0, k = carry;
      for (; k < x.length; k += step) { const i = k | 0, f = k - i, y = x[i] + ((x[i + 1] ?? x[i]) - x[i]) * f; out[n++] = y; if (y > top) top = y; else if (-y > top) top = -y; }
      carry = k - x.length; if (top > m.peak) m.peak = top;
      loudest = Math.max(top, loudest * .985, .0008); const gain = Math.max(1, Math.min(300, .35 / loudest)); // lift quiet microphones
      for (let i = 0; i < n; i++) out[i] *= gain;
      reader.hear(out.subarray(0, n), 16000);
    };
  }
  const m = { keep: [src, hp, lp, an, tap], speaking: false, everSpoke: false, peak: 0, from, name: track.label, async check() {
    // Two seconds of pure silence means no sound is reaching the app at all: try the other ways, then say so.
    if (m.told || m.peak > .00004 || !tap || performance.now() - from < 2200) return;
    m.told = true;
    if (++tries < 3) { L.way = (L.way + 1) % 3; keep(); const id = startId; micOn.close(); micOn = null; const again = await openMic(); if (id !== startId || !playing) return again?.close(); micOn = again; if (!again) stop(); return; }
    m.silent = true;
    note(`No sound is coming from “${track.label || 'the microphone'}”. Check that it isn’t muted, or pick another one.`, 'Pick microphone', () => { $('more').hidden = false; $('moreBtn').ariaExpanded = 'true'; listMics(); });
  }, tick(t, dt) {
    if (m.silent && m.peak > .00004) { m.silent = false; $('note').hidden = true; }
    if (performance.now() - from > 2200) m.check();
    an.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x;
    const r = ear.feed(10 * Math.log10(s / buf.length + 1e-10), t); m.speaking = r.speaking; if (r.speaking) m.everSpoke = true; $('meter').firstChild.style.transform = `scaleX(${r.level.toFixed(2)})`;
    if (r.rate && r.speaking) { const w = r.rate * 60 / spw; heard = heard === null ? (S.wpm + w) / 2 : heard + (w - heard) * (1 - Math.exp(-dt / 1.2)); }
    $('dot').style.boxShadow = `0 0 0 ${(r.level * 6).toFixed(1)}px rgb(255 77 61/.45)`;
  }, close() { stream.getTracks().forEach(t => { t.onended = null; t.stop(); }); if (tap) tap.onaudioprocess = null; ctx.close(); $('meter').firstChild.style.transform = ''; reader.pause(); } };
  return m;
}

// ---------- painting and messages
let flashT, noteFn;
const flash = s => { $('flash').textContent = s; $('flash').classList.add('on'); clearTimeout(flashT); flashT = setTimeout(() => $('flash').classList.remove('on'), 900); };
const note = (s, label, fn) => { $('noteText').textContent = s; $('noteAct').hidden = !label; $('noteAct').textContent = label || ''; noteFn = fn; $('note').hidden = false; };
function paint() {
  if (B.classList.contains('playing') !== playing) app.playing(playing);
  B.classList.toggle('playing', playing);
  B.classList.toggle('float', S.float); $('float').textContent = S.float ? 'Stop floating' : 'Float on top'; $('float').ariaPressed = S.float; $('float').title = S.float ? 'Make this an ordinary solid window' : 'See-through, and above every other window'; $('tintRow').hidden = !S.float;
  $('play').ariaLabel = playing ? 'Pause' : 'Play'; $('playIcon').setAttribute('d', playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z');
  const f = mode() === 'pace', wd = mode() === 'words', r = $('speed'); r.hidden = wd;
  r.min = 60; r.max = f ? 160 : 260; r.value = f ? S.trim : S.wpm; r.ariaLabel = f ? 'Percent of your speaking pace' : 'Scroll speed in words per minute';
  $('speedOut').textContent = wd ? 'Moves as you speak' : f ? `${S.trim}% pace` : `${S.wpm} wpm`;
  $('voice').ariaPressed = S.voice;
  document.documentElement.style.setProperty('--size', S.size + 'px'); document.documentElement.style.setProperty('--tint', S.tint / 100);
  $('size').value = S.size; $('sizeOut').textContent = S.size; $('tint').value = S.tint; $('tintOut').textContent = S.tint + '%';
  status();
}
let awakeT; const wake = () => { if (!B.classList.contains('awake')) { B.classList.add('awake'); rewrap(); } clearTimeout(awakeT); awakeT = setTimeout(() => { B.classList.remove('awake'); rewrap(); }, 2200); };
for (const e of ['pointermove', 'pointerdown', 'focusin']) $('card').addEventListener(e, () => playing && wake());

// ---------- editor
let tall = null;
function openEditor() {
  if (playing) stop();
  $('script').value = S.script === SAMPLE ? '' : S.script; $('editor').hidden = false; $('note').hidden = true; tally(); $('script').focus();
  if (innerHeight < 440) { tall = innerHeight; app.setHeight(460); }
}
function closeEditor() {
  $('editor').hidden = true;
  if (tall) { app.setHeight(tall); tall = null; }
}
function setScript(t) { S.script = t; pos = 0; L.pos = 0; save(); build(); draw(); paint(); label(); if (S.voice) reader.load(); }
function useScript() { const t = $('script').value; if (t.trim() && t !== S.script) setScript(t); closeEditor(); }
const label = () => $('edit').textContent = S.script === SAMPLE ? 'Paste script' : 'Edit script';
const tally = () => { const n = countWords($('script').value); $('count').textContent = n ? `${n.toLocaleString()} words, about ${clock(n / S.wpm * 60)} at ${S.wpm} wpm` : ''; $('done').disabled = !n; $('done').style.opacity = n ? 1 : .45; };
$('script').oninput = tally; $('done').onclick = useScript; $('cancel').onclick = closeEditor; $('edit').onclick = openEditor;
$('clear').onclick = () => { $('script').select(); document.execCommand('delete'); $('script').focus(); }; // stays undoable
addEventListener('paste', e => {
  if (!$('editor').hidden) return;
  const t = e.clipboardData?.getData('text/plain'); if (!t?.trim()) return;
  e.preventDefault(); if (playing) stop(); const old = S.script; setScript(t);
  note(`New script loaded, ${words.toLocaleString()} words.`, 'Undo', () => setScript(old));
});

// ---------- controls
$('play').onclick = toggle; $('restart').onclick = () => { pos = 0; seek(); draw(); status(); };
$('speed').oninput = e => { S[mode() === 'pace' ? 'trim' : 'wpm'] = +e.target.value; save(); paint(); };
$('size').oninput = e => rewrap(() => { S.size = +e.target.value; save(); paint(); });
$('mic').onchange = e => { L.mic = e.target.value; L.way = 0; keep(); if (playing) { stop(); play(); } };
$('tint').oninput = e => { S.tint = +e.target.value; save(); paint(); };
$('moreBtn').onclick = () => { listMics(); $('more').hidden = !$('more').hidden; $('moreBtn').ariaExpanded = !$('more').hidden; };
$('noteX').onclick = () => $('note').hidden = true; $('noteAct').onclick = () => { $('note').hidden = true; noteFn?.(); };
$('voice').onclick = () => { if (playing) stop(); S.voice = !S.voice; micBad = false; save(); seek(); paint(); if (S.voice) { reader.load(); flash('Press play and talk'); } };
$('view').addEventListener('wheel', e => { e.preventDefault(); pos += e.deltaY; draw(); holding = true; clearTimeout(holdT); holdT = setTimeout(() => { seek(); holding = false; }, 350); }, { passive: false });
let grabY = null; $('view').onpointerdown = e => { grabY = e.clientY; holding = true; $('view').setPointerCapture(e.pointerId); };
$('view').onpointermove = e => { if (grabY !== null) { pos -= e.clientY - grabY; grabY = e.clientY; draw(); } };
$('view').onpointerup = $('view').onpointercancel = () => { if (grabY !== null) { seek(); holding = false; } grabY = null; L.pos = pos / (height || 1); keep(); };

// A key can arrive from the page, the menu or the system-wide shortcut: count it once.
let lastKey = 0, lastFrom = '';
const once = (from, fn) => { const n = performance.now(); if (from !== lastFrom && n - lastKey < 80) return; lastKey = n; lastFrom = from; fn(); };
addEventListener('keydown', e => {
  const mod = isMac ? e.metaKey : e.ctrlKey, editing = !$('editor').hidden;
  if (mod && !e.shiftKey && !e.altKey) {
    if (e.key === '.') { e.preventDefault(); if (!e.repeat) once('page', toggle); return; }
    if (!editing && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); once('page', () => nudge(e.key === 'ArrowUp' ? 1 : -1)); return; }
  }
  if (e.key === 'Escape') { if (editing) closeEditor(); else { $('more').hidden = true; $('moreBtn').ariaExpanded = 'false'; } return; }
  if (editing || mod || e.altKey || e.target.matches('input,button')) return;
  if (e.key === ' ') { e.preventDefault(); if (!e.repeat) toggle(); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pos += (e.key === 'ArrowDown' ? 1 : -1) * S.size * 1.28; draw(); seek(); }
});

// ---------- the window
function setFloat(on) { S.float = on; keep(); app.float(on); paint(); }
$('float').onclick = () => setFloat(!S.float);
$('snap').onclick = app.snap; $('close').onclick = app.close; $('hide').onclick = app.hide;
app.on(what => ({
  toggle: () => once('app', toggle), faster: () => once('app', () => nudge(1)), slower: () => once('app', () => nudge(-1)),
  edit: () => $('editor').hidden && openEditor(), top: () => $('restart').click(), float: () => setFloat(!S.float)
})[what]?.());
$('keys').replaceChildren(...[
  [`${MOD}.`, 'Pause or resume, from any app while floating'], [`${MOD}↑  ${MOD}↓`, 'Faster or slower while playing. When following your voice, up or down a line'],
  ['Space', 'Pause or resume, in this window'], [`${MOD}T`, 'Float on top, or stop'], [`${MOD}W`, 'Close the app']
].flatMap(([a, b]) => { const x = document.createElement('dt'), y = document.createElement('dd'); x.textContent = a; y.textContent = b; return [x, y]; }));
let rs = null;
$('grab').onpointerdown = e => { rs = { x: e.screenX, y: e.screenY, w: innerWidth, h: innerHeight }; $('grab').setPointerCapture(e.pointerId); };
$('grab').onpointermove = e => { if (rs) app.setSize(rs.w + e.screenX - rs.x, rs.h + e.screenY - rs.y); };
$('grab').onpointerup = $('grab').onpointercancel = () => rs = null;

// ---------- go
build(); paint(); label(); measure(); pos = L.pos * height; seek(); draw(); requestAnimationFrame(frame);
app.float(S.float);
new ResizeObserver(() => rewrap()).observe($('card'));
document.fonts.ready.then(() => rewrap());
if (S.voice) reader.load();
addEventListener('pagehide', () => { L.pos = pos / (height || 1); keep(); });
