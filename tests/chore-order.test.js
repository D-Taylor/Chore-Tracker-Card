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
  entryPoints: ['src/chore-tracker-lite-card.js'],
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
const Card = elements.get('chore-tracker-lite-card');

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
  const chores = rows.map(row => ({ id: row.dataset.choreId }));
  Object.defineProperty(card, '_data', { value: { chores } });
  card._callService = async (service, data) => {
    card.calls.push({ service, data });
    return true;
  };
  card.requestUpdate = () => {};
  card.calls = [];
  card._choreDrag = {
    id, x, y, pointerId: 1, active: true, frame: null,
    handle: { hasPointerCapture: () => false },
    list: {
      querySelectorAll: () => rows,
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 110 }),
    },
  };
  return { card, rows, chores };
}

test('dragging chores to another position calls one atomic reorder service', async () => {
  for (const [id, y, targetIndex] of [
    ['a', 108, 3],
    ['d', 1, 0],
    ['a', 80, 2],
  ]) {
    const { card, chores } = setupDrag(id, 50, y);
    await card._endChoreDrag(true, { pointerId: 1, clientX: 50, clientY: y });
    assert.deepEqual(card.calls, [{
      service: 'reorder_chore',
      data: { chore_id: id, target_index: targetIndex },
    }]);
    assert.deepEqual(chores.map(chore => chore.id), ['a', 'b', 'c', 'd']);
  }
});

test('cancelled, unchanged, and out-of-list drops do not reorder', async () => {
  for (const [commit, x, y] of [[false, 50, 108], [true, 50, 1], [true, 150, 108]]) {
    const { card } = setupDrag('a', x, y);
    await card._endChoreDrag(commit, { pointerId: 1, clientX: x, clientY: y });
    assert.deepEqual(card.calls, []);
  }
});
