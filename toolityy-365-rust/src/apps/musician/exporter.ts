import type { ClickGrid, ClickSound, ListenSettings } from './renderer';
import type { PcmSource } from './source';

export interface ExportJob {
  from: number; to: number; speed: number; semis: number; listen: ListenSettings;
  format: 'wav' | 'mp3'; kbps?: number;
  /** The passage is a loop: its end flows into its beginning. */
  seamless: boolean;
  clicks?: { grid: ClickGrid; sound: ClickSound; volume: number } | null;
}

export function wavHeader(dataBytes: number, rate: number, channels = 2): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(44), v = new DataView(b.buffer), s = (at: number, t: string) => { for (let i = 0; i < t.length; i++) b[at + i] = t.charCodeAt(i); };
  s(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * channels * 2, true); v.setUint16(32, channels * 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, dataBytes, true);
  return b;
}

/** The encoder is a classic script (LGPL, unmodified): it runs in its own small worker. */
function mp3Worker(): Worker {
  const url = new URL('vendor/lame.min.js', document.baseURI).href;
  const code = `importScripts(${JSON.stringify(url)});let e;onmessage=(m)=>{try{const d=m.data;if(d.rate){e=new lamejs.Mp3Encoder(2,d.rate,d.kbps);return;}
if(d.end){const x=e.flush();postMessage({end:1,data:new Uint8Array(x)});return;}
const n=d.pcm.length/2,l=new Int16Array(n),r=new Int16Array(n),out=[];for(let i=0;i<n;i++){l[i]=d.pcm[2*i];r[i]=d.pcm[2*i+1];}
for(let i=0;i<n;i+=1152){const x=e.encodeBuffer(l.subarray(i,i+1152),r.subarray(i,i+1152));if(x.length)out.push(new Uint8Array(x));}
postMessage({data:new Blob(out)});}catch(err){postMessage({error:String(err&&err.message||err)});}};`;
  const blob = URL.createObjectURL(new Blob([code], { type: 'text/javascript' })), w = new Worker(blob);
  setTimeout(() => URL.revokeObjectURL(blob), 5000);
  return w;
}

export const WAV_MAX_SECONDS = 20 * 60;

/** Times in seconds. Returns the finished file; nothing is written on disk here. */
export function renderToFile(source: PcmSource, job: ExportJob, progress: (x: number) => void, cancelled: () => boolean): Promise<Blob> {
  const { info } = source, outRate = [32000, 44100, 48000].includes(info.sampleRate) ? info.sampleRate : 44100, seconds = (job.to - job.from) / job.speed;
  if (!(seconds > 0.02)) return Promise.reject(new Error('passage vide'));
  if (job.format === 'wav' && seconds > WAV_MAX_SECONDS) return Promise.reject(new Error('plus de 20 minutes en WAV : choisissez MP3'));
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' }), mp3 = job.format === 'mp3' ? mp3Worker() : null, parts: BlobPart[] = [];
    let bytes = 0, over = false;
    const end = (fn: () => void) => { if (over) return; over = true; w.terminate(); mp3?.terminate(); source.release(); fn(); };
    const fail = (e: unknown) => end(() => reject(e instanceof Error ? e : new Error(String(e))));
    w.onerror = () => fail('calcul interrompu');
    w.onmessage = async (e) => {
      if (over) return;
      if (cancelled()) return end(() => reject(new Error('export annulé')));
      const m = e.data;
      if (m.t === 'error') return fail(m.error);
      if (m.t === 'need') { try { const data = (await source.chunk(m.k)).map((x) => Int16Array.from(x, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32768))))); if (!over) w.postMessage({ t: 'chunk', k: m.k, data }, data.map((x) => x.buffer)); } catch (err) { fail(err); } return; }
      if (m.t === 'pcm') { progress(m.done); if (mp3) mp3.postMessage({ pcm: m.data }, [m.data.buffer]); else { bytes += m.data.byteLength; parts.push(new Blob([m.data])); } return; }
      if (m.t === 'end') { if (mp3) mp3.postMessage({ end: 1 }); else end(() => resolve(new Blob([wavHeader(bytes, outRate), ...parts], { type: 'audio/wav' }))); }
    };
    if (mp3) {
      mp3.onerror = () => fail('encodeur MP3 absent de cette installation : choisissez WAV');
      mp3.onmessage = (e) => { if (e.data.error) return fail(e.data.error); if (e.data.data) parts.push(e.data.data); if (e.data.end) end(() => resolve(new Blob(parts, { type: 'audio/mpeg' }))); };
      mp3.postMessage({ rate: outRate, kbps: job.kbps || 256 });
    }
    const f = (s: number) => Math.round(s * info.sampleRate);
    w.postMessage({ t: 'start', info, outRate, from: f(job.from), to: Math.min(info.frames, f(job.to)), speed: job.speed, semis: job.semis, listen: job.listen, seamless: job.seamless, clicks: job.clicks || null });
  });
}