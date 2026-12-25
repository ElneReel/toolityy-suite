/** "Envoyer au studio": hands a passage to daw.html, in its own frame of the same origin. */
export interface StudioMessage {
  type: 'toolityy-studio-import'; version: 1; id: string;
  name: string;
  /** 16-bit stereo WAV, already at the chosen speed and key. */
  audio: Blob;
  /** Seconds, counted in the audio sent. */
  duration: number;
  /** Tempo heard in the audio sent, or null when unknown. */
  bpm: number | null;
  /** First strong beat, in seconds of the audio sent. */
  firstBeat: number;
  beatsPerBar: number;
  key: { root: number; scale: 'major' | 'minor' } | null;
  markers: { name: string; time: number }[];
  chords: { time: number; end: number; name: string }[];
  loop: boolean;
}

/** Moves song times into the time of the exported passage. */
export function toStudio(x: { name: string; audio: Blob; from: number; to: number; speed: number; semis: number; bpm: number | null; first: number; bar: number; key: { root: number; minor: boolean } | null; markers: { name: string; t: number }[]; chords: { t: number; end: number; name: string }[]; loop: boolean }): StudioMessage {
  const at = (t: number) => (t - x.from) / x.speed, bpm = x.bpm ? x.bpm * x.speed : null, bar = bpm ? (60 / bpm) * x.bar : 0;
  let first = at(x.first);
  if (bar) first = ((first % bar) + bar) % bar;
  if (bar && bar - first < 0.005) first = 0;
  return {
    type: 'toolityy-studio-import', version: 1, id: Math.random().toString(36).slice(2), name: x.name.slice(0, 60), audio: x.audio, duration: (x.to - x.from) / x.speed,
    bpm, firstBeat: Math.max(0, first), beatsPerBar: x.bar, key: x.key && { root: (((x.key.root + Math.round(x.semis)) % 12) + 12) % 12, scale: x.key.minor ? 'minor' : 'major' },
    markers: x.markers.filter((m) => m.t >= x.from - 0.001 && m.t < x.to).map((m) => ({ name: m.name, time: Math.max(0, at(m.t)) })),
    chords: x.chords.filter((c) => c.end > x.from && c.t < x.to).map((c) => ({ time: Math.max(0, at(c.t)), end: Math.min(at(x.to), at(c.end)), name: c.name })), loop: x.loop
  };
}

/** Repeats the message until the studio, which may still be starting, says it took it. */
export function sendToStudio(frame: HTMLIFrameElement, m: StudioMessage, timeout = 60000): Promise<void> {
  return new Promise((resolve, reject) => {
    const send = () => frame.contentWindow?.postMessage(m, location.origin), timer = setInterval(send, 500);
    const stop = () => { clearInterval(timer); clearTimeout(limit); window.removeEventListener('message', on); };
    const limit = setTimeout(() => { stop(); reject(new Error('le studio ne répond pas')); }, timeout);
    const on = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.origin !== location.origin || e.data?.type !== 'toolityy-studio-import-result' || e.data.id !== m.id) return;
      stop();
      if (e.data.ok) resolve(); else reject(new Error(String(e.data.error || 'import refusé')));
    };
    window.addEventListener('message', on);
    send();
  });
}