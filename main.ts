// png-squeeze: lossless PNG re-encoder for make.fun png-squeeze-01-run-20261127.
// Pipeline per screenshot: decode the stored RGBA PNG, reduce the colour type
// (palette / grey / grey+alpha / RGB / RGBA, with a tRNS key when one transparent
// value exists), choose per-row PNG filters by heuristic, and compress the
// filtered stream with Node's zlib at level 9. Deterministic: no clock, no env
// variation, no randomness; the same input always yields the same bytes.
import { inflateSync, deflateSync, constants as zconst } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const W = 1280;
const H = 720;

// ---- CRC-32 (PNG) ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32(bytes, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// ---- PNG writing ----
const SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
function pngOf(chunks) {
  let size = 8;
  for (const [, d] of chunks) size += 12 + d.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set(SIG, 0);
  let at = 8;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    out[at + 4] = type.charCodeAt(0); out[at + 5] = type.charCodeAt(1);
    out[at + 6] = type.charCodeAt(2); out[at + 7] = type.charCodeAt(3);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}
function ihdrOf(width, height, colourType) {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, width); v.setUint32(4, height);
  d[8] = 8; d[9] = colourType;
  return d;
}

// ---- PNG decoding (input is colour type 6, stored, unfiltered, but unfilter generally) ----
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}
function decodePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0, height = 0, colourType = 6;
  const idat = [];
  while (at < bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      width = dv.getUint32(0); height = dv.getUint32(4); colourType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') break;
  }
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colourType];
  const stride = width * bpp;
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat));
  // Unfilter into samples.
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride, p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
    } else {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? samples[o + i - bpp] : 0;
        const b = y > 0 ? samples[p + i] : 0;
        const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
        samples[o + i] = raw[src + i] + paeth(a, b, c);
      }
    }
  }
  // Expand to RGBA.
  if (colourType === 6) return { rgba: samples, width, height };
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 2) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2]; rgba[d + 3] = 255;
    }
  } else if (colourType === 0) {
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[i]; rgba[d + 3] = 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s]; rgba[d + 3] = samples[s + 1];
    }
  }
  return { rgba, width, height };
}

// ---- Analysis ----
function analyse(rgba) {
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  let opaque = true, grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  let colours = null;
  if (!many) {
    colours = [...counts.keys()].map((c) => {
      const b = new Uint8Array(Uint32Array.of(c).buffer);
      return { rgba: [b[0], b[1], b[2], b[3]], word: c, count: counts.get(c) };
    });
  }
  return { opaque, grey, colours };
}

function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
    else { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  }
  return out;
}

// ---- Palette forms ----
// order: 'count' (frequency desc), 'luminance', 'nearest' (greedy nearest-neighbour
// walk through RGB space starting at the most frequent colour; keeps spatially
// adjacent colours close in index so Sub filtering works well).
function paletteOrder(colours, order) {
  const lum = (c) => 299 * c.rgba[0] + 587 * c.rgba[1] + 114 * c.rgba[2];
  const transparentFirst = (x, y) => {
    const ta = x.rgba[3] === 255 ? 1 : 0;
    const tb = y.rgba[3] === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.rgba[3] !== y.rgba[3]) return x.rgba[3] - y.rgba[3];
    return 0;
  };
  if (order === 'count') {
    return [...colours].sort((x, y) => transparentFirst(x, y) || (y.count - x.count) || (x.word - y.word));
  }
  if (order === 'luminance') {
    return [...colours].sort((x, y) => transparentFirst(x, y) || (lum(x) - lum(y)) || (x.word - y.word));
  }
  // nearest-neighbour walk; transparent colours first (by alpha), then opaque by walk.
  const trans = colours.filter((c) => c.rgba[3] !== 255).sort((x, y) => x.rgba[3] - y.rgba[3] || x.word - y.word);
  const opaque = colours.filter((c) => c.rgba[3] === 255);
  opaque.sort((x, y) => y.count - x.count || x.word - y.word);
  const out = [...trans];
  const used = new Uint8Array(opaque.length);
  let cur = opaque[0];
  if (cur) {
    out.push(cur); used[0] = 1;
    for (let k = 1; k < opaque.length; k++) {
      let best = -1, bestD = Infinity;
      for (let i = 0; i < opaque.length; i++) {
        if (used[i]) continue;
        const c = opaque[i];
        const dr = c.rgba[0] - cur.rgba[0], dg = c.rgba[1] - cur.rgba[1], db = c.rgba[2] - cur.rgba[2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestD) { bestD = d; best = i; }
      }
      cur = opaque[best]; used[best] = 1; out.push(cur);
    }
  }
  return out;
}

function paletteForm(rgba, colours, order) {
  const entries = paletteOrder(colours, order);
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.rgba[0]; plte[i * 3 + 1] = c.rgba[1]; plte[i * 3 + 2] = c.rgba[2];
    if (c.rgba[3] !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.rgba[3]);
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = index.get(u32[i]);
  return { colourType: 3, bpp: 1, samples: indices, plte, trns };
}

function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    for (const order of ['count', 'luminance', 'nearest']) {
      forms.push(paletteForm(rgba, colours, order));
    }
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct, trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns });
  return forms;
}

// ---- Filtering ----
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) out.set(cur);
  else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (prev === null ? 0 : prev[i]);
  } else if (type === 3) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      out[i] = cur[i] - paeth(a, b, c);
    }
  }
}
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}
function entropyCost(row) {
  // Sum of -log2(freq) estimate: counts of byte values in this row.
  const freq = new Uint32Array(256);
  for (let i = 0; i < row.length; i++) freq[row[i]]++;
  let cost = 0;
  const n = row.length;
  for (let v = 0; v < 256; v++) {
    const f = freq[v];
    if (f) cost += f * (Math.log2(n) - Math.log2(f));
  }
  return cost;
}
function pairsCost(row) {
  const seen = new Set();
  for (let i = 1; i < row.length; i++) seen.add((row[i - 1] << 8) | row[i]);
  return seen.size;
}

// Filter the whole image by a choice: fixed type 0..4, 'minsum', 'entropy', 'pairs'
// or 'brute' (per row, the filter whose trial row compresses smallest with zlib
// level 4 against the preceding 32 KiB, as make.fun's scale does).
// Returns the raw (filter byte + filtered bytes per row).
function filterImage(samples, width, height, bpp, choice) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = [];
  for (let t = 0; t < 5; t++) {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    trial.push(row);
  }
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    if (choice === 'brute') {
      const before = raw.subarray(Math.max(0, at - 32768), at);
      let type = 0, best = Infinity;
      for (let t = 0; t < 5; t++) {
        filterRow(t, cur, prev, bpp, trial[t].subarray(1));
        const cost = deflateSync(trial[t], before.length === 0
          ? { level: 4, memLevel: 9 }
          : { level: 4, memLevel: 9, dictionary: before }).length;
        if (cost < best) { best = cost; type = t; }
      }
      raw[at] = type;
      raw.set(trial[type].subarray(1), at + 1);
      continue;
    }
    let type = 0, best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost;
      if (choice === 'minsum') cost = signedSum(trial[t].subarray(1));
      else if (choice === 'entropy') cost = entropyCost(trial[t].subarray(1));
      else cost = pairsCost(trial[t].subarray(1));
      if (cost < best) { best = cost; type = t; }
    }
    raw[at] = type;
    raw.set(trial[type].subarray(1), at + 1);
  }
  return raw;
}

const chunkBytes = (form) => (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);

function pngOfForm(width, height, form, idat) {
  const chunks = [['IHDR', ihdrOf(width, height, form.colourType)]];
  if (form.plte !== null) chunks.push(['PLTE', form.plte]);
  if (form.trns !== null) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', idat]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

// ---- Compression: zlib level 9, two strategies, keep the smaller. ----
function zlibBest(raw) {
  const a = deflateSync(raw, { level: 9, memLevel: 9, strategy: zconst.Z_DEFAULT_STRATEGY });
  const b = deflateSync(raw, { level: 9, memLevel: 9, strategy: zconst.Z_FILTERED });
  return a.length <= b.length ? a : b;
}

// ---- Custom DEFLATE (original code, zopfli manner) ----
// Optimal-parse LZ77 + per-block dynamic Huffman. Written from the DEFLATE
// spec (RFC 1951) and the standard optimal-parsing idea: find each position's
// longest match once with hash chains, take a greedy lazy parse for initial
// Huffman bit lengths, then run a shortest-path (dynamic programming) parse
// twice, rebuilding the bit lengths from each parse's frequencies, and split
// the symbol stream into blocks where per-block tables pay off.

// DEFLATE length / distance tables.
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const LEN_SYM = new Uint16Array(259);
const LEN_VAL = new Uint8Array(259);
for (let s = 0; s < 29; s++) {
  const b = LEN_BASE[s], e = LEN_EXT[s];
  for (let l = b; l <= b + ((1 << e) - 1); l++) { LEN_SYM[l] = 257 + s; LEN_VAL[l] = l - b; }
}
const DIST_SYM = new Uint8Array(32769);
const DIST_VAL = new Uint16Array(32769);
for (let s = 0; s < 30; s++) {
  const b = DIST_BASE[s], e = DIST_EXT[s];
  for (let d = b; d <= b + ((1 << e) - 1) && d <= 32768; d++) { DIST_SYM[d] = s; DIST_VAL[d] = d - b; }
}
const LEN_GROUP_MAX = LEN_BASE.map((b, i) => Math.min(258, b + ((1 << LEN_EXT[i]) - 1)));
const FIXED_LIT_LEN = new Uint8Array(288);
for (let i = 0; i < 144; i++) FIXED_LIT_LEN[i] = 8;
for (let i = 144; i < 256; i++) FIXED_LIT_LEN[i] = 9;
for (let i = 256; i < 280; i++) FIXED_LIT_LEN[i] = 7;
for (let i = 280; i < 288; i++) FIXED_LIT_LEN[i] = 8;

function reverseBits(v, n) {
  let r = 0;
  for (let i = 0; i < n; i++) { r = (r << 1) | (v & 1); v >>= 1; }
  return r;
}

/** Huffman code lengths (max `maxBits`) for symbol frequencies, with zlib's
 *  length-limiting overflow fix. Returns a Uint8Array of lengths. */
function huffmanLengths(freq, maxBits) {
  const n = freq.length;
  const len = new Uint8Array(n);
  let count = 0, only = -1;
  for (let i = 0; i < n; i++) if (freq[i] > 0) { count++; only = i; }
  if (count === 0) return len;
  if (count === 1) { len[only] = 1; return len; }
  const maxNodes = 2 * n;
  const weight = new Float64Array(maxNodes);
  const parent = new Int32Array(maxNodes).fill(-1);
  const depth = new Uint16Array(maxNodes);
  for (let i = 0; i < n; i++) weight[i] = freq[i];
  const heap = new Int32Array(maxNodes + 2);
  let heapSize = 0;
  const less = (a, b) => weight[a] < weight[b] || (weight[a] === weight[b] && depth[a] <= depth[b]);
  const push = (x) => {
    heap[++heapSize] = x;
    let i = heapSize;
    while (i > 1) {
      const p = i >> 1;
      if (less(heap[i], heap[p])) { const t = heap[i]; heap[i] = heap[p]; heap[p] = t; i = p; } else break;
    }
  };
  const pop = () => {
    const top = heap[1];
    heap[1] = heap[heapSize--];
    let i = 1;
    for (;;) {
      const l = i * 2, r = l + 1;
      let m = i;
      if (l <= heapSize && less(heap[l], heap[m])) m = l;
      if (r <= heapSize && less(heap[r], heap[m])) m = r;
      if (m === i) break;
      const t = heap[i]; heap[i] = heap[m]; heap[m] = t; i = m;
    }
    return top;
  };
  for (let i = 0; i < n; i++) if (freq[i] > 0) push(i);
  let nodes = n;
  while (heapSize >= 2) {
    const a = pop(), b = pop();
    const id = nodes++;
    weight[id] = weight[a] + weight[b];
    depth[id] = Math.max(depth[a], depth[b]) + 1;
    parent[a] = id; parent[b] = id;
    push(id);
  }
  for (let i = 0; i < n; i++) {
    if (freq[i] === 0) continue;
    let d = 0, x = i;
    while (parent[x] >= 0) { d++; x = parent[x]; }
    len[i] = d;
  }
  const blCount = new Uint32Array(maxBits + 2);
  let overflow = 0;
  for (let i = 0; i < n; i++) {
    if (len[i] === 0) continue;
    if (len[i] > maxBits) { overflow++; blCount[maxBits]++; }
    else blCount[len[i]]++;
  }
  if (overflow > 0) {
    // The clamped lengths over-subscribe the code (Kraft sum > 1), and the
    // decoder requires a complete code (Kraft sum exactly 1). Repair it:
    // each step moves one code from the longest length below maxBits down
    // one level and drops one maxBits-length code, which lowers the Kraft
    // sum by exactly 2^-maxBits while keeping the symbol count fixed.
    // K tracks Kraft * 2^maxBits in integers, so the loop ends exactly at 1.
    let K = 0;
    for (let b = 1; b <= maxBits; b++) K += blCount[b] * (1 << (maxBits - b));
    const target = 1 << maxBits;
    while (K > target) {
      let m = maxBits - 1;
      while (m > 0 && blCount[m] === 0) m--;
      if (m === 0) break;
      blCount[m]--; blCount[m + 1] += 2; blCount[maxBits]--;
      K -= 1;
    }
    const order = [];
    for (let i = 0; i < n; i++) if (freq[i] > 0) order.push(i);
    order.sort((a, b) => freq[b] - freq[a] || a - b);
    let idx = 0;
    for (let b = 1; b <= maxBits; b++) for (let k = 0; k < blCount[b]; k++) len[order[idx++]] = b;
  }
  return len;
}

/** Canonical Huffman codes for lengths (bit-reversed, ready for an LSB-first writer). */
function canonicalCodes(len) {
  let maxLen = 0;
  for (const l of len) if (l > maxLen) maxLen = l;
  const blCount = new Uint32Array(maxLen + 1);
  for (const l of len) if (l) blCount[l]++;
  const nextCode = new Uint32Array(maxLen + 1);
  let code = 0;
  for (let b = 1; b <= maxLen; b++) { code = (code + blCount[b - 1]) << 1; nextCode[b] = code; }
  const codes = new Uint32Array(len.length);
  for (let s = 0; s < len.length; s++) {
    const l = len[s];
    if (l) codes[s] = reverseBits(nextCode[l]++, l);
  }
  return codes;
}

class BitWriter {
  constructor(cap) {
    this.buf = new Uint8Array(cap);
    this.pos = 0;
    this.acc = 0;
    this.nbits = 0;
  }
  write(bits, len) {
    this.acc |= (bits & ((1 << len) - 1)) << this.nbits;
    this.nbits += len;
    while (this.nbits >= 8) { this.buf[this.pos++] = this.acc & 255; this.acc >>>= 8; this.nbits -= 8; }
  }
  align() {
    if (this.nbits > 0) { this.buf[this.pos++] = this.acc & 255; this.acc = 0; this.nbits = 0; }
  }
}

/** Longest match (length, distance) at every position, via 3-byte hash chains. */
function findMatches(data, maxChain) {
  const n = data.length;
  const mlen = new Uint16Array(n);
  const mdist = new Int32Array(n);
  const head = new Int32Array(262144).fill(-1);
  const prev = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (i + 2 >= n) { prev[i] = -1; continue; }
    const h = ((data[i] << 12) ^ (data[i + 1] << 6) ^ data[i + 2]) & 262143;
    let cur = head[h];
    prev[i] = cur;
    head[h] = i;
    const maxLen = Math.min(258, n - i);
    let best = 0, bestDist = 0;
    if (i > 0 && data[i] === data[i - 1]) {
      let l = 0;
      while (l < maxLen && data[i + l] === data[i - 1]) l++;
      best = l; bestDist = 1;
      if (best >= maxLen) { mlen[i] = best; mdist[i] = 1; continue; }
    }
    let count = 0, limit = maxChain;
    while (cur >= 0 && count < limit) {
      count++;
      const dist = i - cur;
      if (dist > 32768) break;
      // Reject most candidates with one byte compare: a candidate that cannot
      // beat the current best differs at the best length.
      if (best > 0 && data[cur + best] !== data[i + best]) { cur = prev[cur]; continue; }
      let l = 0;
      while (l < maxLen && data[cur + l] === data[i + l]) l++;
      if (l > best) {
        best = l; bestDist = dist;
        if (best >= maxLen) break;
        if (best >= 64 && count > 16) break;
        if (best >= 32) limit = Math.min(limit, count + 32);
      }
      cur = prev[cur];
    }
    mlen[i] = best; mdist[i] = bestDist;
  }
  return { mlen, mdist };
}

/** Lazy greedy parse using precomputed matches. Fills ll/dd/lx/dx, returns count. */
function greedyParse(data, mlen, mdist, ll, dd, lx, dx) {
  const n = data.length;
  let m = 0, i = 0;
  while (i < n) {
    const L = mlen[i];
    if (L >= 3 && i + 1 < n && mlen[i + 1] > L) {
      ll[m] = data[i]; dd[m] = -1; m++; i++;
    } else if (L >= 3) {
      const D = mdist[i];
      ll[m] = LEN_SYM[L]; lx[m] = LEN_VAL[L]; dd[m] = DIST_SYM[D]; dx[m] = DIST_VAL[D]; m++; i += L;
    } else {
      ll[m] = data[i]; dd[m] = -1; m++; i++;
    }
  }
  return m;
}

/** Shortest-path (optimal) parse. decLen[p] = 0 for a literal ending at p, else the
 *  match length; decDist[p] its distance. cost[] holds the bit cost to each position. */
function optimalParse(data, mlen, mdist, litCost, lenCost, distCost, decLen, decDist, cost) {
  const n = data.length;
  cost.fill(Infinity, 0, n + 1);
  cost[0] = 0;
  for (let i = 0; i < n; i++) {
    const ci = cost[i];
    if (!isFinite(ci)) continue;
    const nc = ci + litCost[data[i]];
    if (nc < cost[i + 1]) { cost[i + 1] = nc; decLen[i + 1] = 0; }
    const L = mlen[i];
    if (L >= 3) {
      const dc = distCost[mdist[i]];
      let lastL = 0;
      for (let s = 0; s < 29; s++) {
        let l = LEN_GROUP_MAX[s];
        if (l > L) l = L;
        if (l < 3 || l === lastL) continue;
        lastL = l;
        const nc2 = ci + lenCost[l] + dc;
        if (nc2 < cost[i + l]) { cost[i + l] = nc2; decLen[i + l] = l; decDist[i + l] = mdist[i]; }
      }
    }
  }
}

/** Rebuild the symbol sequence from a parse's decisions. Fills ll/dd/lx/dx, returns count. */
function reconstruct(data, decLen, decDist, ll, dd, lx, dx) {
  const n = data.length;
  let m = 0, p = n;
  while (p > 0) {
    const l = decLen[p];
    if (l === 0) p--;
    else p -= l;
    m++;
  }
  let k = m, q = n;
  while (q > 0) {
    const l = decLen[q];
    k--;
    if (l === 0) { ll[k] = data[q - 1]; dd[k] = -1; q--; }
    else {
      const D = decDist[q];
      ll[k] = LEN_SYM[l]; lx[k] = LEN_VAL[l]; dd[k] = DIST_SYM[D]; dx[k] = DIST_VAL[D]; q -= l;
    }
  }
  return m;
}

function blockFrequencies(ll, dd, from, to, fl, fd) {
  fl.fill(0); fd.fill(0);
  for (let k = from; k < to; k++) {
    fl[ll[k]]++;
    if (dd[k] >= 0) fd[dd[k]]++;
  }
  fl[256] = 1;
}

// RLE-encode the concatenated lit+dist code lengths (DEFLATE 16/17/18 runs).
// Returns an array of [symbol, extraValue] pairs.
function rleLengths(lens) {
  const out = [];
  let i = 0;
  while (i < lens.length) {
    const v = lens[i];
    let run = 1;
    while (i + run < lens.length && lens[i + run] === v) run++;
    if (v === 0) {
      let r = run;
      while (r >= 11) { const t = Math.min(r, 138); out.push([18, t - 11]); r -= t; }
      if (r >= 3) { out.push([17, r - 3]); r = 0; }
      while (r > 0) { out.push([0, 0]); r--; }
    } else {
      out.push([v, 0]);
      let r = run - 1;
      while (r >= 3) { const t = Math.min(r, 6); out.push([16, t - 3]); r -= t; }
      while (r > 0) { out.push([v, 0]); r--; }
    }
    i += run;
  }
  return out;
}

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const CL_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 7];

// Ensure at least two codes of an alphabet have nonzero length (a complete code).
function ensureTwo(lens) {
  let count = 0, first = -1;
  for (let i = 0; i < lens.length; i++) if (lens[i] > 0) { count++; if (first < 0) first = i; }
  if (count === 0) { lens[0] = 1; lens[1] = 1; }
  else if (count === 1) {
    for (let i = 0; i < lens.length; i++) if (i !== first) { lens[i] = 1; break; }
  }
}

/** Exact bit cost of a dynamic block header for lit/dist lengths. */
function dynamicHeaderBits(litLen, distLen) {
  let hlit = 257;
  for (let i = litLen.length - 1; i >= 257; i--) if (litLen[i] > 0) { hlit = i + 1; break; }
  let hdist = 1;
  for (let i = distLen.length - 1; i >= 1; i--) if (distLen[i] > 0) { hdist = i + 1; break; }
  const lens = new Uint8Array(hlit + hdist);
  lens.set(litLen.subarray(0, hlit), 0);
  lens.set(distLen.subarray(0, hdist), hlit);
  const rle = rleLengths(lens);
  const clf = new Uint32Array(19);
  for (const [s] of rle) clf[s]++;
  const clLen = huffmanLengths(clf, 7);
  ensureTwo(clLen);
  let hclen = 4;
  for (let i = 18; i >= 4; i--) if (clLen[CL_ORDER[i]] > 0) { hclen = i + 1; break; }
  let bits = 3 + 5 + 5 + 4 + hclen * 3;
  for (const [s, v] of rle) bits += clLen[s] + CL_EXTRA[s];
  return bits;
}

/** Write a dynamic block header (BFINAL/BTYPE already written by caller is not
 *  included: this writes HLIT/HDIST/HCLEN, the code-length code and the RLE). */
function writeDynamicHeader(bw, litLen, distLen) {
  let hlit = 257;
  for (let i = litLen.length - 1; i >= 257; i--) if (litLen[i] > 0) { hlit = i + 1; break; }
  let hdist = 1;
  for (let i = distLen.length - 1; i >= 1; i--) if (distLen[i] > 0) { hdist = i + 1; break; }
  const lens = new Uint8Array(hlit + hdist);
  lens.set(litLen.subarray(0, hlit), 0);
  lens.set(distLen.subarray(0, hdist), hlit);
  const rle = rleLengths(lens);
  const clf = new Uint32Array(19);
  for (const [s] of rle) clf[s]++;
  const clLen = huffmanLengths(clf, 7);
  ensureTwo(clLen);
  const clCode = canonicalCodes(clLen);
  let hclen = 4;
  for (let i = 18; i >= 4; i--) if (clLen[CL_ORDER[i]] > 0) { hclen = i + 1; break; }
  bw.write(hlit - 257, 5);
  bw.write(hdist - 1, 5);
  bw.write(hclen - 4, 4);
  for (let i = 0; i < hclen; i++) bw.write(clLen[CL_ORDER[i]], 3);
  for (const [s, v] of rle) {
    bw.write(clCode[s], clLen[s]);
    if (s === 16) bw.write(v, 2);
    else if (s === 17) bw.write(v, 3);
    else if (s === 18) bw.write(v, 7);
  }
}

/** Compress `data` (a filtered PNG stream) with the custom deflate. Returns a
 *  complete zlib stream (Uint8Array). */
function deflateCustom(data) {
  const n = data.length;
  // Long chains pay most on small, repetitive streams (palette/grey); large
  // RGB(A) streams gain little past 1024 and cost far more time.
  const chain = data.length <= 1200000 ? 2048 : 1024;
  const { mlen, mdist } = findMatches(data, chain);
  const ll = new Uint16Array(n + 1);
  const dd = new Int16Array(n + 1);
  const lx = new Uint16Array(n + 1);
  const dx = new Uint16Array(n + 1);
  const decLen = new Int16Array(n + 1);
  const decDist = new Int32Array(n + 1);
  const cost = new Float64Array(n + 1);

  // Pass 0: lazy greedy parse -> initial Huffman lengths.
  let m = greedyParse(data, mlen, mdist, ll, dd, lx, dx);
  const fl = new Uint32Array(286);
  const fd = new Uint32Array(30);
  blockFrequencies(ll, dd, 0, m, fl, fd);
  let litLen = huffmanLengths(fl, 15);
  let distLen = huffmanLengths(fd, 15);
  ensureTwo(litLen); ensureTwo(distLen);

  // Passes 1-2: optimal parse with current lengths, then rebuild lengths.
  for (let pass = 1; pass <= 2; pass++) {
    const litCost = new Float64Array(286);
    for (let i = 0; i < 286; i++) litCost[i] = litLen[i];
    const lenCost = new Float64Array(259);
    for (let l = 3; l <= 258; l++) lenCost[l] = litLen[LEN_SYM[l]] + LEN_EXT[LEN_SYM[l] - 257];
    const distCost = new Float64Array(32769);
    for (let d = 1; d <= 32768; d++) distCost[d] = distLen[DIST_SYM[d]] + DIST_EXT[DIST_SYM[d]];
    optimalParse(data, mlen, mdist, litCost, lenCost, distCost, decLen, decDist, cost);
    m = reconstruct(data, decLen, decDist, ll, dd, lx, dx);
    blockFrequencies(ll, dd, 0, m, fl, fd);
    litLen = huffmanLengths(fl, 15);
    distLen = huffmanLengths(fd, 15);
    ensureTwo(litLen); ensureTwo(distLen);
  }

  // Block splitting: try several block sizes in symbols; keep the cheapest
  // total (dynamic header + symbols, or fixed Huffman per block).
  const splitOptions = [Infinity, 20000];
  let bestSplit = null;
  for (const size of splitOptions) {
    let totalBits = 0;
    const blocks = [];
    for (let from = 0; from < m;) {
      const to = size === Infinity ? m : Math.min(m, from + size);
      blockFrequencies(ll, dd, from, to, fl, fd);
      const bl = huffmanLengths(fl, 15);
      const bd = huffmanLengths(fd, 15);
      ensureTwo(bl); ensureTwo(bd);
      let dynBits = dynamicHeaderBits(bl, bd);
      let fixBits = 3 + 7; // header + end-of-block
      for (let k = from; k < to; k++) {
        dynBits += bl[ll[k]];
        fixBits += FIXED_LIT_LEN[ll[k]];
        if (dd[k] >= 0) {
          dynBits += bd[dd[k]] + DIST_EXT[dd[k]] + LEN_EXT[ll[k] - 257];
          fixBits += 5 + DIST_EXT[dd[k]] + LEN_EXT[ll[k] - 257];
        }
      }
      const useFixed = fixBits <= dynBits;
      totalBits += useFixed ? fixBits : dynBits;
      blocks.push({ from, to, bl, bd, useFixed });
      from = to;
    }
    if (bestSplit === null || totalBits < bestSplit.totalBits) bestSplit = { totalBits, blocks };
  }

  // Emit.
  const bw = new BitWriter(n + (n >> 3) + 65536);
  const blocks = bestSplit.blocks;
  for (let bi = 0; bi < blocks.length; bi++) {
    const { from, to, bl, bd, useFixed } = blocks[bi];
    const last = bi === blocks.length - 1;
    bw.write(last ? 1 : 0, 1);
    if (useFixed) {
      bw.write(1, 2); // BTYPE 01
      const litCode = canonicalCodes(FIXED_LIT_LEN);
      const distLenF = new Uint8Array(30).fill(5);
      const distCode = canonicalCodes(distLenF);
      for (let k = from; k < to; k++) {
        bw.write(litCode[ll[k]], FIXED_LIT_LEN[ll[k]]);
        if (dd[k] >= 0) {
          bw.write(lx[k], LEN_EXT[ll[k] - 257]);
          bw.write(distCode[dd[k]], 5);
          bw.write(dx[k], DIST_EXT[dd[k]]);
        }
      }
      bw.write(litCode[256], 7);
    } else {
      bw.write(2, 2); // BTYPE 10
      writeDynamicHeader(bw, bl, bd);
      const litCode = canonicalCodes(bl);
      const distCode = canonicalCodes(bd);
      for (let k = from; k < to; k++) {
        bw.write(litCode[ll[k]], bl[ll[k]]);
        if (dd[k] >= 0) {
          bw.write(lx[k], LEN_EXT[ll[k] - 257]);
          bw.write(distCode[dd[k]], bd[dd[k]]);
          bw.write(dx[k], DIST_EXT[dd[k]]);
        }
      }
      bw.write(litCode[256], bl[256]);
    }
  }
  bw.align();
  const deflated = bw.buf.subarray(0, bw.pos);

  // zlib wrap: 0x78 0xDA + deflate + adler32.
  const out = new Uint8Array(deflated.length + 6);
  out[0] = 0x78; out[1] = 0xda;
  out.set(deflated, 2);
  let a = 1, b = 0;
  for (let i = 0; i < n;) {
    const end = Math.min(n, i + 5552);
    for (; i < end; i++) { a += data[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  const adler = ((b << 16) | a) >>> 0;
  const v = new DataView(out.buffer);
  v.setUint32(out.length - 4, adler);
  return out;
}

// ---- Per-image encode ----
// 1. Pick the best form by the better of its unfiltered / minsum screens.
// 2. Screen every filter choice on it at level 6; re-rank the top two by
//    level 9 (level 6 mis-ranks near-ties, level 9 tracks the strong deflate).
// 3. Compress the winner with the custom optimal-parse deflate and with zlib
//    level 9, keep the smaller. A custom-deflate failure falls back to zlib.
function encode(rgba, width, height) {
  const forms = formsOf(rgba);
  let bestForm = null, bestFormSize = Infinity;
  for (const form of forms) {
    let size = Infinity;
    for (const ch of [0, 'minsum']) {
      const raw = filterImage(form.samples, width, height, form.bpp, ch);
      const z = deflateSync(raw, { level: 6, memLevel: 8 });
      size = Math.min(size, z.length + chunkBytes(form));
    }
    if (size < bestFormSize) { bestFormSize = size; bestForm = form; }
  }
  const form = bestForm;
  const choices = form.colourType === 3
    ? [0, 'minsum', 'pairs', 'brute']
    : [0, 1, 2, 4, 'minsum', 'pairs', 'brute'];
  const cands = [];
  for (const choice of choices) {
    const raw = filterImage(form.samples, width, height, form.bpp, choice);
    const z = deflateSync(raw, { level: 6, memLevel: 8 });
    cands.push({ choice, raw, size: z.length + chunkBytes(form) });
  }
  cands.sort((x, y) => x.size - y.size);
  const finalists = cands.slice(0, 2);
  let winner = finalists[0];
  for (const c of finalists) {
    c.size9 = deflateSync(c.raw, { level: 9, memLevel: 9 }).length;
    if (c.size9 < winner.size9) winner = c;
  }
  const z = zlibBest(winner.raw);
  let best = { total: z.length + chunkBytes(form) + 57, png: pngOfForm(width, height, form, new Uint8Array(z)), how: 'zlib9' };
  try {
    const zc = deflateCustom(winner.raw);
    const totalC = zc.length + chunkBytes(form) + 57;
    if (totalC < best.total) best = { total: totalC, png: pngOfForm(width, height, form, zc), how: 'custom' };
  } catch (e) {
    // Keep the zlib stream if the custom deflate ever fails on an input.
  }
  return best.png;
}

// ---- Main ----
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const { rgba, width, height } = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  const png = encode(rgba, width, height);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), png);
}
