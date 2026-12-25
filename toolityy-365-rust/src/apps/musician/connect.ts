/** Links the practice mode to the music player of the desktop app. */
import { rustApi } from '../../api/tauriBridge';
import type { MusicPractice } from '../musicPlayer';
import { mountMusicianPanel, type MusicianPanel, type MusicianPlayer } from './panel';

const toBase64 = (blob: Blob) => new Promise<string>((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1] || '');
  r.onerror = () => no(new Error('fichier illisible'));
  r.readAsDataURL(blob);
});
const same = (a: string, b: string) => a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();

export function connectMusician(host: HTMLElement, p: MusicPractice, opts: { showToast: (m: string) => void; openStudio?: MusicianPlayer['openStudio'] }): MusicianPanel {
  return mountMusicianPanel(host, {
    getTrack: () => p.current(),
    getAudio: () => p.audio(),
    getGraph: () => { const context = p.context(), input = p.bus(); return context && input ? { context, input } : null; },
    pause: () => p.pause(),
    streamUrl: (path) => rustApi.mediaStreamUrl(path),
    onChange(cb) {
      const seen = new Set<HTMLAudioElement>(), onPlay = (e: Event) => { if (e.target === p.audio()) cb('play'); };
      // The player alternates between two elements: each one is followed when it first appears.
      const watch = () => { const a = p.audio(); if (!seen.has(a)) { seen.add(a); a.addEventListener('play', onPlay); } };
      watch();
      const off = p.onTrackChange(() => { watch(); cb('track'); });
      return () => { off(); seen.forEach((a) => a.removeEventListener('play', onPlay)); };
    },
    store: { get: (k, d) => rustApi.storeGet(k, d), set: (k, v) => rustApi.storeSet(k, v) },
    async saveFile(blob, name, forbidden) {
      const ext = name.split('.').pop() || 'wav';
      let path = await rustApi.saveFilePath(name, [{ name: `Fichier .${ext.toUpperCase()}`, extensions: [ext] }]);
      if (!path) return null;
      if (!path.toLowerCase().endsWith(`.${ext}`)) path += `.${ext}`;
      if (same(path, forbidden)) throw new Error('choisissez un autre nom, le morceau d’origine n’est jamais remplacé');
      await rustApi.writeBase64File(path, await toBase64(blob));
      return path;
    },
    toast: opts.showToast,
    openStudio: opts.openStudio
  });
}
