import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cacheChoreEmoji, cacheChoreEmojis } from '../src/chore-emojis.js';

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
    const chore = { title };
    cacheChoreEmoji(chore);
    assert.equal(chore.autoEmoji, expected);
    assert.equal(chore.autoEmojiTitle, title);
  }
});

test('caches legacy chores and pool entries without overwriting custom emoji', () => {
  const data = {
    chores: [{ title: 'Laundry', emoji: '🦊' }],
    pool: [{ title: 'Take out garbage', emoji: '' }],
  };
  assert.equal(cacheChoreEmojis(data), data);
  assert.equal(data.chores[0].emoji, '🦊');
  assert.equal(data.chores[0].autoEmoji, '👕');
  assert.equal(data.pool[0].autoEmoji, '🗑️');
});

test('retains cached matches until the title changes, including when an override exists', () => {
  const chore = { title: 'Laundry', emoji: '🦊', autoEmoji: 'cached', autoEmojiTitle: 'Laundry' };
  cacheChoreEmoji(chore);
  assert.equal(chore.autoEmoji, 'cached');
  chore.title = 'Vacuum';
  cacheChoreEmoji(chore);
  assert.equal(chore.emoji, '🦊');
  assert.equal(chore.autoEmoji, '🧹');
  assert.equal(chore.autoEmojiTitle, 'Vacuum');
});
