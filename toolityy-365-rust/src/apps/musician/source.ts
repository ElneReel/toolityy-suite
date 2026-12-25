/**
 * Reads the audio of a file piece by piece.
 * WAV, and long MP3 and FLAC files, are read in slices: memory stays bounded whatever
 * the length. Other formats have to be decoded at once by the browser, up to a limit.
 */
import { CHUNK_FRAMES, type PcmInfo } from './renderer';

export interface PcmSource {
  info: PcmInfo;
  /** False when a slice can be decoded alone. */
  whole: boolean;
  chunk(k: number): Promise<Float32Array[]>;
  /** Frees what is kept between two slices. */
  release(): void;
}
export type Reader = (from: number, to: number) => Promise<Uint8Array>;
export type Decode = (bytes: ArrayBuffer, rate: number) => Promise<{ sampleRate: number; length: number; numberOfChannels: number; getChannelData(c: number): Float32Array }>;

const WHOLE_MAX = 15 * 60, WHOLE_ONLY_MAX = 25 * 60;
const text = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export async function openUrl(url: string): Promise<{ size: number; read: Reader }> {
  const r = await fetch(url);
  if (!r.ok) throw new Error('fichier introuvable ou illisible');
  const size = Number(r.headers.get('content-length')) || 0;
  r.body?.cancel().catch(() => {});
  if (!size) throw new Error('fichier vide ou illisible');
  return {
    size,
    read: async (from, to) => {
      if (to <= from) return new Uint8Array(0);
      const x = await fetch(url, { headers: { Range: `bytes=${from}-${Math.min(to, size) - 1}` } });
      if (!x.ok) throw new Error('lecture du fichier interrompue');
      const b = new Uint8Array(await x.arrayBuffer());
      return x.status === 200 ? b.slice(from, to) : b;
    }
  };
}

/** Name of the song in the saved data: size and content of both ends, so a moved file keeps its work. */
export async function fingerprint(size: number, read: Reader): Promise<string> {
  const N = 65536, a = await read(0, Math.min(N, size)), b = await read(Math.max(0, size - N), size);
  const h = [0x811c9dc5, 0x01000193 ^ size];
  for (const part of [a, b]) for (let i = 0; i < part.length; i++) { h[0] = Math.imul(h[0] ^ part[i], 0x01000193); h[1] = Math.imul(h[1] ^ part[i] ^ (i & 255), 0x5bd1e995); h[1] ^= h[1] >>> 13; }
  return `${size.toString(36)}-${h.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('')}`;
}

export const defaultDecode: Decode = (bytes, rate) => new OfflineAudioContext(2, 1, rate).decodeAudioData(bytes);

function parseWav(b: Uint8Array, size: number) {
  if (text(b, 0, 4) !== 'RIFF' || text(b, 8, 4) !== 'WAVE') return null;
  const v = view(b);
  let fmt: { code: number; ch: number; rate: number; bits: number; block: number } | null = null;
  for (let p = 12; p + 8 <= b.length;) {
    const id = text(b, p, 4), len = v.getUint32(p + 4, true);
    if (id === 'fmt ' && p + 24 <= b.length) {
      let code = v.getUint16(p + 8, true);
      if (code === 0xfffe && p + 34 <= b.length) code = v.getUint16(p + 32, true);
      fmt = { code, ch: v.getUint16(p + 10, true), rate: v.getUint32(p + 12, true), bits: v.getUint16(p + 22, true), block: v.getUint16(p + 20, true) };
    }
    if (id === 'data' && fmt) {
      const ok = (fmt.code === 1 && [8, 16, 24, 32].includes(fmt.bits)) || (fmt.code === 3 && [32, 64].includes(fmt.bits));
      return ok && fmt.ch && fmt.block === (fmt.ch * fmt.bits) / 8 && fmt.rate >= 3000 ? { ...fmt, at: p + 8, bytes: Math.min(len, size - p - 8) } : null;
    }
    p += 8 + len + (len & 1);
  }
  return null;
}

interface Frame { at: number; len: number; sample: number; n: number }
const RATES = [44100, 48000, 32000], KBPS1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], KBPS2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

export function mp3Frame(b: Uint8Array, p: number): { len: number; rate: number; n: number; ch: number } | null {
  if (p + 4 > b.length || b[p] !== 0xff || (b[p + 1] & 0xe0) !== 0xe0) return null;
  const ver = (b[p + 1] >> 3) & 3, layer = (b[p + 1] >> 1) & 3, br = b[p + 2] >> 4, sr = (b[p + 2] >> 2) & 3;
  if (ver === 1 || layer !== 1 || br === 0 || br === 15 || sr === 3) return null;
  const rate = RATES[sr] >> (ver === 3 ? 0 : ver === 2 ? 1 : 2), n = ver === 3 ? 1152 : 576;
  return { len: Math.floor(((n / 8) * (ver === 3 ? KBPS1 : KBPS2)[br] * 1000) / rate) + ((b[p + 2] >> 1) & 1), rate, n, ch: b[p + 3] >> 6 === 3 ? 1 : 2 };
}

/** Lists the MP3 frames, reading only small windows of the file. */
async function indexMp3(size: number, read: Reader): Promise<{ frames: Frame[]; rate: number; ch: number } | null> {
  const W = 1 << 22, frames: Frame[] = [];
  let base = 0, b = await read(0, Math.min(W, size)), p = 0, rate = 0, ch = 2, sample = 0, junk = 0;
  if (text(b, 0, 3) === 'ID3') p = 10 + ((b[6] & 127) << 21 | (b[7] & 127) << 14 | (b[8] & 127) << 7 | (b[9] & 127));
  while (base + p + 4 < size) {
    if (p + 4096 > b.length && base + b.length < size) { base += p; p = 0; b = await read(base, Math.min(size, base + W)); if (!b.length) break; }
    const f = mp3Frame(b, p), next = f && (base + p + f.len + 4 >= size || mp3Frame(b, p + f.len));
    if (!f || !next || (rate && f.rate !== rate)) { p++; if (++junk > 200000 && !frames.length) return null; continue; }
    if (!rate) {
      rate = f.rate; ch = f.ch;
      const tag = text(b, p, Math.min(f.len, 200));
      if (/Xing|Info|VBRI/.test(tag)) { p += f.len; continue; } // summary frame: no sound in it
    }
    frames.push({ at: base + p, len: f.len, sample, n: f.n });
    sample += f.n; p += f.len;
  }
  return frames.length > 10 ? { frames, rate, ch } : null;
}

export function crc8(b: Uint8Array, from: number, to: number): number {
  let c = 0;
  for (let i = from; i < to; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 7) & 255 : (c << 1) & 255; }
  return c;
}

/** Checked FLAC frame header: number of samples in the frame, or 0. */
export function flacFrame(b: Uint8Array, p: number, maxBlock: number): number {
  if (b[p] !== 0xff || (b[p + 1] & 0xfe) !== 0xf8 || p + 17 > b.length) return 0;
  const bs = b[p + 2] >> 4, sr = b[p + 2] & 15;
  if (!bs || sr === 15 || b[p + 3] >> 4 > 10 || b[p + 3] & 1) return 0;
  let q = p + 4, lead = b[q++];
  if (lead >= 0xc0) for (let m = 0x40; lead & m; m >>= 1) { if ((b[q++] & 0xc0) !== 0x80) return 0; } else if (lead >= 0x80) return 0;
  let n = bs === 1 ? 192 : bs <= 5 ? 576 << (bs - 2) : bs >= 8 ? 256 << (bs - 8) : 0;
  if (bs === 6) n = b[q++] + 1; else if (bs === 7) { n = ((b[q] << 8) | b[q + 1]) + 1; q += 2; }
  if (sr === 12) q++; else if (sr > 12) q += 2;
  return n <= maxBlock && crc8(b, p, q) === b[q] ? n : 0;
}

async function indexFlac(at: number, size: number, read: Reader, maxBlock: number): Promise<Frame[]> {
  const W = 1 << 22, frames: Frame[] = [];
  let sample = 0;
  for (let base = at; base < size; base += W) {
    const b = await read(base, Math.min(size, base + W + 32));
    for (let p = 0; p < Math.min(W, b.length); p++) {
      if (b[p] !== 0xff) continue;
      const n = flacFrame(b, p, maxBlock);
      if (!n) continue;
      const last = frames[frames.length - 1];
      if (last) last.len = base + p - last.at;
      frames.push({ at: base + p, len: size - base - p, sample, n });
      sample += n;
    }
  }
  return frames;
}

function framed(info: PcmInfo, frames: Frame[], read: Reader, decode: Decode, head: Uint8Array, before: number): PcmSource {
  return {
    info, whole: false, release() {},
    async chunk(k) {
      const s0 = k * CHUNK_FRAMES, s1 = Math.min(info.frames, s0 + CHUNK_FRAMES), find = (s: number) => { let lo = 0, hi = frames.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (frames[m].sample <= s) lo = m; else hi = m - 1; } return lo; };
      // A few frames more on each side: MP3 frames lean on the ones before them.
      const f0 = Math.max(0, find(s0) - before), f1 = Math.min(frames.length - 1, find(s1 - 1) + (before ? 1 : 0)), a = frames[f0], z = frames[f1];
      const body = await read(a.at, z.at + z.len), all = new Uint8Array(head.length + body.length);
      all.set(head); all.set(body, head.length);
      const buf = await decode(all.buffer, info.sampleRate), end = z.sample + z.n;
      // Some decoders drop the first frames: the end is the reliable landmark.
      const first = Math.max(a.sample, end - buf.length);
      return Array.from({ length: info.channels }, (_, c) => {
        const o = new Float32Array(s1 - s0), x = buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)), d = s0 - first;
        o.set(x.subarray(Math.max(0, d), Math.max(0, d + o.length)), Math.max(0, -d));
        return o;
      });
    }
  };
}

function rateOf(b: Uint8Array): number {
  const find = (s: string) => { for (let i = 0; i + s.length < b.length; i++) { let k = 0; while (k < s.length && b[i + k] === s.charCodeAt(k)) k++; if (k === s.length) return i; } return -1; };
  const v = view(b);
  if (text(b, 0, 4) === 'OggS') { if (find('OpusHead') >= 0) return 48000; const p = find('\x01vorbis'); return p >= 0 ? v.getUint32(p + 12, true) : 0; }
  const p = find('mp4a');
  return p >= 0 && p + 32 < b.length ? v.getUint32(p + 28) >>> 16 : 0;
}

/** `duration` in seconds, as given by the player (0 when unknown). */
export async function openSource(size: number, read: Reader, duration: number, decode: Decode = defaultDecode, wholeMax = WHOLE_MAX): Promise<PcmSource> {
  const head = await read(0, Math.min(size, 1 << 20)), wav = parseWav(head, size);
  if (wav) {
    const frames = Math.floor(wav.bytes / wav.block), ch = Math.min(2, wav.ch), step = wav.bits / 8;
    if (!frames) throw new Error('aucun son dans ce fichier');
    return {
      info: { sampleRate: wav.rate, frames, channels: ch }, whole: false, release() {},
      async chunk(k) {
        const a = k * CHUNK_FRAMES, n = Math.min(CHUNK_FRAMES, frames - a), b = await read(wav.at + a * wav.block, wav.at + (a + n) * wav.block), v = view(b), got = Math.floor(b.length / wav.block);
        return Array.from({ length: ch }, (_, c) => {
          const o = new Float32Array(n);
          for (let i = 0, p = c * step; i < got; i++, p += wav.block) o[i] = wav.code === 3 ? (step === 8 ? v.getFloat64(p, true) : v.getFloat32(p, true)) : step === 2 ? v.getInt16(p, true) / 32768 : step === 1 ? (b[p] - 128) / 128 : step === 3 ? ((b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) << 8) / 2147483648 : v.getInt32(p, true) / 2147483648;
          return o;
        });
      }
    };
  }
  let rate = 0, id3 = 0, guess = 0; // guess: seconds, from the first MP3 frame
  if (text(head, 0, 3) === 'ID3') id3 = 10 + ((head[6] & 127) << 21 | (head[7] & 127) << 14 | (head[8] & 127) << 7 | (head[9] & 127));
  const long = duration > wholeMax || (!duration && size > 60e6);
  if (text(head, 0, 4) === 'fLaC') {
    const v = view(head), hi = v.getUint32(18);
    rate = hi >>> 12;
    const channels = ((hi >>> 9) & 7) + 1, total = (v.getUint8(21) & 15) * 2 ** 32 + v.getUint32(22);
    if (long || (rate && total / rate > wholeMax)) {
      let p = 4;
      for (let more = true; more;) { const b = await read(p, p + 4); if (b.length < 4) throw new Error('fichier FLAC incomplet'); more = !(b[0] & 0x80); p += 4 + ((b[1] << 16) | (b[2] << 8) | b[3]); }
      const frames = await indexFlac(p, size, read, v.getUint16(10)), last = frames[frames.length - 1];
      if (!last) throw new Error('fichier FLAC illisible');
      const h = head.slice(0, 42);
      h[4] = 0x80; h[21] &= 0xf0; h.fill(0, 22, 26); // one single description block, length unknown
      return framed({ sampleRate: rate, frames: last.sample + last.n, channels: Math.min(2, channels) }, frames, read, decode, h, 0);
    }
  } else if (!rateOf(head)) {
    const probe = id3 < head.length ? head : await read(id3, id3 + 65536), from = id3 < head.length ? id3 : 0;
    for (let p = from; p < Math.min(from + 65536, probe.length) && !rate; p++) { const f = mp3Frame(probe, p); if (f && mp3Frame(probe, p + f.len)) { rate = f.rate; guess = ((size - id3) / f.len) * (f.n / f.rate); } }
    if (rate && (long || (!duration && guess > wholeMax))) {
      const x = await indexMp3(size, read);
      if (x) { const l = x.frames[x.frames.length - 1]; return framed({ sampleRate: x.rate, frames: l.sample + l.n, channels: x.ch }, x.frames, read, decode, new Uint8Array(0), 12); }
    }
  }
  if (duration > WHOLE_ONLY_MAX || (!duration && size > 60e6)) throw new Error('ce format ne peut pas être travaillé au-delà de 25 minutes ; convertissez le fichier en MP3, FLAC ou WAV');
  rate = rate || rateOf(head) || rateOf(await read(Math.max(0, size - (1 << 20)), size));
  if (rate < 8000 || rate > 192000) rate = 44100;
  let buf: Awaited<ReturnType<Decode>> | null = null;
  const load = async () => {
    if (buf) return buf;
    const all = await read(0, size);
    try { buf = await decode(all.buffer as ArrayBuffer, rate); } catch { throw new Error('format audio non pris en charge'); }
    return buf;
  };
  const b0 = await load();
  return {
    info: { sampleRate: b0.sampleRate, frames: b0.length, channels: Math.min(2, b0.numberOfChannels) }, whole: true,
    release() { buf = null; },
    async chunk(k) { const b = await load(); return Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => b.getChannelData(c).slice(k * CHUNK_FRAMES, (k + 1) * CHUNK_FRAMES)); }
  };
}