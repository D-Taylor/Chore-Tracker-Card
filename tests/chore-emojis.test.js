import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/chore-emojis.js'], bundle: true, write: false, format: 'esm',
  plugins: [{
    name: 'browser-stubs',
    setup(builder) {
      builder.onResolve({ filter: /^(lit|emoji-mart|@emoji-mart\/data.*)$/ }, args =>
        ({ path: args.path, namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () =>
        ({ contents: 'export const html = null; export class Picker {} export default {};' }));
    },
  }],
});
const { choreEmoji, getChoreEmoji } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

test('matches grouped words in emoji order and uses a neutral fallback', () => {
  for (const [title, expected] of [
    ['Sweep the floor', '🧹'],
    ['Vacuum and mop', '🧹'],
    ['Dust and mop', '🧹'],
    ['Wiping the counters', '🧽'],
    ['Wash dishes', '🫧'],
    ['Fold clothes', '👕'],
    ['Something else', '📋'],
  ]) {
    assert.equal(getChoreEmoji(title), expected);
  }
});

test('a saved emoji wins over the title match', () => {
  assert.equal(choreEmoji({ title: 'Laundry', emoji: '🦊' }), '🦊');
  assert.equal(choreEmoji({ title: 'Laundry', emoji: '' }), '👕');
});
