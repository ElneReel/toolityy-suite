import { invoke } from '@tauri-apps/api/core';

export interface ToolStatus { running: boolean; pct: number; message: string }
export interface MediaTrack { index: number; lang: string; title: string; codec: string; default: boolean; text: boolean }
export interface MediaTracks { audio: MediaTrack[]; subs: MediaTrack[] }
export interface RecBackend { kind: 'web' | 'native' | 'none'; message: string; windows: { id: string; title: string }[]; mic: boolean; systemSound: boolean }
export interface PendingRec { id: string; size: number; modifiedMs: number }
export interface TrackTags { path: string; title: string; artist: string; album: string; track: number }
export interface LyricsData { lrc: string; lrcPath: string; text: string; synced: { t: number; text: string }[] }

/** Video, recording and music tag commands of the Rust side. */
export const videoTools = {
  /** Name of the graphics encoder that really works here, or null. */
  detectGpu: () => invoke<string | null>('video_gpu_detect'),
  runTool: (kind: 'stabilize' | 'denoise', inputPath: string, strength: number, useGpu: boolean) =>
    invoke<string>('video_tool_run', { kind, inputPath, strength, useGpu }),
  toolStatus: () => invoke<ToolStatus>('video_tool_status'),
  toolCancel: () => invoke<void>('video_tool_cancel'),

  tracks: (filePath: string) => invoke<MediaTracks>('media_tracks', { filePath }),
  extractSubtitle: (filePath: string, index: number) => invoke<string>('media_extract_subtitle', { filePath, index }),
  liveStart: (filePath: string, startSec: number) => invoke<number>('media_live_start', { filePath, startSec }),

  recBackend: () => invoke<RecBackend>('screen_rec_backend'),
  recBegin: (ext: 'mkv' | 'webm') => invoke<string>('screen_rec_begin', { ext }),
  recAppend: (id: string, bytes: Uint8Array) => invoke<void>('screen_rec_append', bytes, { headers: { 'x-rec': id } }),
  recStartNative: (options: { window: string; fps: number; mic: boolean; systemSound: boolean }) => invoke<string>('screen_rec_start_native', { options }),
  recRunning: () => invoke<boolean>('screen_rec_running'),
  recStop: (id: string) => invoke<string>('screen_rec_stop', { id }),
  recPending: () => invoke<PendingRec[]>('screen_rec_pending'),
  recDiscard: (id: string) => invoke<void>('screen_rec_discard', { id }),

  playable: (filePath: string) => invoke<string>('music_playable', { filePath }),
  readTags: (paths: string[]) => invoke<TrackTags[]>('music_read_tags', { paths }),
  cover: (path: string) => invoke<string | null>('music_cover', { path }),
  lyrics: (path: string) => invoke<LyricsData>('music_lyrics', { path }),
  readLyricsFile: (path: string) => invoke<string>('music_read_lyrics_file', { path }),
  scanFolder: (folder: string, exts: string[]) => invoke<string[]>('music_scan_folder', { folder, exts })
};
