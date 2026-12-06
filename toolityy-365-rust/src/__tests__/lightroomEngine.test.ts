import { describe, expect, it } from 'vitest';
import {
  applyDevelopRecipeToPixels,
  applyPresetToRecipe,
  computeAutoToneRecipe,
  computeCatalogStats,
  defaultRecipe,
  defaultSyncMask,
  filterAndSortCatalog,
  formatBatchOutputName,
  hasDevelopEdits,
  LIGHTROOM_PRESETS,
  normalizeRecipe,
  PhotoCatalogRecord,
  syncRecipeWithMask,
} from '../apps/lightroomEngine';

function makeSolidRgba(w: number, h: number, r: number, g: number, b: number, a = 255): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = a;
  }
  return out;
}

describe('lightroomEngine develop recipes & presets', () => {
  it('detects neutral vs edited recipes and clamps values cleanly', () => {
    const clean = defaultRecipe();
    expect(hasDevelopEdits(clean)).toBe(false);

    const clamped = normalizeRecipe({ exposure: 99, saturation: -500, rotateDeg: 90 });
    expect(clamped.exposure).toBe(2.5);
    expect(clamped.saturation).toBe(-100);
    expect(clamped.rotateDeg).toBe(90);
    expect(hasDevelopEdits(clamped)).toBe(true);
  });

  it('applies presets while preserving existing geometry rotation/flip', () => {
    const base = { ...defaultRecipe(), rotateDeg: 90 as const, flipH: true };
    const bwPreset = LIGHTROOM_PRESETS.find((p) => p.id === 'noir_blanc_leica')!;
    const out = applyPresetToRecipe(bwPreset, base);
    expect(out.blackAndWhite).toBe(true);
    expect(out.presetId).toBe('noir_blanc_leica');
    expect(out.rotateDeg).toBe(90);
    expect(out.flipH).toBe(true);
  });

  it('synchronizes selected modules without clobbering excluded geometry', () => {
    const src = { ...defaultRecipe(), exposure: 0.85, temp: 24, rotateDeg: 180 as const, clarity: 35 };
    const dst = { ...defaultRecipe(), rotateDeg: 90 as const };
    const synced = syncRecipeWithMask(dst, src, defaultSyncMask());
    expect(synced.exposure).toBe(0.85);
    expect(synced.temp).toBe(24);
    expect(synced.clarity).toBe(35);
    expect(synced.rotateDeg).toBe(90);

    const withGeo = syncRecipeWithMask(dst, src, { ...defaultSyncMask(), transform: true });
    expect(withGeo.rotateDeg).toBe(180);
  });

  it('computes bright-lift Auto Tone on underexposed images and applies EV/B&W pixels accurately', () => {
    const dark = makeSolidRgba(12, 12, 30, 35, 45);
    const autoRec = computeAutoToneRecipe(dark);
    expect(autoRec.exposure).toBeGreaterThan(0);
    expect(autoRec.shadows).toBeGreaterThan(0);

    const sample = makeSolidRgba(10, 10, 80, 120, 40);
    const brightened = applyDevelopRecipeToPixels(sample, 10, 10, { ...defaultRecipe(), exposure: 1 });
    expect(brightened[0]).toBeGreaterThan(150);
    expect(brightened[1]).toBeGreaterThan(220);

    const bw = applyDevelopRecipeToPixels(sample, 10, 10, { ...defaultRecipe(), blackAndWhite: true });
    expect(bw[0]).toBe(bw[1]);
    expect(bw[1]).toBe(bw[2]);
  });
});

describe('lightroomEngine catalog filtering & batch filenames', () => {
  const mkRec = (ov: Partial<PhotoCatalogRecord>): PhotoCatalogRecord => ({
    path: 'C:/Photos/img.jpg',
    name: 'img.jpg',
    ext: 'jpg',
    size: 1000,
    width: 1920,
    height: 1080,
    modifiedTs: 100,
    rating: 0,
    flag: 'none',
    color: 'none',
    tags: [],
    collections: [],
    recipe: defaultRecipe(),
    updatedAt: '',
    ...ov,
  });

  const sampleList: PhotoCatalogRecord[] = [
    mkRec({ path: 'p1', name: 'Portrait.jpeg', ext: 'jpeg', rating: 5, flag: 'pick', color: 'purple', tags: ['studio'], collections: ['c1'], size: 5000, recipe: { ...defaultRecipe(), exposure: 0.4 } }),
    mkRec({ path: 'p2', name: 'Mountain.png', ext: 'png', rating: 3, flag: 'none', color: 'green', tags: ['alps'], size: 2000 }),
    mkRec({ path: 'p3', name: 'RAW_Shot.ARW', ext: 'arw', rating: 4, flag: 'reject', color: 'red', size: 24000 }),
  ];

  it('filters by search, stars, flag, color, format and collection', () => {
    const baseOpts = {
      search: '',
      minRating: 0,
      flag: 'all' as const,
      color: 'all' as const,
      format: 'all',
      collectionId: 'all',
      onlyEdited: false,
      sortBy: 'name' as const,
      sortDir: 'asc' as const,
    };

    expect(filterAndSortCatalog(sampleList, { ...baseOpts, minRating: 4 })).toHaveLength(2);
    expect(filterAndSortCatalog(sampleList, { ...baseOpts, flag: 'pick' })[0].path).toBe('p1');
    expect(filterAndSortCatalog(sampleList, { ...baseOpts, format: 'jpg' })).toHaveLength(1);
    expect(filterAndSortCatalog(sampleList, { ...baseOpts, format: 'raw' })[0].path).toBe('p3');
    expect(filterAndSortCatalog(sampleList, { ...baseOpts, collectionId: 'c1' })).toHaveLength(1);
    expect(filterAndSortCatalog(sampleList, { ...baseOpts, onlyEdited: true })).toHaveLength(1);
    expect(filterAndSortCatalog(sampleList, { ...baseOpts, search: 'studio' })[0].path).toBe('p1');

    const bySizeDesc = filterAndSortCatalog(sampleList, { ...baseOpts, sortBy: 'size', sortDir: 'desc' });
    expect(bySizeDesc.map((x) => x.path)).toEqual(['p3', 'p1', 'p2']);

    const stats = computeCatalogStats(sampleList);
    expect(stats.total).toBe(3);
    expect(stats.picks).toBe(1);
    expect(stats.rejected).toBe(1);
    expect(stats.edited).toBe(1);
    expect(stats.totalBytes).toBe(31000);
  });

  it('formats batch filenames safely and strips invalid OS characters', () => {
    expect(formatBatchOutputName('{index3}_{name}_{preset}', 'IMG:01*.jpg', 7, 'webp', 'Nude Éditorial')).toBe(
      '007_IMG_01__nude-éditorial.webp'
    );
    expect(formatBatchOutputName('{name}_web', 'Vacances.png', 1, 'jpg')).toBe('Vacances_web.jpg');
  });
});
