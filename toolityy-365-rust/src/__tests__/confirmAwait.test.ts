// Guards against a trap of the packaged app: tauri-plugin-dialog replaces
// window.confirm with an async function, so a call without `await` is always "yes".
import { expect, it } from 'vitest';
// @ts-expect-error the project has no Node type definitions
import { readdirSync, readFileSync } from 'node:fs';

it('awaits every confirmation box', () => {
  const files = ['src', 'src/apps', 'src/utils', 'public/modules'].flatMap((d) =>
    (readdirSync(d) as string[]).filter((f) => /\.(ts|js|html)$/.test(f)).map((f) => `${d}/${f}`));
  const bad = files.flatMap((f) => (readFileSync(f, 'utf8') as string).split('\n')
    .map((line, i) => ({ line, at: `${f}:${i + 1}` }))
    .filter(({ line }) => /(?<!await |[\w.$])(?:window\.)?confirm\(/.test(line))
    .map(({ at }) => at));
  expect(bad).toEqual([]);
});
