import { rustApi } from '../api/tauriBridge';
import { videoTools } from '../api/videoTools';

export interface LrcLine { t: number; text: string }

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

/** Lines of a .lrc file in order. A line may carry several times; word times are dropped. */
export function parseLrc(raw: string): LrcLine[] {
  const out: LrcLine[] = [];
  // A positive offset shows the words earlier.
  const shift = (Number(/\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw)?.[1]) || 0) / 1000;
  for (const line of String(raw || '').split(/\r\n|\r|\n/)) {
    const times: number[] = [];
    let end = 0;
    STAMP.lastIndex = 0;
    for (let m = STAMP.exec(line); m; m = STAMP.exec(line)) {
      if (line.slice(end, m.index).trim()) break; // a time in the middle of the words
      times.push(Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) / 10 ** m[3].length : 0));
      end = STAMP.lastIndex;
    }
    if (!times.length) continue;
    const text = line.slice(end).replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').replace(STAMP, '').replace(/\s+/g, ' ').trim();
    for (const t of times) out.push({ t: Math.max(0, t - shift), text });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Line being sung at a time, -1 before the first one. */
export function lineAt(lines: LrcLine[], t: number): number {
  let lo = 0, hi = lines.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (lines[mid].t <= t) lo = mid + 1; else hi = mid; }
  return lo - 1;
}

export interface LyricsPrefs { lrcPath?: string; lyricOffset?: number }

/** "Paroles" pane of the music player. Everything comes from the song or a file next to it. */
export function mountLyrics(host: HTMLElement, opts: { seek: (t: number) => void; showToast: (m: string) => void; save: (path: string, p: LyricsPrefs) => void }) {
  host.innerHTML = `
    <div class="t-row" style="gap:6px;">
      <button type="button" class="t-btn t-btn-sm" data-ly="load">📂 Charger un .lrc</button>
      <button type="button" class="t-btn t-btn-sm" data-ly="minus" title="Afficher les paroles plus tôt">−0,5 s</button>
      <span data-ly="off" class="t-mono" style="font-size:0.74rem;"></span>
      <button type="button" class="t-btn t-btn-sm" data-ly="plus" title="Afficher les paroles plus tard">+0,5 s</button>
    </div>
    <div data-ly="box" style="position:relative;overflow-y:auto;flex:1;min-height:220px;max-height:58vh;display:flex;flex-direction:column;gap:2px;"></div>`;
  const q = (n: string) => host.querySelector(`[data-ly="${n}"]`) as HTMLElement;
  const box = q('box');
  let path = '';
  let lines: LrcLine[] = [];
  let offset = 0;
  let active = -1;
  let seq = 0;
  let handsOff = 0; // no automatic scrolling before this time
  let last = 0;

  const showOffset = () => { q('off').textContent = `${offset > 0 ? '+' : ''}${offset.toFixed(1).replace('.', ',')} s`; };
  const say = (msg: string) => {
    const p = document.createElement('p');
    p.className = 't-muted';
    p.style.fontSize = '0.8rem';
    p.textContent = msg;
    box.replaceChildren(p);
  };
  function render(plain: string) {
    active = -1;
    box.scrollTop = 0;
    if (!lines.length) {
      if (!plain.trim()) return say(path ? 'Pas de paroles dans cette chanson. Placez un fichier .lrc du même nom à côté, ou chargez-en un.' : 'Lancez une chanson pour voir ses paroles.');
      say(plain);
      (box.firstElementChild as HTMLElement).style.whiteSpace = 'pre-wrap';
      return;
    }
    box.replaceChildren(...lines.map((l, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.li = String(i);
      b.textContent = l.text || '♪';
      b.style.cssText = 'text-align:left;border:0;background:transparent;color:var(--t-muted);padding:5px 8px;border-radius:6px;cursor:pointer;font:inherit;font-size:0.92rem;';
      return b;
    }));
    tick(last);
  }
  function tick(t: number) {
    last = t;
    if (!lines.length) return;
    const i = lineAt(lines, t - offset + 0.1); // the clock only moves a few times per second
    if (i === active) return;
    const old = box.children[active] as HTMLElement | undefined;
    if (old) { old.style.color = 'var(--t-muted)'; old.style.fontWeight = ''; old.removeAttribute('aria-current'); }
    active = i;
    const el = box.children[i] as HTMLElement | undefined;
    if (!el) return;
    el.style.color = 'var(--t-accent)'; el.style.fontWeight = '700'; el.setAttribute('aria-current', 'true');
    if (Date.now() > handsOff) box.scrollTo?.({ top: el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2, behavior: 'smooth' });
  }
  for (const ev of ['wheel', 'touchmove', 'pointerdown']) box.addEventListener(ev, () => { handsOff = Date.now() + 4000; }, { passive: true });
  box.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-li]');
    const l = b && lines[Number(b.dataset.li)];
    if (!l) return;
    handsOff = 0;
    opts.seek(Math.max(0, l.t + offset));
  });
  const move = (d: number) => {
    if (!path || !lines.length) return;
    offset = Math.round((offset + d) * 10) / 10;
    showOffset(); active = -2; tick(last);
    opts.save(path, { lyricOffset: offset });
  };
  q('minus').addEventListener('click', () => move(-0.5));
  q('plus').addEventListener('click', () => move(0.5));
  q('load').addEventListener('click', async () => {
    if (!path) return opts.showToast('Ouvrez d’abord une chanson.');
    const forPath = path;
    const picked = await rustApi.pickFile([{ name: 'Paroles (.lrc)', extensions: ['lrc', 'txt'] }]);
    if (!picked[0] || forPath !== path) return;
    try {
      const raw = await videoTools.readLyricsFile(picked[0]);
      if (forPath !== path) return;
      const found = parseLrc(raw);
      if (!found.length && !raw.trim()) return opts.showToast('Ce fichier est vide.');
      seq++;
      lines = found; offset = 0; showOffset(); render(raw);
      opts.save(path, { lrcPath: picked[0], lyricOffset: 0 });
      opts.showToast(found.length ? 'Paroles chargées.' : 'Paroles chargées, mais sans minutage : elles ne défileront pas.');
    } catch (err) { opts.showToast('Fichier illisible : ' + String(err)); }
  });

  /** Shows the words of a song. An empty path empties the pane. */
  async function load(p: string, prefs: LyricsPrefs = {}) {
    const my = ++seq;
    path = p; lines = []; last = 0;
    offset = Number(prefs.lyricOffset) || 0;
    showOffset();
    if (!p) return render('');
    say('Recherche des paroles…');
    let plain = '';
    if (prefs.lrcPath) plain = await videoTools.readLyricsFile(prefs.lrcPath).catch(() => '') || '';
    let found = parseLrc(plain);
    if (!plain) {
      const d = await videoTools.lyrics(p).catch(() => null);
      found = parseLrc(d?.lrc || '');
      if (!found.length && d?.synced?.length) found = d.synced;
      if (!found.length) found = parseLrc(d?.text || '');
      plain = d?.text || d?.lrc || '';
    }
    if (my !== seq) return;
    lines = found;
    render(plain);
  }
  showOffset();
  render('');
  return { load, tick };
}
