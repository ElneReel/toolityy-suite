import { describe, expect, it } from 'vitest';
import type { DupScanResult } from '../api/tauriBridge';
import {
  collectDuplicatesKeepingOriginal,
  promoteDupOriginal,
  removeTrashedFromDupResult,
} from '../apps/toolbox';

function makeSampleResult(): DupScanResult {
  return {
    folderPath: 'C:\\Users\\AllZ\\Pictures',
    scannedFiles: 250,
    totalBytes: 50_000_000,
    reclaimableBytes: 7_000_000,
    elapsedMs: 42,
    groups: [
      {
        hash: 'aaaa1111bbbb2222',
        size: 2_500_000,
        files: [
          { path: 'C:\\Users\\AllZ\\Pictures\\img_a.png', name: 'img_a.png', size: 2_500_000 },
          { path: 'C:\\Users\\AllZ\\Pictures\\img_a (1).png', name: 'img_a (1).png', size: 2_500_000 },
          { path: 'C:\\Users\\AllZ\\Pictures\\img_a (2).png', name: 'img_a (2).png', size: 2_500_000 },
        ],
      },
      {
        hash: 'cccc3333dddd4444',
        size: 2_000_000,
        files: [
          { path: 'C:\\Users\\AllZ\\Pictures\\doc.pdf', name: 'doc.pdf', size: 2_000_000 },
          { path: 'C:\\Users\\AllZ\\Pictures\\doc - Copie.pdf', name: 'doc - Copie.pdf', size: 2_000_000 },
        ],
      },
    ],
  };
}

describe('Duplicates Cleaner — keep original & recalculate sizes', () => {
  it('collects all duplicate copies across every group while strictly keeping index 0 originals', () => {
    const res = makeSampleResult();
    const toTrash = collectDuplicatesKeepingOriginal(res);
    expect(toTrash).toEqual([
      'C:\\Users\\AllZ\\Pictures\\img_a (1).png',
      'C:\\Users\\AllZ\\Pictures\\img_a (2).png',
      'C:\\Users\\AllZ\\Pictures\\doc - Copie.pdf',
    ]);
    expect(toTrash).not.toContain('C:\\Users\\AllZ\\Pictures\\img_a.png');
    expect(toTrash).not.toContain('C:\\Users\\AllZ\\Pictures\\doc.pdf');
  });

  it('allows promoting a chosen copy to Original before bulk deletion', () => {
    const res = makeSampleResult();
    promoteDupOriginal(res, 0, 2);
    expect(res.groups[0].files[0].path).toBe('C:\\Users\\AllZ\\Pictures\\img_a (2).png');
    const groupOnly = collectDuplicatesKeepingOriginal(res, 0);
    expect(groupOnly).toEqual([
      'C:\\Users\\AllZ\\Pictures\\img_a.png',
      'C:\\Users\\AllZ\\Pictures\\img_a (1).png',
    ]);
  });

  it('updates remaining groups and reclaimableBytes after trashing duplicates', () => {
    const res = makeSampleResult();
    const group0Dups = collectDuplicatesKeepingOriginal(res, 0);
    removeTrashedFromDupResult(res, new Set(group0Dups));
    expect(res.groups).toHaveLength(1);
    expect(res.groups[0].hash).toBe('cccc3333dddd4444');
    expect(res.reclaimableBytes).toBe(2_000_000);

    const rest = collectDuplicatesKeepingOriginal(res);
    removeTrashedFromDupResult(res, new Set(rest));
    expect(res.groups).toHaveLength(0);
    expect(res.reclaimableBytes).toBe(0);
  });
});
