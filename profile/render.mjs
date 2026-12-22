// Draws every card twice (light and dark) into profile/cards/ and writes README.md.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const here = (p) => new URL(p, import.meta.url);
const config = JSON.parse(await readFile(here('config.json'), 'utf8'));
const data = await readFile(here('data/github.json'), 'utf8').then(JSON.parse, (e) => {
  if (e.code === 'ENOENT') return sampleData();
  throw e;
});
const fontFile = (w) => readFile(here(`node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${w}-normal.woff2`));
const fonts = { 400: await fontFile(400), 700: await fontFile(700) };

// ---------- helpers ----------
const n = (v) => String(+v.toFixed(2));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const compact = (v) => (v < 10000 ? v.toLocaleString('en-US') : `${(v / 1000).toFixed(1).replace(/\.0$/, '')}k`);
function random(seed) {
  let a = createHash('sha1').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * t).toString(16).padStart(2, '0')).join('');
function contrast(a, b) {
  const lum = (h) => rgb(h).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
function wrap(text, width) {
  const lines = [''];
  for (const word of text.split(' ')) {
    const line = lines.at(-1);
    if (line && line.length + 1 + word.length > width) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines;
}
/** Seven shades running from faint to full, built from the five squares. */
function shades(c) {
  const stops = c.squares.slice(1);
  return Array.from({ length: 7 }, (_, i) => {
    const p = (i / 6) * (stops.length - 1), k = Math.min(Math.floor(p), stops.length - 2);
    return mix(stops[k], stops[k + 1], p - k);
  });
}

// ---------- one card ----------
class Card {
  constructor(width, height, theme, loop = 12) {
    Object.assign(this, { width, height, loop, c: config.colours[theme], theme, body: [], css: new Map(), used: { 400: new Set(), 700: new Set() }, defs: '' });
  }
  add(...parts) { this.body.push(...parts); }

  /** Class for an element that appears at `at` seconds, holds, and clears at the end of the loop. */
  anim(kind, at, dur = 0.45) {
    at = Math.round(at * 20) / 20;
    const id = `${kind}${Math.round(at * 100)}d${Math.round(dur * 100)}`;
    if (!this.css.has(id)) {
      const pct = (s) => `${n((s / this.loop) * 100)}%`;
      const out = this.loop - 0.95 + clamp(at / this.loop, 0, 1) * 0.5;
      const [off, on, over] = {
        pop: ['opacity:0;transform:scale(.2)', 'opacity:1;transform:scale(1)', 'opacity:1;transform:scale(1.18)'],
        fade: ['opacity:0', 'opacity:1'],
        drop: ['opacity:0;transform:translateY(-46px)', 'opacity:1;transform:translateY(0)', 'opacity:1;transform:translateY(3px)'],
        flip: ['opacity:0;transform:scaleX(0)', 'opacity:1;transform:scaleX(1)', 'opacity:1;transform:scaleX(1.06)'],
        grow: ['opacity:0;transform:scaleY(0)', 'opacity:1;transform:scaleY(1)'],
      }[kind];
      this.css.set(id, `.${id}{animation-name:${id}}@keyframes ${id}{0%,${pct(at)}{${off}}` +
        (over ? `${pct(at + dur * 0.65)}{${over}}` : '') +
        `${pct(at + dur)},${pct(out)}{${on}}${pct(out + 0.3)},100%{${off}}}`);
    }
    return `a ${id}`;
  }
  /** Class for an element that is only there between two moments. It rests hidden. */
  between(from, to) {
    const id = `g${Math.round(from * 100)}t${Math.round(to * 100)}`;
    const pct = (s) => `${n((s / this.loop) * 100)}%`;
    this.css.set(id, `.${id}{animation-name:${id}}@keyframes ${id}{0%,${pct(from)}{opacity:0}${pct(from + 0.4)},${pct(to)}{opacity:1}${pct(to + 0.3)},100%{opacity:0}}`);
    return `a ${id}`;
  }
  text(x, y, str, { size = 20, weight = 400, fill = this.c.text, anchor, cls } = {}) {
    for (const ch of String(str)) this.used[weight].add(ch);
    return `<text x="${n(x)}" y="${n(y)}" font-size="${size}" font-weight="${weight}" fill="${fill}"${anchor ? ` text-anchor="${anchor}"` : ''}${cls ? ` class="${cls}"` : ''}>${esc(str)}</text>`;
  }
  square(x, y, s, fill, cls, extra = '') {
    return `<rect x="${n(x)}" y="${n(y)}" width="${n(s)}" height="${n(s)}" rx="${n(s * 0.2)}" fill="${fill}"${cls ? ` class="${cls}"` : ''}${extra}/>`;
  }
  heading(title, command, sample = false) {
    this.add(this.square(32, 28, 16, this.c.squares[3]), this.text(60, 43, title, { size: 20, weight: 700 }),
      this.text(60 + title.length * 12 + 14, 43, command, { size: 18, fill: this.c.muted }));
    if (sample && data.sample) {
      const w = 11 * 9.6 + 20, x = this.width - 28 - w;
      this.add(`<rect x="${n(x)}" y="22" width="${n(w)}" height="28" rx="6" fill="none" stroke="${this.c.muted}"/>`,
        this.text(x + 10, 41.5, 'Sample data', { size: 16, fill: this.c.muted }));
    }
  }
  async save(name, title) {
    let css = '';
    for (const w of [400, 700]) {
      if (!this.used[w].size) continue;
      const font = await subsetFont(fonts[w], [...this.used[w]].join(''), { targetFormat: 'woff2' });
      css += `@font-face{font-family:JBM;font-weight:${w};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}`;
    }
    css += 'text{font-family:JBM,ui-monospace,Consolas,monospace;font-variant-ligatures:none;white-space:pre}' +
      `.a{transform-box:fill-box;transform-origin:center;animation:${this.loop}s linear infinite}.top{transform-origin:50% 0}` +
      [...this.css.values()].join('') + '@media (prefers-reduced-motion:reduce){.a{animation:none!important}}';
    const { width: w, height: h, c } = this;
    await writeFile(here(`cards/${name}-${this.theme}.svg`),
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img"><title>${esc(title)}</title>` +
      `<style>${css}</style>${this.defs ? `<defs>${this.defs}</defs>` : ''}` +
      `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="16" fill="${c.card}" stroke="${c.border}" stroke-width="2"/>${this.body.join('')}</svg>\n`);
  }
}

// ---------- icons ----------
const lineIcons = {
  linkedin: '<rect x="2" y="2" width="20" height="20" rx="4"/><path d="M7 10v7M7 6.8v.2M11.5 17v-7M11.5 13.2c0-4.2 5.5-4.2 5.5 0V17"/>',
  email: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m3 7 9 6 9-6"/>',
  fallback: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>',
};
const brands = new Map(Object.values(simpleIcons).filter((i) => i?.title).map((i) => [i.title.toLowerCase(), i]));
function icon(name, x, y, size, c, bg) {
  const brand = brands.get(name.toLowerCase()), at = `transform="translate(${n(x)} ${n(y)}) scale(${n(size / 24)})"`;
  if (!brand) return `<g ${at} fill="none" stroke="${c.text}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${lineIcons[name.toLowerCase()] ?? lineIcons.fallback}</g>`;
  const own = `#${brand.hex}`;
  return `<path ${at} fill="${contrast(own, bg) >= 2 ? own : c.text}" d="${brand.path}"/>`;
}
const languageColours = { TypeScript: '#3178c6', JavaScript: '#f1e05a', Rust: '#dea584', Java: '#b07219', Python: '#3572A5', HTML: '#e34c26', CSS: '#663399', Go: '#00ADD8', Dart: '#00B4AB' };

// ---------- portrait ----------
/** A 40x40 grid of brightness from 0 to 1, with null where the background is. */
async function portrait() {
  const file = await readFile(here('avatar.jpg')), size = 40, k = 8, px = size * k;
  const { outline, crop } = config.portrait ?? {};
  const region = (img) => (crop ? img.extract({ left: crop.left, top: crop.top, width: crop.size, height: crop.size }) : img)
    .resize(px, px, { fit: 'cover', position: crop ? 'centre' : 'attention' });
  const raw = await region(sharp(file)).removeAlpha().toColourspace('srgb').raw().toBuffer();
  let inside;
  if (outline) {
    // The subject was traced by hand, for photos without a plain background.
    const { width, height } = await sharp(file).metadata();
    const shape = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%"/><polygon fill="#fff" points="${outline.join(' ')}"/></svg>`);
    const flat = await sharp(shape).removeAlpha().png().toBuffer();
    const mask = await region(sharp(flat)).greyscale().raw().toBuffer();
    inside = (i) => mask[i] > 127;
  } else {
    // Plain background: everything close to the colour of the top corners.
    const corner = [0, 1, 2].map((ch) => (raw[ch] + raw[(px - 1) * 3 + ch]) / 2);
    inside = (i) => Math.hypot(...corner.map((v, ch) => raw[i * 3 + ch] - v)) > 48;
  }
  const cells = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let sum = 0, count = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) {
      const p = (y * k + j) * px + x * k + i;
      if (inside(p)) { sum += 0.299 * raw[p * 3] + 0.587 * raw[p * 3 + 1] + 0.114 * raw[p * 3 + 2]; count++; }
    }
    cells.push(count > (k * k) / 2 ? sum / count : null);
  }
  // Spread the tones evenly, so a dark or flat photo still uses all the shades.
  const sorted = cells.filter((v) => v !== null).sort((a, b) => a - b);
  return cells.map((v) => (v === null ? null : sorted.findIndex((s) => s >= v) / sorted.length));
}
const face = await portrait();

const glyphs = Object.fromEntries(Object.entries({
  A: '0E11111F111111', B: '1E11111E11111E', C: '0E11101010110E', D: '1E11111111111E', E: '1F10101E10101F', F: '1F10101E101010', G: '0E11101711110F',
  H: '1111111F111111', I: '0E04040404040E', J: '0702020202120C', K: '11121418141211', L: '1010101010101F', M: '111B1515111111', N: '11111915131111',
  O: '0E11111111110E', P: '1E11111E101010', Q: '0E11111115120D', R: '1E11111E141211', S: '0F10100E01011E', T: '1F040404040404', U: '1111111111110E',
  V: '11111111110A04', W: '1111111515150A', X: '11110A040A1111', Y: '11110A04040404', Z: '1F01020408101F', 0: '0E11131519110E', 1: '040C040404040E',
  2: '0E11010204081F', 3: '1F02040201110E', 4: '02060A121F0202', 5: '1F101E0101110E', 6: '0608101E11110E', 7: '1F010204080808', 8: '0E11110E11110E',
  9: '0E11110F01020C', '.': '00000000000C0C', '-': '0000001F000000', ' ': '00000000000000',
}).map(([k, hex]) => [k, hex.match(/../g).map((h) => parseInt(h, 16))]));

// ---------- the cards ----------
async function header(theme) {
  const card = new Card(1280, 420, theme), { c } = card, ramp = shades(c), pitch = 9;
  const diagonals = Array.from({ length: 79 }, () => []), empty = [];
  face.forEach((v, i) => {
    const x = i % 40, y = (i / 40) | 0, px = 36 + x * pitch, py = 30 + y * pitch;
    empty.push(card.square(px, py, 7.4, c.squares[0]));
    if (v === null) return;
    // More ink means darker on the light card and brighter on the dark card.
    const ink = theme === 'dark' ? v : 1 - v;
    diagonals[x + y].push(card.square(px, py, 7.4, ramp[Math.min(6, Math.floor(ink * 7))]));
  });
  card.add(...empty);
  diagonals.forEach((d, i) => d.length && card.add(`<g class="${card.anim('fade', 0.2 + i * 0.03, 0.3)}">${d.join('')}</g>`));

  const name = [...config.name.toUpperCase()].slice(0, 8), cols = name.length * 6 + 1, rows = 9;
  const step = Math.min(26, 808 / cols), s = step * 0.84, x0 = 440, y0 = 36, rand = random(config.username);
  const lit = (col, row) => {
    const at = col - 1, glyph = glyphs[name[Math.floor(at / 6)]];
    return at >= 0 && at % 6 < 5 && row >= 1 && row <= 7 && glyph && (glyph[row - 1] >> (4 - (at % 6))) & 1;
  };
  let clip = '';
  for (let col = 0; col < cols; col++) {
    const ghosts = [], when = 2.4 + (col / cols) * 2;
    for (let row = 0; row < rows; row++) {
      const x = x0 + col * step, y = y0 + row * step, level = Math.floor(rand() ** 1.5 * 5);
      card.add(card.square(x, y, s, c.squares[0]));
      if (level) ghosts.push(card.square(x, y, s, c.squares[level]));
    }
    card.add(`<g opacity="0" class="${card.between(0.2 + (col / cols) * 0.8, when)}">${ghosts.join('')}</g>`);
    for (let row = 0; row < rows; row++) if (lit(col, row)) {
      const x = x0 + col * step, y = y0 + row * step;
      card.add(card.square(x, y, s, c.squares[3], card.anim('pop', when + row * 0.04)));
      clip += card.square(x, y, s, '#fff');
    }
  }
  const pct = (sec) => n((sec / card.loop) * 100), wide = cols * step;
  card.defs = `<clipPath id="name">${clip}</clipPath><linearGradient id="light"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`;
  card.css.set('sweep', `.sweep{animation-name:sweep}@keyframes sweep{0%,${pct(5.2)}%{opacity:1;transform:translateX(0)}${pct(7.4)}%,100%{opacity:1;transform:translateX(${n(wide + 220)}px)}}`);
  card.add(`<g clip-path="url(#name)"><rect x="${x0 - 220}" y="${y0}" width="220" height="${n(rows * step)}" fill="url(#light)" opacity="0" class="a sweep"/></g>`);
  const y = Math.max(y0 + rows * step, 270);
  card.add(card.text(x0, y + 52, config.role, { size: 30, weight: 700, cls: card.anim('fade', 3.6) }),
    `<g class="${card.anim('fade', 4)}">${card.square(x0, y + 76, 14, c.squares[3])}${card.text(x0 + 26, y + 90, config.location, { size: 22, fill: c.muted })}</g>`);
  await card.save('header', `${config.name}, ${config.role}, ${config.location}`);
}

async function about(theme) {
  const gap = 54, card = new Card(1280, 92 + config.about.length * gap, theme), { c } = card;
  card.heading('ABOUT', 'git log --graph');
  config.about.forEach(({ message, when }, i) => {
    const y = 96 + i * gap, t = 0.4 + i * 0.6, hash = createHash('sha1').update(message + when).digest('hex').slice(0, 7);
    if (i < config.about.length - 1) card.add(`<rect x="46" y="${y}" width="4" height="${gap}" fill="${c.squares[2]}" class="${card.anim('grow', t + 0.2, 0.4)} top"/>`);
    card.add(card.square(38, y - 10, 20, c.squares[3], card.anim('pop', t)));
    const head = i === 0 ? '(HEAD -> main) ' : '';
    card.add(`<g class="${card.anim('fade', t + 0.1)}">` +
      card.text(84, y + 7, hash, { size: 21, fill: theme === 'dark' ? c.squares[4] : c.squares[3] }) +
      (head ? card.text(190, y + 7, head, { size: 21, weight: 700, fill: theme === 'dark' ? c.squares[4] : c.squares[3] }) : '') +
      card.text(190 + head.length * 12.6, y + 7, message, { size: 21 }) +
      card.text(1244, y + 7, when, { size: 19, fill: c.muted, anchor: 'end' }) + '</g>');
  });
  await card.save('about', 'About');
}

async function stack(theme) {
  const tools = config.stack.slice(0, 16), rows = Math.ceil(tools.length / 8), gap = 14, w = (1280 - 64 - gap * 7) / 8, h = 132;
  const card = new Card(1280, 72 + rows * (h + gap) + 14, theme), { c } = card;
  card.heading('STACK', 'ls ./tools');
  tools.forEach((tool, i) => {
    const x = 32 + (i % 8) * (w + gap), y = 72 + ((i / 8) | 0) * (h + gap);
    card.add(`<g class="${card.anim('flip', 0.3 + i * 0.13, 0.5)}"><rect x="${n(x)}" y="${y}" width="${n(w)}" height="${h}" rx="12" fill="${c.squares[0]}" stroke="${c.border}"/>` +
      icon(tool, x + w / 2 - 24, y + 24, 48, c, c.squares[0]) + card.text(x + w / 2, y + 108, tool, { size: 16, anchor: 'middle' }) + '</g>');
  });
  await card.save('stack', 'Stack');
}

async function stats(theme) {
  const card = new Card(630, 390, theme), { c } = card, max = 9;
  card.heading('STATS', 'git shortlog', true);
  const towers = [['Commits', 'commits'], ['PRs', 'prs'], ['Issues', 'issues'], ['Stars', 'stars'], ['Repos', 'repos']];
  const top = Math.log10(Math.max(100, ...Object.values(data.stats)) + 1);
  towers.forEach(([label, key], i) => {
    const value = data.stats[key], blocks = value ? clamp(Math.round((Math.log10(value + 1) / top) * max), 1, max) : 0;
    const x = 32 + i * 115, base = 336, t = 0.3 + i * 0.25;
    card.add(`<rect x="${x}" y="${base}" width="106" height="4" rx="2" fill="${c.border}"/>`);
    for (let b = 0; b < blocks; b++) {
      const y = base - (b + 1) * 25;
      card.add(`<rect x="${x + 12}" y="${y}" width="82" height="21" rx="5" fill="${c.squares[b >= blocks - 1 ? 4 : b >= blocks / 2 ? 3 : 2]}" class="${card.anim('drop', t + b * 0.14, 0.4)}"/>`);
    }
    card.add(card.text(x + 53, base - blocks * 25 - 12, compact(value), { size: 22, weight: 700, anchor: 'middle', cls: card.anim('fade', t + blocks * 0.14 + 0.2) }),
      card.text(x + 53, base + 30, label, { size: 17, fill: c.muted, anchor: 'middle' }));
  });
  await card.save('stats', 'Stats');
}

/** Whole percentages that always add up to 100. */
function languageShares() {
  const total = data.languages.reduce((s, l) => s + l.size, 0);
  if (!total) return [];
  const list = data.languages.slice(0, 5).map((l) => ({ name: l.name, exact: (l.size / total) * 100 }));
  const rest = data.languages.slice(5).reduce((s, l) => s + l.size, 0);
  if (rest) list.push({ name: 'Other', exact: (rest / total) * 100 });
  for (const l of list) l.share = Math.floor(l.exact);
  let left = 100 - list.reduce((s, l) => s + l.share, 0);
  for (const l of [...list].sort((a, b) => (b.exact - b.share) - (a.exact - a.share))) if (left-- > 0) l.share++;
  return list;
}

async function languages(theme) {
  const card = new Card(630, 390, theme), { c } = card, list = languageShares(), ramp = shades(c);
  const colours = [ramp[4], ramp[1], ramp[6], ramp[2], ramp[0], c.muted];
  card.heading('LANGUAGES', '1 square = 1%', true);
  const cells = list.flatMap((l, i) => Array(l.share).fill(colours[i]));
  for (let i = 0; i < 100; i++) {
    const x = 34 + (i % 10) * 29, y = 76 + ((i / 10) | 0) * 29;
    card.add(card.square(x, y, 25, c.squares[0]));
    if (cells[i]) card.add(card.square(x, y, 25, cells[i], card.anim('pop', 0.3 + i * 0.032)));
  }
  list.forEach((l, i) => {
    const y = 100 + i * 46, before = list.slice(0, i).reduce((s, p) => s + p.share, 0);
    card.add(`<g class="${card.anim('fade', 0.3 + before * 0.032)}">${card.square(352, y - 15, 18, colours[i])}` +
      card.text(382, y, l.name.length > 13 ? `${l.name.slice(0, 12)}.` : l.name, { size: 18 }) +
      card.text(598, y, l.share ? `${l.share}%` : '<1%', { size: 18, weight: 700, anchor: 'end' }) + '</g>');
  });
  await card.save('languages', 'Languages');
}

function streaks(days) {
  let run = [], longest = [];
  for (const day of days) {
    run = day.count ? [...run, day] : [];
    if (run.length > longest.length) longest = run;
  }
  // Today isn't over yet, so an empty today doesn't end the current streak.
  let end = days.length;
  if (end && !days[end - 1].count) end--;
  let start = end;
  while (start > 0 && days[start - 1].count) start--;
  return { longest, current: days.slice(start, end) };
}
const date = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const span = (days) => (!days.length ? 'no days yet' : days.length === 1 ? date(days[0].date) : `${date(days[0].date)} - ${date(days.at(-1).date)}`);

async function streak(theme) {
  const card = new Card(1280, 330, theme, 14), { c } = card, { days } = data, { longest, current } = streaks(days);
  card.heading('STREAK', 'the last 12 months', true);
  const offset = new Date(`${days[0].date}T00:00:00Z`).getUTCDay(), step = 15.6, s = 13, y0 = 118;
  const place = (i) => [34 + Math.floor((i + offset) / 7) * step, y0 + ((i + offset) % 7) * step];
  const first = days.indexOf(longest[0]);
  let lastMonth = '', lastX = -99;
  days.forEach((day, i) => {
    const [x, y] = place(i), week = Math.floor((i + offset) / 7);
    const month = new Date(`${day.date}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
    if (month !== lastMonth && (i + offset) % 7 === 0) {
      if (x - lastX > 45 && x < 34 + 51 * step) { card.add(card.text(x, y0 - 14, month, { size: 16, fill: c.muted })); lastX = x; }
      lastMonth = month;
    }
    card.add(card.square(x, y, s, c.squares[0]));
    if (day.level) card.add(card.square(x, y, s, c.squares[day.level], card.anim('pop', 0.2 + week * 0.04 + ((i + offset) % 7) * 0.03)));
  });
  const each = Math.min(0.15, 3.5 / Math.max(1, longest.length));
  longest.forEach((_, k) => {
    const [x, y] = place(first + k);
    card.add(card.square(x, y, s, theme === 'dark' ? c.squares[4] : c.squares[3], card.anim('pop', 3 + k * each), ` stroke="${c.text}" stroke-width="2"`));
  });
  const ly = y0 + 7 * step + 32;
  card.add(card.text(34, ly, 'Less', { size: 16, fill: c.muted }));
  c.squares.forEach((fill, i) => card.add(card.square(82 + i * 18, ly - 12, 14, fill)));
  card.add(card.text(180, ly, 'More', { size: 16, fill: c.muted }),
    card.square(262, ly - 12, 14, theme === 'dark' ? c.squares[4] : c.squares[3], '', ` stroke="${c.text}" stroke-width="2"`),
    card.text(286, ly, 'Longest streak', { size: 16, fill: c.muted }));
  const plural = (d) => `${d.length} day${d.length === 1 ? '' : 's'}`;
  [['Contributions', compact(data.totalContributions), `${date(days[0].date)} - ${date(days.at(-1).date)}`],
    ['Current streak', plural(current), span(current)], ['Longest streak', plural(longest), span(longest)]].forEach(([label, value, when], i) => {
    const y = 96 + i * 78;
    card.add(`<g class="${card.anim('fade', 0.6 + i * 0.4)}">` + card.square(904, y - 16, 10, c.squares[2 + i]) + card.text(926, y - 6, label, { size: 17, fill: c.muted }) +
      card.text(1248, y - 4, value, { size: 25, weight: 700, anchor: 'end' }) + card.text(1248, y + 22, when, { size: 16, fill: c.muted, anchor: 'end' }) + '</g>');
  });
  await card.save('streak', 'Contribution streak');
}

async function projects(theme) {
  const head = new Card(1280, 72, theme);
  head.heading('PROJECTS', 'gh repo list');
  for (let i = 0; i < 24; i++) head.add(head.square(1248 - (24 - i) * 20, 28, 16, head.c.squares[1 + ((i * 7) % 4)], head.anim('pop', 0.2 + i * 0.07)));
  await head.save('projects', 'Projects');
  for (const p of config.projects) {
    const card = new Card(630, 246, theme), { c } = card;
    card.add(`<g class="${card.anim('pop', 0.2)}">${[0, 1, 2, 3].map((k) => card.square(32 + (k % 2) * 13, 30 + (k >> 1) * 13, 11, c.squares[k + 1])).join('')}</g>`,
      card.text(70, 50, p.name, { size: 24, weight: 700, cls: card.anim('fade', 0.4) }));
    wrap(p.description, 52).slice(0, 3).forEach((line, i) => card.add(card.text(32, 94 + i * 28, line, { size: 18, fill: c.muted, cls: card.anim('fade', 0.7 + i * 0.25) })));
    card.add(`<g class="${card.anim('fade', 1.5)}"><circle cx="40" cy="206" r="8" fill="${languageColours[p.language] ?? c.squares[3]}"/>${card.text(58, 212, p.language, { size: 17 })}</g>`);
    let x = 598;
    [...p.tags].reverse().forEach((tag, i) => {
      const w = tag.length * 9.6 + 22;
      x -= w;
      card.add(`<g class="${card.anim('pop', 2.1 - i * 0.2)}"><rect x="${n(x)}" y="190" width="${n(w)}" height="32" rx="7" fill="${c.squares[0]}" stroke="${c.border}"/>${card.text(x + 11, 211.5, tag, { size: 16 })}</g>`);
      x -= 8;
    });
    await card.save(`project-${slug(p.name)}`, p.name);
  }
}

async function links(theme) {
  for (const [i, { label }] of config.links.entries()) {
    const card = new Card(294, 84, theme), { c } = card, w = 30 + 14 + label.length * 12.6, x = (294 - w) / 2;
    card.add(`<g class="${card.anim('pop', 0.2 + i * 0.25)}">${icon(label, x, 27, 30, c, c.card)}</g>`,
      card.text(x + 44, 49.5, label, { size: 21, weight: 700, cls: card.anim('fade', 0.5 + i * 0.25) }));
    await card.save(`link-${slug(label)}`, label);
  }
}

async function footer(theme) {
  const card = new Card(1280, 170, theme), { c } = card, count = 48, step = 1216 / count;
  card.add(card.text(32, 48, '$', { size: 21, weight: 700, fill: c.squares[3] }), card.text(58, 48, 'git push origin main', { size: 21, cls: card.anim('fade', 0.2) }));
  for (let i = 0; i < count; i++) {
    const x = 32 + i * step;
    card.add(card.square(x, 74, 21, c.squares[0]), card.square(x, 74, 21, c.squares[1 + Math.floor((i / count) * 4)], card.anim('pop', 0.7 + i * 0.06)));
  }
  card.add(card.text(32, 138, 'Everything up-to-date', { size: 21, weight: 700, cls: card.anim('fade', 4) }));
  await card.save('footer', 'git push origin main: Everything up-to-date');
}

// ---------- sample data ----------
function sampleData() {
  const rand = random('sample'), days = [];
  for (let i = 0; i < 364; i++) {
    const inStreak = i >= 210 && i < 233, level = inStreak ? 1 + Math.floor(rand() * 4) : Math.max(0, Math.floor(rand() * 7) - 2);
    days.push({ date: new Date(Date.UTC(2025, 0, 5 + i)).toISOString().slice(0, 10), count: level * 2, level });
  }
  return {
    sample: true, stats: { commits: 640, prs: 32, issues: 14, stars: 8, repos: 20 },
    languages: [['TypeScript', 46], ['JavaScript', 24], ['CSS', 12], ['Rust', 9], ['Java', 6], ['HTML', 3]].map(([name, size]) => ({ name, size })),
    totalContributions: days.reduce((s, d) => s + d.count, 0), days,
  };
}

// ---------- README and preview ----------
function layout(image) {
  const linked = (url, img) => `<a href="${esc(url)}">${img}</a>`, block = (...items) => `<p align="center">\n${items.map((i) => `  ${i}`).join('\n')}\n</p>`;
  const s = data.stats, { longest, current } = streaks(data.days), note = data.sample ? ' (sample data)' : '';
  const project = (p) => linked(p.link, image(`project-${slug(p.name)}`, '49%', `${p.name}: ${p.description}`));
  const pairs = [];
  for (let i = 0; i < config.projects.length; i += 2) pairs.push(block(...config.projects.slice(i, i + 2).map(project)));
  return [
    block(image('header', '100%', `${config.name}, ${config.role}, ${config.location}`)),
    block(image('about', '100%', `About: ${config.about.map((a) => `${a.message} (${a.when})`).join('; ')}`)),
    block(image('stack', '100%', `Stack: ${config.stack.join(', ')}`)),
    block(image('stats', '49%', `Stats${note}: ${s.commits} commits, ${s.prs} pull requests, ${s.issues} issues, ${s.stars} stars, ${s.repos} repos`),
      image('languages', '49%', `Languages${note}: ${languageShares().map((l) => `${l.name} ${l.share}%`).join(', ')}`)),
    block(image('streak', '100%', `Contributions${note}: ${data.totalContributions} in the last year, current streak ${current.length} days, longest streak ${longest.length} days`)),
    block(image('projects', '100%', 'Projects')), ...pairs,
    block(...config.links.map((l) => linked(l.url, image(`link-${slug(l.label)}`, '23%', l.label)))),
    block(image('footer', '100%', 'git push origin main: Everything up-to-date')),
  ].join('\n\n');
}

await rm(here('cards/'), { recursive: true, force: true });
await mkdir(here('cards/'), { recursive: true });
await mkdir(here('data/'), { recursive: true });
for (const theme of ['light', 'dark']) for (const draw of [header, about, stack, stats, languages, streak, projects, links, footer]) await draw(theme);

await writeFile(here('../README.md'), layout((name, width, alt) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`) + '\n');

const pane = (theme) => `<section class="${theme}"><h2>${theme}</h2><article>${layout((name, width, alt) => `<img src="../cards/${name}-${theme}.svg" width="${width}" alt="${esc(alt)}">`)}</article></section>`;
await writeFile(here('data/preview.html'), `<!doctype html><meta charset="utf-8"><title>Profile preview</title><style>
body{margin:0;display:flex;flex-wrap:wrap;font:16px/1.5 system-ui,sans-serif}section{flex:1 0 894px;box-sizing:border-box;padding:24px}
article{width:846px;margin:auto}h2{width:846px;margin:0 auto 16px;font-size:16px}p{margin:0 0 16px}img{max-width:100%;vertical-align:middle}
.light{background:#fff;color:#1f2328}.dark{background:#0d1117;color:#f0f6fc}</style>${pane('light')}${pane('dark')}\n`);
console.log(`Drew ${(await readdir(here('cards/'))).length} cards with ${data.sample ? 'sample' : 'real'} data.`);
