// Home page motion. No dependencies, no storage, no network requests beyond the page's own images.
// Everything here is decoration on top of a page that is complete without it:
// - The intro plays only when assets/home-intro.mjs added .is-intro before first paint.
// - The studio window is an illustration of Ask Arya, hidden from assistive technology.
// - Visitors who ask for reduced motion get the final states with nothing moving.
// Styles live in assets/home.css. Positions are set through the CSSOM, never style attributes,
// because the content security policy has no 'unsafe-inline' for styles.
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const ease = t => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = document.documentElement;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
if (!reduce) root.classList.add('has-motion');

const INK = '#151615';
const PAPER = '#f2f0e9';
const AMBER = '#efbc68';
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(value => (value + .5) / 16);

// The headline's brand line is set as two lines of words, so the second line can take the display
// face and each word can arrive on its own. The text and its order do not change.
const brandLine = $('.hero h1 em');
if (brandLine && !brandLine.querySelector('.line')) {
  const lines = brandLine.textContent.trim().split(/(?<=\.)\s+/);
  brandLine.replaceChildren(...lines.map(line => {
    const span = document.createElement('span');
    span.className = 'line';
    line.split(' ').forEach((word, index) => {
      if (index) span.append(' ');
      const part = document.createElement('span');
      part.className = 'word';
      part.textContent = word;
      span.append(part);
    });
    return span;
  }));
  // Keep the space between the two sentences for copy and paste and for readers that ignore layout.
  brandLine.firstChild?.append(' ');
  // The category line before it fades in with the title, so it is wrapped too. Its text stays the same.
  const category = brandLine.parentElement.firstChild;
  if (category?.nodeType === Node.TEXT_NODE && category.textContent.trim()) {
    const span = document.createElement('span');
    span.className = 'category';
    category.replaceWith(span);
    span.append(category);
  }
}

/* ---------- Ordered dither of an image, drawn as a grid of squares ---------- */
class Dither {
  constructor(canvas, src, { cell = 9, gain = 1.9, lift = .04 } = {}) {
    this.canvas = canvas;
    this.ctx = canvas?.getContext('2d');
    this.cell = cell; this.gain = gain; this.lift = lift;
    this.cols = 0;
    if (!this.ctx || !src) { this.ready = Promise.resolve(); return; }
    this.img = new Image();
    this.img.src = src;
    this.ready = this.img.decode().then(() => this.layout()).catch(() => {});
  }
  layout() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !this.img?.naturalWidth) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    this.w = rect.width; this.h = rect.height;
    this.canvas.width = Math.round(rect.width * dpr); this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cols = this.cols = Math.ceil(rect.width / this.cell);
    const rows = this.rows = Math.ceil(rect.height / this.cell);
    const off = document.createElement('canvas');
    off.width = cols; off.height = rows;
    const o = off.getContext('2d', { willReadFrequently: true });
    const iw = this.img.naturalWidth, ih = this.img.naturalHeight;
    const s = Math.max(cols / iw, rows / ih);
    o.drawImage(this.img, (cols - iw * s) / 2, (rows - ih * s) / 2, iw * s, ih * s);
    const data = o.getImageData(0, 0, cols, rows).data;
    const n = cols * rows;
    this.on = new Uint8Array(n); this.warm = new Uint8Array(n); this.rand = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const R = data[i * 4], G = data[i * 4 + 1], B = data[i * 4 + 2];
      const light = Math.min(1, ((.2126 * R + .7152 * G + .0722 * B) / 255) * this.gain + this.lift);
      const x = i % cols, y = (i / cols) | 0;
      this.on[i] = light > BAYER[(y & 3) * 4 + (x & 3)] ? 1 : 0;
      this.warm[i] = R - B > 36 && R > 90 ? 1 : 0;
      this.rand[i] = Math.random();
    }
  }
  // visible(i, x, y) decides which cells still show the dither. The rest are cleared.
  draw(visible = () => true) {
    const { ctx, cols, rows, cell } = this;
    if (!cols) return;
    ctx.clearRect(0, 0, this.w, this.h);
    const shown = new Uint8Array(cols * rows);
    ctx.fillStyle = INK;
    for (let y = 0; y < rows; y++) {
      let run = -1;
      for (let x = 0; x <= cols; x++) {
        const i = y * cols + x;
        const on = x < cols && visible(i, x, y);
        if (on) { shown[i] = 1; if (run < 0) run = x; }
        else if (run >= 0) { ctx.fillRect(run * cell, y * cell, (x - run) * cell, cell); run = -1; }
      }
    }
    const size = Math.max(2, Math.round(cell * .62)), pad = (cell - size) / 2;
    for (const [style, warm] of [[PAPER, 0], [AMBER, 1]]) {
      ctx.fillStyle = style;
      for (let i = 0; i < shown.length; i++) {
        if (!shown[i] || !this.on[i] || this.warm[i] !== warm) continue;
        ctx.fillRect((i % cols) * cell + pad, ((i / cols) | 0) * cell + pad, size, size);
      }
    }
  }
}

/* ---------- Intro: the hero is cut together on a timeline ---------- */
const header = $('.site-header');
const hero = {
  chip: $('[data-build="chip"]'),
  title: $('[data-build="title"]'),
  lede: $('[data-build="lede"]'),
  actions: $('[data-build="actions"]'),
  studio: $('[data-build="studio"]'),
};
const heroStill = $('.hero-still');
const heroDither = root.classList.contains('is-intro')
  ? new Dither($('.hero-dither'), heroStill?.currentSrc || heroStill?.src, { cell: innerWidth < 600 ? 7 : 9 })
  : null;
let introDone = false;
const afterIntro = [];
const build = (...elements) => elements.forEach(element => element?.classList.add('is-built'));

function finishIntro(immediate = false) {
  if (introDone) return;
  introDone = true;
  build(...Object.values(hero), header);
  const intro = $('[data-intro]');
  const skipButton = $('[data-skip]');
  if (skipButton && document.activeElement === skipButton) $('#main')?.focus({ preventScroll: true });
  skipButton?.remove();
  // The page scrolls again at once. Only the overlay fades out after it.
  root.classList.remove('is-intro', 'is-intro-running');
  const end = () => {
    intro?.remove();
    afterIntro.forEach(fn => fn());
    onScroll();
  };
  if (immediate || !intro) { end(); return; }
  intro.classList.add('is-done');
  $('[data-itimeline]', intro)?.classList.remove('is-up');
  setTimeout(end, 600);
}

const CURSOR = '<svg viewBox="0 0 20 20"><path d="M3 2l13 7.5-6 1.3-2.8 5.7z" fill="#efbc68" stroke="#151615" stroke-width="1.2" stroke-linejoin="round"/></svg>';
async function runIntro() {
  if (!root.classList.contains('is-intro') || reduce) { finishIntro(true); return; }
  // assets/home-intro.mjs removes .is-intro after a few seconds unless this script has taken over.
  root.classList.add('is-intro-running');
  const targets = [
    { el: hero.title, at: .16, label: 'Title', note: 'Your edit. Every layer.', track: 'Title', clip: 'Aa YOUR EDIT. EVERY LAYER.' },
    { el: hero.lede, at: .36, label: 'Lead', note: 'One sentence', track: 'Lead', clip: 'Lead' },
    { el: hero.actions, box: $('.hero-actions'), at: .52, label: 'Actions', note: 'Download', track: 'Actions', clip: 'Download', tone: 'amber' },
    { el: hero.studio, at: .68, label: 'Window', note: 'Edit page', track: 'Window', clip: 'Edit page · Ask Arya', tone: 'sage' },
  ].filter(target => target.el);
  const intro = document.createElement('div');
  intro.className = 'intro';
  intro.dataset.intro = '';
  intro.setAttribute('aria-hidden', 'true');
  const tracks = [...targets].reverse().map(target => `<div class="it-track"><b>${target.track}</b><div class="it-lane"><span class="it-clip${target.tone ? ` ${target.tone}` : ''}">${target.clip}</span></div></div>`).join('');
  intro.innerHTML = `<div data-guides></div><div class="intro-cursor" data-icursor>${CURSOR}</div><div class="intro-timeline" data-itimeline><div class="it-head"><span class="it-rec"><i></i>Home</span><span class="it-tc" data-itc>00:00:00:00</span><span class="it-zoom">Edit</span></div><div class="it-ruler"><span>0:00</span><span>0:01</span><span>0:02</span><span>0:03</span></div><div class="it-tracks">${tracks}<div class="it-track"><b>Picture</b><div class="it-lane"><span class="it-clip teal">Backdrop</span></div></div><div class="it-playhead" data-iplayhead><i></i></div></div></div>`;
  const skipButton = document.createElement('button');
  skipButton.type = 'button';
  skipButton.className = 'intro-skip';
  skipButton.dataset.skip = '';
  skipButton.textContent = 'Skip intro';
  // The skip button comes first in the reading order, right after the page's own skip link.
  const skipLink = $('.skip-link');
  if (skipLink) skipLink.after(skipButton); else document.body.prepend(skipButton);
  document.body.append(intro);

  const guides = $('[data-guides]', intro);
  const cursor = $('[data-icursor]', intro);
  const timeline = $('[data-itimeline]', intro);
  const playhead = $('[data-iplayhead]', intro);
  const tc = $('[data-itc]', intro);
  const clips = $$('.it-clip', timeline);
  // Clips start where the playhead builds their layer; the backdrop starts at zero.
  const starts = [...[...targets].reverse().map(target => target.at), 0];
  clips.forEach((clip, index) => { clip.style.left = `${starts[index] * 100}%`; });

  let skipped = false;
  // A skip ends everything at once; the hero still eases in through its own transitions.
  const skip = () => { if (skipped) return; skipped = true; finishIntro(true); };
  // The intro is also over if assets/home-intro.mjs gave up on it (its 8 second failsafe).
  const over = () => skipped || !root.classList.contains('is-intro');
  skipButton.addEventListener('click', skip);
  // Any intent to read or move ends the intro at once, and so does leaving the tab,
  // because frames stop while a tab is hidden.
  for (const type of ['keydown', 'wheel', 'touchstart', 'pointerdown']) addEventListener(type, skip, { once: true, passive: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) skip(); }, { once: true });
  const later = (fn, ms) => setTimeout(() => { if (!over()) fn(); }, ms);

  await Promise.race([heroDither?.ready, sleep(700)]);
  if (over()) { skip(); return; }
  heroDither?.draw();

  targets.forEach(target => {
    const rect = (target.box || target.el).getBoundingClientRect();
    const guide = document.createElement('div');
    guide.className = 'guide';
    const top = Math.min(rect.top - 6, innerHeight - 120);
    guide.style.left = `${rect.left - 8}px`;
    guide.style.top = `${top}px`;
    guide.style.width = `${rect.width + 16}px`;
    guide.style.height = `${Math.max(40, Math.min(rect.height + 12, innerHeight - top - 24))}px`;
    const label = document.createElement('span');
    const note = document.createElement('small');
    label.textContent = target.label;
    note.textContent = target.note;
    label.append(note);
    guide.append(label);
    guides.append(guide);
    target.guide = guide;
  });
  const moveCursor = target => {
    const rect = (target.box || target.el).getBoundingClientRect();
    cursor.style.opacity = 1;
    cursor.style.transform = `translate(${rect.left + rect.width * .62}px,${Math.min(rect.top + Math.min(rect.height, 120) * .55, innerHeight - 220)}px)`;
  };
  targets.forEach((target, index) => later(() => target.guide.classList.add('is-in'), 60 + index * 80));
  later(() => timeline.classList.add('is-up'), 100);
  clips.forEach((clip, index) => later(() => clip.classList.add('is-in'), 300 + index * 80));
  if (targets[0]) later(() => moveCursor(targets[0]), 400);
  await sleep(800);
  if (over()) { skip(); return; }

  // The playhead sweeps once. The backdrop develops behind it and each layer builds as it is crossed.
  const DURATION = 2300, FRAMES = 4 * 30;
  const t0 = performance.now();
  let next = 0, last = -1;
  await new Promise(resolve => {
    const frame = now => {
      if (over()) return resolve();
      const p = clamp((now - t0) / DURATION);
      const lane = $('.it-lane', timeline).clientWidth;
      playhead.style.transform = `translateX(${p * lane}px)`;
      const f = Math.round(p * FRAMES);
      tc.textContent = `00:00:${String(Math.floor(f / 30)).padStart(2, '0')}:${String(f % 30).padStart(2, '0')}`;
      clips.forEach((clip, index) => clip.classList.toggle('is-hit', p >= starts[index] && p < starts[index] + .1));
      if (heroDither && (p - last > .004 || p === 1)) {
        const edge = p * 1.15 - .05;
        heroDither.draw((i, x) => x / heroDither.cols + (heroDither.rand[i] - .5) * .16 > edge);
        last = p;
      }
      while (next < targets.length && p >= targets[next].at) {
        const target = targets[next];
        build(target.el, target.el === hero.title ? hero.chip : null);
        target.guide.classList.add('is-built');
        next++;
        if (targets[next]) moveCursor(targets[next]);
        else cursor.style.opacity = 0;
      }
      if (p < 1) requestAnimationFrame(frame); else resolve();
    };
    requestAnimationFrame(frame);
  });
  if (over()) { skip(); return; }
  build(header);
  await sleep(350);
  if (over()) { skip(); return; }
  $$('.guide', guides).forEach(guide => guide.classList.add('is-gone'));
  skipped = true;
  finishIntro();
}

/* ---------- Studio: the Ask Arya flow of the shipped app, drawn in HTML ---------- */
const studio = $('[data-studio]');
const studioFigure = studio?.closest('figure');
const studioParts = studio && {
  tc: $('[data-tc]', studio),
  playhead: $('[data-playhead]', studio),
  timeline: $('.timeline', studio),
  picture: $('[data-picture]', studio),
  thread: $('[data-thread]', studio),
  chips: $('[data-chips]', studio),
  typed: $('[data-typed]', studio),
  cursor: $('[data-cursor]', studio),
  menu: $('[data-menu]', studio),
  add: $('[data-add]', studio),
  composer: $('.composer', studio),
  viewer: $('[data-viewer]', studio),
  replay: $('[data-replay]', studioFigure),
};
const EMPTY = 'Select clips, a title or a range and say what should change.';
const REQUEST = 'Warm the grade a little and lift the shadows.';
const REPLY = 'I warmed the grade a little and lifted the shadows on Coastal arrival.';
const CHECK = '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="m5.2 8.2 1.9 1.9 3.7-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const UNDO = '<svg viewBox="0 0 16 16"><path d="M5 4 2 7l3 3M2.5 7H10a3.5 3.5 0 0 1 0 7H8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const cardHTML = `<div class="change-head">${CHECK}<span><strong>Warmed the grade and lifted the shadows on Coastal arrival.</strong><small>Made 2 edits</small></span></div><div class="change-count">2 changes</div><div class="change-row">Gain <b>Warmer</b></div><div class="change-row">Lift <b>+0.03</b></div><div class="change-actions"><span data-undo>${UNDO}Undo</span><span>Select Coastal arrival</span></div>`;
const chipHTML = '<span class="chip">Coastal arrival</span>';
let studioVisible = false, scriptState = 'idle', scriptRun = 0, studioClock = 0, studioLast = 0;

function message(className, html = '') {
  const element = document.createElement('div');
  element.className = `msg ${className}`;
  element.innerHTML = html;
  studioParts.thread.append(element);
  return element;
}
function resetStudio() {
  scriptRun++;
  const s = studioParts;
  s.thread.innerHTML = `<p class="thread-empty">${EMPTY}</p>`;
  s.chips.innerHTML = '';
  s.typed.textContent = '';
  s.picture.classList.remove('is-selected');
  studio.classList.remove('is-warm');
  s.menu.classList.remove('is-open');
  s.add.classList.remove('is-lit');
  s.cursor.style.opacity = 0;
  if (s.replay) s.replay.hidden = true;
}
// The finished exchange, for reduced motion and for the moment before the script starts.
function finalStudio() {
  resetStudio();
  const s = studioParts;
  s.thread.innerHTML = '';
  message('msg-user', `<div class="msg-chips">${chipHTML}</div>${REQUEST}`);
  message('msg-arya').textContent = REPLY;
  message('change-card', cardHTML);
  s.picture.classList.add('is-selected');
  studio.classList.add('is-warm');
}
// Positions in the window's own coordinates, so they hold while the window is tilted or scaled.
function pointIn(element, fx, fy) {
  let x = 0, y = 0, node = element;
  while (node && node !== studio) { x += node.offsetLeft; y += node.offsetTop; node = node.offsetParent; }
  return [x + element.offsetWidth * fx, y + element.offsetHeight * fy];
}
function cursorTo([x, y]) {
  studioParts.cursor.style.opacity = 1;
  studioParts.cursor.style.transform = `translate(${x}px,${y}px)`;
}
async function click() {
  const cursor = studioParts.cursor;
  cursor.classList.remove('is-click');
  void cursor.offsetWidth;
  cursor.classList.add('is-click');
  await sleep(220);
}

async function runScript() {
  if (scriptState === 'running') return;
  scriptState = 'running';
  resetStudio();
  const s = studioParts;
  const run = scriptRun;
  const wait = async ms => { await sleep(ms); if (run !== scriptRun) throw new Error('stale'); };
  try {
    await wait(500);
    cursorTo(pointIn(s.viewer, .5, .55));
    await wait(900);
    cursorTo(pointIn(s.picture, .32, .55));
    await wait(1000);
    // Right-click the clip, then choose Add to Ask Arya.
    await click();
    const [mx, my] = pointIn(s.picture, .32, .55);
    s.menu.style.left = `${Math.max(8, Math.min(mx + 6, studio.clientWidth - 196))}px`;
    s.menu.style.top = `${my - 132 > 0 ? my - 132 : my + 8}px`;
    s.menu.classList.add('is-open');
    await wait(450);
    cursorTo(pointIn(s.add, .4, .5));
    await wait(650);
    s.add.classList.add('is-lit');
    await click();
    await wait(180);
    s.menu.classList.remove('is-open');
    s.add.classList.remove('is-lit');
    s.picture.classList.add('is-selected');
    s.chips.innerHTML = chipHTML.replace('class="chip"', 'class="chip is-new"');
    await wait(500);
    cursorTo(pointIn(s.composer, .3, .7));
    await wait(700);
    s.cursor.style.opacity = 0;
    for (let i = 1; i <= REQUEST.length; i++) {
      s.typed.textContent = REQUEST.slice(0, i);
      await wait(REQUEST[i - 1] === ' ' ? 45 : 26);
    }
    await wait(380);
    s.chips.innerHTML = '';
    s.typed.textContent = '';
    $('.thread-empty', s.thread)?.remove();
    message('msg-user', `<div class="msg-chips">${chipHTML}</div>${REQUEST}`);
    await wait(450);
    const thinking = message('msg-thinking', '<i></i><span class="shimmer">Thinking about your request</span>');
    await wait(1800);
    thinking.remove();
    // The reply comes first, then the card of what changed.
    const reply = message('msg-arya');
    const words = REPLY.split(' ');
    for (let i = 0; i < words.length; i++) { reply.textContent = words.slice(0, i + 1).join(' '); await wait(55); }
    await wait(250);
    const card = message('change-card', cardHTML);
    studio.classList.add('is-warm');
    await wait(2200);
    // Point at Undo: every change reverses from its card.
    const undo = $('[data-undo]', card);
    cursorTo(pointIn(undo, .5, .5));
    await wait(700);
    undo.classList.add('is-pressed');
    await wait(1400);
    undo.classList.remove('is-pressed');
    s.cursor.style.opacity = 0;
    if (s.replay) s.replay.hidden = false;
    scriptState = 'done';
  } catch {
    if (run === scriptRun) scriptState = 'idle';
  }
}

// The playhead loops over the 16 seconds on the ruler while the window is on screen.
// The lane width is measured once and again on resize, so frames only write.
let studioRaf = 0, studioLane = 0, studioFrames = -1;
function measureStudio() {
  if (!studio) return;
  const label = parseFloat(getComputedStyle(studioParts.timeline).getPropertyValue('--label')) || 72;
  studioLane = studioParts.timeline.clientWidth - label;
}
function studioTick(now) {
  studioRaf = 0;
  if (!studioVisible) return;
  if (studioLast) studioClock = (studioClock + (now - studioLast) / 1000) % 16;
  studioLast = now;
  const s = studioParts;
  const frames = Math.floor(studioClock * 30);
  if (frames !== studioFrames) {
    studioFrames = frames;
    s.tc.textContent = `00:00:${String(Math.floor(frames / 30)).padStart(2, '0')}:${String(frames % 30).padStart(2, '0')}`;
  }
  s.playhead.style.transform = `translateX(${(studioClock / 16) * studioLane}px)`;
  studioRaf = requestAnimationFrame(studioTick);
}

if (studio) {
  if (reduce) finalStudio();
  else {
    studioParts.replay?.addEventListener('click', () => { scriptState = 'idle'; runScript(); });
    const studioIO = new IntersectionObserver(entries => {
      const entry = entries.at(-1);
      studioVisible = entry.isIntersecting;
      if (studioVisible && !studioRaf) { studioLast = 0; measureStudio(); studioRaf = requestAnimationFrame(studioTick); }
      if (!studioVisible && studioRaf) { cancelAnimationFrame(studioRaf); studioRaf = 0; }
      const seen = entry.intersectionRatio > .55 || entry.intersectionRect.height > innerHeight * .55;
      if (studioVisible && seen && scriptState === 'idle') runScript();
    }, { threshold: [0, .2, .4, .55, .7, .9] });
    afterIntro.push(() => studioIO.observe(studio));
  }
}

/* ---------- Pixel bands between ink and paper ---------- */
const bands = $$('.pixel-band').map(element => {
  const canvas = $('canvas', element);
  const toPaper = element.classList.contains('to-paper');
  return { element, canvas, ctx: canvas.getContext('2d'), from: toPaper ? INK : PAPER, to: toPaper ? PAPER : INK, last: -1, rand: null };
});
function drawBand(band, force = false) {
  const rect = band.element.getBoundingClientRect();
  if (rect.bottom < -50 || rect.top > innerHeight + 50) return;
  const p = reduce ? .5 : clamp((innerHeight - rect.top) / (innerHeight * .9));
  if (!force && Math.abs(p - band.last) < .01) return;
  band.last = p;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const W = band.element.clientWidth, H = band.element.clientHeight;
  if (band.canvas.width !== Math.round(W * dpr) || band.canvas.height !== Math.round(H * dpr)) {
    band.canvas.width = Math.round(W * dpr); band.canvas.height = Math.round(H * dpr); band.rand = null;
  }
  const cell = W < 600 ? 10 : 14;
  const cols = Math.ceil(W / cell), rows = Math.ceil(H / cell);
  if (!band.rand || band.rand.length !== cols * rows) band.rand = Float32Array.from({ length: cols * rows }, Math.random);
  const ctx = band.ctx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = band.from;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = band.to;
  const edge = 1 - (.18 + .64 * p);
  for (let y = 0; y < rows; y++) {
    const rowFraction = rows > 1 ? y / (rows - 1) : 1;
    for (let x = 0; x < cols; x++) {
      if (rowFraction * .72 + band.rand[y * cols + x] * .28 > edge) ctx.fillRect(x * cell, y * cell, cell + .5, cell + .5);
    }
  }
}

/* ---------- Closing: move the pointer to develop the frame ---------- */
const art = $('.closing-art');
const artCanvas = art && $('canvas', art);
const artStill = art && $('img', art);
let artDither = null;
let reveal = null, artLoop = false, pointer = null, hinted = false;
function ensureArtDither() {
  if (!artDither && !reduce && artCanvas && artStill) {
    artDither = new Dither(artCanvas, artStill.getAttribute('src'), { cell: 10, gain: 1.35, lift: 0 });
  }
  return artDither;
}
function artFrame() {
  const d = artDither;
  if (!d?.cols) { artLoop = false; return; }
  if (!reveal || reveal.length !== d.cols * d.rows) reveal = new Float32Array(d.cols * d.rows);
  if (pointer) {
    const R = Math.max(6, Math.round(d.cols / 14));
    const px = pointer[0] / d.cell, py = pointer[1] / d.cell;
    for (let y = Math.max(0, (py - R) | 0); y < Math.min(d.rows, py + R + 1); y++) {
      for (let x = Math.max(0, (px - R) | 0); x < Math.min(d.cols, px + R + 1); x++) {
        const distance = Math.hypot(x - px, y - py) / R;
        if (distance < 1) { const i = y * d.cols + x; reveal[i] = Math.max(reveal[i], 1.25 - distance); }
      }
    }
    pointer = null;
  }
  let live = 0;
  for (let i = 0; i < reveal.length; i++) { reveal[i] *= .975; if (reveal[i] > .02) live++; else reveal[i] = 0; }
  d.draw(i => reveal[i] < .25 + d.rand[i] * .5);
  if (live) requestAnimationFrame(artFrame); else artLoop = false;
}
if (!reduce && artCanvas && artStill) {
  // Create and draw the dither lazily once the closing is near, so the frame decodes only when needed.
  const artIO = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    artIO.disconnect();
    const d = ensureArtDither();
    d?.ready.then(() => d.draw());
  }, { rootMargin: '400px 0px' });
  artIO.observe(art);
  art.parentElement.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return;
    ensureArtDither();
    const rect = art.getBoundingClientRect();
    pointer = [event.clientX - rect.left, event.clientY - rect.top];
    if (!hinted) { hinted = true; $('.closing-hint', art)?.style.setProperty('opacity', '0'); }
    if (!artLoop) { artLoop = true; requestAnimationFrame(artFrame); }
  });
} else {
  artCanvas?.remove();
  $('.closing-hint')?.remove();
}

/* ---------- Scroll-linked effects ---------- */
const film = $('.launch-film-figure');
const cameras = reduce ? [] : $$('.chapter .plate-frame, .chapter .figure-link');
cameras.forEach(frame => { frame.dataset.camera = ''; });
let ticking = false;
// An element's top in the viewport as laid out, before any transform on it or its ancestors.
function layoutTop(element) {
  let y = 0;
  for (let node = element; node; node = node.offsetParent) y += node.offsetTop;
  return y - scrollY;
}
function onScroll() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => {
    ticking = false;
    const vh = innerHeight;
    if (introDone && !reduce) {
      // Layout positions ignore transforms, so a transform never feeds back into the next measure.
      if (studio) {
        const q = clamp((vh - layoutTop(studio)) / (vh * .65));
        studio.style.transform = q >= 1 ? '' : `perspective(1600px) rotateX(${(1 - q) * 16}deg) scale(${.9 + .1 * q}) translateY(${(1 - q) * 24}px)`;
      }
      if (film) {
        const q = clamp((vh - layoutTop(film)) / (vh * .85));
        film.style.transform = q >= 1 ? '' : `scale(${.84 + .16 * ease(q)})`;
      }
      // Each capture pushes in a little as it crosses the screen, like a slow camera move.
      for (const frame of cameras) {
        const rect = frame.getBoundingClientRect();
        if (rect.bottom < -40 || rect.top > vh + 40) continue;
        const q = clamp((vh - rect.top) / (vh + rect.height));
        const image = $('img', frame);
        if (image) image.style.transform = `scale(${1.08 - .08 * ease(q)})`;
      }
    }
    bands.forEach(band => drawBand(band));
  });
}
addEventListener('scroll', onScroll, { passive: true });
let resizeTimer = 0;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!introDone) heroDither?.ready.then(() => { heroDither.layout(); heroDither.draw(); });
    artDither?.ready.then(() => { artDither.layout(); reveal = null; artDither.draw(); });
    bands.forEach(band => drawBand(band, true));
    measureStudio();
    onScroll();
  }, 120);
});

/* ---------- Small things ---------- */
// The keyframe dot rides its curve. It is drawn in the SVG, so it scales with the curve.
if (!reduce) $$('.viz-keys .dot').forEach(dot => {
  const curve = $('.curve', dot.ownerSVGElement);
  if (!curve) return;
  const motion = document.createElementNS('http://www.w3.org/2000/svg', 'animateMotion');
  const attributes = { path: curve.getAttribute('d'), dur: '3.6s', repeatCount: 'indefinite', calcMode: 'spline', keyPoints: '0;1;1', keyTimes: '0;.6;1', keySplines: '.65 0 .35 1;0 0 1 1' };
  for (const [name, value] of Object.entries(attributes)) motion.setAttribute(name, value);
  dot.setAttribute('cx', '0');
  dot.setAttribute('cy', '0');
  dot.append(motion);
});
// Scope bars rise and fall between two heights of their own.
$$('.viz-scope i').forEach((bar, index) => {
  const base = .25 + .5 * Math.abs(Math.sin(index / 5)) + Math.random() * .15;
  bar.style.setProperty('--a', clamp(base - .2 - Math.random() * .2, .05, 1).toFixed(2));
  bar.style.setProperty('--b', clamp(base + Math.random() * .25, .1, 1).toFixed(2));
  bar.style.animationDelay = `${(-Math.random() * 2).toFixed(2)}s`;
});

// Cards rise in as they come into view.
if (!reduce && 'IntersectionObserver' in window) {
  const revealIO = new IntersectionObserver(entries => entries.forEach(entry => {
    if (entry.isIntersecting) { entry.target.classList.add('is-in'); revealIO.unobserve(entry.target); }
  }), { threshold: .15 });
  $$('.reveal').forEach(element => revealIO.observe(element));
} else $$('.reveal').forEach(element => element.classList.add('is-in'));

bands.forEach(band => drawBand(band, true));
runIntro();
onScroll();
