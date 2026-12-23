import { describe, expect, it } from 'vitest';
import {
  evaluateKeyframes, evaluateSpeedRamp, fadeLevel, getContentEnd, layoutSubtitle, mapSourceSegments, maxClipDuration,
  offsetScaleForResize, planExport, safeFileName, speedRampRate, splitClip, trimClipStart, upsertKeyframe
} from '../apps/videoEngine';
import { exportSrtContent, parseSrtContent, parseVidProject, serializeVidProject, type SerializedVideoClip } from '../utils/projectFormat';

const clip = (over: Partial<SerializedVideoClip> = {}): SerializedVideoClip => ({
  id: 'vc_1', track: 'video1', name: 'a.mp4', mediaType: 'video', startSec: 2, durationSec: 6, inOffsetSec: 1,
  volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.5, fadeOutSec: 0.5,
  scale: 100, xOffset: 0, yOffset: 0, ...over
});
const base = { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 };

describe('timeline arithmetic', () => {
  it('splits without gap, lost time or shifted images', () => {
    const c = clip({ speed: 2, transitionIn: 'zoomIn', keyframes: [{ timeOffsetSec: 0, x: 0 }, { timeOffsetSec: 6, x: 600 }] });
    const cut = 1.2345678;
    const { first, second } = splitClip(c, cut);
    const a = { ...c, ...first }, b = { ...c, ...second };
    expect(a.startSec + a.durationSec).toBe(b.startSec);
    expect(b.startSec + b.durationSec).toBeCloseTo(8, 9);
    expect(b.inOffsetSec).toBeCloseTo(1 + cut * 2, 9);
    expect([a.fadeInSec, a.fadeOutSec, b.fadeInSec, b.fadeOutSec]).toEqual([0.5, 0, 0, 0.5]);
    expect([a.transitionIn ?? c.transitionIn, b.transitionIn]).toEqual(['zoomIn', 'none']);
    for (const t of [0.4, 1.2, 3, 5.5]) {
      const whole = evaluateKeyframes(c.keyframes, t, base).x;
      const part = t < cut ? evaluateKeyframes(a.keyframes, t, base).x : evaluateKeyframes(b.keyframes, t - cut, base).x;
      expect(part).toBeCloseTo(whole, 6);
    }
  });

  it('keeps the same source range when a speed curve is split', () => {
    const c = clip({ speedRamp: 'rampUp', speed: 1.5 });
    const { first, second } = splitClip(c, 2);
    expect(first.speed! * first.durationSec!).toBeCloseTo(evaluateSpeedRamp(1.5, 'rampUp', 2, 6), 9);
    expect(second.inOffsetSec! + second.speed! * second.durationSec!).toBeCloseTo(1 + 9, 9);
    expect([first.speedRamp, second.speedRamp]).toEqual(['flat', 'flat']);
  });

  it('trims the left edge: end fixed, never before the start of the source', () => {
    const c = clip({ keyframes: [{ timeOffsetSec: 3, x: 5 }] });
    const right = { ...c, ...trimClipStart(c, 3.333) };
    expect(right.startSec + right.durationSec).toBeCloseTo(8, 9);
    expect(right.inOffsetSec).toBeCloseTo(2.333, 9);
    expect(right.startSec + right.keyframes![0].timeOffsetSec).toBeCloseTo(5, 9);
    const left = trimClipStart(c, 0);
    expect(left.startSec).toBe(1);
    expect(left.inOffsetSec).toBe(0);
    expect(trimClipStart(clip({ mediaType: 'text' }), 0).startSec).toBe(0);
    expect(trimClipStart(c, 50).durationSec).toBeCloseTo(0.2, 9);
  });

  it('maps speech found in the source onto a trimmed and accelerated clip', () => {
    const c = { startSec: 10, durationSec: 4, inOffsetSec: 5, speed: 2 };
    expect(mapSourceSegments(c, [{ start_sec: 0, end_sec: 4 }, { start_sec: 4, end_sec: 7 }, { start_sec: 9, end_sec: 20 }])).toEqual([
      { startSec: 10, durationSec: 1, inOffsetSec: 5 },
      { startSec: 12, durationSec: 2, inOffsetSec: 9 }
    ]);
  });

  it('computes length, source limit, fades and playback rate', () => {
    expect(getContentEnd([{ startSec: 0, durationSec: 1.5 }])).toBe(1.5);
    expect(maxClipDuration(clip({ speed: 2 }), 11)).toBe(5);
    expect(maxClipDuration(clip({ mediaType: 'image' }), 11)).toBe(Infinity);
    expect(maxClipDuration(clip(), Infinity)).toBe(Infinity);
    expect(fadeLevel(clip(), 0.25)).toBeCloseTo(0.5);
    expect(fadeLevel(clip(), 5.75)).toBeCloseTo(0.5);
    expect(speedRampRate(2, 'flat', 1, 4)).toBeCloseTo(2);
    expect(speedRampRate(1, 'rampUp', 3.9, 4)).toBeGreaterThan(1.5);
    expect(speedRampRate(1, 'rampUp', 9, 4)).toBeGreaterThan(1.5);
  });

  it('adds a keyframe with the values shown under the cursor', () => {
    const kfs = [{ timeOffsetSec: 0, x: 0 }, { timeOffsetSec: 2, x: 100 }];
    const out = upsertKeyframe(kfs, 1, { y: 9 }, base);
    expect(out).toHaveLength(3);
    expect(out[2]).toMatchObject({ timeOffsetSec: 1, x: 50, y: 9 });
    expect(upsertKeyframe(out, 1.02, { x: 7 }, base)).toHaveLength(3);
  });

  it('keeps offsets on the same spot of the picture, both ways', () => {
    expect(offsetScaleForResize(1280, 720, 3840, 2160)).toBeCloseTo(3);
    const k = offsetScaleForResize(1280, 720, 1080, 1920) * offsetScaleForResize(1080, 1920, 1280, 720);
    expect(k).toBeCloseTo(1);
  });
});

describe('subtitles', () => {
  const measure = (s: string) => s.length * 10;
  it('leaves a short text alone and wraps a long one inside the picture', () => {
    expect(layoutSubtitle('MON TITRE', 50, 200, 3, measure)).toEqual({ size: 50, lines: [['MON', 'TITRE']] });
    const long = layoutSubtitle('un deux trois quatre cinq six sept huit neuf dix onze douze', 50, 200, 3, measure);
    expect(long.lines.length).toBeLessThanOrEqual(3);
    for (const l of long.lines) expect((measure(l.join(' ')) * long.size) / 50).toBeLessThanOrEqual(200);
    expect(long.lines.flat()).toHaveLength(12);
    const word = layoutSubtitle('anticonstitutionnellement', 50, 200, 3, measure);
    expect((measure('anticonstitutionnellement') * word.size) / 50).toBeLessThanOrEqual(204);
    expect(layoutSubtitle('a\nb', 50, 200, 3, measure).lines).toEqual([['a'], ['b']]);
  });

  it('reads WebVTT without hours, cue settings and formatting tags', () => {
    const cues = parseSrtContent('WEBVTT\n\n00:01.500 -->00:03.000 align:start\n<i>L’été</i> <c.jaune>1 < 2</c>\n \n01:00:04.000 --> 01:00:05.000\n{\\an8}Été');
    expect(cues).toEqual([
      { startSec: 1.5, endSec: 3, text: 'L’été 1 < 2' },
      { startSec: 3604, endSec: 3605, text: 'Été' }
    ]);
    expect(parseSrtContent(exportSrtContent([{ startSec: 1, endSec: 2, text: 'a\n\nb' }]))[0].text).toBe('a\nb');
  });
});

describe('export path and project file', () => {
  it('never targets a source and always has an extension FFmpeg knows', () => {
    expect(planExport('C:\\Vidéos\\L\'été.MP4', []).ext).toBe('mp4');
    expect(planExport('C:\\v1.0\\film', [])).toMatchObject({ path: 'C:\\v1.0\\film.mp4', ext: 'mp4' });
    expect(planExport('C:\\v\\film.final', []).path).toBe('C:\\v\\film.final.mp4');
    expect(planExport('C:/V/Clip.MP4', ['c:\\v\\clip.mp4']).error).toContain('montage');
    expect(planExport('C:\\v\\clip', ['C:\\v\\clip.mp4']).error).toBeTruthy();
    expect(safeFileName('Été : 1/2 ?')).toBe('Été - 1-2 -');
    expect(safeFileName('..')).toBe('Mon montage');
  });

  it('round-trips the new fields and repairs damaged values', () => {
    const raw = serializeVidProject({
      format: 'toolityy-vid', version: 1, id: 'v', name: 'n', width: 1281, height: 721, fps: 30, savedAt: '', playheadSec: 0,
      markers: [1, 2], beatMarkers: [3], trackState: { audio: { hidden: false, muted: true, locked: false } },
      clips: [clip({ embeddedMedia: 'data:audio/wav;base64,AAAA', durationSec: 0.08 })]
    });
    const p = parseVidProject(raw);
    expect([p.width % 2, p.height % 2]).toEqual([0, 0]);
    expect(p.markers).toEqual([1, 2]);
    expect(p.trackState?.audio?.muted).toBe(true);
    expect(p.clips[0].embeddedMedia).toBe('data:audio/wav;base64,AAAA');
    expect(p.clips[0].durationSec).toBeCloseTo(0.08);
    const bad = parseVidProject(JSON.stringify({ format: 'toolityy-vid', clips: [null, { track: 'x', mediaType: 'y', volume: 'abc', speed: 'z', chromaKey: { enabled: true }, keyframes: [{}], embeddedMedia: 'javascript:1' }] }));
    expect(bad.clips).toHaveLength(1);
    expect(bad.clips[0]).toMatchObject({ track: 'video1', mediaType: 'video', volume: 100, speed: 1, keyframes: [], embeddedMedia: undefined, chromaKey: { color: '#00ff00', tolerance: 42 } });
  });
});
