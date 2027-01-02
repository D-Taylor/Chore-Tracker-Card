// Chore Tracker Lite for Home Assistant — plain checklist, backed entirely
// by the Chore Tracker Lite integration (sensor.chore_tracker_lite_data + services).
import { LitElement, html, css, nothing } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { choreEmoji, emojiInput, getChoreEmoji } from './chore-emojis.js';

const CARD_VERSION = '1.0.0';
console.info(
  `%c CHORE-TRACKER-LITE %c v${CARD_VERSION} `,
  'color: white; background: #003366; font-weight: 700;',
  'color: #003366; background: #4FC3F7; font-weight: 700;'
);

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHLY_WEEKS = ['Day of Month', 'First', 'Second', 'Third', 'Fourth', 'Last'];

// The only data source. Its attributes carry the whole dataset; services are
// the only way to change it. No dashboard-config or localStorage writes.
const INTEGRATION_ENTITY = 'sensor.chore_tracker_lite_data';

const DEFAULT_CONFIG = {
  title: 'Chore Tracker Lite',
  admin_password: '1234',
};

// Transient, UI-only state (active tab, admin unlock, edit forms…) kept per
// card instance so it survives re-renders, but never written to storage or
// saved back into the chore data.
const UI_STATE = new Map();

// Up to this many member tabs get the roomy full-width layout.
const WIDE_TAB_LIMIT = 4;

function todayFallback() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function utcDate(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key || '')) return null;
  const date = new Date(`${key}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== key ? null : date;
}

function biweeklyChoices(today, day) {
  const date = utcDate(today) || utcDate(todayFallback());
  date.setUTCDate(date.getUTCDate() + (day - date.getUTCDay() + 7) % 7);
  return [0, 7].map(offset => new Date(date.getTime() + offset * 86400000).toISOString().slice(0, 10));
}

function sameBiweeklyPattern(anchor, picked) {
  const oldDate = utcDate(anchor);
  const newDate = utcDate(picked);
  return !!oldDate && !!newDate && (newDate - oldDate) % (14 * 86400000) === 0;
}

function findScrollContainer(el) {
  let node = el;
  while (node) {
    if (node instanceof Element && node.scrollHeight > node.clientHeight + 4) {
      const overflowY = getComputedStyle(node).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll') return node;
    }
    node = node.parentElement || node.getRootNode()?.host || null;
  }
  return document.scrollingElement || document.documentElement;
}

class ChoreTrackerLiteCard extends LitElement {
  constructor() {
    super();
    this._uiState = {
      view: 'main',        // main | admin
      activeTab: null,      // member id
      adminUnlocked: false,
      adminTab: 'chores',   // chores | members
      editingChore: null,
      editingMember: null,
      confirmKey: null,
      resettingChore: null,
      resetSelected: [],
      expandedMember: null,
      schedule: null,         // open panel in a member's week
    };
    this._toast = '';
    this._editChoreDraft = null;
    this._optimistic = null;     // {choreId, memberId, completed} instant-feedback patch
  }

  set hass(hass) {
    this._hass = hass;
    const entity = this._entity();
    if (entity && entity !== this._lastEntity) {
      this._lastEntity = entity;
      this._optimistic = null; // real data arrived — stop overriding it
    }
    this.requestUpdate();
  }

  get hass() {
    return this._hass;
  }

  setConfig(config) {
    this._config = { ...DEFAULT_CONFIG, ...config };
    // Adopt UI state from a previous element for this card (HA can
    // re-create card elements, e.g. after a dashboard edit).
    const key = this._config.title || 'default';
    if (UI_STATE.has(key)) this._uiState = UI_STATE.get(key);
    else UI_STATE.set(key, this._uiState);
    this.requestUpdate();
  }

  connectedCallback() {
    super.connectedCallback();
    this._onLocation = this._onLocation || (() => this._applyDeepLink());
    window.addEventListener('location-changed', this._onLocation);
    this._applyDeepLink();
  }

  disconnectedCallback() {
    this._endChoreDrag(false);
    window.removeEventListener('location-changed', this._onLocation);
    super.disconnectedCallback();
  }

  _applyDeepLink() {
    const url = new URL(window.location.href);
    if (url.searchParams.get('chore_tracker_lite_admin') !== '1') return;
    url.searchParams.delete('chore_tracker_lite_admin');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    this._setState({ view: 'admin', adminTab: 'chores', editingChore: null, editingMember: null });
  }

  _entity() {
    return this._hass?.states?.[INTEGRATION_ENTITY] || null;
  }

  // Fresh data read on every render, cloned so the optimistic patch never
  // mutates the entity object hass gave us.
  get _data() {
    const entity = this._entity();
    if (!entity || entity.state === 'unavailable' || entity.state === 'unknown') return null;
    const a = entity.attributes || {};
    if (!Array.isArray(a.due_chore_ids)) return null;
    const data = {
      members: JSON.parse(JSON.stringify(a.members || [])),
      chores: JSON.parse(JSON.stringify(a.chores || [])),
      settings: a.settings || {},
      today: a.today || todayFallback(),
      dueChoreIds: a.due_chore_ids,
      dueByMember: a.due_by_member,
      week: a.week || [],
    };
    if (this._optimistic) {
      const chore = data.chores.find(c => c.id === this._optimistic.choreId);
      if (chore) {
        chore.memberStates = chore.memberStates || {};
        chore.memberStates[this._optimistic.memberId] = {
          ...chore.memberStates[this._optimistic.memberId],
          completed: this._optimistic.completed,
        };
      }
    }
    return data;
  }

  _recurLabel(c) {
    if (c.recurrence === 'daily') return '🔁 Daily';
    if (c.recurrence === 'weekdays') return '🔁 Weekdays';
    if (c.recurrence === 'weekly') {
      return `🔁 ${(c.recurrenceDays || []).map(d => DAYS[d]).join(', ') || 'Weekly'}`;
    }
    if (c.recurrence === 'biweekly') {
      const next = utcDate(c.recurrenceStart);
      const today = utcDate(this._data.today);
      if (!next || !today) return '🔁 Every 2 weeks';
      while (next < today) next.setUTCDate(next.getUTCDate() + 14);
      return `🔁 Every 2 weeks, next ${next.toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
    }
    if (c.recurrence === 'monthly') {
      return c.monthlyWeek
        ? `🔁 ${MONTHLY_WEEKS[c.monthlyWeek]} ${DAYS[c.monthlyDay]}`
        : `🔁 Monthly: ${c.monthlyDay}`;
    }
    return '';
  }

  _setState(patch) {
    Object.assign(this._uiState, patch);
    this.requestUpdate();
  }

  _showToast(message) {
    this._toast = message;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { this._toast = ''; this.requestUpdate(); }, 4000);
    this.requestUpdate();
  }

  async _callService(service, data, showReason = false) {
    try {
      await this.hass.callService('chore_tracker_lite', service, data);
      return true;
    } catch (err) {
      this._showToast((showReason && err?.message) || 'Something went wrong — please try again.');
      return false;
    }
  }

  _choreMemberIds(chore) {
    const ids = new Set(chore.assignedTo || []);
    (chore.exceptions || []).forEach(e => { if (e.to) ids.add(e.memberId); });
    return [...ids];
  }

  // Mirrors can_reschedule in the integration's logic.py.
  _canReschedule(chore, memberId) {
    const assigned = chore.assignedTo || [];
    const repeats = id => (chore.schedules?.[id]?.recurrence || 'none') !== 'none';
    if (assigned.includes(memberId)) return repeats(memberId);
    return !assigned.length || assigned.some(repeats);
  }

  _memberChoresAll(memberId) {
    return (this._data.chores || []).filter(c =>
      this._choreMemberIds(c).includes(memberId) && !c.memberStates?.[memberId]?.archived);
  }

  _memberChoresToday(memberId) {
    const { dueByMember, dueChoreIds } = this._data;
    const due = new Set(dueByMember ? dueByMember[memberId] : dueChoreIds);
    return this._memberChoresAll(memberId).filter(c => due.has(c.id));
  }

  // ─── RENDER ──────────────────────────────────────────────────────────────

  render() {
    if (!this._config) return nothing;
    if (!this._data) {
      return html`
        <ha-card>
          <div class="header"><span class="header-title">${this._config.title || 'Chore Tracker Lite'}</span></div>
          <div class="empty">Waiting for the Chore Tracker Lite integration…</div>
        </ha-card>
      `;
    }

    if (!this._uiState.activeTab || !this._data.members.some(m => m.id === this._uiState.activeTab)) {
      this._uiState.activeTab = (this._data.members[0] || {}).id || null;
    }

    return html`
      <ha-card>
        ${this._uiState.view === 'admin' ? this._renderAdmin() : this._renderMain()}
        ${this._toast ? html`<div class="toast">${this._toast}</div>` : nothing}
      </ha-card>
    `;
  }

  _renderMain() {
    const members = this._data.members || [];
    const activeTab = this._uiState.activeTab;
    const wide = members.length <= WIDE_TAB_LIMIT;

    return html`
      <div class="header">
        <span class="header-title">${this._config.title || 'Chore Tracker Lite'}</span>
        <button class="icon-btn" title="Admin Console"
          @click=${() => this._setState({ view: 'admin', editingChore: null, editingMember: null })}>⚙️</button>
      </div>
      <div class="tab-bar ${wide ? 'wide' : ''}">
        ${members.map(m => {
      const chores = this._memberChoresToday(m.id);
      const done = chores.filter(c => c.memberStates?.[m.id]?.completed && !c.memberStates?.[m.id]?.pending).length;
      const total = chores.length;
      const allDone = total > 0 && done === total;
      const pct = total ? Math.round((done / total) * 100) : 0;
      return html`
            <button class="member-tab ${activeTab === m.id ? 'active' : ''}"
              @click=${() => this._setState({ activeTab: m.id })}>
              <span class="tab-avatar ${allDone ? 'done' : ''}">${m.avatar || m.name[0].toUpperCase()}</span>
              ${wide ? html`
                <span class="tab-info">
                  <span class="tab-name">${m.name}</span>
                  <span class="tab-progress-row">
                    <span class="tab-progress ${allDone ? 'done' : ''}"><span style="width:${pct}%"></span></span>
                    <span class="tab-count">${done}/${total}</span>
                  </span>
                </span>
              ` : html`
                <span class="tab-name">${m.name}</span>
                ${total > 0 ? html`<span class="tab-badge ${allDone ? 'badge-done' : ''}">${done}/${total}</span>` : nothing}
              `}
            </button>
          `;
    })}
      </div>
      <div class="tab-content">
        ${this._renderMemberPanel(activeTab)}
      </div>
    `;
  }

  _renderMemberPanel(memberId) {
    const m = (this._data.members || []).find(x => x.id === memberId);
    if (!m) return html`<div class="empty">Member not found.</div>`;

    const chores = this._memberChoresToday(m.id);

    return html`
      <div class="chores-list">
        ${chores.length ? chores.map(c => {
      const pending = !!c.memberStates?.[m.id]?.pending;
      const completed = !!c.memberStates?.[m.id]?.completed && !pending;
      return html`
          <div class="chore-item ${pending ? 'pending' : completed ? 'completed' : ''}">
            <button class="chore-check ${pending ? 'pending' : completed ? 'checked' : ''}"
              aria-label=${pending ? "Cancel approval request" : completed ? "Mark incomplete" : "Mark complete"}
              @click=${() => this._toggleChore(c.id, m.id)}>${pending ? '⏳' : completed ? '✔' : ''}</button>
            <span class="chore-emoji">${choreEmoji(c)}</span>
            <div class="chore-body"><span class="chore-title">${c.title}</span></div>
          </div>
        `;
    }) : html`<div class="empty">${this._memberChoresAll(m.id).length
      ? "🎉 Nothing due today!"
      : "No chores assigned yet!"}</div>`}
      </div>
    `;
  }

  async _toggleChore(choreId, memberId) {
    const data = this._data;
    const chore = (data.chores || []).find(c => c.id === choreId);
    const was = !!chore?.memberStates?.[memberId]?.completed;
    const needsApproval = data.settings.require_approval || chore?.requireApproval || chore?.memberStates?.[memberId]?.pending;
    this._optimistic = needsApproval ? null : { choreId, memberId, completed: !was };
    this.requestUpdate();
    const ok = await this._callService('toggle_chore', { chore_id: choreId, member_id: memberId });
    if (!ok) this._optimistic = null;
    this.requestUpdate();
  }

  _startChoreDrag(e, id) {
    if (!e.isPrimary || e.button !== 0 || this._choreDrag) return;
    const handle = e.currentTarget;
    const list = handle.closest('.chore-order-list');
    this._choreDrag = {
      id, pointerId: e.pointerId, handle, list,
      scroller: findScrollContainer(this), startX: e.clientX, startY: e.clientY,
      x: e.clientX, y: e.clientY, active: false, target: null, frame: null,
    };
    handle.setPointerCapture(e.pointerId);
  }

  _moveChoreDrag(e) {
    const drag = this._choreDrag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 5) {
      drag.active = true;
      drag.handle.closest('.chore-order-item').classList.add('dragging');
      this._updateChoreDrag();
    }
  }

  _updateChoreDrag() {
    const drag = this._choreDrag;
    if (!drag?.active) return;
    this._updateChoreDropTarget(drag);

    const scroller = drag.scroller;
    const viewport = scroller === document.scrollingElement || scroller === document.documentElement;
    const rect = viewport ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
    const top = Math.max(0, rect.top);
    const bottom = Math.min(window.innerHeight, rect.bottom);
    if (drag.target && drag.y >= top && drag.y <= bottom) {
      if (drag.y < top + 48) scroller.scrollTop -= 12;
      else if (drag.y > bottom - 48) scroller.scrollTop += 12;
    }
    drag.frame = requestAnimationFrame(() => this._updateChoreDrag());
  }

  _updateChoreDropTarget(drag) {
    const rows = [...drag.list.querySelectorAll('.chore-order-item')];
    rows.forEach(row => row.classList.remove('drop-before', 'drop-after'));
    drag.target = null;
    const bounds = drag.list.getBoundingClientRect();
    if (drag.x >= bounds.left && drag.x <= bounds.right &&
      drag.y >= bounds.top - 24 && drag.y <= bounds.bottom + 24) {
      const candidates = rows.filter(row => row.dataset.choreId !== String(drag.id));
      const next = candidates.find(row => {
        const rect = row.getBoundingClientRect();
        return drag.y < rect.top + rect.height / 2;
      });
      const row = next || candidates[candidates.length - 1];
      if (row) {
        row.classList.add(next ? 'drop-before' : 'drop-after');
        drag.target = { id: row.dataset.choreId, before: !!next };
      }
    }
  }

  async _endChoreDrag(commit, e) {
    const drag = this._choreDrag;
    if (!drag || (e && e.pointerId !== drag.pointerId)) return;
    if (commit && e && drag.active) {
      drag.x = e.clientX;
      drag.y = e.clientY;
      this._updateChoreDropTarget(drag);
    }
    this._choreDrag = null;
    if (drag.frame !== null) cancelAnimationFrame(drag.frame);
    drag.list.querySelectorAll('.chore-order-item').forEach(row =>
      row.classList.remove('dragging', 'drop-before', 'drop-after'));
    if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
    if (!commit || !drag.active || !drag.target) return;

    const chores = this._data?.chores || [];
    const from = chores.findIndex(chore => String(chore.id) === String(drag.id));
    const target = chores.findIndex(chore => String(chore.id) === drag.target.id);
    if (from < 0 || target < 0) return;
    let targetIndex = target + (drag.target.before ? 0 : 1);
    if (from < targetIndex) targetIndex--;
    if (from === targetIndex) return;

    await this._callService('reorder_chore', { chore_id: drag.id, target_index: targetIndex });
  }

  // ─── ADMIN ───────────────────────────────────────────────────────────────

  _renderAdmin() {
    const password = String(this._config.admin_password ?? '1234');
    if (!this._uiState.adminUnlocked && password !== '') return this._renderAdminLogin();
    const tab = this._uiState.adminTab;
    return html`
      <div class="header">
        <span class="header-title">Admin Console</span>
        <button class="icon-btn" title=${password === '' ? "Close" : 'Lock'}
          @click=${() => this._setState({ view: 'main', adminUnlocked: false, resettingChore: null })}>${password === '' ? '✕' : '🔒'}</button>
      </div>
      <div class="tab-bar admin-tabs">
        ${['chores', 'members'].map(t => html`
          <button class="member-tab ${tab === t ? 'active' : ''}"
            @click=${() => this._setState({ adminTab: t, editingChore: null, editingMember: null, resettingChore: null })}>
            ${t === 'chores' ? "Chores" : "Members"}
          </button>
        `)}
      </div>
      <div class="tab-content">
        ${tab === 'chores' ? this._renderAdminChores() : this._renderAdminMembers()}
      </div>
      ${this._uiState.resettingChore ? this._renderResetModal() : nothing}
    `;
  }

  _renderResetModal() {
    const chore = (this._data.chores || []).find(c => c.id === this._uiState.resettingChore);
    if (!chore) return nothing;
    const resettable = this._choreMemberIds(chore)
      .map(id => (this._data.members || []).find(m => m.id === id))
      .filter(m => m && (chore.memberStates?.[m.id]?.completed || chore.memberStates?.[m.id]?.pending));
    const selected = (this._uiState.resetSelected || []).filter(id => resettable.some(m => m.id === id));
    const close = () => this._setState({ resettingChore: null, resetSelected: [] });
    const toggle = id => this._setState({
      resetSelected: selected.includes(id)
        ? selected.filter(value => value !== id) : [...selected, id]
    });

    return html`
      <div class="modal-overlay" @click=${close}>
        <div class="modal" @click=${e => e.stopPropagation()}>
          <div class="modal-title">🔄 Reset completion: ${choreEmoji(chore)} ${chore.title}</div>
          <div class="modal-subtitle">${resettable.length ? "Select who to reset for this chore:" : "No one has completed or requested this chore, so there is nothing to reset."}</div>
          <div class="modal-members">
            ${resettable.map(m => html`
              <label class="modal-member-btn reset-row ${selected.includes(m.id) ? 'selected' : ''}">
                <input type="checkbox" .checked=${selected.includes(m.id)} @change=${() => toggle(m.id)} />
                <span class="modal-avatar">${m.avatar || m.name[0].toUpperCase()}</span>
                <span class="modal-member-name">${m.name}</span>
              </label>
            `)}
          </div>
          <div class="form-actions">
            <button class="danger-btn" ?disabled=${!selected.length}
              @click=${() => this._resetChoreForMembers(chore.id, selected)}>Reset selected (${selected.length})</button>
            <button class="secondary-btn" @click=${close}>Close</button>
          </div>
        </div>
      </div>
    `;
  }

  _renderAdminLogin() {
    return html`
      <div class="header">
        <button class="back-btn" @click=${() => this._setState({ view: 'main' })}>← Back</button>
        <span class="header-title">Admin Console</span>
      </div>
      <div class="admin-login">
        <div class="login-icon">🔐</div>
        <div class="login-title">Enter Admin Password</div>
        <input class="admin-input" id="admin-password" type="password" placeholder="Password"
          @keydown=${e => { if (e.key === 'Enter') this._adminLogin(); }} />
        <div class="login-error">${this._loginError}</div>
        <button class="primary-btn" @click=${() => this._adminLogin()}>Unlock</button>
      </div>
    `;
  }

  _adminLogin() {
    const input = this.shadowRoot.getElementById('admin-password');
    if (input?.value === String(this._config.admin_password ?? '1234')) {
      this._loginError = '';
      this._setState({ adminUnlocked: true });
    } else {
      this._loginError = "Incorrect password.";
      this.requestUpdate();
    }
  }

  // Two-tap confirmation for destructive actions: first tap arms the button
  // (turns red / shows "Confirm?"), second tap within 3s executes.
  _confirmThen(key, fn) {
    if (this._uiState.confirmKey === key) {
      this._uiState.confirmKey = null;
      clearTimeout(this._confirmTimer);
      fn();
      return;
    }
    this._uiState.confirmKey = key;
    clearTimeout(this._confirmTimer);
    this._confirmTimer = setTimeout(() => {
      this._uiState.confirmKey = null;
      this.requestUpdate();
    }, 3000);
    this.requestUpdate();
  }

  _dangerBtn(key, label, fn) {
    const armed = this._uiState.confirmKey === key;
    return html`
      <button class="danger-btn ${armed ? 'armed' : ''}" @click=${() => this._confirmThen(key, fn)}>
        ${armed ? "Confirm?" : label}
      </button>
    `;
  }

  _getInput(id) {
    return this.shadowRoot.getElementById(id);
  }

  _startEditChore(id) {
    this._editChoreDraft = null;
    this._setState({ editingChore: id });
  }

  _cancelEdit() {
    this._editChoreDraft = null;
    this._setState({ editingChore: null, editingMember: null });
  }

  _makeChoreDraft(chore) {
    const assignedTo = [...(chore.assignedTo || [])];
    return {
      title: chore.title || '', emoji: chore.title ? choreEmoji(chore) : '',
      assignedTo,
      schedules: Object.fromEntries(
        assignedTo.map(id => [id, this._makeScheduleDraft(chore.schedules?.[id] || {})])),
      requireApproval: !!chore.requireApproval,
    };
  }

  _makeScheduleDraft(schedule) {
    const anchor = schedule.recurrence === 'biweekly' ? schedule.recurrenceStart || '' : '';
    const biweekDay = utcDate(anchor)?.getUTCDay() ?? 6;
    const choices = biweeklyChoices(this._data.today, biweekDay);
    return {
      rev: 0, // bumped to rebuild the editor's inputs after a copy
      recurrence: schedule.recurrence || 'none',
      recurrenceDays: [...(schedule.recurrenceDays || [])],
      anchor, anchorChanged: false, biweekDay,
      start: anchor > this._data.today
        ? anchor : choices.find(date => sameBiweeklyPattern(anchor, date)) || choices[0],
      monthlyWeek: Number(schedule.monthlyWeek || 0),
      monthlyDate: schedule.monthlyWeek ? 1 : (schedule.monthlyDay ?? 1),
      monthlyWeekday: schedule.monthlyWeek ? (schedule.monthlyDay ?? 6) : 6,
    };
  }

  _copySchedule(schedule) {
    return { ...schedule, recurrenceDays: [...schedule.recurrenceDays] };
  }

  _updateChoreDraft(event) {
    const draft = this._editChoreDraft;
    const target = event.target;
    const id = target.id || '';
    const { member, field } = target.dataset;
    if (id === 'ec-title') draft.title = target.value;
    else if (id === 'ec-emoji') draft.emoji = target.value;
    else if (id === 'ec-require-approval') draft.requireApproval = target.checked;
    else if (id.startsWith('assign-')) {
      const assigned = id.slice(7);
      draft.assignedTo = draft.assignedTo.filter(value => String(value) !== assigned);
      if (target.checked) {
        const template = draft.schedules[draft.assignedTo[0]];
        draft.schedules[assigned] ||= template
          ? this._copySchedule(template) : this._makeScheduleDraft({});
        draft.assignedTo.push(assigned);
      }
      this.requestUpdate();
    } else if (member) {
      this._updateScheduleDraft(draft, member, field, target);
    }
  }

  _updateScheduleDraft(draft, member, field, target) {
    const schedule = draft.schedules[member];
    if (field === 'copy') {
      const source = draft.schedules[target.value];
      if (!source) return;
      draft.schedules[member] = { ...this._copySchedule(source), rev: schedule.rev + 1 };
    } else if (field === 'day') {
      const day = Number(target.value);
      schedule.recurrenceDays = schedule.recurrenceDays.filter(value => value !== day);
      if (target.checked) schedule.recurrenceDays.push(day);
      return;
    } else if (field === 'recurrence') {
      if (schedule.recurrence === target.value) return;
      schedule.recurrence = target.value;
    } else if (field === 'bday') {
      const day = Number(target.value);
      if (day === schedule.biweekDay) return;
      schedule.biweekDay = day;
      schedule.start = biweeklyChoices(this._data.today, day)[0];
      schedule.anchorChanged = true;
    } else if (field === 'start') {
      schedule.start = target.value;
      schedule.anchorChanged = true;
    } else if (field === 'mweek') {
      const week = Number(target.value);
      if (week === schedule.monthlyWeek) return;
      schedule.monthlyWeek = week;
    } else if (field === 'mdate') schedule.monthlyDate = target.value;
    else if (field === 'mweekday') schedule.monthlyWeekday = Number(target.value);
    this.requestUpdate();
  }

  _renderScheduleEditor(member, schedule, others) {
    const { recurrence } = schedule;
    const startChoices = biweeklyChoices(this._data.today, schedule.biweekDay);
    // Keep a selected date visible if the server day rolls over while editing.
    if (!startChoices.includes(schedule.start)) startChoices.unshift(schedule.start);

    return html`
      <div class="schedule-block">
        <div class="schedule-head">
          <span class="schedule-name">${member.name}’s schedule</span>
          ${others.length ? html`
            <select class="form-input schedule-copy" data-member=${member.id} data-field="copy"
              aria-label="Copy another schedule to ${member.name}">
              <option value="">Copy from…</option>
              ${others.map(other => html`<option value=${other.id}>${other.name}</option>`)}
            </select>
          ` : nothing}
        </div>
        <select class="form-input" data-member=${member.id} data-field="recurrence"
          aria-label="Recurrence for ${member.name}" .value=${recurrence}>
          <option value="none">One-time / No reset</option>
          <option value="daily">🔁 Daily (resets every day)</option>
          <option value="weekdays">🔁 Weekdays (Mon–Fri)</option>
          <option value="weekly">🔁 Only on chosen days</option>
          <option value="biweekly">🔁 Every 2 weeks</option>
          <option value="monthly">🔁 Monthly</option>
        </select>
        ${recurrence === 'weekly' ? html`
          <div class="assign-list">
            ${DAYS.map((day, i) => html`
              <label class="assign-item">
                <input type="checkbox" data-member=${member.id} data-field="day" value=${i}
                  .checked=${schedule.recurrenceDays.includes(i)} />
                ${day}
              </label>
            `)}
          </div>
        ` : nothing}
        ${recurrence === 'biweekly' ? html`
          <label>On</label>
          <select class="form-input" data-member=${member.id} data-field="bday">
            ${DAYS.map((name, i) => html`
              <option value=${i} ?selected=${i === schedule.biweekDay}>${name}</option>
            `)}
          </select>
          <label>Starting</label>
          <select class="form-input" data-member=${member.id} data-field="start">
            ${startChoices.map(date => html`
              <option value=${date} ?selected=${date === schedule.start}>
                ${utcDate(date).toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}
              </option>
            `)}
          </select>
        ` : nothing}
        ${recurrence === 'monthly' ? html`
          <label>On the</label>
          <div style="display:flex; gap:8px">
            <select class="form-input" data-member=${member.id} data-field="mweek">
              ${[0, 1, 2, 3, 4, 5].map(week => html`
                <option value=${week} ?selected=${week === schedule.monthlyWeek}>${MONTHLY_WEEKS[week]}</option>
              `)}
            </select>
            ${schedule.monthlyWeek === 0 ? html`
              <input class="form-input" data-member=${member.id} data-field="mdate" type="number" min="1" max="31"
                .value=${String(schedule.monthlyDate)} />
            ` : html`
              <select class="form-input" data-member=${member.id} data-field="mweekday">
                ${DAYS.map((name, i) => html`
                  <option value=${i} ?selected=${i === schedule.monthlyWeekday}>${name}</option>
                `)}
              </select>
            `}
          </div>
        ` : nothing}
      </div>
    `;
  }

  _renderAdminChores() {
    const members = this._data.members || [];
    const chores = this._data.chores || [];
    const editing = this._uiState.editingChore;
    const globalApproval = !!this._data.settings.require_approval;

    if (editing !== null) {
      const isNew = editing === 'new';
      const chore = isNew ? { title: '', emoji: '', assignedTo: [] }
        : chores.find(c => c.id === editing) || {};
      const draft = this._editChoreDraft ||= this._makeChoreDraft(chore);
      const assigned = members.filter(m => draft.assignedTo.includes(m.id));

      return html`
        <div class="edit-form" @input=${this._updateChoreDraft} @change=${this._updateChoreDraft}>
          <div class="form-title">${isNew ? "Add Chore" : "Edit Chore"}</div>
          <label>Title</label>
          <input class="form-input" id="ec-title" .value=${draft.title} placeholder="Chore name" />
          <label for="ec-emoji">Emoji (leave blank to pick automatically)</label>
          ${emojiInput('ec-emoji', draft.emoji, emoji => {
        this._getInput('ec-emoji').value = emoji;
        draft.emoji = emoji;
      })}
          <label>Assign To</label>
          <div class="assign-list">
            ${members.length ? members.map(m => html`
              <label class="assign-item">
                <input type="checkbox" id="assign-${m.id}" .checked=${draft.assignedTo.includes(m.id)} />
                ${m.name}
              </label>
            `) : html`<span class="empty-inline">Add members first.</span>`}
          </div>
          ${assigned.length
          ? assigned.map(m => keyed(`${m.id}:${draft.schedules[m.id].rev}`,
            this._renderScheduleEditor(m, draft.schedules[m.id], assigned.filter(other => other !== m))))
          : html`<span class="form-hint">Assign someone to give this chore a schedule.</span>`}
          <label class="assign-item">
            <input type="checkbox" id="ec-require-approval" .checked=${draft.requireApproval} ?disabled=${globalApproval} />
            Require approval for this chore
          </label>
          ${globalApproval ? html`<span class="form-hint">Approval is required for all chores. This chore’s setting is preserved.</span>` : nothing}
          <div class="form-actions">
            <button class="primary-btn" @click=${() => this._saveChore(editing)}>Save</button>
            <button class="secondary-btn" @click=${() => this._cancelEdit()}>Cancel</button>
            ${!isNew ? this._dangerBtn(`del-chore:${editing}`, "Delete", () => this._deleteChore(editing)) : nothing}
          </div>
        </div>
      `;
    }

    const pending = chores.flatMap(chore => Object.entries(chore.memberStates || {})
      .filter(([, state]) => state?.pending)
      .map(([memberId]) => ({
        chore,
        member: members.find(m => String(m.id) === memberId) || { id: memberId, name: memberId },
      })));
    const showPending = pending.length > 0 || chores.some(chore => globalApproval || chore.requireApproval);

    return html`
      <div class="admin-section">
        <label class="assign-item">
          <input type="checkbox" .checked=${globalApproval}
            @change=${e => {
        const requireApproval = e.target.checked;
        e.target.checked = globalApproval;
        this._callService('set_settings', { require_approval: requireApproval });
      }} />
          Require approval for all chores
        </label>
        ${showPending ? html`
          <div class="section-label">⏳ Pending approval (${pending.length})</div>
          ${pending.length === 0 ? html`<div class="empty-inline pending-empty">Nothing waiting for approval. When a member marks a chore done, it will appear here.</div>` : nothing}
          ${pending.map(({ chore, member }) => html`
            <div class="admin-item pending-item">
              <span class="chore-emoji">${choreEmoji(chore)}</span>
              <div class="admin-item-info">
                <div class="admin-item-title">${chore.title}</div>
                <div class="admin-item-meta">${member.avatar || ''} ${member.name}</div>
              </div>
              <div class="admin-item-actions">
                <button class="icon-btn approve" title="Approve" aria-label="Approve"
                  @click=${() => this._callService('approve_chore', { chore_id: chore.id, member_id: member.id })}>✔</button>
                <button class="icon-btn reject" title="Reject" aria-label="Reject"
                  @click=${() => this._callService('reject_chore', { chore_id: chore.id, member_id: member.id })}>✖</button>
              </div>
            </div>
          `)}
        ` : nothing}
        <button class="primary-btn full-btn" @click=${() => this._startEditChore('new')}>+ Add Chore</button>
        <div class="chore-order-list">
          ${chores.map(c => {
          const assigned = (c.assignedTo || [])
            .map(id => ({ id, name: members.find(m => m.id === id)?.name }))
            .filter(entry => entry.name)
            .map(entry => ({ ...entry, label: this._recurLabel(c.schedules?.[entry.id] || {}) }));
          const shared = assigned.every(entry => entry.label === assigned[0].label);
        return html`
              <div class="admin-item chore-order-item" data-chore-id=${c.id}>
                <span class="chore-drag-handle" aria-label="Drag to reorder"
                  title="Drag to reorder"
                  @pointerdown=${e => this._startChoreDrag(e, c.id)}
                  @pointermove=${this._moveChoreDrag}
                  @pointerup=${e => this._endChoreDrag(true, e)}
                  @pointercancel=${e => this._endChoreDrag(false, e)}
                  @lostpointercapture=${e => this._endChoreDrag(false, e)}>⋮⋮</span>
                <span class="chore-emoji">${choreEmoji(c)}</span>
                <div class="admin-item-info">
                  <div class="admin-item-title">${c.title}</div>
                  <div class="admin-item-meta">${!assigned.length ? 'Unassigned'
            : shared ? [assigned.map(e => e.name).join(', '), assigned[0].label].filter(Boolean).join(' · ')
              : assigned.map(e => html`<div>${e.name}: ${e.label || 'One-time'}</div>`)}</div>
                </div>
                <div class="admin-item-actions">
                  <button class="icon-btn dark" @click=${() => this._startEditChore(c.id)}>✏️</button>
                  <button class="icon-btn dark" title="Reset completion"
                    @click=${() => this._setState({ resettingChore: c.id, resetSelected: [] })}>🔄</button>
                </div>
              </div>
            `;
      })}
        </div>
        ${chores.length === 0 ? html`<div class="empty">No chores yet.</div>` : nothing}
      </div>
    `;
  }

  async _resetChoreForMembers(choreId, memberIds) {
    const ok = await this._callService('reset_chore', { chore_id: choreId, member_ids: memberIds });
    if (ok) this._setState({ resettingChore: null, resetSelected: [] });
  }

  async _saveChore(editing) {
    const title = this._getInput('ec-title')?.value?.trim();
    if (!title) return;
    const emoji = this._getInput('ec-emoji')?.value?.trim() || getChoreEmoji(title);
    const draft = this._editChoreDraft;
    const assignedTo = [...draft.assignedTo];
    const schedules = Object.fromEntries(
      assignedTo.map(id => [id, this._scheduleFields(draft.schedules[id])]));

    const requireApproval = !!this._getInput('ec-require-approval')?.checked;
    const fields = { title, emoji, assigned_to: assignedTo, require_approval: requireApproval, schedules };
    const ok = editing === 'new'
      ? await this._callService('add_chore', fields)
      : await this._callService('update_chore', { chore_id: editing, ...fields });
    if (ok) this._cancelEdit();
  }

  _scheduleFields(schedule) {
    const { recurrence } = schedule;
    const fields = { recurrence };
    if (recurrence === 'weekly') fields.recurrence_days = [...schedule.recurrenceDays].sort();
    if (recurrence === 'biweekly') {
      const { anchor, anchorChanged, start } = schedule;
      fields.recurrence_start = utcDate(anchor) &&
        (!anchorChanged || (anchor <= start && sameBiweeklyPattern(anchor, start)))
        ? anchor : start;
    }
    if (recurrence === 'monthly') {
      const week = schedule.monthlyWeek;
      const value = Number(week ? schedule.monthlyWeekday : schedule.monthlyDate);
      fields.monthly_week = week;
      fields.monthly_day = week
        ? (Number.isInteger(value) && value >= 0 && value <= 6 ? value : 6)
        : Math.min(31, Math.max(1, Number.isFinite(value) ? Math.round(value) : 1));
    }
    return fields;
  }

  async _deleteChore(id) {
    const ok = await this._callService('delete_chore', { chore_id: id });
    if (ok) this._cancelEdit();
  }

  _renderAdminMembers() {
    const members = this._data.members || [];
    const editing = this._uiState.editingMember;

    if (editing !== null) {
      const isNew = editing === 'new';
      const member = isNew ? { name: '', avatar: '' } : members.find(m => m.id === editing) || {};
      return html`
        <div class="edit-form">
          <div class="form-title">${isNew ? "Add Member" : "Edit Member"}</div>
          <label>Name</label>
          <input class="form-input" id="em-name" .value=${member.name || ''} placeholder="Name" />
          <label>Avatar (emoji or initials)</label>
          <input class="form-input" id="em-avatar" .value=${member.avatar || ''} placeholder="e.g. 👦 or JD" />
          <div class="form-actions">
            <button class="primary-btn" @click=${() => this._saveMember(editing)}>Save</button>
            <button class="secondary-btn" @click=${() => this._cancelEdit()}>Cancel</button>
            ${!isNew ? this._dangerBtn(`del-member:${editing}`, "Delete", () => this._deleteMember(editing)) : nothing}
          </div>
        </div>
      `;
    }

    return html`
      <div class="admin-section">
        <button class="primary-btn full-btn" @click=${() => this._setState({ editingMember: 'new' })}>+ Add Member</button>
        ${members.map(m => {
      const expanded = this._uiState.expandedMember === m.id;
      return html`
            <div class="admin-item">
              <button class="member-expand" aria-expanded=${expanded ? 'true' : 'false'}
                title=${expanded ? 'Hide week' : 'Show week'}
                @click=${() => this._setState({ expandedMember: expanded ? null : m.id, schedule: null })}>
                <span class="tab-avatar small-avatar">${m.avatar || m.name[0].toUpperCase()}</span>
                <span class="admin-item-info admin-item-title">${m.name}</span>
                <span class="expand-caret">${expanded ? '▴' : '▾'}</span>
              </button>
              <div class="admin-item-actions">
                <button class="icon-btn dark" title="Edit member"
                  @click=${() => this._setState({ editingMember: m.id })}>✏️</button>
              </div>
            </div>
            ${expanded ? this._renderWeek(m) : nothing}
          `;
    })}
        ${members.length === 0 ? html`<div class="empty">No members yet.</div>` : nothing}
      </div>
    `;
  }

  // ─── ONE-OFF CHANGES ─────────────────────────────────────────────────────

  _dayLabel(date) {
    if (date === this._data.today) return 'Today';
    return utcDate(date).toLocaleDateString('en', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
  }

  _renderWeek(member) {
    const week = this._data.week;
    if (!week.length) return html`<div class="empty-inline">Restart Home Assistant to see the week.</div>`;
    const chores = new Map(this._data.chores.map(c => [c.id, c]));
    const selected = this._uiState.schedule?.memberId === member.id ? this._uiState.schedule : null;

    return html`
      <div class="week">
        ${week.map(({ date, members }) => {
      const items = (members[member.id] || []).filter(item => chores.has(item.choreId));
      const open = selected?.date === date ? selected : null;
      const adding = open && open.choreId === null;
      const select = choreId => this._setState({
        schedule: open && open.choreId === choreId
          ? null : { memberId: member.id, date, choreId, everyone: false }
      });
      return html`
            <div class="week-day">
              <div class="week-row">
                <span class="week-label">${this._dayLabel(date)}</span>
                <div class="week-chips">
                  ${items.map(item => {
        const chore = chores.get(item.choreId);
        const gone = item.status === 'skipped' || item.status === 'movedAway';
        const note = {
          added: 'added',
          moved: item.from ? `from ${this._dayLabel(item.from)}` : '',
          movedAway: item.to ? `→ ${this._dayLabel(item.to)}` : '',
          skipped: 'skipped',
        }[item.status];
        return html`
                      <button class="chip ${gone ? 'gone' : note ? 'changed' : ''} ${open?.choreId === item.choreId ? 'selected' : ''}"
                        ?disabled=${item.status === 'once'}
                        title=${item.status === 'once' ? 'One-time chores cannot be moved' : ''}
                        @click=${() => select(item.choreId)}>
                        <span class="chip-title">${choreEmoji(chore)} ${chore.title}</span>
                        ${note ? html`<span class="chip-note">${note}</span>` : nothing}
                      </button>
                    `;
      })}
                </div>
                <button class="icon-btn dark add-day ${adding ? 'selected' : ''}" title="Add a chore to this day"
                  aria-label="Add a chore on ${this._dayLabel(date)}"
                  @click=${() => select(null)}>＋</button>
              </div>
              ${adding ? this._renderAddPanel(member, date, items) : nothing}
              ${open && !adding ? this._renderChangePanel(member, date, items.find(i => i.choreId === open.choreId)) : nothing}
            </div>
          `;
    })}
      </div>
    `;
  }

  _renderAddPanel(member, date, items) {
    const present = new Set(items
      .filter(item => item.status !== 'skipped' && item.status !== 'movedAway')
      .map(item => item.choreId));
    const options = this._data.chores.filter(c =>
      this._canReschedule(c, member.id) && !present.has(c.id));
    return html`
      <div class="week-panel">
        <div class="form-hint">Add for ${member.name}, just this once:</div>
        <div class="panel-actions">
          ${options.map(c => html`
            <button class="secondary-btn"
              @click=${() => this._reschedule(c.id, [member.id], { to: date })}>${choreEmoji(c)} ${c.title}</button>
          `)}
          ${options.length ? nothing : html`<span class="empty-inline">No other recurring chores to add.</span>`}
        </div>
      </div>
    `;
  }

  _renderChangePanel(member, date, item) {
    if (!item) return nothing;
    const chore = this._data.chores.find(c => c.id === item.choreId);
    const selected = this._uiState.schedule;
    const memberIds = this._choreMemberIds(chore);
    const targets = selected.everyone ? memberIds : [member.id];
    const gone = item.status === 'skipped' || item.status === 'movedAway';
    const state = chore.memberStates?.[member.id];
    const locked = !gone && date === this._data.today && (state?.completed || state?.pending);

    return html`
      <div class="week-panel">
        <div class="form-title">${choreEmoji(chore)} ${chore.title}</div>
        ${memberIds.length > 1 ? html`
          <label class="assign-item">
            <input type="checkbox" .checked=${selected.everyone}
              @change=${e => this._setState({ schedule: { ...selected, everyone: e.target.checked } })} />
            Everyone on this chore
          </label>
        ` : nothing}
        ${locked ? html`<div class="form-hint">Already done or awaiting approval today, so it can't be moved or skipped.</div>` : nothing}
        ${!gone && !locked ? html`
          <div class="form-hint">Move to:</div>
          <div class="panel-actions">
            ${this._data.week.filter(day => day.date !== date).map(day => html`
              <button class="secondary-btn"
                @click=${() => this._reschedule(chore.id, targets, { from: date, to: day.date })}>${this._dayLabel(day.date)}</button>
            `)}
          </div>
        ` : nothing}
        <div class="panel-actions">
          ${!gone && !locked ? html`
            <button class="danger-btn"
              @click=${() => this._reschedule(chore.id, targets, { from: date })}>Skip this once</button>
          ` : nothing}
          ${item.exceptionId ? html`
            <button class="primary-btn" @click=${() => this._undoReschedule(chore, item, targets)}>Undo change</button>
          ` : nothing}
          <button class="secondary-btn" @click=${() => this._setState({ schedule: null })}>Close</button>
        </div>
      </div>
    `;
  }

  async _reschedule(choreId, memberIds, dates) {
    const ok = await this._callService('reschedule_chore',
      { chore_id: choreId, member_ids: memberIds, ...dates }, true);
    if (ok) this._setState({ schedule: null });
  }

  async _undoReschedule(chore, item, memberIds) {
    // "Everyone" undoes the matching change for each of the selected members.
    const matches = (chore.exceptions || []).filter(e => e.id === item.exceptionId ||
      (memberIds.includes(e.memberId) && e.from === item.from && e.to === item.to));
    for (const { id } of matches) {
      if (!await this._callService('undo_reschedule', { chore_id: chore.id, exception_id: id }, true)) return;
    }
    this._setState({ schedule: null });
  }

  async _saveMember(editing) {
    const name = this._getInput('em-name')?.value?.trim();
    if (!name) return;
    const avatar = this._getInput('em-avatar')?.value?.trim() || '';
    const ok = editing === 'new'
      ? await this._callService('add_member', { name, avatar })
      : await this._callService('update_member', { member_id: editing, name, avatar });
    if (ok) this._cancelEdit();
  }

  async _deleteMember(id) {
    const ok = await this._callService('delete_member', { member_id: id });
    if (ok) this._cancelEdit();
  }

  static styles = css`
    :host { display: block; height: 100%; font-family: var(--paper-font-body1_-_font-family, 'Roboto', sans-serif); }
    * { box-sizing: border-box; }
    ha-card {
      overflow: hidden;
      color: var(--primary-text-color, #333);
      position: relative;
      height: 100%;
      display: flex;
      flex-direction: column;
    }
    .tab-content { flex: 1 1 auto; overflow-y: auto; padding: 12px; }
    .header, .tab-bar { flex-shrink: 0; }
    .header {
      background: #003366;
      color: #fff;
      padding: 12px 16px;
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 50px;
    }
    .header-title { flex: 1; font-size: 1.16rem; font-weight: 700; letter-spacing: 0.3px; }
    .back-btn {
      background: rgba(255,255,255,0.15); border: none; color: #fff; cursor: pointer;
      padding: 5px 10px; border-radius: 6px; font-size: 0.9rem; font-weight: 600;
    }
    .back-btn:hover { background: rgba(255,255,255,0.25); }
    .icon-btn {
      background: rgba(255,255,255,0.1); border: none; color: #fff; cursor: pointer;
      width: 34px; height: 34px; border-radius: 6px; font-size: 1.1rem;
      display: flex; align-items: center; justify-content: center;
    }
    .icon-btn:hover { background: rgba(255,255,255,0.2); }
    .icon-btn.dark {
      background: var(--secondary-background-color, #eee);
      color: var(--primary-text-color, #333);
    }
    .icon-btn.dark:hover { background: var(--divider-color, #ddd); }

    /* TAB BAR */
    .tab-bar {
      display: flex;
      overflow-x: auto;
      background: #003366;
      border-bottom: 2px solid #4FC3F7;
      scrollbar-width: none;
      gap: 2px;
      padding: 0 4px;
    }
    .tab-bar::-webkit-scrollbar { display: none; }
    .admin-tabs { background: var(--secondary-background-color, #f5f5f5); border-bottom-color: var(--divider-color, #ddd); }
    .member-tab {
      display: flex; flex-direction: column; align-items: center; gap: 2px;
      background: transparent; border: none; cursor: pointer;
      padding: 8px 12px; min-width: 70px;
      color: rgba(255,255,255,0.7); font-size: 0.79rem; font-weight: 600;
      border-bottom: 3px solid transparent; transition: all 0.2s; white-space: nowrap;
    }
    .admin-tabs .member-tab { color: var(--secondary-text-color, #666); }
    .member-tab.active { color: #fff; border-bottom-color: #4FC3F7; }
    .admin-tabs .member-tab.active { color: #0288D1; border-bottom-color: #0288D1; background: var(--card-background-color, #fff); }
    .member-tab:hover { color: #fff; background: rgba(255,255,255,0.08); }
    .admin-tabs .member-tab:hover { color: #0288D1; background: var(--hover-color, rgba(2,136,209,0.05)); }
    .tab-avatar {
      width: 32px; height: 32px;
      background: linear-gradient(135deg, #0077b6, #4FC3F7);
      color: #fff; border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      font-size: 0.99rem; font-weight: 700; flex-shrink: 0;
      transition: all 0.2s;
    }
    .tab-avatar.done { background: linear-gradient(135deg, #2e7d32, #66bb6a); }
    .small-avatar {
      width: 36px; height: 36px;
      background: linear-gradient(135deg, #003366, #0288D1);
      color: #fff; border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      font-size: 1.1rem; font-weight: 700;
    }
    .tab-name { font-size: 0.77rem; }
    .tab-badge {
      background: #4FC3F7; color: #003366;
      border-radius: 10px; padding: 1px 6px;
      font-size: 0.72rem; font-weight: 700; min-width: 20px; text-align: center;
    }
    .tab-badge.badge-done { background: #66bb6a; color: #fff; }

    /* Wide tabs: few members, so each tab is a full-width progress card */
    .tab-bar.wide { padding: 0; gap: 0; overflow: visible; }
    .tab-bar.wide .member-tab {
      flex: 1 1 0; min-width: 0; flex-direction: row; align-items: center;
      padding: 10px 12px; gap: 10px; text-align: left;
    }
    .tab-bar.wide .tab-avatar { width: 40px; height: 40px; font-size: 1.3rem; }
    .tab-info { display: flex; flex-direction: column; gap: 5px; flex: 1; min-width: 0; }
    .tab-bar.wide .tab-name {
      font-size: 1rem; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .tab-bar.wide .member-tab.active { background: rgba(255,255,255,0.1); }
    .tab-progress-row { display: flex; align-items: center; gap: 8px; }
    .tab-progress {
      flex: 1; height: 7px; border-radius: 4px;
      background: rgba(255,255,255,0.25); overflow: hidden;
    }
    .tab-progress > span {
      display: block; height: 100%; border-radius: 4px;
      background: linear-gradient(90deg, #4FC3F7, #0288D1); transition: width 0.4s ease;
    }
    .tab-progress.done > span { background: #66bb6a; }
    .tab-count { font-size: 0.79rem; font-weight: 600; opacity: 0.85; white-space: nowrap; }

    /* CHORE LIST */
    .chores-list { display: flex; flex-direction: column; gap: 7px; }
    .chore-item {
      display: flex; align-items: center; gap: 9px;
      background: var(--secondary-background-color, #f9f9f9);
      border: 1px solid var(--divider-color, #e8e8e8);
      border-radius: 10px; padding: 9px 11px;
      transition: all 0.2s;
    }
    .chore-item.completed { opacity: 0.55; background: rgba(67,160,71,0.06); border-color: rgba(67,160,71,0.3); }
    .chore-item.pending { border-color: rgba(251,140,0,0.5); background: rgba(251,140,0,0.06); }
    /* An empty checkbox has to read clearly against frosted/glass themes,
       where the theme's divider colour is nearly invisible. Accent border
       plus a translucent fill works on light and dark backgrounds alike. */
    .chore-check {
      width: 30px; height: 30px;
      border: 2.5px solid #4FC3F7;
      border-radius: 7px;
      background: rgba(79,195,247,0.18);
      box-shadow: 0 0 0 1px rgba(0,0,0,0.10), inset 0 1px 2px rgba(255,255,255,0.14);
      cursor: pointer;
      display: flex; align-items: center; justify-content: center;
      font-size: 1.04rem; color: #fff; flex-shrink: 0; transition: all 0.15s;
    }
    .chore-check:hover { background: rgba(79,195,247,0.34); border-color: #0288D1; }
    .chore-check:active { transform: scale(0.92); }
    .chore-check.checked { background: #43A047; border-color: #43A047; }
    .chore-check.pending { background: #FB8C00; border-color: #FB8C00; font-size: 0.77rem; }
    .chore-emoji { font-size: 1.38rem; flex-shrink: 0; }
    .chore-body { flex: 1; min-width: 0; }
    .chore-title { font-size: 0.99rem; font-weight: 500; display: block; }

    /* ADMIN */
    .admin-login {
      display: flex; flex-direction: column; align-items: center;
      gap: 14px; padding: 32px 24px;
    }
    .login-icon { font-size: 3.08rem; }
    .login-title { font-size: 1.1rem; font-weight: 700; }
    .admin-input {
      width: 100%; max-width: 240px; padding: 10px 14px;
      border: 1.5px solid var(--divider-color, #ccc); border-radius: 8px;
      font-size: 1.1rem; background: var(--card-background-color, #fff);
      color: var(--primary-text-color, #333); text-align: center;
    }
    .admin-input:focus { border-color: #0288D1; outline: none; }
    .login-error { color: #c62828; font-size: 0.9rem; min-height: 16px; }
    .admin-section { display: flex; flex-direction: column; gap: 8px; }
    .section-label {
      font-size: 0.79rem; font-weight: 700; text-transform: uppercase;
      letter-spacing: 1px; color: #0288D1; margin: 12px 0 6px;
    }
    .pending-empty {
      padding: 8px 11px; border: 1px dashed var(--divider-color, #ddd);
      border-radius: 10px; display: block;
    }
    .icon-btn.approve { background: #43A047; color: #fff; }
    .icon-btn.approve:hover { background: #2e7d32; }
    .icon-btn.reject { background: #c62828; color: #fff; }
    .icon-btn.reject:hover { background: #b71c1c; }
    .modal-overlay {
      position: absolute; inset: 0;
      background: rgba(0,0,0,0.45);
      display: flex; align-items: center; justify-content: center;
      z-index: 10; border-radius: inherit;
    }
    .modal {
      background: var(--ha-card-background, var(--card-background-color, #fff));
      border-radius: 14px; padding: 20px; width: 90%; max-width: 320px;
      display: flex; flex-direction: column; gap: 12px;
      box-shadow: 0 8px 32px rgba(0,0,0,0.25);
    }
    .modal-title { font-size: 1.1rem; font-weight: 700; color: var(--primary-text-color, #003366); }
    .modal-subtitle { font-size: 0.91rem; color: var(--secondary-text-color, #666); }
    .modal-members { display: flex; flex-direction: column; gap: 8px; }
    .modal-member-btn {
      display: flex; align-items: center; gap: 12px;
      padding: 10px 14px; background: var(--secondary-background-color, #f5f5f5);
      border: 1.5px solid var(--divider-color, #ddd);
      border-radius: 10px; cursor: pointer; font-size: 0.99rem; font-weight: 600;
      color: var(--primary-text-color, #333); transition: all 0.2s;
    }
    .modal-member-btn:hover { border-color: #0288D1; background: rgba(2,136,209,0.06); }
    .modal-member-name { flex: 1; text-align: left; }
    .reset-row input[type="checkbox"] { width: 20px; height: 20px; accent-color: #c62828; flex-shrink: 0; margin: 0; }
    .reset-row.selected { border-color: #c62828; background: rgba(198,40,40,0.12); }
    .danger-btn[disabled] { opacity: 0.45; cursor: not-allowed; }
    .modal-avatar {
      width: 36px; height: 36px;
      background: linear-gradient(135deg, #003366, #0288D1);
      color: #fff; border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      font-size: 1.1rem; font-weight: 700;
    }
    .chore-order-list { display: flex; flex-direction: column; gap: 8px; }
    .chore-order-item { position: relative; }
    .chore-order-item.dragging { opacity: 0.45; }
    .chore-order-item.drop-before::before, .chore-order-item.drop-after::after {
      content: ''; position: absolute; left: 0; right: 0; height: 3px;
      border-radius: 2px; background: var(--primary-color, #0288D1);
    }
    .chore-order-item.drop-before::before { top: -6px; }
    .chore-order-item.drop-after::after { bottom: -6px; }
    .chore-drag-handle {
      cursor: grab; touch-action: none; user-select: none;
      color: var(--secondary-text-color, #777); font-size: 1.2rem;
      letter-spacing: -5px; padding: 8px 8px 8px 0;
    }
    .chore-drag-handle:active { cursor: grabbing; }
    .admin-item {
      display: flex; align-items: center; gap: 10px;
      background: var(--secondary-background-color, #f9f9f9);
      border: 1px solid var(--divider-color, #e8e8e8);
      border-radius: 10px; padding: 9px 11px;
    }
    .admin-item-info { flex: 1; min-width: 0; }
    .admin-item-title { font-size: 0.97rem; font-weight: 600; }
    .admin-item-meta { font-size: 0.81rem; color: var(--secondary-text-color, #777); margin-top: 2px; }
    .admin-item-actions { display: flex; gap: 4px; }

    /* WEEK VIEW */
    .member-expand {
      flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px;
      background: none; border: none; padding: 0; cursor: pointer; text-align: left;
      color: inherit; font: inherit;
    }
    .expand-caret { color: var(--secondary-text-color, #777); }
    .week { display: flex; flex-direction: column; padding: 0 4px 6px; }
    .week-day { border-bottom: 1px solid var(--divider-color, #e8e8e8); padding: 6px 0; }
    .week-day:last-child { border-bottom: none; }
    .week-row { display: flex; align-items: center; gap: 8px; }
    .week-label { width: 52px; flex-shrink: 0; font-size: 0.83rem; font-weight: 700; }
    .week-chips { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; gap: 6px; }
    .chip {
      display: flex; flex-wrap: wrap; align-items: center; gap: 5px; max-width: 100%;
      min-height: 34px; padding: 5px 9px; border-radius: 8px; cursor: pointer;
      background: var(--secondary-background-color, #f5f5f5);
      border: 1.5px solid var(--divider-color, #ddd);
      color: var(--primary-text-color, #333); font: inherit; font-size: 0.86rem; text-align: left;
    }
    .chip:disabled { cursor: default; opacity: 0.6; }
    .chip.changed { border-color: #0288D1; }
    .chip.gone { border-style: dashed; opacity: 0.65; }
    .chip.gone .chip-title { text-decoration: line-through; }
    .chip-note { font-size: 0.74rem; font-weight: 700; color: #0288D1; }
    .chip.selected, .add-day.selected { outline: 2px solid #4FC3F7; }
    .add-day { flex-shrink: 0; }
    .week-panel { display: flex; flex-direction: column; gap: 7px; padding: 8px 0 2px; }
    .panel-actions { display: flex; flex-wrap: wrap; gap: 6px; }
    .edit-form { display: flex; flex-direction: column; gap: 7px; }
    .schedule-block {
      display: flex; flex-direction: column; gap: 7px; padding: 8px;
      border: 1px solid var(--divider-color, #e0e0e0); border-radius: 7px;
    }
    .schedule-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .schedule-name { font-weight: 700; color: var(--primary-text-color, #003366); }
    .schedule-copy.form-input { width: auto; max-width: 50%; padding: 4px 8px; font-size: 0.85rem; }
    .emoji-input-row { display: flex; gap: 8px; align-items: center; }
    .emoji-input-row .form-input { flex: 1; min-width: 0; }
    .emoji-picker { margin-top: 8px; max-width: 100%; }
    .emoji-picker em-emoji-picker { width: 100%; }
    .form-title { font-size: 1.1rem; font-weight: 700; color: var(--primary-text-color, #003366); margin-bottom: 4px; }
    .edit-form label { font-size: 0.86rem; font-weight: 600; color: var(--secondary-text-color, #666); margin-top: 3px; }
    .form-input {
      padding: 8px 11px; border: 1.5px solid var(--divider-color, #ccc);
      border-radius: 7px; font-size: 0.97rem;
      background: var(--card-background-color, #fff); color: var(--primary-text-color, #333);
      width: 100%;
    }
    .form-input:focus { border-color: #0288D1; outline: none; }
    select.form-input { cursor: pointer; }
    .assign-list { display: flex; flex-wrap: wrap; gap: 7px; padding: 4px 0; }
    .assign-item {
      display: flex; align-items: center; gap: 6px; font-size: 0.92rem;
      cursor: pointer; padding: 5px 10px;
      background: var(--secondary-background-color, #f5f5f5);
      border-radius: 7px; border: 1px solid var(--divider-color, #e0e0e0);
    }
    .empty-inline { font-size: 0.9rem; color: var(--secondary-text-color, #999); }
    .form-hint { font-size: 0.8rem; color: var(--secondary-text-color, #666); }
    .form-actions { display: flex; gap: 8px; margin-top: 6px; flex-wrap: wrap; }
    .primary-btn {
      padding: 8px 16px; background: #003366; color: #fff; border: none;
      border-radius: 7px; cursor: pointer; font-size: 0.94rem; font-weight: 600;
    }
    .primary-btn:hover { background: #01579B; }
    .full-btn { width: 100%; }
    .secondary-btn {
      padding: 8px 16px; background: var(--secondary-background-color, #f5f5f5);
      color: var(--primary-text-color, #333); border: 1.5px solid var(--divider-color, #ccc);
      border-radius: 7px; cursor: pointer; font-size: 0.94rem; font-weight: 600;
    }
    .secondary-btn:hover { background: var(--hover-color, #e5e5e5); }
    .danger-btn {
      padding: 8px 16px; background: #c62828; color: #fff; border: none;
      border-radius: 7px; cursor: pointer; font-size: 0.94rem; font-weight: 600;
    }
    .danger-btn:hover { background: #b71c1c; }
    .danger-btn.armed { background: #8b0000; outline: 2px solid #ff8a80; }
    .empty {
      text-align: center; color: var(--secondary-text-color, #999);
      padding: 20px; font-size: 0.97rem;
    }

    /* TOAST */
    .toast {
      position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%);
      background: #c62828; color: #fff; padding: 8px 16px; border-radius: 8px;
      font-size: 0.89rem; font-weight: 600; box-shadow: 0 4px 14px rgba(0,0,0,0.3);
      max-width: 90%; text-align: center;
    }
  `;

  static getStubConfig() {
    return { title: 'Family Chores', admin_password: '1234' };
  }

  static getConfigElement() {
    return document.createElement('chore-tracker-lite-card-editor');
  }

  getCardSize() { return 5; }

  // Sizing contract for sections (grid) dashboards. rows: 'auto' lets the
  // card grow with its content — tabs, chore lists, and admin views all vary
  // in height — while still allowing manual resizing within sane bounds.
  getGridOptions() {
    return {
      columns: 12,
      min_columns: 6,
      rows: 'auto',
      min_rows: 3,
    };
  }
}

// ─── VISUAL CONFIG EDITOR ────────────────────────────────────────────────────
// Shown in the dashboard UI editor so users never have to touch YAML.
class ChoreTrackerLiteCardEditor extends LitElement {
  static styles = css`
    .editor { display: flex; flex-direction: column; gap: 12px; padding: 8px 0; }
    label { display: flex; flex-direction: column; gap: 4px; font-size: 0.94rem; font-weight: 500; color: var(--primary-text-color); }
    input {
      padding: 10px 12px; border: 1px solid var(--divider-color, #ccc);
      border-radius: 6px; font-size: 1.04rem;
      background: var(--card-background-color, #fff); color: var(--primary-text-color, #333);
    }
    input:focus { border-color: #0288D1; outline: none; }
    .hint { font-size: 0.83rem; font-weight: 400; color: var(--secondary-text-color, #888); }
  `;

  set hass(hass) { this._hass = hass; }

  setConfig(config) {
    this._config = { ...config };
    this.requestUpdate();
  }

  render() {
    if (!this._config) return nothing;
    return html`
      <div class="editor">
        <label>Title
          <input id="cfg-title" .value=${this._config.title || ''} placeholder="Family Chores"
            @input=${() => this._valueChanged()} />
        </label>
        <label>Admin password
          <input id="cfg-password" .value=${this._config.admin_password ?? ''} placeholder="No password"
            @input=${() => this._valueChanged()} />
          <span class="hint">Gate for the parent console. Leave blank to skip the password prompt. Not a security boundary — anyone who can edit the dashboard can see it.</span>
        </label>
      </div>
    `;
  }

  _valueChanged() {
    const get = (id) => this.shadowRoot.getElementById(id)?.value?.trim() || '';
    const config = { ...this._config };
    config.title = get('cfg-title') || 'Chore Tracker Lite';
    config.admin_password = this.shadowRoot.getElementById('cfg-password')?.value ?? '1234';
    this._config = config;
    this.dispatchEvent(new CustomEvent('config-changed', {
      detail: { config },
      bubbles: true,
      composed: true,
    }));
  }
}

if (!customElements.get('chore-tracker-lite-card')) {
  customElements.define('chore-tracker-lite-card', ChoreTrackerLiteCard);
}
if (!customElements.get('chore-tracker-lite-card-editor')) {
  customElements.define('chore-tracker-lite-card-editor', ChoreTrackerLiteCardEditor);
}

window.customCards = window.customCards || [];
if (!window.customCards.find(c => c.type === 'chore-tracker-lite-card')) {
  window.customCards.push({
    type: 'chore-tracker-lite-card',
    name: 'Chore Tracker Lite',
    description: 'Track family chores with a simple shared checklist',
  });
}
