import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const elements = new Map();
globalThis.customElements = {
  get: name => elements.get(name),
  define: (name, element) => elements.set(name, element),
};
globalThis.window = {};

const { outputFiles } = await build({
  entryPoints: ['src/chore-tracker-card.js'],
  bundle: true,
  write: false,
  format: 'esm',
  plugins: [{
    name: 'browser-stubs',
    setup(builder) {
      builder.onResolve({ filter: /^(lit|emoji-mart|@emoji-mart\/data.*)$/ }, args =>
        ({ path: args.path, namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({
        contents: args.path === 'lit'
          ? 'export class LitElement {} export const html = () => {}, css = () => {}, nothing = null;'
          : args.path === 'emoji-mart'
            ? 'export class Picker {}'
            : 'export default {};',
      }));
    },
  }],
});
await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const Card = elements.get('chore-tracker-card');

function setupDrag(id, x, y) {
  const rows = ['a', 'b', 'c', 'd'].map((choreId, index) => {
    const classes = new Set();
    return {
      dataset: { choreId },
      classList: {
        add: value => classes.add(value),
        remove: (...values) => values.forEach(value => classes.delete(value)),
        contains: value => classes.has(value),
      },
      getBoundingClientRect: () => ({ top: index * 30, height: 20 }),
    };
  });
  const card = Object.create(Card.prototype);
  card._data = { chores: rows.map(row => ({ id: row.dataset.choreId })) };
  card._saveData = () => card.saves++;
  card.requestUpdate = () => card.updates++;
  card.saves = 0;
  card.updates = 0;
  card._choreDrag = {
    id, x, y, pointerId: 1, active: true, frame: null,
    handle: { hasPointerCapture: () => false },
    list: {
      querySelectorAll: () => rows,
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 110 }),
    },
  };
  return { card, rows };
}

test('dragging moves chores across multiple positions and saves once', () => {
  for (const [id, y, expected] of [
    ['a', 108, ['b', 'c', 'd', 'a']],
    ['d', 1, ['d', 'a', 'b', 'c']],
    ['a', 80, ['b', 'c', 'a', 'd']],
  ]) {
    const { card } = setupDrag(id, 50, y);
    card._endChoreDrag(true, { pointerId: 1, clientX: 50, clientY: y });
    assert.deepEqual(card._data.chores.map(chore => chore.id), expected);
    assert.equal(card.saves, 1);
    assert.equal(card.updates, 1);
  }
});

test('cancelled, unchanged and out-of-list drops do not save', () => {
  for (const [commit, x, y] of [[false, 50, 108], [true, 50, 1], [true, 150, 108]]) {
    const { card, rows } = setupDrag('a', x, y);
    card._updateChoreDropTarget(card._choreDrag);
    card._endChoreDrag(commit, { pointerId: 1, clientX: x, clientY: y });
    assert.deepEqual(card._data.chores.map(chore => chore.id), ['a', 'b', 'c', 'd']);
    assert.equal(card.saves, 0);
    assert.equal(rows.some(row => row.classList.contains('drop-before') || row.classList.contains('drop-after')), false);
  }
});
