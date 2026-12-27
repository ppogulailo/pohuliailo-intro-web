import { HandLandmarker, FaceLandmarker, ImageSegmenter } from './lib/vision_bundle.mjs';

const TEST = new URLSearchParams(location.search).get('test');
const SHOW = new URLSearchParams(location.search).has('fps');
const SECONDS = 8, PAVLO = 31, YELLOW = '#eeff82', MONO = '"SF Mono", ui-monospace, Menlo, Consolas, monospace';
const $ = id => document.getElementById(id), stage = $('c'), ctx = stage.getContext('2d'), SW = stage.width, SH = stage.height;
const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true });
const layer = (w = 8, h = 8, read = false) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d', read ? { willReadFrequently: true } : undefined)]; };   // read = its pixels are looked at; all others stay on the graphics chip
const [live, lctx] = layer(), [mini, nctx] = layer(), [map, mctx] = layer(8, 8, true);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y), mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
let W = 960, H = 738, clock = 0, state = 'idle', since = 0, count = 0, log = [], best = 0;
try { best = +localStorage.hussBest || 0; } catch { }

// ---------- loading, with real progress. The three big files come from free public servers, checked by their fingerprint; on localhost everything is next to the page ----------
const ROOT = new URL('.', import.meta.url).href, LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && TEST !== 'cdn', MODELS = 'https://storage.googleapis.com/mediapipe-models/', VISION = '/@mediapipe/tasks-vision@1.5.0/wasm/vision_wasm_internal.wasm';
const FAR = {
  'vision_wasm_internal.wasm': ['19a52123f13011bc106556d5c40f5deda922e01220ebb9acca9b2c7292bd0122', `https://cdn.jsdelivr.net/npm${VISION}`, `https://unpkg.com${VISION}`],
  'hand_landmarker.task': ['fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1', `${MODELS}hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`],
  'face_landmarker.task': ['64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff', `${MODELS}face_landmarker/face_landmarker/float16/1/face_landmarker.task`],
};
let CHIP = 'GPU', finder, faces, make, got = 0, all = 25.7e6, ready = null;
async function pull(name) {
  const [print, ...far] = FAR[name] || [], from = LOCAL || !far.length ? [`${ROOT}lib/${name}`] : far; let bad;
  for (const url of from) try {
    const before = got, r = await fetch(url); if (!r.ok) throw Error(`${url}: ${r.status}`);
    const parts = [], reader = r.body.getReader(); for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; if (state === 'loading') $('go').textContent = `loading ${Math.min(99, Math.round(got / all * 100))}%`; }
    const blob = new Blob(parts); if (from !== far) return blob;
    const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join(''); if (hex === print) return blob; got = before; throw Error(`${url}: not the same file`);
  } catch (e) { console.warn(e); bad = e; }
  throw bad;
}
const load = () => ready ||= (async () => {
  const [wasm, hand, face] = await Promise.all(['vision_wasm_internal.wasm', 'hand_landmarker.task', 'face_landmarker.task'].map(pull));
  const files = { wasmLoaderPath: `${ROOT}lib/vision_wasm_internal.js`, wasmBinaryPath: URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' })) };
  make = async (kind, blob, more) => { const buffer = async () => new Uint8Array(await blob.arrayBuffer()), go = async delegate => kind.createFromOptions(files, { baseOptions: { modelAssetBuffer: await buffer(), delegate }, runningMode: 'VIDEO', ...more }); return go('GPU').catch(() => { CHIP = 'CPU'; return go('CPU'); }); };
  finder = await make(HandLandmarker, hand, { numHands: 2, minHandDetectionConfidence: .2, minHandPresenceConfidence: .15, minTrackingConfidence: .2 });
  faces = await make(FaceLandmarker, face, { numFaces: 1 });
})().catch(e => { ready = null; throw e; });

// ---------- camera: only the part that is on the screen is looked at ----------
async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(Error('no camera here'), { name: 'NoCamera' });
  const tall = innerHeight > innerWidth;
  video.srcObject = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: tall ? 960 : 1280 }, height: { ideal: tall ? 1280 : 720 }, frameRate: { ideal: 30 } } });
  await video.play(); fit(video.videoWidth, video.videoHeight);
}
let crop = { x: 0, y: 0, w: 1, h: 1 };
function fit(vw, vh) {
  const a = Math.min(1.3, Math.max(.9, vw / vh)), w = Math.min(vw, vh * a), h = w / a; crop = { x: (vw - w) / 2, y: (vh - h) / 2, w, h };
  W = Math.round(Math.min(720, w)); H = Math.round(W / a); live.width = W; live.height = H; heat.width = cool.width = Math.min(600, W); heat.height = cool.height = Math.round(heat.width / a); hands = []; face = null; still = null; tone = null; person = null; outside(); clearEffect();
}

// ---------- where is the face ----------
let face = null, faceAt = -9;
function findFace(stamp) {
  const l = faces.detectForVideo(live, stamp).faceLandmarks[0]; if (!l) { if (face && ++face.miss > (effect === 'santa' ? 30 : 8)) face = null; return; }
  const P = i => ({ x: l[i].x * W, y: l[i].y * H }), top = P(10), chin = P(152), a = P(234), b = P(454), nose = P(1), w = dist(a, b), h = dist(top, chin), c = mid(a, b), turn = ((nose.x - c.x) * (b.x - a.x) + (nose.y - c.y) * (b.y - a.y)) / (w * w);
  const now = { cx: (top.x + chin.x) / 2, cy: (top.y + chin.y) / 2, ux: (b.x - a.x) / w, uy: (b.y - a.y) / w, w: Math.max(w, h * .72), h, turn, gap: Math.max(0, dist(P(13), P(14)) / h), miss: 0 };
  if (face) for (const k in now) if (k !== 'miss' && k !== 'go') now[k] = face[k] + (now[k] - face[k]) * (k === 'cx' || k === 'cy' ? .65 : .35);
  face = now;
}

// ---------- the counter: skin that moves there and back, everything measured in faces ----------
const ycc = (r, g, b) => [.299 * r + .587 * g + .114 * b, -.169 * r - .331 * g + .5 * b, .5 * r - .419 * g - .081 * b];
const axis = () => ({ on: false, lo: 0, hi: 0, loT: 0, hiT: 0, dir: 0, legs: [] });
let skinNow = new Uint8Array(0), skinAt = -9, arms = [], still = null, stillAt = 0, tone = null;
const rest = () => { arms = [-1, 1].map(side => ({ side, a: [axis(), axis()], seen: -9, lead: null, last: -9, x: 0, y: 0 })); };
rest();
function stroke(z, p, now, big) {
  if (!z.on) { Object.assign(z, { on: true, lo: p, hi: p, loT: now, hiT: now, dir: 0, legs: [] }); return false; }
  if (p >= z.hi) { z.hi = p; z.hiT = now; } if (p <= z.lo) { z.lo = p; z.loT = now; }
  let d = 0, from = 0;
  if (z.dir !== 1 && p - z.lo > big) { d = 1; from = z.loT; z.hi = p; z.hiT = now; } else if (z.dir !== -1 && z.hi - p > big) { d = -1; from = z.hiT; z.lo = p; z.loT = now; }
  if (d) { z.dir = d; z.legs = [...z.legs, { from, t: now }].slice(-3); }
  return !!d;
}
function waves(now) {                                                      // returns the arms that made a stroke in this frame
  if (!face) return [];
  const h = W > H ? 90 : 120, w = Math.round(h * W / H), k = h / H; if (map.width !== w || map.height !== h) { map.width = w; map.height = h; still = null; }
  if (mini.width !== w || mini.height !== h) { mini.width = w; mini.height = h; } nctx.drawImage(live, 0, 0, w, h); mctx.drawImage(mini, 0, 0);
  const d = mctx.getImageData(0, 0, w, h).data, fw = face.w * k, fh = face.h * k, cx = face.cx * k, cy = face.cy * k;
  const m = [[], [], []]; for (let y = Math.max(0, cy | 0); y <= Math.min(h - 1, cy + fh * .15); y++) for (let x = Math.max(0, cx - fw * .2 | 0); x <= Math.min(w - 1, cx + fw * .2); x++) { const i = (y * w + x) * 4; ycc(d[i], d[i + 1], d[i + 2]).forEach((q, n) => m[n].push(q)); }
  if (m[0].length) { const n = m.map(q => q.sort((a, b) => a - b)[q.length >> 1]); tone = tone ? tone.map((q, i) => q + (n[i] - q) * .03) : n; } if (!tone) return [];
  still ||= new Float32Array(w * h); if (skinNow.length !== w * h) skinNow = new Uint8Array(w * h); skinAt = now; const keep = Math.min(.1, Math.max(0, now - stillAt) / 4), sum = [[0, 0, 0], [0, 0, 0]], [t0, t1, t2] = tone; stillAt = now;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const o = i * 4, r = d[o], g = d[o + 1], b = d[o + 2], u = -.169 * r - .331 * g + .5 * b - t1, v = .5 * r - .419 * g - .081 * b - t2;
    const skin = skinNow[i] = u * u + v * v < 81 && .299 * r + .587 * g + .114 * b > t0 * .45 && ((x - cx) / (fw * .75)) ** 2 + ((y - cy) / (fh * .8)) ** 2 > 1 ? 1 : 0;
    still[i] += (skin - still[i]) * keep; if (!skin || still[i] > .75) continue;
    const q = sum[x < cx ? 0 : 1]; q[0]++; q[1] += x; q[2] += y;
  }
  const hit = [];
  arms.forEach((s, i) => {
    const [n, x, y] = sum[i]; if (n < fw * fh * .05) { if (now - s.seen > .3) s.a.forEach(z => z.on = false); return; }
    s.seen = now; s.x = x / n / k; s.y = y / n / k; if (now - s.last > .9) s.lead = null;
    s.a.forEach((z, j) => {
      if (!stroke(z, j ? y / n : x / n, now, fw * (j ? BIG_Y : BIG_X)) || z.legs.length < 2) return;
      const [p, q] = z.legs.slice(-2); if (q.t - q.from < .32 && q.t - p.from < .85 && now - s.last > .1 && (s.lead ?? j) === j) { s.lead = j; s.last = now; hit.push(s); }
    });
  });
  return hit;
}
let BIG_X = .4, BIG_Y = .3, GAP = .12, turnSide = 1;
function beat(hit, now) {                                                  // both hands together are one huss
  if (!hit.length || now - (log.at(-1)?.t ?? -9) < GAP) return;
  const s = hit.find(q => q.side === turnSide) || hit[0]; turnSide = -s.side; count++; log.push({ t: now, n: count, side: s.side }); throwWord(s, now); sing(s.side * .4);
}

// ---------- hands ----------
const FINGERS = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [0, 9, 10, 11, 12], [0, 13, 14, 15, 16], [0, 17, 18, 19, 20]];
let hands = [];
let nextId = 1;
// The palm is followed quickly, the fingers are smoothed against the palm: a wave has no lag, turning fingers do not shake.
const ease = (hz, dt) => 1 - Math.exp(-2 * Math.PI * hz * dt);
function steady(h, f) {                                                    // calm when the hand rests, glued to it when it moves
  const PALM = [0, 5, 9, 13, 17], c = PALM.reduce((s, i) => ({ x: s.x + h[i].x / 5, y: s.y + h[i].y / 5 }), { x: 0, y: 0 });
  const size = Math.max(dist(h[0], h[9]), dist(h[5], h[17]) * 1.25, 1);
  if (!f) f = { t: clock, c, size, v: 0, p: h.map(q => ({ x: (q.x - c.x) / size, y: (q.y - c.y) / size, v: 0 })), bad: 0 };
  else {
    const dt = Math.min(.2, Math.max(.008, clock - f.t)); f.t = clock;
    const go = dist(c, f.c) / f.size / dt; f.v += (go - f.v) * ease(6, dt); const fast = Math.max(f.v, go * .7); f.size += (size - f.size) * ease(1.6 + fast, dt);
    const a = ease(1.6 + 3.2 * fast, dt); f.c = { x: f.c.x + (c.x - f.c.x) * a, y: f.c.y + (c.y - f.c.y) * a };
    const now = h.map(q => ({ x: (q.x - c.x) / f.size, y: (q.y - c.y) / f.size })), jump = now.reduce((s, q, i) => s + dist(q, f.p[i]), 0) / 21;
    if (jump > 0.5 && f.bad < 1 && fast < 2) f.bad++;                         // the finder mixed the fingers up for a moment: wait and see
    else { f.bad = 0; now.forEach((q, i) => { const o = f.p[i], s = dist(q, o) / dt; o.v += (s - o.v) * ease(3, dt); const e = ease(1.1 + .9 * o.v + 2 * fast, dt); o.x += (q.x - o.x) * e; o.y += (q.y - o.y) * e; }); }
  }
  h.f = f; h.palm = f.size; h.forEach((q, i) => { q.x = f.c.x + f.p[i].x * f.size; q.y = f.c.y + f.p[i].y * f.size; });
}
// a fast hand is a blur and the finder loses it: until it is found again, the bones ride on the moving skin
function skinNear(x, y, r) {
  const w = map.width, h = map.height, k = h / H; x *= k; y *= k; r *= k; let n = 0, sx = 0, sy = 0;
  for (let j = Math.max(0, Math.ceil(y - r)); j <= Math.min(h - 1, y + r); j++) for (let i = Math.max(0, Math.ceil(x - r)); i <= Math.min(w - 1, x + r); i++) if (skinNow[j * w + i] && (i - x) ** 2 + (j - y) ** 2 <= r * r) { n++; sx += i; sy += j; }
  return n ? { x: sx / n / k, y: sy / n / k, fill: n / (Math.PI * r * r) } : null;
}
function settle(p, palm) { if (skinAt !== clock) return null; for (const r of [3, 2, 1.3, .9]) if (!(p = skinNear(p.x, p.y, palm * r))) return null; return p; }
function ride(h) {
  const c = h.f.c, s = settle(c, h.palm); if (!s || s.fill < .25 || hands.some(q => q !== h && dist(q.f.c, s) < h.palm)) return false;
  const x = s.x - h.skin.x * .5 - c.x, y = s.y - h.skin.y * .5 - c.y; if (Math.hypot(x, y) > h.palm * 2.2) return false;
  h.forEach(q => { q.x += x; q.y += y; }); h.f.c = { x: c.x + x, y: c.y + y }; h.f.t = clock; return true;
}
function follow(found) {                                                   // keep each hand's identity and calm the jitter
  const old = [...hands]; hands = [];
  for (const f of found) {
    const h = f.map(p => ({ x: p.x * W, y: p.y * H })), palm = Math.max(1, dist(h[0], h[9]), dist(h[5], h[17]) * 1.25); if (hands.some(q => dist(q[9], h[9]) < palm * .5)) continue;   // the same hand twice
    h.touch = dist(h[4], h[12]) / palm; h.reach = dist(h[12], h[0]) / palm;
    let k = -1, best = W * .25; old.forEach((o, i) => { const d = o ? dist(o[9], h[9]) : 1e9; if (d < best) { best = d; k = i; } });
    if (k >= 0) { const o = old[k]; old[k] = null; h.id = o.id; h.age = (o.age || 0) + 1; steady(h, o.f); } else { h.id = nextId++; h.age = 0; steady(h, null); }
    const s = settle(h.f.c, h.palm); h.skin = s ? { x: s.x - h.f.c.x, y: s.y - h.f.c.y } : { x: 0, y: 0 }; hands.push(h);
  }
  for (const o of old) if (o && hands.length < 2 && (o.miss = (o.miss || 0) + 1) <= 6 && (ride(o) || effect !== 'huss' && o.miss <= 4)) hands.push(o);
  hands.sort((a, b) => a[9].x - b[9].x);
}
function drawHand(h) {
  ctx.globalAlpha = 1 - (h.miss || 0) * .1;                                                     // bones of a 3D rig: two flat blue faces each
  ctx.lineJoin = 'miter'; ctx.lineWidth = Math.max(1.4, W / 640); ctx.strokeStyle = 'rgba(255,255,255,.92)';
  for (const f of FINGERS) for (let i = 0; i < 4; i++) {
    const a = h[f[i]], b = h[f[i + 1]], l = dist(a, b); if (l < 2) continue;
    const x = (b.x - a.x) / l, y = (b.y - a.y) / l, t = Math.min(h.palm * (i ? .062 - i * .008 : .05), l * .3), m = { x: a.x + x * l * .22, y: a.y + y * l * .22 }, p = { x: m.x - y * t, y: m.y + x * t }, q = { x: m.x + y * t, y: m.y - x * t }, lit = x > y;
    for (const [e, ink] of [[p, lit ? '#1d3f9e' : '#3f6fd8'], [q, lit ? '#3f6fd8' : '#1d3f9e']]) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(e.x, e.y); ctx.lineTo(b.x, b.y); ctx.closePath(); ctx.fillStyle = ink; ctx.fill(); }
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(p.x, p.y); ctx.lineTo(b.x, b.y); ctx.lineTo(q.x, q.y); ctx.closePath(); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

// ---------- words ----------
let words = [];
const SPOTS = [[.9, -.7], [.75, .75], [.15, -1.15], [1.15, .1], [-.55, .95], [-.75, -.75]];
function throwWord(s, now) {
  const n = count % 3, size = W * [.115, .135, .15][n], hw = size * 1.08, hh = size * .5; let pick = null;
  SPOTS.forEach((_, k) => {
    const [a, b] = SPOTS[(count + k) % SPOTS.length], x = Math.min(W - hw, Math.max(hw, s.x + a * s.side * (face.w * .4 + hw * .6))), y = Math.min(H - hh, Math.max(hh, s.y + b * (face.w * .5 + hh)));
    const onFace = Math.max(0, 1 - Math.hypot((x - face.cx) / (face.w * .5 + hw * .8), (y - face.cy) / (face.h * .55 + hh * .8))) * 6, bad = onFace + words.filter(w => now - w.t < .8).reduce((q, w) => q + Math.max(0, 1 - Math.max(Math.abs(w.x - x) / (hw + w.size), Math.abs(w.y - y) / (hh + w.size * .45))), 0) + k * .01;
    if (!pick || bad < pick.bad) pick = { x, y, bad };
  });
  const dx = pick.x - s.x, dy = pick.y - s.y, l = Math.hypot(dx, dy) || 1;
  words.push({ t: now, x: pick.x, y: pick.y, dx: dx / l, dy: dy / l, far: Math.min(l * .8, size * 2), size, tilt: Math.max(-.16, Math.min(.16, dx / l * dy / l * .4)) + (n - 1) * .04, ink: count % 2 ? '#fff' : YELLOW });
  if (words.length > 14) words.shift();
}
const stamps = new Map();
function stamp(size, ink) {
  const key = `${Math.round(size)}${ink}`; if (stamps.has(key)) return stamps.get(key);
  const [c, x] = layer(Math.ceil(size * 2.9), Math.ceil(size * 1.7)); x.font = `800 ${size}px Inter, sans-serif`; if ('letterSpacing' in x) x.letterSpacing = `${-size * .05}px`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = 14; x.fillStyle = ink; x.fillText('huss', c.width / 2, c.height / 2);
  if (stamps.size > 12) stamps.clear(); stamps.set(key, c); return c;
}
function drawWords(now) {
  words = words.filter(w => now - w.t < 1); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const w of words) {
    const a = now - w.t, out = 1 - (1 - Math.min(1, a / .3)) ** 3, pop = a < .07 ? .6 + .52 * (a / .07) : 1.12 - .12 * Math.min(1, (a - .07) / .08);
    ctx.save(); ctx.translate(w.x + w.dx * w.far * (out - 1), w.y + w.dy * w.far * (out - 1)); ctx.rotate(w.tilt); ctx.scale(pop, pop); ctx.globalAlpha = Math.min(1, (1 - a) / .22);
    const p = stamp(w.size, w.ink); ctx.drawImage(p, -p.width / 2, -p.height / 2); ctx.restore();
  }
}

// ---------- what the window between the hands looks like ----------
function hull(p) {
  p = [...p].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = q => { const r = []; for (const s of q) { while (r.length > 1 && cross(r.at(-2), r.at(-1), s) <= 0) r.pop(); r.push(s); } r.pop(); return r; };
  return [...half(p), ...half([...p].reverse())];
}
// two hands make a heart: index tips meet at the dip, thumb tips meet at the point
let isHeart = false;
function heart(a, b, palm) {
  const k = isHeart ? .8 : .6, top = mid(a[8], b[8]), low = mid(a[4], b[4]);
  isHeart = dist(a[8], b[8]) < palm * k && dist(a[4], b[4]) < palm * k && low.y - top.y > palm * .25;
  if (!isHeart) return null;
  const side = h => [top, h[7], h[6], mid(h[5], mid(h[2], h[5])), h[3], low];
  const smooth = p => { const r = [], n = p.length;                         // a soft curve through the finger joints
    for (let i = 0; i < n - 1; i++) { const [p0, p1, p2, p3] = [p[Math.max(0, i - 1)], p[i], p[i + 1], p[Math.min(n - 1, i + 2)]];
      for (let t = 0; t < 1; t += .1) { const f = c => .5 * (2 * p1[c] + (p2[c] - p0[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t * t + (3 * p1[c] - p0[c] - 3 * p2[c] + p3[c]) * t * t * t); r.push({ x: f('x'), y: f('y') }); } }
    return r; };
  const p = [...smooth(side(a)), ...smooth(side(b).reverse())];
  const c = p.reduce((s, q) => ({ x: s.x + q.x / p.length, y: s.y + q.y / p.length }), { x: 0, y: 0 });
  return p.map(q => { const d = dist(q, c), m = Math.max(.35, (d - palm * .11) / d); return { x: c.x + (q.x - c.x) * m, y: c.y + (q.y - c.y) * m }; });
}
function shape() {
  if (hands.length < 2) { isHeart = false; return null; }
  const [a, b] = hands, palm = (dist(a[0], a[5]) + dist(b[0], b[5])) / 2, love = heart(a, b, palm);
  if (love) return love;
  if (dist(a[4], b[8]) < palm * .7 && dist(a[8], b[4]) < palm * .7) {      // fingers closed into a picture frame
    const side = h => [h[4], h[3], mid(h[2], h[5]), h[6], h[7], h[8]];
    const p = hull([...side(a), ...side(b)]), c = p.reduce((s, q) => ({ x: s.x + q.x / p.length, y: s.y + q.y / p.length }), { x: 0, y: 0 });
    return p.map(q => { const d = dist(q, c), k = Math.max(.2, (d - palm * .17) / d); return { x: c.x + (q.x - c.x) * k, y: c.y + (q.y - c.y) * k }; });
  }
  return [a[8], b[8], b[4], a[4]];                                          // a ribbon from hand to hand
}
const path = p => { ctx.beginPath(); p.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); ctx.closePath(); };

// brightness -> rainbow, moving a little all the time
const LUT = new Uint32Array(1024);
for (let i = 0; i < 1024; i++) {
  const h = i / 1024 * 6, f = n => { const k = (n + h) % 6; return Math.round(255 * (1 - Math.max(0, Math.min(k, 4 - k, 1)))); };
  LUT[i] = 0xff000000 | f(1) << 16 | f(3) << 8 | f(5);
}
function paintHeat(p) {
  const s = heat.width / W, x0 = Math.max(0, Math.floor(Math.min(...p.map(q => q.x)) * s)), y0 = Math.max(0, Math.floor(Math.min(...p.map(q => q.y)) * s));
  const w = Math.min(heat.width, Math.ceil(Math.max(...p.map(q => q.x)) * s)) - x0, h = Math.min(heat.height, Math.ceil(Math.max(...p.map(q => q.y)) * s)) - y0;
  if (w < 1 || h < 1) return;
  coolx.drawImage(live, 0, 0, cool.width, cool.height); hctx.drawImage(cool, 0, 0);
  const im = hctx.getImageData(x0, y0, w, h), d = im.data, o = new Uint32Array(d.buffer), shift = clock * 90 | 0;
  for (let i = 0, j = 0; i < o.length; i++, j += 4) o[i] = LUT[((d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29 >> 8) * 7 + shift) & 1023];
  hctx.putImageData(im, x0, y0);
  ctx.save(); path(p); ctx.clip(); ctx.drawImage(heat, 0, 0, W, H); ctx.restore();
}

function outline(p) {
  ctx.save(); path(p); ctx.lineJoin = 'round'; ctx.strokeStyle = YELLOW; ctx.lineWidth = W / 420; ctx.shadowColor = YELLOW; ctx.shadowBlur = W / 70; ctx.stroke(); ctx.restore();
}

const box = c => ({ x: Math.min(c.a.x, c.b.x), y: Math.min(c.a.y, c.b.y), w: Math.abs(c.a.x - c.b.x), h: Math.abs(c.a.y - c.b.y) });
function drawCopies() {
  const all = [...copies, ...Object.values(drag)].map(box).filter(b => b.w > 8 && b.h > 8);
  ctx.strokeStyle = 'rgba(238,255,130,.7)'; ctx.lineWidth = W / 900; ctx.beginPath();
  all.forEach((b, i) => { if (i) { const p = all[i - 1]; ctx.moveTo(p.x + p.w / 2, p.y + p.h / 2); ctx.lineTo(b.x + b.w / 2, b.y + b.h / 2); } });
  ctx.stroke();
  for (const b of all) {                                                   // the whole camera picture, cut to the shape you pulled
    const k = Math.max(b.w / W, b.h / H), sw = b.w / k, sh = b.h / k;
    ctx.drawImage(live, (W - sw) / 2, (H - sh) / 2, sw, sh, b.x, b.y, b.w, b.h);
    ctx.strokeStyle = YELLOW; ctx.lineWidth = W / 480; ctx.strokeRect(b.x, b.y, b.w, b.h);
  }
}
function pinches() {                                                       // pinch = start, pull, let go = it stays
  const seen = new Set();
  hands.forEach(h => {
    const id = h.id, palm = dist(h[0], h[5]), gap = dist(h[4], h[8]) / palm, p = mid(h[4], h[8]); seen.add(id);
    if (drag[id]) { drag[id].b = p; drag[id].lost = 0; if (gap > .5) { const b = box(drag[id]); if (b.w > W * .03 && b.h > H * .03) copies.push(drag[id]); delete drag[id]; } }
    else if (gap < .22) drag[id] = { a: p, b: p, lost: 0 };
  });
  for (const id in drag) if (!seen.has(id) && ++drag[id].lost > 8) delete drag[id];
  if (copies.length > 12) copies.shift();
}


// ---------- see through a thing: click it, its colour turns into the empty room ----------
let pick = null, reach = 1;
const [small, sctx] = layer(8, 8, true), [cut, cctx] = layer(), [maskc, maskx] = layer(8, 8, true);
let roomPx = null, soft = null, tmp = null;
function pickAt(x, y) {
  const n = Math.max(6, Math.round(W / 160)), d = lctx.getImageData(Math.max(0, x - n), Math.max(0, y - n), 2 * n, 2 * n).data, v = [];
  for (let i = 0; i < d.length; i += 4) v.push(ycc(d[i], d[i + 1], d[i + 2]));
  const med = k => v.map(p => p[k]).sort((a, b) => a - b)[v.length >> 1];
  pick = [med(0), med(1), med(2)];
}
function seeThrough() {
  if (!room || !pick) return;
  const w = slow() ? 400 : Math.min(680, W), h = Math.round(w * H / W), n = w * h;
  if (small.width !== w || small.height !== h) { for (const c of [small, maskc]) { c.width = w; c.height = h; } roomPx = null; soft = new Float32Array(n); tmp = new Float32Array(n); }
  if (cut.width !== W || cut.height !== H) { cut.width = W; cut.height = H; }
  if (!roomPx) { sctx.drawImage(room, 0, 0, w, h); roomPx = sctx.getImageData(0, 0, w, h).data; }
  sctx.drawImage(live, 0, 0, w, h);
  const d = sctx.getImageData(0, 0, w, h).data, [Y, U, V] = pick, colour = Math.hypot(U, V);
  const light = colour > 28 ? .12 : .55, far = (colour > 28 ? 26 + colour * .22 : 30) * reach;     // bright cloth: ignore folds and shade; white paper: brightness matters
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = d[j], g = d[j + 1], b = d[j + 2], y = .299 * r + .587 * g + .114 * b, u = -.169 * r - .331 * g + .5 * b, v = .5 * r - .419 * g - .081 * b;
    const near = Math.hypot((y - Y) * light, u - U, v - V), same = Math.abs(r - roomPx[j]) + Math.abs(g - roomPx[j + 1]) + Math.abs(b - roomPx[j + 2]);
    tmp[i] = near < far && same > 30 ? 1 : 0;                                                       // the wall may have this colour too, but it was there before
  }
  const R = 4, k = 1 / (2 * R + 1);                                                                 // smooth away specks and thin lines
  for (let y = 0; y < h; y++) { let a = 0, o = y * w; for (let x = -R; x < w; x++) { if (x + R < w) a += tmp[o + x + R]; if (x - R - 1 >= 0) a -= tmp[o + x - R - 1]; if (x >= 0) soft[o + x] = a * k; } }
  const im = maskx.createImageData(w, h), p = im.data;
  for (let x = 0; x < w; x++) { let a = 0; for (let y = -R; y < h; y++) { if (y + R < h) a += soft[(y + R) * w + x]; if (y - R - 1 >= 0) a -= soft[(y - R - 1) * w + x]; if (y >= 0) { const m = (a * k - .4) * 5; p[(y * w + x) * 4 + 3] = m <= 0 ? 0 : m >= 1 ? 255 : m * 255; } } }
  maskx.putImageData(im, 0, 0);
  cctx.globalCompositeOperation = 'copy'; cctx.drawImage(maskc, 0, 0, W, H); cctx.globalCompositeOperation = 'source-in'; cctx.drawImage(room, 0, 0);
  ctx.drawImage(cut, 0, 0);
}

// ---------- santa ----------
let bodyTall = null, bodyWide = null, santa = null, open = 0, flakes = [], santaLoading = null;
const [suit, suitx] = layer(), [tiny, tcx] = layer(), [red, rcx] = layer(8, 8, true), [half, halfx] = layer(), [coat, coatx] = layer(), [front, fcx] = layer();
let odd = false, body = null, velvet = null, person = null, worn = false, frameLast = -9, skinC = null, clothC = null, clothY = 120;
function findBody(stamp) {                                                 // where is the person: a small soft mask of the real picture
  const bodyFinder = W > H * 1.2 ? bodyWide : bodyTall; if (!bodyFinder) return; 
  if (tiny.width !== 384) tiny.width = tiny.height = 384; tcx.drawImage(live, 0, 0, 384, 384);
  bodyFinder.segmentForVideo(tiny, stamp, r => { const m = r.confidenceMasks.at(-1).getAsFloat32Array(); if (!person || person.length !== m.length) person = m.slice(); else for (let i = 0; i < m.length; i++) person[i] += (m[i] - person[i]) * .75; });
}
function dye() {                                                           // everything that is the person, but not skin and not a thing in the hand, becomes red cloth
  if (!person || !face) return false;
  const w = slow() ? 300 : 380, h = Math.round(w * H / W), ax = 0 * w / W, aw = W * w / W; if (red.width !== w || red.height !== h) { red.width = w; red.height = h; }
  if (half.width !== w || half.height !== h) { half.width = w; half.height = h; } halfx.drawImage(live, 0, 0, w, h); rcx.globalCompositeOperation = 'copy'; rcx.drawImage(half, 0, 0); rcx.globalCompositeOperation = 'source-over';
  const im = rcx.getImageData(0, 0, w, h), d = im.data, k = w / W, f = face, at = (u, v) => [(f.cx + f.ux * u * f.w - f.uy * v * f.h) * k | 0, (f.cy + f.uy * u * f.w + f.ux * v * f.h) * k | 0];
  const look = spots => { const a = []; for (const [u, v] of spots) { let [x, y] = at(u, v); y = Math.min(h - 5, y); for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) if (x + i >= 0 && y + j >= 0 && x + i < w && y + j < h) { const q = ((y + j) * w + x + i) * 4; a.push(ycc(d[q], d[q + 1], d[q + 2])); } } if (a.length < 40) return null; return [0, 1, 2].map(n => a.map(q => q[n]).sort((x, y) => x - y)[a.length >> 1]); };
  if (!worn || !skinC || !clothC) { const a = look([[-.18, .08], [.18, .08], [0, .04], [0, -.25]]), b = look([[-.55, 1.0], [.55, 1.0], [-.8, 1.15], [.8, 1.15], [-.35, 1.2], [.35, 1.2]]); const mix = (o, n) => o && n ? o.map((q, i) => q + (n[i] - q) * .15) : n || o; skinC = mix(skinC, a); clothC = mix(clothC, b); if (clothC) clothY = clothC[0]; }
  if (!skinC || !clothC) return false;
  const apart = Math.hypot(skinC[1] - clothC[1], skinC[2] - clothC[2]), neck = (f.cy + f.h * .36) * k, soft = f.h * .1 * k;
  for (let y = 0, q = 0; y < h; y++) {
    const low = Math.max(0, Math.min(1, (y - neck) / soft)), rim = .62 - .15 * Math.max(0, Math.min(1, (y / k - f.cy + f.h * .3) / (f.h * .4))), my = y / h * 384 - .5, y0 = Math.max(0, my | 0), fy = my - y0, r0 = y0 * 384, r1 = Math.min(383, y0 + 1) * 384;
    for (let x = 0; x < w; x++, q += 4) {
      const mx = (x - ax) / aw * 384 - .5; if (mx < -1 || mx > 384) { d[q + 3] = 0; continue; } const x0 = Math.max(0, Math.min(383, mx | 0)), x1 = Math.min(383, x0 + 1), fx = Math.max(0, mx - x0), m = (person[r0 + x0] * (1 - fx) + person[r0 + x1] * fx) * (1 - fy) + (person[r1 + x0] * (1 - fx) + person[r1 + x1] * fx) * fy; if (m < .3) { d[q + 3] = 0; continue; }
      const r = d[q], g = d[q + 1], b = d[q + 2], Y = .299 * r + .587 * g + .114 * b, U = -.169 * r - .331 * g + .5 * b, V = .5 * r - .419 * g - .081 * b;
      const c = Math.sqrt((U - clothC[1]) ** 2 + (V - clothC[2]) ** 2), n = Math.sqrt((U - skinC[1]) ** 2 + (V - skinC[2]) ** 2);
      const wide = Math.abs(x - f.cx * k) / (f.w * k); let a = Math.min(1, Math.max(0, (2.7 - wide) * 4)) * Math.min(1, (m - .3) * 3) * Math.max(0, Math.min(1, .5 + (n - c) / Math.max(5, apart * .7))); if (c > 40) a *= Math.max(0, 1 - (c - 40) / 16); if (clothY < 90 && wide > 1.4 && Y > clothY + 62) a *= Math.max(0, 1 - (Y - clothY - 62) / 30);        // dark clothes: a bright window behind the shoulder is not the coat
      if (low < 1) a *= Math.max(low, Math.min(1, Math.max(0, (Math.abs(x - f.cx * k) / (f.w * k) - rim) * 7)));                      // beside the face it is a hood, above and on the face it is not cloth
      const s = Math.max(.28, Math.min(1.5, 1 + (Y - clothY) / Math.max(85, clothY) * 1.15)), hi = Math.max(0, s - 1.2) * 60;
      d[q] = 132 * s + hi; d[q + 1] = 10 * s + hi; d[q + 2] = 20 * s + hi; d[q + 3] = a * 255;
    }
  }
  rcx.putImageData(im, 0, 0); if (coat.width !== W || coat.height !== H) { coat.width = W; coat.height = H; velvet = null; }
  const x = coatx, to = { x: f.cx, y: f.cy + f.h * .5, s: f.w * 5.1 / 1152 }; x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'copy'; x.globalAlpha = 1; x.drawImage(red, 0, 0, W, H);
  if (!body || Math.abs(to.x - body.x) > f.w || Math.abs(to.y - body.y) > f.h * .6) body = to; else for (const n in to) body[n] += (to[n] - body[n]) * .18;   // the body follows the head slowly
  x.globalCompositeOperation = 'source-atop'; velvet ||= x.createPattern(santa.velvet, 'repeat'); x.setTransform(body.s * .6, 0, 0, body.s * .6, body.x, body.y); x.globalAlpha = .55; x.fillStyle = velvet; { const q = body.s * .6; x.fillRect(-body.x / q, -body.y / q, W / q, H / q); }      // velvet over all of the clothes, the real folds stay visible under it
  x.setTransform(body.s, 0, 0, body.s, body.x, body.y); x.globalAlpha = 1; x.drawImage(santa.trim, -573, -205); x.setTransform(1, 0, 0, 1, 0, 0);   // fur collar and buttons, never outside of the clothes, never on the hands
  return true;
}
function wear(names, to = ctx) {                                          // clothes sit on the real face: same size, same place, the face itself is never touched
  const f = face, kx = f.w / 320, ky = f.h / 400, side = Math.min(1, Math.abs(f.turn) / .3), how = { beard: [.42 - .5 * side, f.gap * .55], moustache: [.8 - .55 * side, f.gap * .08], brows: [.62 - .5 * side, 0], hat: [.05 - .5 * side, 0] };
  for (const n of names) { const [shift, drop] = how[n], m = f.turn * f.w * shift, d = drop * f.h; to.save(); to.transform(f.ux * kx, f.uy * kx, -f.uy * ky, f.ux * ky, f.cx + f.ux * m - f.uy * d, f.cy + f.uy * m + f.ux * d); if (n === 'brows') to.globalAlpha *= .85; to.drawImage(santa[n], -350, -575, 700, 1050); to.restore(); }
}
function dress() {                                                         // the whole Santa, drawn aside
  if (suit.width !== W || suit.height !== H) { suit.width = W; suit.height = H; }
  suitx.setTransform(1, 0, 0, 1, 0, 0); suitx.drawImage(live, 0, 0); if (dye()) suitx.drawImage(coat, 0, 0); wear(['beard', 'moustache', 'brows', 'hat'], suitx);
}
function handsInFront() {                                                  // real hands stay in front of the beard
  const near = hands.filter(h => !h.miss && face && dist(h[9], { x: face.cx, y: face.cy + face.h * .3 }) < face.h * 1.5); if (!near.length) return;
  if (front.width !== W || front.height !== H) { front.width = W; front.height = H; }
  fcx.globalCompositeOperation = 'source-over'; fcx.clearRect(0, 0, W, H); fcx.lineCap = fcx.lineJoin = 'round'; fcx.shadowColor = '#000'; fcx.shadowBlur = W / 400;
  for (const h of near) { const t = (h.palm || dist(h[0], h[9])) * .235; fcx.lineWidth = t; for (const q of FINGERS) { fcx.beginPath(); q.slice(1).forEach((i, n) => n ? fcx.lineTo(h[i].x, h[i].y) : fcx.moveTo(h[i].x, h[i].y)); fcx.stroke(); } fcx.beginPath(); [0, 1, 2, 5, 9, 13, 17].forEach((i, n) => n ? fcx.lineTo(h[i].x, h[i].y) : fcx.moveTo(h[i].x, h[i].y)); fcx.closePath(); fcx.lineWidth = t * 1.15; fcx.stroke(); fcx.fill(); }
  fcx.shadowBlur = 0; fcx.globalCompositeOperation = 'source-in'; fcx.drawImage(live, 0, 0); ctx.drawImage(front, 0, 0);
}
function snow(L, T, w, h, n, size) { ctx.fillStyle = 'rgba(255,255,255,.92)'; for (const q of flakes.slice(0, n)) { ctx.beginPath(); ctx.arc(L + ((q.x + Math.sin(clock * 1.3 + q.s) * .03 + 1) % 1) * w, T + (q.y + clock * q.v) % 1 * h, q.r * size, 0, 7); ctx.fill(); } }
let snapAt = -9, from = null;
// two fists held for a moment = Santa, once more = you again
let fistAt = 0, fistDone = false, fistGap = 0;
function fists() {
  const two = hands.filter(h => !h.miss), closed = h => (dist(h[8], h[0]) + dist(h[12], h[0]) + dist(h[16], h[0]) + dist(h[20], h[0])) / 4 < 1.25 * dist(h[9], h[0]);
  if (two.length !== 2 || !two.every(closed)) { if (clock - fistGap > .25) { fistAt = 0; fistDone = false; } return false; }
  fistGap = clock; fistAt ||= clock; if (fistDone || clock - fistAt < .3 || clock - snapAt < 1.2) return false;
  fistDone = true; snapAt = clock; from = mid(two[0][9], two[1][9]); return true;
}
function drawSanta() {                                                     // works like Heat: stretch it between two hands, inside you are Santa. S = Santa everywhere
  if (!flakes.length) flakes = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), r: .4 + Math.random(), v: .1 + Math.random() * .16, s: Math.random() * 7 }));
  const ready = face && santa?.hat && bodyTall;
  if (ready && fists()) { worn = !worn; bells(); }
  const go = Math.min(1, (clock - snapAt) / .45), p = worn || go < 1 ? null : shape();   // the whole Santa needs no window
  if (p) { if (!open) { open = clock; if (clock - frameLast > .8) bells(); } frameLast = clock; } else open = 0;
  if (ready && (p || worn || go < 1)) {
    dress(); ctx.save();
    if (p) { path(p); ctx.clip(); }
    else if (go < 1 && from) { ctx.beginPath(); ctx.arc(from.x, from.y, Math.hypot(W, H) * go * go + 1, 0, 7); if (!worn) ctx.rect(W, 0, -W, H); ctx.clip('evenodd'); }   // it spreads from the fingers
    ctx.drawImage(suit, 0, 0); handsInFront();
    if (!p) snow(0, 0, W, H, 70, W / 520); else { const x = p.map(q => q.x), y = p.map(q => q.y), L = Math.min(...x), T = Math.min(...y); snow(L, T, Math.max(...x) - L, Math.max(...y) - T, 45, W / 560); }
    ctx.restore();
  }
  if (p) { ctx.save(); path(p); ctx.lineJoin = 'round'; ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = W / 160; ctx.strokeStyle = '#fff'; ctx.lineWidth = W / 170; ctx.stroke(); ctx.shadowBlur = 0; ctx.strokeStyle = '#d3202c'; ctx.lineWidth = W / 175; ctx.lineCap = 'butt'; ctx.setLineDash([W / 55, W / 55]); ctx.lineDashOffset = -clock * W / 40; ctx.stroke(); ctx.restore(); }   // a candy cane frame that slowly runs around
  if (!worn) hands.forEach(drawHand);
}
function bells() {                                                         // three shakes of small bells
  if (!sound || sound.state !== 'running') return;
  for (let n = 0; n < 3; n++) for (const [f, a] of [[4186, .05], [5274, .035], [6645, .03], [8372, .02]]) { const t = sound.currentTime + n * .16, o = sound.createOscillator(), g = sound.createGain(); o.frequency.value = f * (1 + n * .004); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + .004); g.gain.exponentialRampToValueAtTime(.0002, t + .34); o.connect(g); send(g); o.start(t); o.stop(t + .36); }
}


const loadSanta = () => santaLoading ||= (async () => {
  const pics = {}, cutter = async n => make(ImageSegmenter, await pull(`${n}.tflite`), { outputConfidenceMasks: true, outputCategoryMask: false });
  await Promise.all(['beard', 'moustache', 'brows', 'hat', 'trim', 'velvet'].map(async n => { const i = new Image(); i.src = `${ROOT}santa/${n === 'brows' ? n : 'real_' + n}.webp`; await i.decode(); const whole = n === 'trim' || n === 'velvet', [c, x] = layer(whole ? i.naturalWidth : 420, whole ? i.naturalHeight : 630); x.drawImage(i, 0, 0, c.width, c.height); pics[n] = c; }));   // unpacked once, not in every picture
  bodyTall = await cutter('person'); bodyWide = await cutter('person_wide'); santa = pics;
})().catch(e => { console.error(e); santaLoading = null; });

// ---------- all effects ----------
const EFFECTS = {
  huss: { title: ['how many huss', `in ${SECONDS} seconds?`], how: `i did ${PAVLO}. wave your hands and beat me.` },
  colours: { title: ['hold a window', 'between your hands'], shot: ['my hands', 'are the filter'], how: 'thumbs and pointing fingers are the corners. a heart works too.' },
  invisible: { title: ['disappear', 'between your hands'], shot: ['now you see me.', 'now you don’t.'], how: 'step out of the picture once, then come back and hold a window.', room: true, extra: 'new room' },
  copies: { title: ['pinch and pull', 'to copy yourself'], shot: ['one of me', 'was not enough'], how: 'pinch the air with two fingers, pull, let go.', extra: 'clear' },
  'see-through': { title: ['tap a bright thing', 'to make it vanish'], shot: ['it was here', 'a second ago'], how: 'step out of the picture once, come back with a bright cup or shirt and tap it.', room: true, extra: 'new room' },
  santa: { title: ['close both fists', 'to become santa'], shot: ['i forgot to buy', 'a santa costume'], how: 'or hold a window between your hands.' },
};
const slow = () => cost > 30;
let copies = [], drag = {}, effect = 'huss', room = null, roomAt = -9, away = 0, frameNow = null;
const [heat, hctx] = layer(8, 8, true), [cool, coolx] = layer();
const outside = () => { room = null; roomPx = null; pick = null; away = 0; };
function clearEffect() { copies = []; drag = {}; pick = null; worn = false; snapAt = -9; frameNow = null; }
function findRoom(now) {                                                   // nobody in the picture for a second: this is the empty room
  if (!EFFECTS[effect].room || room) return; if (face || hands.length) { away = 0; return; }
  away ||= now; if (now - away < 1.2) return; room = document.createElement('canvas'); room.width = W; room.height = H; room.getContext('2d').drawImage(live, 0, 0); roomPx = null; roomAt = now; beep(1040, .22);
}
function scene() {
  frameNow = null; if (effect === 'santa') return drawSanta(); if (effect === 'see-through') return seeThrough();
  if (effect === 'copies') { pinches(); drawCopies(); }
  else { const p = shape(); if (p && (effect === 'colours' || room)) { if (effect === 'colours') paintHeat(p); else { ctx.save(); path(p); ctx.clip(); ctx.drawImage(room, 0, 0); ctx.restore(); } outline(p); frameNow = p; } }
  hands.forEach(drawHand);
}
function facts() {                                                         // the terminal: only what is really measured
  const at = h => h ? `x ${String(Math.round(h[9].x)).padStart(4)}  y ${String(Math.round(h[9].y)).padStart(4)}` : 'not here', two = hands.length > 1 ? hands : [hands.find(h => h[9].x < W / 2), hands.find(h => h[9].x >= W / 2)];
  if (effect === 'copies') return [['copies', String(copies.length)]];
  if (effect === 'santa') return [['costume', worn ? 'on' : 'off'], ['left hand', at(two[0])], ['right hand', at(two[1])]];
  if (effect === 'see-through') return [['room', room ? 'saved' : 'not yet'], ['colour', pick ? pick.map(q => Math.round(q)).join('  ') : 'not yet']];
  const p = frameNow; return [['left hand', at(two[0])], ['right hand', at(two[1])], ['window', p ? `${Math.round(Math.max(...p.map(q => q.x)) - Math.min(...p.map(q => q.x)))} × ${Math.round(Math.max(...p.map(q => q.y)) - Math.min(...p.map(q => q.y)))} px` : 'closed']];
}
stage.addEventListener('pointerdown', e => {
  if (state !== 'free' || effect !== 'see-through' || !room) return; const r = stage.getBoundingClientRect(), k = WW / W;
  const x = ((e.clientX - r.left) / r.width * SW - X0) / k, y = ((e.clientY - r.top) / r.height * SH - Y0 - BAR) / k; if (x >= 0 && y >= 0 && x < W && y < H) pickAt(Math.round(x), Math.round(y));
});

// ---------- sound ----------
let sound = null, out = null, voice = [], singing = null;
const clips = Promise.all([1, 2, 3].map(async i => (await fetch(`${ROOT}voice/hus${i}.wav`)).arrayBuffer())).catch(() => []);
async function wake() {
  if (!sound) { sound = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }); out = sound.createMediaStreamDestination(); const c = sound.createConstantSource(), g = sound.createGain(); g.gain.value = 1e-5; c.connect(g).connect(out); c.start(); }
  sound.resume(); if (!voice.length) voice = await Promise.all((await clips).map(b => sound.decodeAudioData(b.slice(0)))).catch(() => []);
}
function send(node, pan = 0) { const p = sound.createStereoPanner(); p.pan.value = pan; node.connect(p); p.connect(sound.destination); p.connect(out); }
function sing(pan) {
  if (!voice.length) return; const t = sound.currentTime; if (singing) { singing.g.gain.setTargetAtTime(0, t, .008); singing.s.stop(t + .05); }
  const s = sound.createBufferSource(), g = sound.createGain(); s.buffer = voice[count % voice.length]; s.connect(g); send(g, pan); s.start(); singing = { s, g };
}
function beep(hz, long = .09) { if (!sound) return; const o = sound.createOscillator(), g = sound.createGain(), t = sound.currentTime; o.frequency.value = hz; g.gain.setValueAtTime(.16, t); g.gain.exponentialRampToValueAtTime(.001, t + long); o.connect(g); send(g); o.start(t); o.stop(t + long); }

// ---------- picture ----------
const X0 = 20, WW = SW - 40, BAR = 34, Y0 = 236;
const [back, bctx] = layer(SW, SH);
function backdrop() {                                                      // the real code of the counter, very quiet
  bctx.fillStyle = '#18181b'; bctx.fillRect(0, 0, SW, SH); bctx.font = `400 17px ${MONO}`; bctx.textBaseline = 'middle';
  const code = [stroke, beat, throwWord].map(String).join('\n\n').split('\n').flatMap(l => l.match(/.{1,74}/g) || ['']);
  for (let y = 22, n = 0; y < SH; y += 27, n++) { bctx.fillStyle = '#3f3f46'; bctx.fillText(String(41 + n), 14, y); bctx.fillStyle = '#35404a'; bctx.fillText(code[n % code.length], 62, y); }
  bctx.fillStyle = 'rgba(24,24,27,.45)'; bctx.fillRect(0, 0, SW, SH);
}
function title(a, b, big = 50) { ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = `800 ${big}px Inter, sans-serif`; if ('letterSpacing' in ctx) ctx.letterSpacing = `${-big * .035}px`; ctx.fillStyle = '#fff'; ctx.fillText(a, SW / 2, 104); ctx.fillStyle = YELLOW; ctx.fillText(b, SW / 2, 104 + big * 1.22); }
const [still2, fctx] = layer(SW, SH); let stillH = 0;
function frame(WH) {
  if (stillH === WH) return still2; stillH = WH; const x = fctx, top = Y0 + BAR + WH + 14; x.drawImage(back, 0, 0);
  x.save(); x.beginPath(); x.roundRect(X0, Y0, WW, BAR + WH, 14); x.shadowColor = 'rgba(0,0,0,.6)'; x.shadowBlur = 34; x.fillStyle = '#353539'; x.fill(); x.shadowBlur = 0; x.clip(); x.fillStyle = '#232327'; x.fillRect(X0, Y0 + BAR, WW, WH); x.restore();
  ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => { x.fillStyle = c; x.beginPath(); x.arc(X0 + 20 + i * 22, Y0 + BAR / 2, 6.5, 0, 7); x.fill(); }); x.font = '600 16px Inter, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#d4d4d8'; x.fillText('Camera', SW / 2, Y0 + BAR / 2 + 1);
  x.fillStyle = '#18181b'; x.fillRect(0, top, SW, SH - top); x.fillStyle = '#3a3c44'; x.fillRect(0, top, SW, 1.5); return still2;
}
function draw(now) {
  const left = state === 'play' ? Math.max(0, SECONDS - (now - since)) : 0, WH = Math.round(WW * H / W), bottom = Y0 + BAR + WH;
  ctx.globalAlpha = 1; ctx.drawImage(frame(WH), 0, 0);
  if (state === 'play' || state === 'over') {
    const kick = 1 + .16 * Math.max(0, 1 - (now - (log.at(-1)?.t ?? -9)) / .14); ctx.save(); ctx.translate(SW / 2, 118); ctx.scale(kick, kick); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = '800 176px Inter, sans-serif'; if ('letterSpacing' in ctx) ctx.letterSpacing = '-8px'; ctx.fillStyle = YELLOW; ctx.fillText(count, 0, 6); ctx.restore();
    ctx.font = '700 30px Inter, sans-serif'; if ('letterSpacing' in ctx) ctx.letterSpacing = '-.6px'; ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.fillText('huss', 34, 196); ctx.textAlign = 'right'; ctx.fillText(state === 'play' ? left.toFixed(1) : `in ${SECONDS} sec`, SW - 34, 196);
  } else title(...(recording && EFFECTS[effect].shot || EFFECTS[effect].title), 62);
  // the window
  ctx.save(); ctx.beginPath(); ctx.roundRect(X0, Y0 + BAR, WW, WH, [0, 0, 14, 14]); ctx.clip();
  if (video.srcObject || TEST) { ctx.translate(X0, Y0 + BAR); ctx.scale(WW / W, WW / W); ctx.drawImage(live, 0, 0); if (effect === 'huss') { hands.forEach(drawHand); drawWords(now); } else if (state === 'free') scene(); ctx.setTransform(1, 0, 0, 1, 0, 0); }
  else { ctx.textAlign = 'center'; const big = Math.min(132, 760 / effect.length); ctx.font = `800 ${big}px Inter, sans-serif`; if ('letterSpacing' in ctx) ctx.letterSpacing = `${-big * .05}px`; [[.34, .27, '#fff', -.07], [.64, .47, YELLOW, .06], [.38, .72, YELLOW, .04]].forEach(([x, y, ink, r]) => { ctx.save(); ctx.translate(X0 + WW * x, Y0 + BAR + WH * y); ctx.rotate(r); ctx.fillStyle = ink; ctx.fillText(effect, 0, 0); ctx.restore(); }); }
  const words3 = state === 'ready' ? hint() : state === 'count' ? String(Math.max(1, 3 - Math.floor((now - since) / .8))) : state === 'free' ? waitFor(now) : '';
  if (words3) {
    const big = state === 'count' ? 260 : 58; ctx.fillStyle = 'rgba(12,12,14,.42)'; ctx.fillRect(X0, Y0 + BAR, WW, WH); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff'; ctx.font = `800 ${big}px Inter, sans-serif`; if ('letterSpacing' in ctx) ctx.letterSpacing = `${-big * .035}px`;
    words3.split('\n').forEach((t, i, l) => ctx.fillText(t, SW / 2, Y0 + BAR + WH / 2 + (i - (l.length - 1) / 2) * 68));
  }
  if (state === 'free' && now - roomAt < .25) { ctx.fillStyle = `rgba(255,255,255,${1 - (now - roomAt) / .25})`; ctx.fillRect(X0, Y0 + BAR, WW, WH); }
  if (state === 'play') { ctx.fillStyle = YELLOW; ctx.fillRect(X0, Y0 + BAR + WH - 9, WW * left / SECONDS, 9); }
  ctx.restore();
  // the terminal: only what really happened
  const top = bottom + 14, rows = Math.max(1, Math.floor((SH - top - 52) / 30)); ctx.textBaseline = 'middle';
  ctx.font = `500 20px ${MONO}`; ctx.textAlign = 'left'; if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  const free = state === 'free', lines = [[`$ ./${effect}${free ? '' : ` --seconds ${SECONDS}`}`, '', '#8ecbff'], ...(free ? facts().map(([a, b]) => [a, b, '#fff']) : log.map(q => ['huss', `#${q.n}`.padEnd(5) + (q.side < 0 ? 'left hand' : 'right hand'), q.n % 2 ? '#fff' : YELLOW]))].slice(-Math.min(rows, 6));
  if (state !== 'idle' && state !== 'loading') lines.forEach(([a, b, ink], i) => { ctx.fillStyle = ink; ctx.fillText(a, 26, top + 28 + i * 30); ctx.fillStyle = '#8b8b95'; ctx.fillText(b, free ? 170 : 92, top + 28 + i * 30); });
  if (state === 'play' || state === 'over' || free) { ctx.font = '700 22px Inter, sans-serif'; if ('letterSpacing' in ctx) ctx.letterSpacing = '-.4px'; ctx.textAlign = 'right'; ctx.fillStyle = '#fff'; ctx.fillText('pohuliailo.com', SW - 26, SH - 30); }
}
const hint = () => !face ? 'show your face' : hands.length < 2 ? 'now show\nboth hands' : 'hold on';
const waitFor = now => EFFECTS[effect].room && !room ? 'step out\nof the picture' : EFFECTS[effect].room && !face && now - roomAt < 6 ? 'got it.\ncome back' : effect === 'santa' && !santa ? 'one second' : '';

// ---------- the player's own video ----------
let recorder = null, clip = null, recording = false;
function record(name) {
  clip = null; recorder = null; if (!stage.captureStream || !window.MediaRecorder) return;
  const type = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t)); if (!type) return;
  try {
    const parts = [], r = new MediaRecorder(new MediaStream([...stage.captureStream(30).getVideoTracks(), ...(out ? out.stream.getAudioTracks() : [])]), { mimeType: type, videoBitsPerSecond: 7e6, audioBitsPerSecond: 128e3 });
    r.ondataavailable = e => e.data.size && parts.push(e.data); r.onstop = () => { const plain = type.split(';')[0]; clip = new File(parts, `${name()}.${plain.includes('mp4') ? 'mp4' : 'webm'}`, { type: plain }); recording = false; $('save').disabled = false; $('save').textContent = 'save my video'; if (state === 'free') ui('free'); };
    r.start(); recorder = r; recording = true;
  } catch (e) { console.error(e); }
}
const link = () => location.origin + location.pathname + (effect === 'huss' ? '' : `#${effect}`), touch = matchMedia('(pointer: coarse)').matches;
$('save').onclick = async () => {
  if (!clip) return; if (touch && navigator.canShare?.({ files: [clip] })) { try { await navigator.share({ files: [clip] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(clip); a.download = clip.name; a.click();
};
$('send').onclick = async () => {
  const text = effect === 'huss' ? `i did ${count} huss in ${SECONDS} seconds. beat me 💀` : 'try this with your camera 👀', b = $('send'), old = b.textContent;
  if (touch && navigator.share) { try { await navigator.share({ text, url: link() }); } catch { } return; }
  try { await navigator.clipboard.writeText(`${text} ${link()}`); b.textContent = 'copied'; } catch { b.textContent = 'copy the address'; } setTimeout(() => b.textContent = old, 1600);
};

// ---------- what is on the sheet ----------
const PRIVATE = 'the video never leaves your device.' + (touch ? ' lean your phone on something, you need both hands.' : '');
function ui(kind) {
  const show = (id, on) => { $(id).hidden = !on; }, e = EFFECTS[effect]; $('sheet').hidden = kind === 'none';
  show('line', kind !== 'ready'); show('row', kind !== 'ready'); show('small', kind === 'start' || kind === 'over'); show('extra', kind === 'free' && !!e.extra); $('extra').textContent = e.extra || '';
  show('two', kind === 'over' || kind === 'free' && !!clip && !recording); $('send').textContent = effect === 'huss' ? 'dare a friend' : 'send to a friend';
  if (kind === 'start' || kind === 'free') $('line').textContent = e.how; if (kind === 'start') $('small').textContent = PRIVATE;
  if (kind !== 'over') { $('go').disabled = false; $('go').textContent = kind === 'start' ? 'start' : recording ? 'stop' : clip ? 'record again' : 'record 10 seconds'; }
  document.querySelectorAll('#chips button').forEach(b => { const on = b.dataset.effect === effect; b.setAttribute('aria-pressed', on); if (on && kind !== 'none') { const c = $('chips'); c.scrollLeft = b.offsetLeft - c.offsetLeft - (c.clientWidth - b.offsetWidth) / 2; } });
}
$('chips').replaceChildren(...Object.keys(EFFECTS).map(n => { const b = document.createElement('button'); b.dataset.effect = n; b.textContent = n; b.onclick = () => choose(n); return b; }));
function choose(name) {
  if (state === 'loading' || state === 'count' || state === 'play') return; if (recording) recorder.stop(); clearTimeout(ending); effect = name; clip = null; clearEffect(); outside(); words = []; log = []; count = 0;
  try { history.replaceState(null, '', name === 'huss' ? location.pathname + location.search : `#${name}`); } catch { }
  if (!running) { ui('start'); return draw(clock); } begin();
}
function begin() { shown = 0; words = []; if (effect === 'huss') { to('ready'); ui('ready'); } else { if (effect === 'santa') loadSanta(); to('free'); ui('free'); } }
$('extra').onclick = () => { if (EFFECTS[effect].room) outside(); clearEffect(); };

// ---------- the game ----------
const verdict = n => frames < SECONDS * 11 ? 'your camera is too slow for this. try a laptop or more light' : n > 60 ? 'call a doctor 😭' : n > PAVLO ? 'you beat a guy with a CS degree 💀' : n === PAVLO ? 'same as me. we both need help 💀' : n > 20 ? `so close. i did ${PAVLO}` : n > 8 ? `intern level huss. i did ${PAVLO}` : n ? 'that was just waving hello' : 'zero huss. use your whole arms, fast';
function to(s) { state = s; since = clock; }
let beeped = 0, shown = 0, ending = 0;
function rules(now) {
  if (state === 'ready') { if (face && hands.length === 2) { shown ||= now; if (now - shown > .35) { to('count'); ui('none'); beeped = 0; } } else shown = 0; }
  if (state === 'count') { const n = Math.floor((now - since) / .8); if (n >= beeped && n < 3) { beeped = n + 1; beep(520); } if (now - since >= 2.4) { count = 0; log = []; words = []; rest(); turnSide = 1; frames = 0; to('play'); beep(1040, .22); record(() => `huss-${count}`); } }
  if (state === 'play' && now - since >= SECONDS) {
    to('over'); beep(330, .4); const fresh = count > best && frames >= SECONDS * 11; if (fresh) { best = count; try { localStorage.hussBest = best; } catch { } }
    $('save').disabled = true; $('save').textContent = 'one second'; ending = setTimeout(() => { if (recording) recorder.stop(); }, 1900);
    setTimeout(() => { if (state === 'over') over(fresh); }, 900);
  }
}
function over(fresh) {
  ui('over'); $('line').textContent = verdict(count); $('go').textContent = 'again'; $('go').disabled = false; if (!recorder) $('two').hidden = true;
  $('small').innerHTML = `${fresh ? 'your new record' : `your record: ${best}`}. made by Pavlo, i build computer vision for real things too: <a href="https://pohuliailo.com" target="_blank" rel="noopener">pohuliailo.com</a>`;
}
const laps = {}; let lapAt = 0; const lap = n => { const t = performance.now(); if (n) laps[n] = (laps[n] || 0) * .9 + (t - lapAt) * .1; lapAt = t; };
let turn = 0, last = -1, cost = 0, frames = 0, pace = 0, work = 0;
function look(source, now, w, h) {
  clock = now; lctx.setTransform(-1, 0, 0, 1, W, 0); lctx.drawImage(source, crop.x, crop.y, crop.w, crop.h, 0, 0, W, H); lctx.setTransform(1, 0, 0, 1, 0, 0);
  lap(); turn++; const dressed = effect === 'santa' && worn;
  if (effect === 'santa' ? turn % 2 || !face : now - faceAt > (face ? .3 : .1)) {
    const was = face && { x: face.cx, y: face.cy, t: faceAt }; faceAt = now; findFace(now * 1000); if (face) face.go = was && now - was.t < .15 ? { x: (face.cx - was.x) / (now - was.t), y: (face.cy - was.y) / (now - was.t) } : null;
  } else if (effect === 'santa' && face.go) { const dt = Math.min(.05, now - faceAt) * .7; face.cx += face.go.x * dt; face.cy += face.go.y * dt; }   // in between the head keeps moving
  lap('face'); const hit = effect === 'see-through' ? [] : waves(now); lap('skin');
  const every = TEST === 'step' && !dressed ? 1 : dressed ? 2 : cost > 80 ? 3 : cost > 38 ? 2 : 1;                                                  // a slow phone looks in every second picture, in between the bones ride on the skin
  if (turn % every === 0) { const t = performance.now(); follow(finder.detectForVideo(live, now * 1000).landmarks); cost += (performance.now() - t - cost) * .1; } else hands.forEach(ride); lap('hands');
  if (effect === 'huss') { if (state === 'play') { frames++; beat(hit, now); } rules(now); }
  else if (state === 'free') { findRoom(now); if (effect === 'santa' && santa && (!person || turn % 2 === 1)) findBody(now * 1000); lap('body'); if (recording && now - since > 10) recorder.stop(); }
  draw(now); lap('draw');
}
function loop() { requestAnimationFrame(loop); if (video.readyState < 2 || video.currentTime === last) return; last = video.currentTime; const t = performance.now(); try { look(video, t / 1000); if (SHOW) { work += (performance.now() - t - work) * .1; pace += (t - (loop.at || t) - pace) * .1; loop.at = t; ctx.font = `600 17px ${MONO}`; if ('letterSpacing' in ctx) ctx.letterSpacing = '0px'; ctx.textAlign = 'left'; ctx.fillStyle = YELLOW; ctx.fillText(`${CHIP} ${Math.round(1000 / Math.max(1, pace))} fps  ${Math.round(work)} ms  `+Object.entries(laps).map(([k, v]) => `${k} ${Math.round(v)}`).join(' '), 24, 30); } } catch (e) { if (!loop.told) console.error(loop.told = e); } }
let running = false;
$('go').onclick = async () => {
  if (state === 'free') { if (recording) return recorder.stop(); since = clock; record(() => effect); return ui('free'); }
  const b = $('go'); b.disabled = true; wake().catch(console.error);
  try {
    if (!video.srcObject) { state = 'loading'; b.textContent = 'allow the camera'; await openCamera(); b.textContent = 'loading'; }
    await load(); if (!running) { running = true; loop(); } begin();
  } catch (e) {
    console.error(e); state = 'idle'; b.disabled = false; b.textContent = 'try again'; draw(clock);
    $('line').textContent = e.name === 'NotAllowedError' ? 'the camera is blocked' : e.name === 'NoCamera' || e.name === 'NotFoundError' ? 'no camera here' : e.name === 'NotReadableError' ? 'another app is using the camera' : 'it did not load';
    $('small').textContent = /Allowed|NoCamera|NotFound/.test(e.name) ? 'if you came from YouTube or Instagram, open this page in Safari or Chrome.' : 'check the internet and try again.';
  }
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) return; if (recording) recorder.stop(); if (state === 'play' || state === 'count') begin(); });

if (TEST) window.huss = { load, look, fit, choose, loadSanta, tune: o => { ({ BIG_X = BIG_X, BIG_Y = BIG_Y, GAP = GAP } = o); }, use: n => { effect = n; clearEffect(); outside(); state = 'free'; since = clock; }, opts: o => finder.setOptions(o), list: () => hands.map(h => ({ miss: h.miss || 0, gone: h.gone || 0, p: h.map(q => [q.x, q.y]) })), pinchAt: l => { hands = l; pinches(); }, redraw: () => draw(clock), setRoom: c => { room = c; roomPx = null; }, pickAt, reset: s => { effect = 'huss'; count = 0; log = []; words = []; rest(); still = null; tone = null; face = null; faceAt = -9; hands = []; state = s; since = clock; }, begin: () => { count = 0; log = []; words = []; turnSide = 1; state = 'play'; since = clock; }, dress: () => { worn = true; }, get: () => ({ laps: { ...laps }, frames, cost, count, state, effect, face, log, tone, W, H, hands: hands.length, room: !!room, worn, copies: copies.length, person: !!person, skinC, clothC }) };
const asked = decodeURIComponent(location.hash.slice(1)); if (asked in EFFECTS) effect = asked;
backdrop(); ui('start'); draw(0); document.fonts?.load('800 60px Inter').then(() => { stillH = 0; stamps.clear(); if (state === 'idle') draw(0); });
load().catch(e => console.error(e));
