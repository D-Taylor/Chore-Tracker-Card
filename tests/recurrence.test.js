import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const elements = new Map();
const OriginalCard = class {};
const OriginalEditor = class {};
elements.set('chore-tracker-card', OriginalCard);
elements.set('chore-tracker-card-editor', OriginalEditor);
globalThis.customElements = {
  get: name => elements.get(name),
  define: (name, element) => elements.set(name, element),
};
globalThis.window = {};

const { outputFiles } = await build({
  entryPoints: ['src/chore-tracker-lite-card.js'], bundle: true, write: false, format: 'esm',
  plugins: [{
    name: 'browser-stubs',
    setup(builder) {
      builder.onResolve({ filter: /^(lit|emoji-mart|@emoji-mart\/data.*)$/ }, args =>
        ({ path: args.path, namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({
        contents: args.path === 'lit'
          ? 'export class LitElement { connectedCallback() {} disconnectedCallback() {} } export const html = (strings, ...values) => ({strings, values}), css = strings => strings.join(""), nothing = null;'
          : args.path === 'emoji-mart' ? 'export class Picker { constructor(options) { globalThis.pickerOptions = options; } }' : 'export default {};',
      }));
    },
  }],
});
await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const Card = elements.get('chore-tracker-lite-card');

test('Lite uses its own card, sensor, and service namespace alongside the original', async () => {
  assert.equal(elements.get('chore-tracker-card'), OriginalCard);
  assert.equal(elements.get('chore-tracker-card-editor'), OriginalEditor);
  assert.ok(Card);
  assert.ok(elements.get('chore-tracker-lite-card-editor'));
  const card = Object.create(Card.prototype);
  const calls = [];
  card._hass = {
    states: { 'sensor.chore_tracker_data': { state: '0', attributes: { due_chore_ids: [] } } },
    callService: async (...args) => { calls.push(args); },
  };
  assert.equal(card._data, null);
  card._hass.states['sensor.chore_tracker_lite_data'] = {
    state: '0', attributes: { due_chore_ids: [], members: [], chores: [] },
  };
  assert.ok(card._data);
  await card._callService('toggle_chore', { chore_id: 'c', member_id: 'm' });
  assert.deepEqual(calls, [['chore_tracker_lite', 'toggle_chore', { chore_id: 'c', member_id: 'm' }]]);
});

test('numeric admin passwords work without changing empty-password behavior', () => {
  const card = Object.create(Card.prototype);
  card._config = { admin_password: 1234 };
  card._uiState = {};
  card.requestUpdate = () => {};
  card.shadowRoot = { getElementById: () => ({ value: '1234' }) };
  card._adminLogin();
  assert.equal(card._uiState.adminUnlocked, true);
  card._config.admin_password = '';
  card._uiState.adminUnlocked = false;
  card._uiState.adminTab = 'chores';
  card._renderAdminLogin = () => 'login';
  card._renderAdminChores = () => null;
  assert.notEqual(card._renderAdmin(), 'login');
});

test('admin deep links open chores and remove their parameter; listener is cleaned up', () => {
  const card = Object.create(Card.prototype);
  card._uiState = {};
  card.requestUpdate = () => {};
  let listener;
  globalThis.window = {
    location: { href: 'https://example.test/lovelace/home?x=2&chore_admin=1&chore_tracker_lite_admin=1#test' },
    addEventListener: (type, fn) => { assert.equal(type, 'location-changed'); listener = fn; },
    removeEventListener: (type, fn) => { assert.equal(fn, listener); listener = null; },
  };
  globalThis.history = { state: {}, replaceState: (state, title, url) => { globalThis.replacedUrl = url; } };
  card.connectedCallback();
  assert.equal(card._uiState.view, 'admin');
  assert.equal(card._uiState.adminTab, 'chores');
  assert.equal(globalThis.replacedUrl, '/lovelace/home?x=2&chore_admin=1#test');
  card._uiState.view = 'main';
  listener();
  assert.equal(card._uiState.view, 'admin');
  card.disconnectedCallback();
  assert.equal(listener, null);
});

test('reset sends selected members to the integration and closes only on success', async () => {
  const card = Object.create(Card.prototype);
  card._uiState = { resettingChore: 'c', resetSelected: ['a', 'b'] };
  card.requestUpdate = () => {};
  let call;
  card._callService = async (service, data) => { call = { service, data }; return false; };
  await card._resetChoreForMembers('c', ['a', 'b']);
  assert.deepEqual(call, { service: 'reset_chore', data: { chore_id: 'c', member_ids: ['a', 'b'] } });
  assert.equal(card._uiState.resettingChore, 'c');
  card._callService = async () => true;
  await card._resetChoreForMembers('c', ['a', 'b']);
  assert.equal(card._uiState.resettingChore, null);
});

test('dashboard configuration data and approval settings are not imported', () => {
  const card = Object.create(Card.prototype);
  card._uiState = {};
  card.requestUpdate = () => {};
  const calls = [];
  card.setConfig({ title: 'No import test', data: { members: [{ id: 'm' }] }, require_approval: true });
  card.hass = {
    states: { 'sensor.chore_tracker_lite_data': { state: '0', attributes: {
      due_chore_ids: [], members: [], chores: [], settings: { require_approval: false },
    } } },
    callService: async (...args) => { calls.push(args); },
  };
  assert.deepEqual(card._data.members, []);
  assert.equal(card._data.settings.require_approval, false);
  assert.deepEqual(calls, []);
});

function setup(chore = {}) {
  const card = Object.create(Card.prototype);
  const data = {
    today: '2025-03-08',
    chores: [{ id: 'c', title: 'Original', assignedTo: ['m'], ...chore }],
    members: [{ id: 'm', name: 'Member' }],
    settings: {}, dueChoreIds: ['c'],
  };
  Object.defineProperty(card, '_data', { value: data });
  card._config = {};
  card._uiState = { editingChore: 'c' };
  card.requestUpdate = () => {};
  card._editChoreDraft = card._makeChoreDraft(data.chores[0]);
  return { card, data };
}

function renderedTemplates(value) {
  if (Array.isArray(value)) return value.flatMap(renderedTemplates);
  if (!value || !Array.isArray(value.strings)) return [];
  return [value, ...value.values.flatMap(renderedTemplates)];
}

test('pending chores retain the original hourglass and approval icon controls', () => {
  const { card, data } = setup({
    emoji: '🧹', requireApproval: true, memberStates: { m: { pending: true } },
  });
  data.members[0].avatar = '👤';
  card._uiState.editingChore = null;
  const calls = [];
  card._callService = (service, payload) => calls.push({ service, payload });

  const panel = renderedTemplates(card._renderMemberPanel('m'));
  const checkbox = panel.find(part => part.strings.join('').includes('class="chore-check'));
  assert.ok(checkbox.values.includes('⏳'));
  assert.ok(!panel.some(part => part.strings.join('').includes('pending-label')));

  const admin = renderedTemplates(card._renderAdminChores());
  const row = admin.find(part => part.strings.join('').includes('class="admin-item pending-item"'));
  assert.ok(row);
  assert.match(row.strings.join(''), /class="icon-btn approve"/);
  assert.match(row.strings.join(''), /class="icon-btn reject"/);
  assert.ok(row.values.includes('🧹'));
  assert.ok(row.values.includes('👤'));
  row.strings.forEach((part, index) => {
    if (part.endsWith('@click=')) row.values[index]();
  });
  assert.deepEqual(calls, [
    { service: 'approve_chore', payload: { chore_id: 'c', member_id: 'm' } },
    { service: 'reject_chore', payload: { chore_id: 'c', member_id: 'm' } },
  ]);
  data.chores[0].memberStates.m.pending = false;
  assert.ok(renderedTemplates(card._renderAdminChores())
    .some(part => part.strings.join('').includes('pending-empty')));
  assert.doesNotMatch(Card.styles, /\.pending-item\s*\{/);
});

test('reset opens the original avatar popup without replacing the chore list', () => {
  const { card, data } = setup({
    emoji: '🧹', assignedTo: ['m', 'other'], memberStates: { m: { pending: true } },
  });
  data.members[0].avatar = '👤';
  data.members.push({ id: 'other', name: 'Other' });
  Object.assign(card._uiState, {
    view: 'admin', adminUnlocked: true, adminTab: 'chores',
    editingChore: null, resettingChore: 'c', resetSelected: [],
  });
  const templates = renderedTemplates(card._renderAdmin());
  assert.ok(templates.some(part => part.strings.join('').includes('class="chore-order-list"')));
  const overlay = templates.find(part => part.strings.join('').includes('class="modal-overlay"'));
  const rows = templates.filter(part => part.strings.join('').includes('class="modal-member-btn reset-row'));
  assert.ok(overlay);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].values.includes('👤'));
  const toggle = rows[0].strings.findIndex(part => part.endsWith('@change='));
  rows[0].values[toggle]();
  assert.deepEqual(card._uiState.resetSelected, ['m']);
  const selected = renderedTemplates(card._renderResetModal())
    .find(part => part.strings.join('').includes('class="modal-member-btn reset-row'));
  assert.ok(selected.values.includes('selected'));
  overlay.values[0]();
  assert.equal(card._uiState.resettingChore, null);
});

function change(card, id, value, checked) {
  card._updateChoreDraft({ target: { id, value, checked } });
}

async function save(card, extra = {}) {
  const draft = card._editChoreDraft;
  const inputs = {
    'ec-title': { value: draft.title }, 'ec-emoji': { value: draft.emoji },
    'ec-recurrence': { value: draft.recurrence },
    'ec-require-approval': { checked: draft.requireApproval },
    'ec-start': { value: draft.start },
    'ec-mdate': { value: String(draft.monthlyDate) },
    'ec-mweekday': { value: String(draft.monthlyWeekday) },
    ...extra,
  };
  for (const day of draft.recurrenceDays) inputs[`ec-day-${day}`] = { checked: true };
  card._getInput = id => inputs[id];
  card.shadowRoot = { querySelectorAll: () => draft.assignedTo.map(id => ({ id: `assign-${id}`, checked: true })) };
  let call;
  card._callService = async (service, data) => { call = { service, data }; return true; };
  await card._saveChore('c');
  return call;
}

test('a blank emoji is picked from the title on save, and unsaved matches show in the edit form', async () => {
  const { card } = setup({ title: 'Laundry' });
  assert.equal(card._editChoreDraft.emoji, '👕');
  change(card, 'ec-emoji', ' ');
  change(card, 'ec-title', 'Vacuum');
  assert.equal((await save(card)).data.emoji, '🧹');
});

test('due list is authoritative, independent of recurrence and member assignment', () => {
  const { card, data } = setup({ recurrence: 'weekly', recurrenceDays: [0] });
  data.chores.push({ id: 'other', assignedTo: ['m'], recurrence: 'daily' });
  data.chores.push({ id: 'unassigned', assignedTo: [], recurrence: 'none' });
  data.dueChoreIds.push('unassigned');
  assert.deepEqual(card._memberChoresToday('m').map(c => c.id), ['c']);
  data.dueChoreIds = ['other'];
  assert.deepEqual(card._memberChoresToday('m').map(c => c.id), ['other']);
});

test('missing integration due data is not treated as an empty chore list', () => {
  const card = Object.create(Card.prototype);
  card._hass = { states: { 'sensor.chore_tracker_lite_data': { state: '1', attributes: {} } } };
  assert.equal(card._data, null);
});

test('completed one-off chores archived for a member stay hidden from that member', () => {
  const { card, data } = setup({ memberStates: { m: { archived: true } } });
  assert.deepEqual(card._memberChoresToday('m'), []);
  data.chores[0].memberStates.m.archived = false;
  assert.deepEqual(card._memberChoresToday('m').map(chore => chore.id), ['c']);
});

test('biweekly choices use server today and UTC through DST; unchanged anchors survive edits', async () => {
  const { card } = setup({ recurrence: 'biweekly', recurrenceStart: '2024-03-09' });
  assert.equal(card._editChoreDraft.start, '2025-03-08');
  change(card, 'ec-title', 'Edited');
  change(card, 'ec-bday', '0');
  assert.equal(card._editChoreDraft.start, '2025-03-09');
  change(card, 'ec-bday', '6');
  change(card, 'ec-start', '2025-03-08');
  const { data } = await save(card);
  assert.equal(data.recurrence_start, '2024-03-09');
  assert.equal(data.title, 'Edited');
});

test('biweekly changed pattern uses selected date; future anchors remain untouched', async () => {
  let { card } = setup({ recurrence: 'biweekly', recurrenceStart: '2024-03-09' });
  change(card, 'ec-start', '2025-03-15');
  assert.equal((await save(card)).data.recurrence_start, '2025-03-15');
  ({ card } = setup({ recurrence: 'biweekly', recurrenceStart: '2026-03-07' }));
  assert.equal(card._editChoreDraft.start, '2026-03-07');
  assert.equal((await save(card)).data.recurrence_start, '2026-03-07');
});

test('switching a different schedule to biweekly does not reuse an old anchor', async () => {
  const { card } = setup({ recurrence: 'daily', recurrenceStart: '2024-03-09' });
  change(card, 'ec-recurrence', 'biweekly');
  assert.equal((await save(card)).data.recurrence_start, '2025-03-08');
});

test('form draft survives switching recurrence and monthly modes, and submits valid monthly values', async () => {
  const { card } = setup({ recurrence: 'weekly', recurrenceDays: [1], requireApproval: true });
  change(card, 'ec-title', 'Changed');
  change(card, 'ec-emoji', '🧹');
  change(card, 'assign-m', '', false);
  change(card, 'ec-day-3', '', true);
  change(card, 'ec-recurrence', 'monthly');
  change(card, 'ec-mdate', '31');
  change(card, 'ec-mweek', '5');
  change(card, 'ec-mweekday', '0');
  change(card, 'ec-mweek', '0');
  assert.equal(card._editChoreDraft.monthlyDate, '31');
  change(card, 'ec-mweek', '5');
  card._renderAdminChores();
  const { data } = await save(card);
  assert.deepEqual(data, {
    chore_id: 'c', title: 'Changed', emoji: '🧹', recurrence: 'monthly',
    assigned_to: [], require_approval: true, monthly_week: 5, monthly_day: 0,
  });
});

test('monthly day of month is clamped and weekly day selections survive mode changes', async () => {
  let { card } = setup({ recurrence: 'monthly', monthlyWeek: 0, monthlyDay: 31 });
  change(card, 'ec-mdate', '99');
  assert.equal((await save(card)).data.monthly_day, 31);
  ({ card } = setup({ recurrence: 'weekly', recurrenceDays: [1] }));
  change(card, 'ec-day-3', '', true);
  change(card, 'ec-recurrence', 'daily');
  change(card, 'ec-recurrence', 'weekly');
  assert.deepEqual((await save(card)).data.recurrence_days, [1, 3]);
});

test('card labels, dates, and emoji picker stay English for non-English settings', () => {
  const { card } = setup({ recurrence: 'biweekly', recurrenceStart: '2025-03-08' });
  card._config.language = 'fr';
  card._hass = { language: 'de', locale: { language: 'es' } };
  assert.equal(card._recurLabel({ recurrence: 'monthly', monthlyWeek: 2, monthlyDay: 1 }), '🔁 Second Mon');

  const parts = renderedTemplates(card._renderAdminChores());
  const values = parts.flatMap(part => part.values);
  assert.ok(values.includes('Edit Chore'));
  assert.ok(values.includes('Sat, Mar 8'));

  const container = {
    hidden: true,
    firstChild: null,
    appendChild(child) { this.firstChild = child; },
  };
  const button = {
    closest: () => ({ querySelector: () => container }),
    setAttribute() {},
  };
  const field = renderedTemplates(card._renderAdminChores())
    .find(part => part.strings.join('').includes('class="emoji-field"'));
  field.values[field.strings.findIndex(part => part.endsWith('@click='))]({ currentTarget: button });
  assert.equal(globalThis.pickerOptions.locale, 'en');
  const input = {};
  card._getInput = () => input;
  button.focus = () => {};
  globalThis.pickerOptions.onEmojiSelect({ native: '🦊' });
  assert.equal(input.value, '🦊');
  assert.equal(card._editChoreDraft.emoji, '🦊');

  const Editor = elements.get('chore-tracker-lite-card-editor');
  const editor = Object.create(Editor.prototype);
  editor._config = { language: 'fr' };
  assert.doesNotMatch(editor.render().strings.join(''), /Language|cfg-language/);
});
