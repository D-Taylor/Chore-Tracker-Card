// Chore Tracker Card for Home Assistant
import { LitElement, html, css, nothing } from 'lit';
import emojiData from '@emoji-mart/data';
import { Picker } from 'emoji-mart';
import emojiPickerDe from '@emoji-mart/data/i18n/de.json';
import emojiPickerEs from '@emoji-mart/data/i18n/es.json';
import emojiPickerFr from '@emoji-mart/data/i18n/fr.json';
import emojiPickerNl from '@emoji-mart/data/i18n/nl.json';
import { cacheChoreEmoji, cacheChoreEmojis } from './chore-emojis.js';
import { makeLocalizer } from './translations.js';

const CARD_VERSION = '2.2.12';
console.info(
  `%c CHORE-TRACKER-CARD %c v${CARD_VERSION} `,
  'color: white; background: #003366; font-weight: 700;',
  'color: #003366; background: #4FC3F7; font-weight: 700;'
);

const EMOJI_PICKER_I18N = { de: emojiPickerDe, es: emojiPickerEs, fr: emojiPickerFr, nl: emojiPickerNl };

function todayStr() {
  // Local date, not UTC — recurrence must reset at the family's midnight
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// Coerce to a finite number, treating NaN/Infinity/garbage as 0
function num(v) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

// Round to cents — avoids floating-point drift from repeated +/- on dollars
function round2(v) {
  return Math.round(num(v) * 100) / 100;
}

// localStorage can throw outright (private mode, blocked cookies, kiosk
// profiles). It's only a cache here, so failures must never break the card.
function lsGet(key) {
  try { return localStorage.getItem(key); } catch (_) { return null; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, value); } catch (_) { /* cache unavailable */ }
}

// Whether a chore is due on a given date. Daily/one-time chores are always due.
function isChoreDueOn(chore, date) {
  const dow = date.getDay();
  const r = chore.recurrence;
  if (r === 'weekdays') return dow >= 1 && dow <= 5;
  if (r === 'weekly') {
    const days = chore.recurrenceDays || [];
    return days.length === 0 || days.includes(dow);
  }
  if (r === 'biweekly') {
    const [y, m, d] = String(chore.recurrenceStart || '').split('-').map(Number);
    if (!y || !m || !d) return false;
    // UTC math so daylight saving doesn't shift the day count
    const diff = Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
      - Date.UTC(y, m - 1, d)) / 86400000);
    return diff >= 0 && diff % 14 === 0;
  }
  if (r === 'monthly') {
    const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    const week = chore.monthlyWeek || 0;   // 0 = specific date, 1-4, 5 = last
    const day = chore.monthlyDay ?? 1;     // date number, or weekday 0-6
    if (week === 0) return date.getDate() === Math.min(day, last);
    if (dow !== day) return false;
    return week === 5 ? date.getDate() + 7 > last : Math.ceil(date.getDate() / 7) === week;
  }
  return true;
}

function dateKey(d) {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// "Once a week" chores reset on Saturday morning, the family's big chore day.
// Returns the Saturday that starts the chore week containing a YYYY-MM-DD date.
function weekStartKey(key) {
  const [y, m, d] = String(key || '').split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - ((dt.getDay() + 1) % 7));
  return dateKey(dt);
}

function isWeekday() {
  const d = new Date().getDay(); // 0=Sun, 6=Sat
  return d >= 1 && d <= 5;
}

// Starter reward catalog, seeded on first use. Fully editable in the admin
// console. Costs assume a typical chore is worth ~5 points, so a kid earning
// ~20 pts/day can afford a small treat daily and a big reward every week or two.
const DEFAULT_REWARDS = [
  { label: 'Pick the music in the car', emoji: '🎵', cost: 10 },
  { label: 'Soda with dinner', emoji: '🥤', cost: 15 },
  { label: 'Extra snack of choice', emoji: '🍿', cost: 15 },
  { label: '30 min extra tablet time', emoji: '📱', cost: 20 },
  { label: '30 min extra video games', emoji: '🎮', cost: 20 },
  { label: 'Extra dessert', emoji: '🧁', cost: 30 },
  { label: '20 minutes with Mom or Dad', emoji: '💛', cost: 30 },
  { label: 'Pick family game night game', emoji: '🎲', cost: 35 },
  { label: 'Choose dinner', emoji: '🍽️', cost: 40 },
  { label: 'Pick the family movie', emoji: '🎬', cost: 40 },
  { label: 'Stay up 30 minutes late', emoji: '🌙', cost: 45 },
  { label: 'Skip one chore (free pass)', emoji: '🎟️', cost: 50 },
  { label: 'Pizza / takeout pick', emoji: '🍕', cost: 75 },
  { label: 'Ice cream or park outing', emoji: '🍦', cost: 120 },
  { label: 'Small toy or $5 store trip', emoji: '🎁', cost: 150 },
  { label: 'Friend sleepover', emoji: '🏕️', cost: 175 },
  { label: 'Big day out (movies, mini golf, zoo)', emoji: '🎢', cost: 200 },
];

// Points awarded for completing every assigned chore 7 days straight
const STREAK_DAYS = 7;
// Up to this many tabs get the roomy full-width layout; beyond it they compact.
const WIDE_TAB_LIMIT = 4;
const STREAK_BONUS_POINTS = 5;

const DEFAULT_CONFIG = {
  title: 'Chore Tracker',
  admin_password: '1234',
};

// Saving to the dashboard makes HA re-create the card element, which used to
// reset the selected tab and log admins out. UI state lives here in module
// scope (keyed per card) so it survives element re-creation; a full page
// reload still starts fresh.
const UI_STATE = new Map();

// Present when the Chore Tracker integration is installed.
const INTEGRATION_ENTITY = 'sensor.chore_tracker_data';

// Scroll positions captured just before a dashboard save, restored after HA
// rebuilds the view — so checking off a chore doesn't dump the user back at
// the top of the page. Per-tab (module scope), so only the tab that saved
// restores its own scroll.
const SCROLL_STATE = new Map();

// Nearest scrollable ancestor, crossing shadow-DOM boundaries.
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

class ChoreTrackerCard extends LitElement {
  constructor() {
    super();
    this._state = {
      activeTab: null,     // member id or 'pool'
      adminUnlocked: false,
      adminTab: 'chores',  // chores | members | pool
      editingChore: null,
      editingMember: null,
      claimingChore: null, // pool chore id being claimed — shows member picker
      claimingMember: null, // member picked, choosing points vs money
      resettingChore: null, // chore id being reset — shows per-member picker
      walletMember: null,  // member id whose wallet modal is open
      walletView: 'menu',  // menu | rewards | cash
      editingReward: null,
      view: 'main',        // main | admin
    };
    this._initialRenderDone = false;
    this._syncError = null;
    this._confirmKey = null;
    this._loginError = '';
    this._editRecurrence = null; // live value of the recurrence select while editing
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._integrationEntity()) this._subscribeToUpdates();
    if (!this._initialRenderDone && this._config) {
      this._initialRenderDone = true;
      this._loadData();
      this.requestUpdate();
      return;
    }
    this._followIntegration();

    if (this._data && this._resetDay !== todayStr()) {
      this._resetDay = todayStr();
      this._checkRecurrenceResets();
      this.requestUpdate();
    }
  }

  // ─── INTEGRATION MODE ───────────────────────────────────────────────────
  // With the Chore Tracker integration installed, data lives in
  // sensor.chore_tracker_data and saves go through a service. Nothing is
  // written to the dashboard, so Home Assistant never rebuilds the view.
  // Without it, the card falls back to the original dashboard storage.
  _integrationEntity() {
    return this._hass?.states?.[INTEGRATION_ENTITY] || null;
  }

  _dataFromEntity(entity) {
    const a = JSON.parse(JSON.stringify(entity.attributes || {}));
    return cacheChoreEmojis({
      members: a.members || [],
      chores: a.chores || [],
      pool: a.pool || [],
      rewards: a.rewards || [],
      history: a.history || [],
      settings: a.settings || {},
    });
  }

  // Home Assistant pushes the entity to every device whenever it changes —
  // that's the live sync. Adopt it unless this device has unsaved changes.
  _followIntegration() {
    const entity = this._integrationEntity();
    if (!entity || entity === this._lastEntity) return;
    this._lastEntity = entity;
    if (this._intSaveTimer || this._intSaving) return;
    const fresh = this._dataFromEntity(entity);
    if (JSON.stringify(fresh) === JSON.stringify(this._data)) return;
    const active = this.shadowRoot?.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT')) return;
    this._data = fresh;
    this.requestUpdate();
  }

  get _requireApproval() {
    return !!(this._config?.require_approval || this._data?.settings?.require_approval);
  }

  // Simple mode turns the card into a plain checklist: no points, money,
  // streaks, rewards or extra chores.
  get _simple() {
    return !!this._config?.simple_mode;
  }

  // The global setting forces approval on every chore; when it's off,
  // each chore decides for itself.
  _choreNeedsApproval(chore) {
    return this._requireApproval || chore?.requireApproval === true;
  }

  get hass() {
    return this._hass;
  }

  // Translator for the configured/user language, cached until it changes
  get _t() {
    const lang = this._config?.language || this._hass?.locale?.language || this._hass?.language || 'en';
    if (lang !== this._tLang) {
      this._tLang = lang;
      this._localize = makeLocalizer(lang);
    }
    return this._localize;
  }

  _recurLabel(c) {
    const t = this._t;
    if (c.recurrence === 'daily') return `🔁 ${t('daily')}`;
    if (c.recurrence === 'weekdays') return `🔁 ${t('weekdays')}`;
    if (c.recurrence === 'weekly') {
      const days = t('days');
      return `🔁 ${(c.recurrenceDays || []).map(d => days[d]).join(', ') || t('weekly')}`;
    }

    if (c.recurrence === 'biweekly') return `🔁 ${t('recur_biweekly')}`;
    if (c.recurrence === 'monthly') {
      return c.monthlyWeek
        ? `🔁 ${t('week_' + c.monthlyWeek)} ${t('days')[c.monthlyDay]}`
        : `🔁 ${t('recur_monthly')}: ${c.monthlyDay}`;
    }

    return '';
  }

  setConfig(config) {
    this._config = { ...DEFAULT_CONFIG, ...config };
    // Adopt UI state from a previous element for this card (HA re-creates
    // card elements after every dashboard save). The state object is mutated
    // in place, so the map entry stays current without re-registering.
    const uiKeys = [this._config.storage_key, this._config.title || 'default'].filter(Boolean);
    const existing = uiKeys.find(k => UI_STATE.has(k));
    if (existing) this._state = UI_STATE.get(existing);
    uiKeys.forEach(k => UI_STATE.set(k, this._state));
    // Data is embedded directly in the card config (written there by _saveData).
    // Load it synchronously so the card is ready on first render.
    this._loadData();
    this.requestUpdate();
  }

  _uiKey() {
    return this._config.storage_key || this._config.title || 'default';
  }

  // Restore scroll after HA rebuilt the view because of our own save.
  // Re-applied a few times because the view renders progressively.
  firstUpdated() {
    const entry = SCROLL_STATE.get(this._uiKey());
    if (!entry || Date.now() - entry.t > 8000) return;
    SCROLL_STATE.delete(this._uiKey());
    const restore = () => {
      const sc = findScrollContainer(this);
      sc.scrollTop = entry.top;
    };
    restore();
    setTimeout(restore, 120);
    setTimeout(restore, 400);
  }

  _storageKey() {
    return `chore_tracker_${(this._config.title || 'default').replace(/\s+/g, '_')}`;
  }

  // Synchronous: reads from config.data (written by _saveData via lovelace/config/save).
  // Falls back to localStorage for pre-v1.2 migration.
  _loadData() {
    const entity = this._integrationEntity();
    if (entity) {
      this._lastEntity = entity;
      this._data = this._dataFromEntity(entity);
      const legacy = this._config.data;
      const hasLegacy = legacy && typeof legacy === 'object' && (legacy.members || []).length;
      if (!this._data.members.length && hasLegacy && !this._importRequested) {
        // First run after installing the integration: carry the old
        // dashboard-stored data across. The service refuses if the store
        // already has data, so this can never double-count.
        this._importRequested = true;
        this._data = cacheChoreEmojis(JSON.parse(JSON.stringify({ ...legacy, settings: {} })));
        this._hass.callService('chore_tracker', 'import_data', { data: legacy })
          .then(() => console.info(`ChoreTracker v${CARD_VERSION}: imported dashboard data into the integration`))
          .catch(e => console.warn('ChoreTracker: import failed —', e?.message || e));
      }
      console.info(`ChoreTracker v${CARD_VERSION}: using the Chore Tracker integration (no dashboard writes)`);
      this._seedRewards();
      this._checkRecurrenceResets();
      return;
    }
    if (this._config.data && typeof this._config.data === 'object') {
      // HA deep-freezes the lovelace config it passes to cards, so clone it
      // to get mutable objects we can update.
      const d = JSON.parse(JSON.stringify(this._config.data));
      this._data = cacheChoreEmojis({
        members: d.members || [],
        chores: d.chores || [],
        pool: d.pool || [],
        rewards: d.rewards || [],
        history: d.history || [],
      });
      console.info(`ChoreTracker v${CARD_VERSION}: loaded data from dashboard config (synced)`);
      this._seedRewards();
      this._checkRecurrenceResets();
      return;
    }
    // Migration: check localStorage for data written by older versions
    try {
      const raw = lsGet(this._storageKey());
      if (raw) {
        this._data = cacheChoreEmojis(JSON.parse(raw));
        console.info(`ChoreTracker v${CARD_VERSION}: migrating localStorage data to dashboard config…`);
        this._seedRewards();
        this._checkRecurrenceResets();
        this._saveData(); // push to lovelace config so all devices see it
        return;
      }
    } catch (_) { }
    this._data = { members: [], chores: [], pool: [], rewards: [], history: [] };
    this._seedRewards();
  }

  // Give new installs a starter reward catalog. Only ever runs when the
  // rewards list is missing entirely — an empty list the user cleared on
  // purpose stays empty.
  _seedRewards() {
    if (!this._data.history) this._data.history = [];
    if (Array.isArray(this._data.rewards)) return;
    this._data.rewards = DEFAULT_REWARDS.map(r => ({ id: this._uid(), ...r }));
  }

  // Public save entry point. Writes localStorage immediately, then debounces
  // the (expensive, whole-dashboard) lovelace write so rapid toggles collapse
  // into a single save — this also shrinks the window for two devices
  // overwriting each other.
  _saveData() {
    lsSet(this._storageKey(), JSON.stringify(this._data));
    if (!this._hass) return;
    if (this._integrationEntity()) {
      // Short debounce just batches a burst of taps into one call; there's
      // no reload to avoid any more, so this doesn't need to wait seconds.
      clearTimeout(this._intSaveTimer);
      this._intSaveTimer = setTimeout(() => this._flushIntegrationSave(), 300);
      return;
    }
    clearTimeout(this._saveTimer);
    // Saving writes the dashboard config, and Home Assistant responds by
    // rebuilding the view — so every save costs a visible reload. We wait
    // until the user has been idle for a while, letting a whole session of
    // check-offs collapse into ONE save instead of one per tap. The card
    // itself updates instantly; only the cross-device write is deferred.
    // A pending save is flushed if the page is hidden or the card is removed.
    const delay = Math.max(1, num(this._config.sync_delay_seconds) || 8) * 1000;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this._flushSave();
    }, delay);
  }

  async _flushIntegrationSave() {
    clearTimeout(this._intSaveTimer);
    this._intSaveTimer = null;
    if (!this._hass) return;
    this._intSaving = true;
    try {
      const data = JSON.parse(JSON.stringify(this._data));
      data.settings = { ...(data.settings || {}), require_approval: !!this._config.require_approval };
      await this._hass.callService('chore_tracker', 'save_data', { data });
      this._setSyncError(null);
      this._retries = 0;
    } catch (e) {
      console.warn('ChoreTracker: integration save failed —', e?.message || e);
      this._retries = (this._retries || 0) + 1;
      if (this._retries === 1) this._failStamp = this._integrationEntity()?.last_updated;
      if (this._retries <= 6) {
        this._intSaveTimer = setTimeout(() => this._retrySave(), this._retries * 5000);
      } else {
        this._retries = 0;
        this._setSyncError('sync_failed');
      }
    } finally {
      this._intSaving = false;
    }
  }

  // If the server's data changed while we were waiting, take it instead of
  // overwriting it (e.g. an approval made from your phone).
  _retrySave() {
    const entity = this._integrationEntity();
    if (entity && entity.last_updated !== this._failStamp) {
      this._intSaveTimer = null;
      this._retries = 0;
      this._lastEntity = entity;
      this._data = this._dataFromEntity(entity);
      this._setSyncError(null);
      this._checkRecurrenceResets();
      return;
    }
    this._flushIntegrationSave();
  }

  _applyDeepLink() {
    const url = new URL(window.location.href);
    if (url.searchParams.get('chore_admin') !== '1') return;
    url.searchParams.delete('chore_admin'); // so a refresh doesn't re-trigger
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    this._setState({ view: 'admin', adminTab: 'chores', editingChore: null, editingMember: null });
  }

  // Don't strand a deferred save if the tab is backgrounded or closed.
  connectedCallback() {
    super.connectedCallback();

    this._onLocation ||= () => this._applyDeepLink();
    window.addEventListener('location-changed', this._onLocation);
    this._applyDeepLink();

    if (!this._flushOnHide) {
      this._flushOnHide = () => {
        if (this._intSaveTimer) this._flushIntegrationSave();
        if (this._saveTimer) {
          clearTimeout(this._saveTimer);
          this._saveTimer = null;
          this._flushSave();
        }
      };
    }
    window.addEventListener('pagehide', this._flushOnHide);
    document.addEventListener('visibilitychange', this._onVisibility ||= () => {
      if (document.visibilityState === 'hidden') this._flushOnHide();
    });
  }

  // Serialize lovelace writes: never two in flight, and a save requested
  // while one is running re-runs after it finishes (with the latest data).
  async _flushSave() {
    if (this._saving) {
      this._savePending = true;
      return;
    }
    this._saving = true;
    try {
      await this._writeToLovelace();
    } finally {
      this._saving = false;
      if (this._savePending) {
        this._savePending = false;
        this._flushSave();
      }
    }
  }

  _callWS(msg) {
    if (typeof this._hass.callWS === 'function') return this._hass.callWS(msg);
    if (this._hass.connection?.sendMessagePromise) return this._hass.connection.sendMessagePromise(msg);
    throw new Error('No WS API');
  }

  // Fetch the config of the dashboard this card lives on. Explicit config
  // wins, otherwise derive it from the page URL (first path segment).
  // The default dashboard ("lovelace") must be requested as url_path null.
  async _fetchDashboardConfig() {
    let urlPath = this._config.lovelace_url_path;
    if (!urlPath) {
      const seg = window.location.pathname.split('/')[1] || '';
      urlPath = seg;
    }
    if (!urlPath || urlPath === 'lovelace') urlPath = null;

    try {
      const cfg = await this._callWS({ type: 'lovelace/config', url_path: urlPath });
      return { cfg, urlPath };
    } catch (err) {
      // Fallback: search every storage-mode dashboard for this card
      const dashboards = await this._callWS({ type: 'lovelace/dashboards/list' });
      for (const dash of [{ url_path: null }, ...(dashboards || [])]) {
        if (dash.mode && dash.mode !== 'storage') continue;
        const p = dash.url_path === 'lovelace' ? null : dash.url_path;
        if (p === urlPath) continue; // already tried
        try {
          const cfg = await this._callWS({ type: 'lovelace/config', url_path: p });
          if (JSON.stringify(cfg).includes('custom:chore-tracker-card')) {
            return { cfg, urlPath: p };
          }
        } catch (_) { /* dashboard has no stored config — skip */ }
      }
      throw err;
    }
  }

  // Find this card's node inside a dashboard config tree, using the same
  // identity rules as saving: storage_key first, then legacy title match.
  _findCardNode(cfg) {
    const myKey = this._config.storage_key || null;
    const matches = (node) => {
      if (node.type !== 'custom:chore-tracker-card') return false;
      if (myKey) return node.storage_key === myKey;
      return !node.storage_key &&
        (node.title || '') === (this._config.title || 'Chore Tracker');
    };
    let result = null;
    const walk = (nodes) => {
      if (!Array.isArray(nodes) || result) return;
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        if (matches(node)) { result = node; return; }
        walk(node.cards);
        if (node.card) walk([node.card]);
      }
    };
    for (const view of (cfg.views || [])) {
      walk(view.cards);
      for (const section of (view.sections || [])) {
        walk(section.cards);
      }
    }
    return result;
  }

  // Writes data into the card's own lovelace dashboard config entry so it is
  // shared across ALL HA users and devices, not just the current browser.
  // The config is re-fetched immediately before every save so we patch the
  // freshest version of the dashboard.
  async _writeToLovelace() {
    if (!this._hass) return;
    try {
      const fetched = await this._fetchDashboardConfig();
      const cfg = JSON.parse(JSON.stringify(fetched.cfg));
      const node = this._findCardNode(cfg);

      if (node) {
        node.data = JSON.parse(JSON.stringify(this._data));
        // Stamp a permanent identity on first save so future matching
        // doesn't depend on the title.
        if (!node.storage_key) {
          node.storage_key = this._config.storage_key || this._uid();
          this._config = { ...this._config, storage_key: node.storage_key };
        }
        // Remember where the user is — HA will rebuild the view after this
        // save, and firstUpdated() puts them back.
        const sc = findScrollContainer(this);
        SCROLL_STATE.set(this._uiKey(), { top: sc.scrollTop, t: Date.now() });

        await this._callWS({
          type: 'lovelace/config/save',
          url_path: fetched.urlPath,
          config: cfg,
        });
        this._lastLocalSave = Date.now();
        this._setSyncError(null);
        console.info(`ChoreTracker v${CARD_VERSION}: data saved to dashboard config (synced to all devices)`);
      } else {
        this._setSyncError('card_not_found');
        console.warn('ChoreTracker: could not find card in lovelace config — data saved to localStorage only');
      }
    } catch (e) {
      this._setSyncError('sync_failed');
      console.warn('ChoreTracker: lovelace save failed —', e.message || e);
    }
  }

  // Surface sync failures in the card instead of only the console. With lit's
  // diffed rendering this is safe to do mid-edit — unrelated DOM is untouched.
  _setSyncError(message) {
    this._syncError = message || null;
    this.requestUpdate();
  }

  // ─── LIVE REFRESH ───────────────────────────────────────────────────────
  // HA fires lovelace_updated whenever any client saves the dashboard.
  // Pull the fresh data so this device updates without a page reload —
  // but never while the user is in the middle of something.
  _subscribeToUpdates() {
    if (this._updatesSubscribed || !this._hass?.connection?.subscribeEvents) return;
    this._updatesSubscribed = true;
    this._hass.connection.subscribeEvents(() => {
      clearTimeout(this._refreshTimer);
      this._refreshTimer = setTimeout(() => this._refreshFromServer(), 400);
    }, 'lovelace_updated');
  }

  _isUserBusy() {
    if (this._state.view === 'admin') return true;
    if (this._state.claimingChore) return true;
    const active = this.shadowRoot?.activeElement;
    return !!(active && (active.tagName === 'INPUT' || active.tagName === 'SELECT'));
  }

  async _refreshFromServer() {
    if (this._integrationEntity()) return;
    // Ignore the echo of our own save
    if (this._saving || this._saveTimer || (Date.now() - (this._lastLocalSave || 0)) < 2000) return;
    if (this._isUserBusy()) return;
    try {
      const { cfg } = await this._fetchDashboardConfig();
      const node = this._findCardNode(cfg);
      if (!node || !node.data) return;
      const fresh = cacheChoreEmojis(JSON.parse(JSON.stringify(node.data)));
      if (JSON.stringify(fresh) === JSON.stringify(this._data)) return; // nothing new
      this._data = fresh;
      lsSet(this._storageKey(), JSON.stringify(fresh));
      this._checkRecurrenceResets();
      this.requestUpdate();
      console.info(`ChoreTracker v${CARD_VERSION}: refreshed data from another device`);
    } catch (_) { /* transient — next lovelace_updated will retry */ }
  }

  _uid() {
    return Math.random().toString(36).slice(2, 10);
  }

  // Don't lose a debounced save if the card is removed (dashboard switch,
  // edit mode, etc.) before the timer fires.
  disconnectedCallback() {
    super.disconnectedCallback();

    this._endChoreDrag(false);
    if (this._onLocation) window.removeEventListener('location-changed', this._onLocation);
    if (this._flushOnHide) window.removeEventListener('pagehide', this._flushOnHide);
    if (this._onVisibility) document.removeEventListener('visibilitychange', this._onVisibility);
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
      this._flushSave();
    }
  }

  // One-time chores (including ones claimed from the Available Chores pool)
  // have no recurrence, so they were never cleared and piled up on the list
  // forever. Once the day they were completed has passed they drop off, and
  // a chore every assigned member has finished is removed outright.
  _retireFinishedOneOffs(today) {
    const chores = this._data.chores || [];
    const keep = [];
    let changed = false;

    chores.forEach(chore => {
      const oneOff = !chore.recurrence || chore.recurrence === 'none';
      if (!oneOff) { keep.push(chore); return; }

      const states = chore.memberStates || {};
      const assigned = chore.assignedTo || [];
      assigned.forEach(memberId => {
        const st = states[memberId];
        if (!st || !st.completed || st.archived) return;
        // No completedDate means it predates this version — it has been
        // sitting there since before the upgrade, so retire it now.
        if (st.completedDate !== today) {
          st.archived = true;
          changed = true;
        }
      });

      const everyoneDone = assigned.length > 0 &&
        assigned.every(memberId => (states[memberId] || {}).archived);
      if (everyoneDone) changed = true;
      else keep.push(chore);
    });

    if (keep.length !== chores.length) this._data.chores = keep;
    return changed;
  }

  // A claimed Available Chore goes back in the pool once the member's copy
  // has been retired (the day after it was finished), so it can be claimed
  // again every day. "Once a week" chores remember when they were finished
  // and stay hidden until next week; if one was claimed but not finished by
  // the end of the day, it goes back so anyone can claim it again.
  // Runs before one-off retirement so finished copies are still visible.
  _releaseFinishedClaims(today) {
    let changed = false;
    const chores = this._data.chores || [];
    (this._data.pool || []).forEach(p => {
      if (!p.claimedBy) return;
      const copy = chores.find(c => c._poolRef === p.id);
      if (!copy) { p.claimedBy = null; changed = true; return; }
      const st = (copy.memberStates || {})[p.claimedBy] || {};
      if (st.completed && st.completedDate && st.completedDate !== today && p.doneDate !== st.completedDate) {
        p.doneDate = st.completedDate;
        changed = true;
      }
      const claimedBefore = copy.claimedDate && copy.claimedDate !== today;
      if (p.weekly && claimedBefore && !st.completed && !st.pending) {
        this._data.chores = (this._data.chores || []).filter(c => c !== copy);
        p.claimedBy = null;
        changed = true;
      }
    });
    if (changed) {
      const live = new Set((this._data.chores || []).map(c => c._poolRef).filter(Boolean));
      (this._data.pool || []).forEach(p => { if (p.claimedBy && !live.has(p.id)) p.claimedBy = null; });
    }
    return changed;
  }

  _doneThisWeek(poolChore, today = todayStr()) {
    return !!(poolChore.weekly && poolChore.doneDate &&
      weekStartKey(poolChore.doneDate) === weekStartKey(today));
  }

  // Auto-reset chores based on recurrence schedule
  _checkRecurrenceResets() {
    const today = todayStr();
    let changed = this._releaseFinishedClaims(today);
    changed = this._retireFinishedOneOffs(today) || changed;
    if (changed) {
      const live = new Set((this._data.chores || []).map(c => c._poolRef).filter(Boolean));
      (this._data.pool || []).forEach(p => { if (p.claimedBy && !live.has(p.id)) p.claimedBy = null; });
    }
    (this._data.chores || []).forEach(chore => {
      if (!chore.recurrence || chore.recurrence === 'none') return;
      (chore.assignedTo || []).forEach(memberId => {
        if (!chore.memberStates) chore.memberStates = {};
        if (!chore.memberStates[memberId]) chore.memberStates[memberId] = {};
        const state = chore.memberStates[memberId];
        const lastReset = state.lastResetDate || '';
        if (lastReset === today) return; // already handled today

        if (isChoreDueOn(chore, new Date())) {
          // Recurrence reset unchecks the chore but the member KEEPS the
          // points/dollars they earned — earnings are only removed when a
          // chore is manually unchecked or an admin resets it.
          chore.memberStates[memberId] = { completed: false, lastResetDate: today };
          changed = true;
        }
      });
    });
    if (changed) this._saveData();
  }

  // Every chore assigned to a member, regardless of which day it falls on.
  _getMemberChoresAll(memberId) {
    return (this._data.chores || [])
      .filter(c => (c.assignedTo || []).includes(memberId))
      .filter(c => !((c.memberStates || {})[memberId] || {}).archived);
  }

  // Chores a member should actually see today — a chore set for Tue/Wed
  // doesn't appear on Monday.
  _getMemberChores(memberId) {
    return (this._data.chores || [])
      .filter(c => (c.assignedTo || []).includes(memberId))
      .filter(c => isChoreDueOn(c, new Date()))
      .filter(c => !((c.memberStates || {})[memberId] || {}).archived)
      .map(c => {
        const ms = ((c.memberStates || {})[memberId] || {});
        return {
          ...c,
          completed: ms.completed || false,
          // Only meaningful while the chore requires approval — ignore stale flags
          pending: (this._choreNeedsApproval(c) && ms.pending && !ms.completed) || false,
        };
      });
  }

  _allChoresDone(memberId) {
    const chores = this._getMemberChores(memberId);
    return chores.length > 0 && chores.every(c => c.completed);
  }

  // Main chores = assigned chores, excluding ones claimed from the pool.
  // Only these count toward the weekly streak bonus.
  _getMainChores(memberId) {
    return this._getMemberChores(memberId).filter(c => !c._poolRef);
  }

  _allMainChoresDone(memberId) {
    const chores = this._getMainChores(memberId);
    return chores.length > 0 && chores.every(c => c.completed);
  }

  // Length of the run of consecutive perfect days ending on the most recent
  // one, plus the date that run started. Returns { length, start }.
  // Walk back from today counting consecutive good days. A day where nothing
  // was scheduled keeps the chain alive (nothing was asked, nothing failed),
  // and today never breaks a streak because the day isn't over yet.
  _streakRun(member) {
    const perfect = new Set(member.perfectDays || []);
    const main = this._getMemberChoresAll(member.id).filter(c => !c._poolRef);
    if (!main.length) return { length: 0, start: null };

    let length = 0;
    let start = null;
    const today = new Date();
    for (let i = 0; i < 120; i++) {
      const day = new Date(today);
      day.setDate(today.getDate() - i);
      const key = dateKey(day);
      const scheduled = main.some(c => isChoreDueOn(c, day));

      if (!scheduled || perfect.has(key)) {
        length++;
        start = key;
        continue;
      }
      if (i === 0) continue; // today is still in progress
      break;
    }
    return { length, start };
  }

  _streakInfo(member) {
    const run = this._streakRun(member);
    return { length: run.length, toGo: STREAK_DAYS - (run.length % STREAK_DAYS) };
  }

  // Called whenever a member's completions change. Records today as a perfect
  // day once all main chores are done, and pays the bonus every STREAK_DAYS
  // consecutive perfect days.
  _updateStreak(memberId) {
    if (this._simple) return; // would silently pay bonus points
    const member = (this._data.members || []).find(m => m.id === memberId);
    if (!member) return;
    const today = todayStr();
    if (!Array.isArray(member.perfectDays)) member.perfectDays = [];

    if (this._allMainChoresDone(memberId)) {
      if (!member.perfectDays.includes(today)) member.perfectDays.push(today);
    } else {
      // Un-checked something — today is no longer perfect
      member.perfectDays = member.perfectDays.filter(d => d !== today);
    }
    // Keep the log bounded
    member.perfectDays = [...new Set(member.perfectDays)].sort().slice(-120);

    const run = this._streakRun(member);
    const streak = member.streak || { start: null, awarded: 0 };
    if (streak.start !== run.start) {
      // New run — start paying bonuses from scratch
      streak.start = run.start;
      streak.awarded = 0;
    }
    const due = Math.floor(run.length / STREAK_DAYS);
    if (due > streak.awarded) {
      const bonus = (due - streak.awarded) * STREAK_BONUS_POINTS;
      member.points = num(member.points) + bonus;
      streak.awarded = due;
      this._fireHAEvent('chore_tracker_streak_bonus', {
        member: member.name,
        days: run.length,
        points: bonus,
      });
    } else if (due < streak.awarded) {
      streak.awarded = due; // run shortened by an un-check
    }
    member.streak = streak;
  }

  _getPoolChores() {
    return (this._data.pool || []).filter(c => !c.claimedBy && !this._doneThisWeek(c));
  }

  _eligibleClaimers() {
    return (this._data.members || []).filter(m => this._allChoresDone(m.id));
  }

  // ─── RENDER ──────────────────────────────────────────────────────────────

  render() {
    if (!this._config || !this._data) return nothing;

    // Default active tab to first member or pool
    if (!this._state.activeTab || (this._simple && this._state.activeTab === 'pool')) {
      const first = (this._data.members || [])[0];
      this._state.activeTab = first ? first.id : (this._simple ? null : 'pool');
    }

    return html`
      <ha-card>
        ${this._syncError ? html`<div class="sync-banner">⚠️ ${this._t(this._syncError)}</div>` : nothing}
        ${this._state.view === 'admin' ? this._renderAdmin() : this._renderMain()}
      </ha-card>
    `;
  }

  _setState(patch) {
    Object.assign(this._state, patch);
    this.requestUpdate();
  }

  _renderMain() {
    const members = this._data.members || [];
    const poolCount = this._getPoolChores().length;
    const activeTab = this._state.activeTab;
    // With few tabs, show roomy full-width tabs carrying each member's progress;
    // with many, fall back to the compact scrolling tabs.
    const wide = members.length + (this._simple ? 0 : 1) <= WIDE_TAB_LIMIT;

    return html`
      <div class="header">
        <span class="header-title">${this._config.title || 'Chore Tracker'}</span>
        <button class="icon-btn" title="Admin"
          @click=${() => this._setState({ view: 'admin', editingChore: null, editingMember: null })}>⚙️</button>
      </div>
      <div class="tab-bar ${wide ? 'wide' : ''}">
        ${members.map(m => {
      const chores = this._getMemberChores(m.id);
      const done = chores.filter(c => c.completed).length;
      const total = chores.length;
      const allDone = total > 0 && done === total;
      const pct = total ? Math.round((done / total) * 100) : 0;
      const streak = !this._simple && wide ? this._streakInfo(m).length : 0;
      return html`
            <button class="member-tab ${activeTab === m.id ? 'active' : ''}"
              @click=${() => this._setState({ activeTab: m.id, claimingChore: null, claimingMember: null })}>
              <span class="tab-avatar ${allDone ? 'done' : ''}">${m.avatar || m.name[0].toUpperCase()}</span>
              ${wide ? html`
                <span class="tab-info">
                  <span class="tab-name-row">
                    <span class="tab-name">${m.name}</span>
                    ${streak > 0 ? html`<span class="stat-chip streak-chip">🔥 ${streak}</span>` : nothing}
                  </span>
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
        ${this._simple ? nothing : html`<button class="member-tab ${activeTab === 'pool' ? 'active' : ''}"
          @click=${() => this._setState({ activeTab: 'pool', claimingChore: null, claimingMember: null })}>
          <span class="tab-avatar pool-icon">📋</span>
          ${wide ? html`<span class="tab-info"><span class="tab-name">${this._t('available_chores')}</span></span>`
          : html`<span class="tab-name">${this._t('available_chores')}</span>`}
          ${poolCount > 0 ? html`<span class="tab-badge">${poolCount}</span>` : nothing}
        </button>`}
      </div>
      <div class="tab-content">
        ${activeTab === 'pool' ? this._renderPool() : this._renderMemberPanel(activeTab)}
      </div>
      ${this._simple ? nothing : this._renderTotalsFooter()}
      ${this._state.claimingChore && !this._simple ? this._renderClaimModal() : nothing}
      ${this._state.walletMember && !this._simple ? this._renderWalletModal() : nothing}
    `;
  }

  // Totals pinned to the bottom of the card. By default this shows ONLY the
  // member whose tab is open — siblings can't compare balances at a glance.
  // Set show_family_totals: true to opt into an everyone-at-once scoreboard.
  _renderTotalsFooter() {
    const members = this._data.members || [];
    if (!members.length) return nothing;

    const showAll = !!this._config.show_family_totals;
    const shown = showAll
      ? members
      : members.filter(m => m.id === this._state.activeTab);
    // Nothing to show on the Available Chores tab in per-member mode
    if (!shown.length) return nothing;

    return html`
      <div class="totals-footer">
        ${showAll ? html`<div class="totals-label">${this._t('totals')}</div>` : nothing}
        <div class="totals-row">
          ${shown.map(m => html`
            <button class="total-chip ${showAll ? '' : 'solo'}"
              @click=${() => this._setState({ walletMember: m.id, walletView: 'menu' })}>
              <span class="total-avatar">${m.avatar || m.name[0].toUpperCase()}</span>
              <span class="total-name">${m.name}</span>
              <span class="total-vals">
                <span class="total-pts">⭐ ${num(m.points)}</span>
                <span class="total-money">💵 $${num(m.dollars).toFixed(2)}</span>
              </span>
              ${showAll ? nothing : html`<span class="total-cta">🎁 ${this._t('rewards')}</span>`}
            </button>
          `)}
        </div>
      </div>
    `;
  }

  _renderWalletModal() {
    const m = (this._data.members || []).find(x => x.id === this._state.walletMember);
    if (!m) return nothing;
    const close = () => this._setState({ walletMember: null, walletView: 'menu' });
    const view = this._state.walletView || 'menu';
    const points = num(m.points);
    const dollars = num(m.dollars);

    if (view === 'rewards') {
      const rewards = this._data.rewards || [];
      return html`
        <div class="modal-overlay" @click=${close}>
          <div class="modal wide-modal" @click=${e => e.stopPropagation()}>
            <div class="modal-title">🎁 ${this._t('redeem_points')}</div>
            <div class="modal-subtitle">${this._t('balance_points', { name: m.name, points })}</div>
            <div class="rewards-list">
              ${rewards.length ? rewards.map(r => {
        const afford = points >= num(r.cost);
        return html`
                  <button class="reward-row ${afford ? '' : 'locked'}" ?disabled=${!afford}
                    @click=${() => this._redeemReward(m.id, r.id)}>
                    <span class="reward-emoji">${r.emoji || '🎁'}</span>
                    <span class="reward-label">${r.label}</span>
                    <span class="reward-cost">⭐ ${num(r.cost)}</span>
                  </button>
                `;
      }) : html`<div class="empty">${this._t('no_rewards')}</div>`}
            </div>
            <button class="secondary-btn" @click=${() => this._setState({ walletView: 'menu' })}>${this._t('back')}</button>
          </div>
        </div>
      `;
    }

    if (view === 'cash') {
      return html`
        <div class="modal-overlay" @click=${close}>
          <div class="modal" @click=${e => e.stopPropagation()}>
            <div class="modal-title">💵 ${this._t('cash_out')}</div>
            <div class="modal-subtitle">${this._t('cash_out_confirm', { name: m.name, amount: dollars.toFixed(2) })}</div>
            <div class="form-actions">
              <button class="primary-btn" ?disabled=${dollars <= 0}
                @click=${() => this._cashOut(m.id)}>${this._t('cash_out_do', { amount: dollars.toFixed(2) })}</button>
              <button class="secondary-btn" @click=${() => this._setState({ walletView: 'menu' })}>${this._t('back')}</button>
            </div>
          </div>
        </div>
      `;
    }

    const streak = this._streakInfo(m);
    return html`
      <div class="modal-overlay" @click=${close}>
        <div class="modal" @click=${e => e.stopPropagation()}>
          <div class="modal-title">
            <span class="modal-avatar inline-av">${m.avatar || m.name[0].toUpperCase()}</span> ${m.name}
          </div>
          <div class="wallet-balances">
            <div class="wallet-bal"><div class="wallet-num">⭐ ${points}</div><div class="wallet-cap">${this._t('pts')}</div></div>
            <div class="wallet-bal"><div class="wallet-num">💵 $${dollars.toFixed(2)}</div><div class="wallet-cap">${this._t('earned')}</div></div>
          </div>
          <div class="streak-line">
            ${streak.length > 0
        ? html`🔥 ${this._t('streak_days', { days: streak.length })} · ${this._t('streak_to_go', { n: streak.toGo, points: STREAK_BONUS_POINTS })}`
        : html`🔥 ${this._t('streak_none', { days: STREAK_DAYS, points: STREAK_BONUS_POINTS })}`}
          </div>
          <div class="modal-members">
            <button class="modal-member-btn" @click=${() => this._setState({ walletView: 'rewards' })}>
              <span class="modal-avatar points-av">🎁</span>
              <span class="modal-member-name">${this._t('redeem_points')}</span>
            </button>
            <button class="modal-member-btn" ?disabled=${dollars <= 0} @click=${() => this._setState({ walletView: 'cash' })}>
              <span class="modal-avatar money-av">💵</span>
              <span class="modal-member-name">${this._t('cash_out')}</span>
            </button>
          </div>
          ${this._renderMemberHistory(m.id)}
          <button class="secondary-btn" @click=${close}>${this._t('cancel')}</button>
        </div>
      </div>
    `;
  }

  _renderMemberHistory(memberId) {
    const rows = (this._data.history || []).filter(h => h.memberId === memberId).slice(-5).reverse();
    if (!rows.length) return nothing;
    return html`
      <div class="history-block">
        <div class="section-label">${this._t('recent_activity')}</div>
        ${rows.map(h => html`
          <div class="history-row">
            <span>${h.emoji || (h.type === 'cash' ? '💵' : '🎁')} ${h.label}</span>
            <span class="history-cost">${this._historyAmount(h)}</span>
          </div>
        `)}
      </div>
    `;
  }

  // Redemptions and cash-outs are always deductions; manual adjustments can go
  // either way, so they're shown signed.
  _historyAmount(entry) {
    if (entry.type === 'adjust') {
      const parts = [];
      const points = num(entry.points);
      const dollars = num(entry.dollars);
      if (points) parts.push(`${points > 0 ? '+' : ''}${points}⭐`);
      if (dollars) parts.push(`${dollars > 0 ? '+' : '-'}$${Math.abs(dollars).toFixed(2)}`);
      return parts.join(' ') || '—';
    }
    if (entry.type === 'streak') return '🔥';
    if (entry.type === 'cash') return `-$${num(entry.dollars).toFixed(2)}`;
    return `-⭐${num(entry.points)}`;
  }

  _logHistory(entry) {
    if (!Array.isArray(this._data.history)) this._data.history = [];
    this._data.history.push({ id: this._uid(), date: todayStr(), ...entry });
    // Keep the log from growing without bound
    if (this._data.history.length > 200) {
      this._data.history = this._data.history.slice(-200);
    }
  }

  _redeemReward(memberId, rewardId) {
    const member = (this._data.members || []).find(m => m.id === memberId);
    const reward = (this._data.rewards || []).find(r => r.id === rewardId);
    if (!member || !reward) return;
    const cost = num(reward.cost);
    if (num(member.points) < cost) return;

    member.points = num(member.points) - cost;
    this._logHistory({
      memberId, type: 'reward', label: reward.label, emoji: reward.emoji, points: cost,
    });
    this._fireHAEvent('chore_tracker_reward_redeemed', {
      member: member.name, reward: reward.label, points: cost,
      points_remaining: num(member.points),
    });
    this._saveData();
    this._setState({ walletView: 'menu' });
  }

  _cashOut(memberId) {
    const member = (this._data.members || []).find(m => m.id === memberId);
    if (!member) return;
    const amount = round2(member.dollars);
    if (amount <= 0) return;

    member.dollars = 0;
    this._logHistory({
      memberId, type: 'cash', label: this._t('cash_out'), emoji: '💵', dollars: amount,
    });
    this._fireHAEvent('chore_tracker_cash_out', { member: member.name, amount });
    this._saveData();
    this._setState({ walletView: 'menu' });
  }

  _renderMemberPanel(memberId) {
    const m = (this._data.members || []).find(x => x.id === memberId);
    if (!m) return html`<div class="empty">${this._t('member_not_found')}</div>`;

    const chores = this._getMemberChores(m.id);
    const allDone = chores.length > 0 && chores.every(c => c.completed);
    const poolAvailable = this._getPoolChores().length > 0;

    return html`
      <div class="chores-list">
        ${chores.length ? chores.map(c => html`
          <div class="chore-item ${c.completed ? 'completed' : ''} ${c.pending ? 'pending' : ''}">
            <button class="chore-check ${c.completed ? 'checked' : ''} ${c.pending ? 'pending' : ''}"
              @click=${() => this._toggleChore(c.id, m.id)}>
              ${c.completed ? '✔' : c.pending ? '⏳' : ''}
            </button>
            <span class="chore-emoji">${c.emoji || c.autoEmoji}</span>
            <div class="chore-body">
              <span class="chore-title">${c.title}</span>
            </div>
            <div class="chore-rewards">
              ${!this._simple && c.points ? html`<span class="reward-badge points">⭐${c.points}</span>` : nothing}
              ${!this._simple && c.dollars ? html`<span class="reward-badge dollars">💵$${num(c.dollars).toFixed(2)}</span>` : nothing}
            </div>
          </div>
        `) : html`<div class="empty">${this._getMemberChoresAll(m.id).length
        ? this._t('nothing_due_today')
        : this._t('no_chores_assigned')
        }</div>`}
      </div>
      ${allDone && poolAvailable && !this._simple ? html`
        <div class="claim-banner" @click=${() => this._setState({ activeTab: 'pool' })}>
          ${this._t('all_done_banner')}
        </div>
      ` : nothing}
    `;
  }

  _renderPool() {
    const pool = this._getPoolChores();
    const eligibles = this._eligibleClaimers();
    const claimed = (this._data.pool || []).filter(c => c.claimedBy);

    return html`
      <div class="pool-header">
        <div class="pool-info">
          ${eligibles.length > 0
        ? html`<span class="pool-eligible">✅ ${this._t('can_claim', { names: eligibles.map(m => m.name).join(', ') })}</span>`
        : html`<span class="pool-none">${this._t('complete_all_to_claim')}</span>`}
        </div>
      </div>
      <div class="chores-list">
        ${pool.length ? pool.map(c => html`
          <div class="chore-item">
            <span class="chore-emoji">${c.emoji || c.autoEmoji}</span>
            <div class="chore-body">
              <span class="chore-title">${c.title}</span>
            </div>
            <div class="chore-rewards">
              ${c.points ? html`<span class="reward-badge points">⭐${c.points}</span>` : nothing}
              ${c.dollars ? html`<span class="reward-badge dollars">💵$${num(c.dollars).toFixed(2)}</span>` : nothing}
            </div>
            <button class="claim-btn ${eligibles.length === 0 ? 'disabled' : ''}"
              ?disabled=${eligibles.length === 0}
              title=${eligibles.length === 0 ? this._t('no_eligible') : ''}
              @click=${() => this._setState({ claimingChore: c.id })}>
              ${this._t('claim')}
            </button>
          </div>
        `) : html`<div class="empty">${this._t('no_pool_chores')}</div>`}
      </div>
      ${claimed.length > 0 ? html`
        <div class="section-label">${this._t('already_claimed')}</div>
        <div class="chores-list claimed-list">
          ${claimed.map(c => {
          const claimer = (this._data.members || []).find(m => m.id === c.claimedBy);
          return html`
              <div class="chore-item claimed">
                <span class="chore-emoji">${c.emoji || c.autoEmoji}</span>
                <div class="chore-body">
                  <span class="chore-title">${c.title}</span>
                  <span class="chore-recur">${this._t('claimed_by', { name: claimer ? claimer.name : this._t('unknown') })}</span>
                </div>
              </div>
            `;
        })}
        </div>
      ` : nothing}
    `;
  }

  _renderClaimModal() {
    const choreId = this._state.claimingChore;
    const chore = (this._data.pool || []).find(c => c.id === choreId);
    if (!chore) return nothing;
    const close = () => this._setState({ claimingChore: null, claimingMember: null });
    const memberId = this._state.claimingMember;

    // Step 2: this chore offers points AND money — pick one
    if (memberId) {
      const m = (this._data.members || []).find(x => x.id === memberId);
      return html`
        <div class="modal-overlay" @click=${close}>
          <div class="modal" @click=${e => e.stopPropagation()}>
            <div class="modal-title">${chore.emoji || chore.autoEmoji} ${chore.title}</div>
            <div class="modal-subtitle">${this._t('pick_reward', { name: m ? m.name : '' })}</div>
            <div class="modal-members">
              <button class="modal-member-btn reward-choice" @click=${() => this._claimChore(choreId, memberId, 'points')}>
                <span class="modal-avatar points-av">⭐</span>
                <span class="modal-member-name">${num(chore.points)} ${this._t('pts')}</span>
              </button>
              <button class="modal-member-btn reward-choice" @click=${() => this._claimChore(choreId, memberId, 'dollars')}>
                <span class="modal-avatar money-av">💵</span>
                <span class="modal-member-name">$${num(chore.dollars).toFixed(2)}</span>
              </button>
            </div>
            <button class="secondary-btn" @click=${() => this._setState({ claimingMember: null })}>${this._t('back')}</button>
          </div>
        </div>
      `;
    }

    // Step 1: who is claiming it
    const eligibles = this._eligibleClaimers();
    return html`
      <div class="modal-overlay" @click=${close}>
        <div class="modal" @click=${e => e.stopPropagation()}>
          <div class="modal-title">${this._t('assign')} "${chore.emoji || chore.autoEmoji} ${chore.title}"</div>
          <div class="modal-subtitle">${this._t('who_claiming')}</div>
          <div class="modal-members">
            ${eligibles.map(m => html`
              <button class="modal-member-btn" @click=${() => this._claimChore(choreId, m.id)}>
                <span class="modal-avatar">${m.avatar || m.name[0].toUpperCase()}</span>
                <span>${m.name}</span>
              </button>
            `)}
          </div>
          <button class="secondary-btn" @click=${close}>${this._t('cancel')}</button>
        </div>
      </div>
    `;
  }

  // ─── ADMIN ────────────────────────────────────────────────────────────────

  _renderAdmin() {
    if (!this._state.adminUnlocked && this._adminPassword !== '') return this._renderAdminLogin();
    const tab = this._state.adminTab;
    return html`
      <div class="header">
        <span class="header-title">${this._t('admin_console')}</span>
        <button class="icon-btn" title=${this._adminPassword === '' ? this._t('close') : 'Lock'}
          @click=${() => this._setState({ view: 'main', adminUnlocked: false, resettingChore: null })}>${this._adminPassword === '' ? '✕' : '🔒'}</button>
      </div>
      <div class="tab-bar admin-tabs">
        ${(this._simple ? ['chores', 'members'] : ['chores', 'members', 'pool', 'rewards']).map(t => html`
          <button class="member-tab ${tab === t ? 'active' : ''}"
            @click=${() => this._setState({ adminTab: t, editingChore: null, editingMember: null, resettingChore: null, editingReward: null })}>
            ${t === 'chores' ? this._t('chores')
        : t === 'members' ? this._t('members')
          : t === 'pool' ? this._t('available_chores')
            : this._t('rewards')}
          </button>
        `)}
      </div>
      <div class="tab-content">
        ${tab === 'chores' ? this._renderAdminChores() : nothing}
        ${tab === 'members' ? this._renderAdminMembers() : nothing}
        ${tab === 'pool' ? this._renderAdminPool() : nothing}
        ${tab === 'rewards' ? this._renderAdminRewards() : nothing}
      </div>
      ${this._state.resettingChore ? this._renderResetModal() : nothing}
    `;
  }

  // Per-member reset picker: shows each assigned member with their current
  // status; tapping resets just that member. "Reset for all" clears everyone.
  _renderResetModal() {
    const chore = (this._data.chores || []).find(c => c.id === this._state.resettingChore);
    if (!chore) return nothing;
    const members = (chore.assignedTo || [])
      .map(id => (this._data.members || []).find(m => m.id === id))
      .filter(Boolean);

    // Only members with something to clear are listed — resetting anyone else is a no-op.
    const resettable = members.filter(m => {
      const st = (chore.memberStates || {})[m.id] || {};
      return st.completed || (st.pending && this._choreNeedsApproval(chore));
    });
    const close = () => this._setState({ resettingChore: null, resetSelected: [] });
    const selected = (this._state.resetSelected || []).filter(id => resettable.some(m => m.id === id));
    const toggle = (id) => {
      const next = selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id];
      this._setState({ resetSelected: next });
    };

    return html`
      <div class="modal-overlay" @click=${close}>
        <div class="modal" @click=${e => e.stopPropagation()}>
          <div class="modal-title">🔄 ${this._t('reset_completion')}: ${chore.emoji || chore.autoEmoji} ${chore.title}</div>
          <div class="modal-subtitle">${resettable.length ? this._t('who_reset') : this._t('reset_nothing')}</div>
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
              @click=${() => { this._resetChoreForMembers(chore.id, selected); close(); }}>
              ${this._t('reset_selected', { n: selected.length })}
            </button>
            <button class="secondary-btn" @click=${close}>${this._t('close')}</button>
          </div>
        </div>
      </div>
    `;
  }

  // Reset the chosen members' completion of a chore (deducting earnings for
  // any that were completed) and save once.
  _resetChoreForMembers(choreId, memberIds) {
    const chore = (this._data.chores || []).find(c => c.id === choreId);
    if (!chore) return;
    memberIds.forEach(memberId => {
      const st = (chore.memberStates || {})[memberId];
      if (!st) return;
      if (st.completed) {
        const member = (this._data.members || []).find(m => m.id === memberId);
        if (member) {
          member.points = Math.max(0, num(member.points) - num(chore.points));
          member.dollars = Math.max(0, round2(num(member.dollars) - num(chore.dollars)));
        }
      }
      delete chore.memberStates[memberId];
    });
    this._saveData();
    this.requestUpdate();
  }

  _renderAdminLogin() {
    return html`
      <div class="header">
        <button class="back-btn" @click=${() => this._setState({ view: 'main' })}>← ${this._t('back')}</button>
        <span class="header-title">${this._t('admin_console')}</span>
      </div>
      <div class="admin-login">
        <div class="login-icon">🔐</div>
        <div class="login-title">${this._t('enter_admin_password')}</div>
        <input class="admin-input" id="admin-password" type="password" placeholder=${this._t('password')}
          @keydown=${e => { if (e.key === 'Enter') this._adminLogin(); }} />
        <div class="login-error">${this._loginError}</div>
        <button class="primary-btn" @click=${() => this._adminLogin()}>${this._t('unlock')}</button>
      </div>
    `;
  }

  // Two-tap confirmation for destructive actions: first tap arms the button
  // (turns red / shows "Confirm?"), second tap within 3s executes.
  _confirmThen(key, fn) {
    if (this._confirmKey === key) {
      this._confirmKey = null;
      clearTimeout(this._confirmTimer);
      fn();
      return;
    }
    this._confirmKey = key;
    clearTimeout(this._confirmTimer);
    this._confirmTimer = setTimeout(() => {
      this._confirmKey = null;
      this.requestUpdate();
    }, 3000);
    this.requestUpdate();
  }

  _dangerBtn(key, label, fn) {
    const armed = this._confirmKey === key;
    return html`
      <button class="danger-btn ${armed ? 'armed' : ''}" @click=${() => this._confirmThen(key, fn)}>
        ${armed ? this._t('confirm') : label}
      </button>
    `;
  }

  _dangerIconBtn(key, icon, title, fn) {
    const armed = this._confirmKey === key;
    return html`
      <button class="icon-btn dark ${armed ? 'armed' : ''}" title=${title}
        @click=${() => this._confirmThen(key, fn)}>
        ${armed ? '❗' : icon}
      </button>
    `;
  }

  _emojiInput(id, value) {
    return html`
      <div class="emoji-field">
        <div class="emoji-input-row">
          <input class="form-input" id=${id} .value=${value || ''} />
          <button type="button" class="secondary-btn" aria-expanded="false"
            @click=${e => this._toggleEmojiPicker(e, id)}>${this._t('pick_emoji')}</button>
        </div>
        <div class="emoji-picker" hidden></div>
      </div>
    `;
  }

  _toggleEmojiPicker(event, id) {
    const button = event.currentTarget;
    const container = button.closest('.emoji-field').querySelector('.emoji-picker');
    container.hidden = !container.hidden;
    if (!container.hidden && !container.firstChild) {
      const language = String(this._tLang || 'en').toLowerCase().split('-')[0];
      container.appendChild(new Picker({
        data: emojiData,
        i18n: EMOJI_PICKER_I18N[language],
        dynamicWidth: true,
        previewPosition: 'none',
        onEmojiSelect: emoji => {
          this._getInput(id).value = emoji.native;
          container.hidden = true;
          button.setAttribute('aria-expanded', 'false');
          button.focus();
        },
      }));
    }
    button.setAttribute('aria-expanded', String(!container.hidden));
  }

  _renderAdminChores() {
    const members = this._data.members || [];
    const chores = this._data.chores || [];
    const editing = this._state.editingChore;

    if (editing !== null) {
      const isNew = editing === 'new';
      const chore = isNew ? { title: '', emoji: '', points: 0, dollars: 0, assignedTo: [], recurrence: 'none' }
        : chores.find(c => c.id === editing) || {};
      const recurrence = this._editRecurrence ?? (chore.recurrence || 'none');
      const monthlyWeek = this._editMonthlyWeek ?? (chore.monthlyWeek || 0);
      const oldStart = chore.recurrenceStart ? new Date(`${chore.recurrenceStart}T00:00`) : null;
      const biweekDay = this._editBiweekDay ?? (oldStart ? oldStart.getDay() : 6);
      const nextDay = new Date();
      nextDay.setHours(0, 0, 0, 0);
      nextDay.setDate(nextDay.getDate() + ((biweekDay - nextDay.getDay() + 7) % 7));
      const startChoices = [0, 7].map(offset => {
        const d = new Date(nextDay);
        d.setDate(d.getDate() + offset);
        return d;
      });
      return html`
        <div class="edit-form">
          <div class="form-title">${isNew ? this._t('add_chore') : this._t('edit_chore')}</div>
          <label>${this._t('title')}</label>
          <input class="form-input" id="ec-title" .value=${chore.title || ''} placeholder=${this._t('chore_name')} />
          <label for="ec-emoji">${this._t('emoji_override')}</label>
          ${this._emojiInput('ec-emoji', chore.emoji)}
          ${this._simple ? nothing : html`
            <label>${this._t('points')}</label>
            <input class="form-input" id="ec-points" type="number" min="0" .value=${String(chore.points || 0)} />
            <label>${this._t('dollar_value')}</label>
            <input class="form-input" id="ec-dollars" type="number" min="0" step="0.01" .value=${String(chore.dollars || 0)} />
          `}          <label>${this._t('recurrence')}</label>
            <select class="form-input" id="ec-recurrence" .value=${recurrence}
            @change=${e => { this._editRecurrence = e.target.value; this.requestUpdate(); }}>
            <option value="none">${this._t('recur_none')}</option>
            <option value="daily">🔁 ${this._t('recur_daily')}</option>
            <option value="weekdays">🔁 ${this._t('recur_weekdays')}</option>
            <option value="weekly">🔁 ${this._t('recur_weekly')}</option>
            <option value="biweekly">🔁 ${this._t('recur_biweekly')}</option>
            <option value="monthly">🔁 ${this._t('recur_monthly')}</option>
          </select>
          ${recurrence === 'weekly' ? html`
            <div class="assign-list">
              ${this._t('days').map((day, i) => html`
                <label class="assign-item">
                  <input type="checkbox" id="ec-day-${i}" .checked=${(chore.recurrenceDays || []).includes(i)} />
                  ${day}
                </label>
              `)}
            </div>
          ` : nothing}
          ${recurrence === 'biweekly' ? html`
            <label>${this._t('biweek_on')}</label>
            <select class="form-input" id="ec-bday"
              @change=${e => { this._editBiweekDay = Number(e.target.value); this.requestUpdate(); }}>
              ${this._t('days').map((name, i) => html`
                <option value=${i} ?selected=${i === biweekDay}>${name}</option>
              `)}
            </select>
            <label>${this._t('first_due')}</label>
            <select class="form-input" id="ec-start">
              ${startChoices.map(d => html`
                <option value=${dateKey(d)}
                  ?selected=${!!oldStart && Math.round((d - oldStart) / 86400000) % 14 === 0}>
                  ${d.toLocaleDateString(this._tLang, { weekday: 'short', month: 'short', day: 'numeric' })}
                </option>
              `)}
            </select>
          ` : nothing}
          ${recurrence === 'monthly' ? html`
            <label>${this._t('monthly_on')}</label>
            <div style="display:flex; gap:8px">
              <select class="form-input" id="ec-mweek"
                @change=${e => { this._editMonthlyWeek = Number(e.target.value); this.requestUpdate(); }}>
                ${[0, 1, 2, 3, 4, 5].map(w => html`
                  <option value=${w} ?selected=${w === monthlyWeek}>${this._t('week_' + w)}</option>
                `)}
              </select>
              ${monthlyWeek === 0 ? html`
                <input class="form-input" id="ec-mdate" type="number" min="1" max="31"
                  .value=${String(chore.monthlyWeek ? 1 : (chore.monthlyDay || 1))} />
              ` : html`
                <select class="form-input" id="ec-mweekday">
                  ${this._t('days').map((name, i) => html`
                    <option value=${i} ?selected=${i === (chore.monthlyWeek ? chore.monthlyDay : 6)}>${name}</option>
                  `)}
                </select>
              `}
            </div>
          ` : nothing}
          <label class="assign-item">
            <input type="checkbox" id="ec-approval" .checked=${this._choreNeedsApproval(chore)}
              ?disabled=${this._requireApproval} />
            ${this._t('require_approval')}
          </label>
          ${this._requireApproval ? html`<span class="hint">${this._t('approval_forced')}</span>` : nothing}
          <label>${this._t('assign_to')}</label>
          <div class="assign-list">
            ${members.length ? members.map(m => html`
              <label class="assign-item">
                <input type="checkbox" id="assign-${m.id}" .checked=${(chore.assignedTo || []).includes(m.id)} />
                ${m.name}
              </label>
            `) : html`<span class="empty-inline">${this._t('add_members_first')}</span>`}
          </div>
          <div class="form-actions">
            <button class="primary-btn" @click=${() => this._saveChore(editing)}>${this._t('save')}</button>
            <button class="secondary-btn" @click=${() => this._cancelEdit()}>${this._t('cancel')}</button>
            ${!isNew ? this._dangerBtn(`del-chore:${editing}`, this._t('delete'), () => this._deleteChore(editing)) : nothing}
          </div>
        </div>
      `;
    }

    const pending = this._pendingApprovals();
    const showPending = pending.length > 0 || chores.some(c => this._choreNeedsApproval(c));

    return html`
      <div class="admin-section">
        ${showPending ? html`
          <div class="section-label">⏳ ${this._t('pending_approval')} (${pending.length})</div>
          ${pending.length === 0 ? html`<div class="empty-inline pending-empty">${this._t('no_pending')}</div>` : nothing}
          ${pending.map(({ chore, member }) => html`
            <div class="admin-item pending-item">
              <span class="chore-emoji">${chore.emoji || chore.autoEmoji}</span>
              <div class="admin-item-info">
                <div class="admin-item-title">${chore.title}</div>
                <div class="admin-item-meta">${member.avatar || ''} ${member.name}${this._simple ? '' : html` · ⭐${chore.points || 0} · 💵$${num(chore.dollars).toFixed(2)}`}</div>
              </div>
              <div class="admin-item-actions">
                <button class="icon-btn approve" title=${this._t('approve')}
                  @click=${() => this._approveChore(chore.id, member.id)}>✔</button>
                <button class="icon-btn reject" title=${this._t('reject')}
                  @click=${() => this._rejectChore(chore.id, member.id)}>✖</button>
              </div>
            </div>
          `)}
        ` : nothing}
        <button class="primary-btn full-btn" @click=${() => this._startEditChore('new')}>+ ${this._t('add_chore')}</button>
        <div class="chore-order-list">
        ${chores.map(c => {
      const assignedNames = (c.assignedTo || [])
        .map(id => members.find(m => m.id === id)?.name).filter(Boolean).join(', ');
      const recurLabel = c.recurrence && c.recurrence !== 'none' ? ` · ${this._recurLabel(c)}` : '';
      return html`
            <div class="admin-item chore-order-item" data-chore-id=${c.id}>
              <span class="chore-drag-handle" aria-hidden="true" title=${this._t('drag_chore')}
                @pointerdown=${e => this._startChoreDrag(e, c.id)}
                @pointermove=${this._moveChoreDrag}
                @pointerup=${e => this._endChoreDrag(true, e)}
                @pointercancel=${e => this._endChoreDrag(false, e)}
                @lostpointercapture=${e => this._endChoreDrag(false, e)}>⋮⋮</span>
              <span class="chore-emoji">${c.emoji || c.autoEmoji}</span>
              <div class="admin-item-info">
                <div class="admin-item-title">${c.title}</div>
                <div class="admin-item-meta">${assignedNames || this._t('unassigned')}${this._simple ? '' : ` · ⭐${c.points || 0} · 💵$${num(c.dollars).toFixed(2)}`}${recurLabel}</div>
              </div>
              <div class="admin-item-actions">
                <button class="icon-btn dark" @click=${() => this._startEditChore(c.id)}>✏️</button>
                <button class="icon-btn dark" title=${this._t('reset_completion')}
                  @click=${() => this._setState({ resettingChore: c.id, resetSelected: [] })}>🔄</button>
              </div>
            </div>
          `;
    })}
        </div>
        ${chores.length === 0 ? html`<div class="empty">${this._t('no_chores_yet')}</div>` : nothing}
      </div>
    `;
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

  _endChoreDrag(commit, e) {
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

    const chores = this._data.chores || [];
    const from = chores.findIndex(chore => String(chore.id) === String(drag.id));
    const target = chores.findIndex(chore => String(chore.id) === drag.target.id);
    if (from < 0 || target < 0) return;
    let to = target + (drag.target.before ? 0 : 1);
    if (from < to) to--;
    if (from === to) return;
    chores.splice(to, 0, chores.splice(from, 1)[0]);
    this._saveData();
    this.requestUpdate();
  }

  // Move a chore up/down within its list — member panels render in array
  // order, so this reorders the chore everywhere.
  _moveItem(arr, id, delta) {
    const i = (arr || []).findIndex(c => c.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    this._saveData();
    this.requestUpdate();
  }

  _startEditChore(id) {
    this._editRecurrence = null;
    this._editMonthlyWeek = null;
    this._setState({ editingChore: id });
    this._editBiweekDay = null;
  }

  _cancelEdit() {
    this._editRecurrence = null;
    this._editMonthlyWeek = null;
    this._setState({ editingChore: null, editingMember: null });
    this._editBiweekDay = null;
  }

  _renderAdminMembers() {
    const members = this._data.members || [];
    const editing = this._state.editingMember;

    if (editing !== null) {
      const isNew = editing === 'new';
      const member = isNew ? { name: '', avatar: '' } : members.find(m => m.id === editing) || {};
      return html`
        <div class="edit-form">
          <div class="form-title">${isNew ? this._t('add_member') : this._t('edit_member')}</div>
          <label>${this._t('name')}</label>
          <input class="form-input" id="em-name" .value=${member.name || ''} placeholder=${this._t('name')} />
          <label>${this._t('avatar')}</label>
          <input class="form-input" id="em-avatar" .value=${member.avatar || ''} placeholder="e.g. 👦 or JD" />
          ${this._simple ? nothing : html`
            <label>⭐ ${this._t('points')}</label>
            <input class="form-input" id="em-points" type="number" min="0" step="1"
              .value=${String(Math.round(num(member.points)))} />
            <label>💵 ${this._t('balance_money')}</label>
            <input class="form-input" id="em-dollars" type="number" min="0" step="0.01"
              .value=${num(member.dollars).toFixed(2)} />
          `}
          ${!isNew && !this._simple ? html`
            <label>🔥 ${this._t('streak_field')}</label>
            <input class="form-input" id="em-streak" type="number" min="0" step="1"
              .value=${String(this._streakInfo(member).length)} />
            <span class="empty-inline">${this._t('adjust_hint')}</span>
            <span class="empty-inline">${this._t('streak_hint')}</span>
            ${this._dangerBtn(`reset-earn:${editing}`, this._t('reset_earnings'), () => this._resetMemberEarnings(editing))}
          ` : nothing}
          <div class="form-actions">
            <button class="primary-btn" @click=${() => this._saveMember(editing)}>${this._t('save')}</button>
            <button class="secondary-btn" @click=${() => this._cancelEdit()}>${this._t('cancel')}</button>
            ${!isNew ? this._dangerBtn(`del-member:${editing}`, this._t('delete'), () => this._deleteMember(editing)) : nothing}
          </div>
        </div>
      `;
    }

    return html`
      <div class="admin-section">
        <button class="primary-btn full-btn" @click=${() => this._setState({ editingMember: 'new' })}>+ ${this._t('add_member')}</button>
        ${members.map(m => html`
          <div class="admin-item">
            <span class="tab-avatar small-avatar">${m.avatar || m.name[0].toUpperCase()}</span>
            <div class="admin-item-info">
              <div class="admin-item-title">${m.name}</div>
              <div class="admin-item-meta">${this._simple ? '' : `⭐ ${m.points || 0} ${this._t('pts')} · 💵 $${num(m.dollars).toFixed(2)}${this._streakInfo(m).length ? ` · 🔥 ${this._streakInfo(m).length}` : ''}`}</div>
            </div>
            <div class="admin-item-actions">
              <button class="icon-btn dark" @click=${() => this._setState({ editingMember: m.id })}>✏️</button>
              ${this._simple ? nothing : this._dangerIconBtn(`reset-earn:${m.id}`, '💰', this._t('reset_earnings'), () => this._resetMemberEarnings(m.id))}
            </div>
          </div>
        `)}
        ${members.length === 0 ? html`<div class="empty">${this._t('no_members_yet')}</div>` : nothing}
      </div>
    `;
  }

  _renderAdminPool() {
    const pool = this._data.pool || [];
    const members = this._data.members || [];
    const editing = this._state.editingChore;

    if (editing !== null && (editing === 'new-pool' || pool.find(c => c.id === editing))) {
      const isNew = editing === 'new-pool';
      const chore = isNew ? { title: '', emoji: '', points: 0, dollars: 0 } : pool.find(c => c.id === editing) || {};
      return html`
        <div class="edit-form">
          <div class="form-title">${isNew ? this._t('add_available_chore') : this._t('edit_available_chore')}</div>
          <label>${this._t('title')}</label>
          <input class="form-input" id="pc-title" .value=${chore.title || ''} placeholder=${this._t('chore_name')} />
          <label for="pc-emoji">${this._t('emoji_optional')}</label>
          ${this._emojiInput('pc-emoji', chore.emoji)}
          <label>${this._t('points')}</label>
          <input class="form-input" id="pc-points" type="number" min="0" .value=${String(chore.points || 0)} />
          <label>${this._t('dollar_value')}</label>
          <input class="form-input" id="pc-dollars" type="number" min="0" step="0.01" .value=${String(chore.dollars || 0)} />
          <label class="checkbox-row"><input type="checkbox" id="pc-weekly" .checked=${!!chore.weekly} /> 📅 ${this._t('once_a_week')}</label>
          <div class="form-hint">${this._t('once_a_week_help')}</div>
          <div class="form-actions">
            <button class="primary-btn" @click=${() => this._savePoolChore(editing)}>${this._t('save')}</button>
            <button class="secondary-btn" @click=${() => this._cancelEdit()}>${this._t('cancel')}</button>
            ${!isNew ? this._dangerBtn(`del-pool:${editing}`, this._t('delete'), () => this._deletePoolChore(editing)) : nothing}
          </div>
        </div>
      `;
    }

    return html`
      <div class="admin-section">
        <button class="primary-btn full-btn" @click=${() => this._setState({ editingChore: 'new-pool' })}>+ ${this._t('add_available_chore')}</button>
        ${pool.map(c => {
      const claimer = c.claimedBy ? members.find(m => m.id === c.claimedBy) : null;
      return html`
            <div class="admin-item">
              <span class="chore-emoji">${c.emoji || c.autoEmoji}</span>
              <div class="admin-item-info">
                <div class="admin-item-title">${c.title}</div>
                <div class="admin-item-meta">${claimer ? this._t('claimed_by', { name: claimer.name }) : this._doneThisWeek(c) ? `✅ ${this._t('done_this_week')}` : this._t('available')}${c.weekly ? ` · 📅 ${this._t('once_a_week')}` : ''} · ⭐${c.points || 0} · 💵$${num(c.dollars).toFixed(2)}</div>
              </div>
              <div class="admin-item-actions">
                <button class="icon-btn dark" @click=${() => this._setState({ editingChore: c.id })}>✏️</button>
                ${c.claimedBy ? html`<button class="icon-btn dark" title=${this._t('unclaim')} @click=${() => this._unclaimPoolChore(c.id)}>↩️</button>` : nothing}
                ${this._dangerIconBtn(`del-pool:${c.id}`, '🗑️', this._t('delete'), () => this._deletePoolChore(c.id))}
              </div>
            </div>
          `;
    })}
        ${pool.length === 0 ? html`<div class="empty">${this._t('no_pool_yet')}</div>` : nothing}
      </div>
    `;
  }

  _renderAdminRewards() {
    const rewards = this._data.rewards || [];
    const editing = this._state.editingReward;

    if (editing !== null) {
      const isNew = editing === 'new';
      const r = isNew ? { label: '', emoji: '', cost: 10 } : rewards.find(x => x.id === editing) || {};
      return html`
        <div class="edit-form">
          <div class="form-title">${isNew ? this._t('add_reward') : this._t('edit_reward')}</div>
          <label>${this._t('title')}</label>
          <input class="form-input" id="er-label" .value=${r.label || ''} placeholder=${this._t('reward_name')} />
          <label for="er-emoji">${this._t('emoji_optional')}</label>
          ${this._emojiInput('er-emoji', r.emoji)}
          <label>${this._t('cost_points')}</label>
          <input class="form-input" id="er-cost" type="number" min="0" .value=${String(num(r.cost))} />
          <div class="form-actions">
            <button class="primary-btn" @click=${() => this._saveReward(editing)}>${this._t('save')}</button>
            <button class="secondary-btn" @click=${() => this._setState({ editingReward: null })}>${this._t('cancel')}</button>
            ${!isNew ? this._dangerBtn(`del-reward:${editing}`, this._t('delete'), () => this._deleteReward(editing)) : nothing}
          </div>
        </div>
      `;
    }

    const history = [...(this._data.history || [])].slice(-15).reverse();
    return html`
      <div class="admin-section">
        <button class="primary-btn full-btn" @click=${() => this._setState({ editingReward: 'new' })}>+ ${this._t('add_reward')}</button>
        ${rewards.map(r => html`
          <div class="admin-item">
            <span class="chore-emoji">${r.emoji || '🎁'}</span>
            <div class="admin-item-info">
              <div class="admin-item-title">${r.label}</div>
              <div class="admin-item-meta">⭐ ${num(r.cost)} ${this._t('pts')}</div>
            </div>
            <div class="admin-item-actions">
              <button class="icon-btn dark" @click=${() => this._setState({ editingReward: r.id })}>✏️</button>
            </div>
          </div>
        `)}
        ${rewards.length === 0 ? html`<div class="empty">${this._t('no_rewards')}</div>` : nothing}

        <div class="section-label">${this._t('redemption_history')}</div>
        ${history.length ? history.map(h => {
      const member = (this._data.members || []).find(m => m.id === h.memberId);
      return html`
            <div class="admin-item">
              <span class="chore-emoji">${h.emoji || (h.type === 'cash' ? '💵' : '🎁')}</span>
              <div class="admin-item-info">
                <div class="admin-item-title">${h.label}</div>
                <div class="admin-item-meta">${member ? member.name : this._t('unknown')} · ${h.date}</div>
              </div>
              <span class="reward-cost">${this._historyAmount(h)}</span>
            </div>
          `;
    }) : html`<div class="empty-inline pending-empty">${this._t('no_history')}</div>`}
      </div>
    `;
  }

  _saveReward(editing) {
    const label = this.shadowRoot.getElementById('er-label')?.value?.trim();
    if (!label) return;
    const emoji = this.shadowRoot.getElementById('er-emoji')?.value?.trim() || '';
    const cost = Math.max(0, Math.round(num(this.shadowRoot.getElementById('er-cost')?.value)));
    if (!Array.isArray(this._data.rewards)) this._data.rewards = [];
    if (editing === 'new') {
      this._data.rewards.push({ id: this._uid(), label, emoji, cost });
    } else {
      const r = this._data.rewards.find(x => x.id === editing);
      if (r) Object.assign(r, { label, emoji, cost });
    }
    this._saveData();
    this._setState({ editingReward: null });
  }

  _deleteReward(id) {
    this._data.rewards = (this._data.rewards || []).filter(r => r.id !== id);
    this._saveData();
    this._setState({ editingReward: null });
  }

  // Force a member's streak to a given length. The streak is derived from the
  // log of completed days, so this back-fills that log over the days chores
  // were actually scheduled — crediting a day an admin forgot to approve —
  // then breaks the run just past the target so the length lands exactly.
  //
  // Deliberately does NOT pay any streak bonus: an admin typing a number
  // shouldn't silently mint points. Grant the missed bonus with the points
  // field alongside it if that's what you want.
  _setMemberStreak(member, target) {
    const days = new Set(member.perfectDays || []);
    const scheduled = (this._data.chores || []).filter(c =>
      (c.assignedTo || []).includes(member.id) &&
      !c._poolRef &&
      !((c.memberStates || {})[member.id] || {}).archived);

    // Scheduled days, most recent first
    const keys = [];
    const today = new Date();
    for (let offset = 0; offset < 180 && keys.length < target + 12; offset++) {
      const day = new Date(today);
      day.setDate(today.getDate() - offset);
      if (scheduled.some(c => isChoreDueOn(c, day))) keys.push(dateKey(day));
    }

    keys.slice(0, target).forEach(key => days.add(key));
    member.perfectDays = [...days].sort().slice(-120);

    // Clear the days that follow until the derived run actually reads `target`.
    // More than one may need clearing: today never breaks a run, so zeroing a
    // streak has to reach past it. Only as many as necessary are touched, so
    // older history is left intact.
    for (let i = target; i < keys.length; i++) {
      if (this._streakRun(member).length <= target) break;
      const remaining = new Set(member.perfectDays);
      remaining.delete(keys[i]);
      member.perfectDays = [...remaining].sort();
    }

    const run = this._streakRun(member);
    member.streak = { start: run.start, awarded: Math.floor(run.length / STREAK_DAYS) };
  }

  // ─── DATA MUTATIONS ──────────────────────────────────────────────────────

  // An empty password means the admin console is open to anyone.
  get _adminPassword() {
    return String(this._config?.admin_password ?? '1234');
  }

  _adminLogin() {
    const input = this.shadowRoot.getElementById('admin-password');
    if (input && input.value === this._adminPassword) {
      this._loginError = '';
      this._setState({ adminUnlocked: true });
    } else {
      this._loginError = this._t('incorrect_password');
      this.requestUpdate();
    }
  }

  _toggleChore(choreId, memberId) {
    const chore = (this._data.chores || []).find(c => c.id === choreId);
    if (!chore) return;
    if (!chore.memberStates) chore.memberStates = {};
    if (!chore.memberStates[memberId]) chore.memberStates[memberId] = {};
    const state = chore.memberStates[memberId];
    const member = (this._data.members || []).find(m => m.id === memberId);

    // Chores needing approval: tapping marks the chore as waiting for an admin.
    // No points are awarded until approval, and an approved (completed)
    // chore can only be undone by an admin reset — not by the member.
    if (this._choreNeedsApproval(chore)) {
      if (state.completed) return;
      if (state.pending) {
        state.pending = false; // member changed their mind
      } else {
        state.pending = true;
        this._fireHAEvent('chore_tracker_chore_pending', {
          member: member ? member.name : '',
          chore: chore.title,
        });
      }
      this._saveData();
      this.requestUpdate();
      return;
    }

    const wasCompleted = state.completed;
    state.completed = !wasCompleted;
    state.pending = false; // clear any leftover approval request
    // One-time chores drop off the list the day after they're finished;
    // remembering the day gives an undo window before that happens.
    if (state.completed) state.completedDate = todayStr();
    else delete state.completedDate;

    if (member) {
      const pts = num(chore.points);
      const dlr = num(chore.dollars);
      if (!wasCompleted) {
        member.points = num(member.points) + pts;
        member.dollars = round2(num(member.dollars) + dlr);
      } else {
        member.points = Math.max(0, num(member.points) - pts);
        member.dollars = Math.max(0, round2(num(member.dollars) - dlr));
      }
    }
    // Fire HA bus events so users can automate on chore activity
    // (celebration lights, notifications, allowance payouts…)
    if (member && !wasCompleted) {
      this._fireHAEvent('chore_tracker_chore_completed', {
        member: member.name,
        chore: chore.title,
        points: num(chore.points),
        dollars: num(chore.dollars),
      });
      if (this._allChoresDone(memberId)) {
        this._fireHAEvent('chore_tracker_all_done', {
          member: member.name,
          total_points: num(member.points),
          total_dollars: num(member.dollars),
        });
      }
    }

    this._updateStreak(memberId);
    this._saveData();
    this.requestUpdate();
  }

  // All (chore, member) pairs waiting for admin approval
  _pendingApprovals() {
    const out = [];
    (this._data.chores || []).forEach(chore => {
      Object.entries(chore.memberStates || {}).forEach(([memberId, st]) => {
        if (st.pending && !st.completed && this._choreNeedsApproval(chore)) {
          const member = (this._data.members || []).find(m => m.id === memberId);
          if (member) out.push({ chore, member });
        }
      });
    });
    return out;
  }

  _approveChore(choreId, memberId) {
    const chore = (this._data.chores || []).find(c => c.id === choreId);
    const member = (this._data.members || []).find(m => m.id === memberId);
    if (!chore || !member) return;
    const state = (chore.memberStates || {})[memberId];
    if (!state || !state.pending || state.completed) return;

    state.pending = false;
    state.completed = true;
    state.completedDate = todayStr();
    member.points = num(member.points) + num(chore.points);
    member.dollars = round2(num(member.dollars) + num(chore.dollars));

    this._fireHAEvent("chore_tracker_chore_approved", {
      member: member.name,
      chore: chore.title
    });

    this._fireHAEvent('chore_tracker_chore_completed', {
      member: member.name,
      chore: chore.title,
      points: num(chore.points),
      dollars: num(chore.dollars),
    });

    if (this._allChoresDone(memberId)) {
      this._fireHAEvent('chore_tracker_all_done', {
        member: member.name,
        total_points: num(member.points),
        total_dollars: num(member.dollars),
      });
    }
    this._updateStreak(memberId);
    this._saveData();
    this.requestUpdate();
  }

  _rejectChore(choreId, memberId) {
    const chore = (this._data.chores || []).find(c => c.id === choreId);
    if (!chore) return;
    const state = (chore.memberStates || {})[memberId];
    if (!state || !state.pending) return;
    state.pending = false;

    const member = (this._data.members || []).find(m => m.id === memberId);
    this._fireHAEvent("chore_tracker_chore_rejected", {
      member: member?.name,
      chore: chore.title
    });

    this._saveData();
    this.requestUpdate();
  }

  _fireHAEvent(eventType, data) {
    if (!this._hass) return;
    const request = this._integrationEntity()
      ? this._hass.callService('chore_tracker', 'fire_card_event', { event_type: eventType, event_data: data })
      : this._hass.callApi('POST', `events/${eventType}`, data);
    request
      .catch(e => console.warn(`ChoreTracker: could not fire ${eventType} event —`, e.message || e));
  }

  _getInput(id) {
    return this.shadowRoot.getElementById(id);
  }

  _saveChore(editing) {
    const title = this._getInput('ec-title')?.value?.trim();
    if (!title) return;
    const emoji = this._getInput('ec-emoji')?.value?.trim() || '';
    const existingChore = editing === 'new' ? null : (this._data.chores || []).find(c => c.id === editing);
    // Reward inputs are hidden in simple mode — keep whatever is stored.
    const pointsInput = this._getInput('ec-points');
    const dollarsInput = this._getInput('ec-dollars');
    const points = pointsInput
      ? Math.max(0, Math.round(num(pointsInput.value)))
      : Math.round(num(existingChore?.points));
    const dollars = dollarsInput
      ? Math.max(0, round2(dollarsInput.value))
      : round2(existingChore?.dollars);
    const recurrence = this._getInput('ec-recurrence')?.value || 'none';
    const recurrenceDays = [];
    for (let i = 0; i < 7; i++) {
      if (this._getInput(`ec-day-${i}`)?.checked) recurrenceDays.push(i);
    }
    let recurrenceStart = '';
    if (recurrence === 'biweekly') {
      const picked = this._getInput('ec-start')?.value || todayStr();
      const old = existingChore?.recurrenceStart;
      // Keep the original date if the schedule didn't change, so streak history holds
      const samePattern = old && old <= picked &&
        Math.round((new Date(`${picked}T00:00`) - new Date(`${old}T00:00`)) / 86400000) % 14 === 0;
      recurrenceStart = samePattern ? old : picked;
    }
    const monthlyWeek = Number(this._getInput('ec-mweek')?.value || 0);
    const monthlyDay = monthlyWeek
      ? Number(this._getInput('ec-mweekday')?.value ?? 6)
      : Math.min(31, Math.max(1, Math.round(num(this._getInput('ec-mdate')?.value)) || 1));
    // While the global setting is on the checkbox is locked; keep the chore's own value.
    const existing = editing === 'new' ? null : (this._data.chores || []).find(c => c.id === editing);
    const requireApproval = this._requireApproval
      ? existing?.requireApproval === true
      : !!this._getInput('ec-approval')?.checked;
    const assignedTo = [];
    this.shadowRoot.querySelectorAll('[id^="assign-"]').forEach(cb => {
      if (cb.checked) assignedTo.push(cb.id.replace('assign-', ''));
    });

    const fields = {
      title, emoji, points, dollars, recurrence, recurrenceDays,
      recurrenceStart, monthlyWeek, monthlyDay, assignedTo, requireApproval
    };
    if (editing === 'new') {
      const chore = { id: this._uid(), ...fields, memberStates: {} };
      cacheChoreEmoji(chore);
      this._data.chores.push(chore);
    } else {
      const chore = (this._data.chores || []).find(c => c.id === editing);
      if (chore) {
        Object.assign(chore, fields);
        cacheChoreEmoji(chore);
      }
    }
    this._saveData();
    this._cancelEdit();
  }

  _deleteChore(id) {
    this._data.chores = (this._data.chores || []).filter(c => c.id !== id);
    this._saveData();
    this._cancelEdit();
  }

  _saveMember(editing) {
    const name = this._getInput('em-name')?.value?.trim();
    if (!name) return;
    const avatar = this._getInput('em-avatar')?.value?.trim() || '';
    const existingMember = editing === 'new' ? null : (this._data.members || []).find(m => m.id === editing);
    // Balance inputs are hidden in simple mode — keep whatever is stored.
    const pointsInput = this._getInput('em-points');
    const dollarsInput = this._getInput('em-dollars');
    const points = pointsInput
      ? Math.max(0, Math.round(num(pointsInput.value)))
      : Math.round(num(existingMember?.points));
    const dollars = dollarsInput
      ? Math.max(0, round2(dollarsInput.value))
      : round2(existingMember?.dollars);

    if (editing === 'new') {
      this._data.members.push({ id: this._uid(), name, avatar, points, dollars });
    } else {
      const m = (this._data.members || []).find(m => m.id === editing);
      if (m) {
        // Record any manual balance change so it shows up in the member's
        // recent activity rather than a balance silently changing overnight.
        const dPoints = points - num(m.points);
        const dDollars = round2(dollars - num(m.dollars));
        if (dPoints !== 0 || dDollars !== 0) {
          this._logHistory({
            memberId: m.id,
            type: 'adjust',
            label: this._t('adjustment'),
            emoji: '✏️',
            points: dPoints,
            dollars: dDollars,
          });
          this._fireHAEvent('chore_tracker_balance_adjusted', {
            member: name,
            points_change: dPoints,
            dollars_change: dDollars,
            points: points,
            dollars: dollars,
          });
        }
        const streakInput = this._getInput('em-streak');
        if (streakInput) {
          const before = this._streakInfo(m).length;
          const after = Math.max(0, Math.round(num(streakInput.value)));
          if (after !== before) {
            this._setMemberStreak(m, after);
            this._logHistory({
              memberId: m.id,
              type: 'streak',
              label: this._t('streak_adjusted', { from: before, to: after }),
              emoji: '🔥',
            });
            this._fireHAEvent('chore_tracker_streak_adjusted', {
              member: name, from: before, to: after,
            });
          }
        }
        Object.assign(m, { name, avatar, points, dollars });
      }
    }
    this._saveData();
    this._cancelEdit();
  }

  _deleteMember(id) {
    this._data.members = (this._data.members || []).filter(m => m.id !== id);
    (this._data.chores || []).forEach(c => {
      c.assignedTo = (c.assignedTo || []).filter(mid => mid !== id);
      if (c.memberStates) delete c.memberStates[id];
    });
    if (this._state.activeTab === id) {
      this._state.activeTab = (this._data.members[0] || {}).id || 'pool';
    }
    this._saveData();
    this._cancelEdit();
  }

  _resetMemberEarnings(id) {
    const m = (this._data.members || []).find(m => m.id === id);
    if (m) { m.points = 0; m.dollars = 0; }
    this._saveData();
    this.requestUpdate();
  }

  _savePoolChore(editing) {
    const title = this._getInput('pc-title')?.value?.trim();
    if (!title) return;
    const emoji = this._getInput('pc-emoji')?.value?.trim() || '';
    const points = Math.max(0, Math.round(num(this._getInput('pc-points')?.value)));
    const dollars = Math.max(0, round2(this._getInput('pc-dollars')?.value));
    const weekly = !!this._getInput('pc-weekly')?.checked;
    if (editing === 'new-pool') {
      if (!this._data.pool) this._data.pool = [];
      const chore = { id: this._uid(), title, emoji, points, dollars, weekly, claimedBy: null };
      cacheChoreEmoji(chore);
      this._data.pool.push(chore);
    } else {
      const chore = (this._data.pool || []).find(c => c.id === editing);
      if (chore) {
        Object.assign(chore, { title, emoji, points, dollars, weekly });
        cacheChoreEmoji(chore);
      }
    }
    this._saveData();
    this._cancelEdit();
  }

  _deletePoolChore(id) {
    this._data.pool = (this._data.pool || []).filter(c => c.id !== id);
    this._data.chores = (this._data.chores || []).filter(c => c._poolRef !== id);
    this._saveData();
    this._cancelEdit();
  }

  _unclaimPoolChore(id) {
    const chore = (this._data.pool || []).find(c => c.id === id);
    if (chore) chore.claimedBy = null;
    this._data.chores = (this._data.chores || []).filter(c => c._poolRef !== id);
    this._saveData();
    this.requestUpdate();
  }

  // A pool chore that offers both points and money makes the claimer pick
  // one — they earn that reward only, never both.
  _claimChore(choreId, memberId, rewardType) {
    const poolChore = (this._data.pool || []).find(c => c.id === choreId);
    if (!poolChore || poolChore.claimedBy || this._doneThisWeek(poolChore)) return;
    if (!this._allChoresDone(memberId)) return;

    const hasBoth = num(poolChore.points) > 0 && num(poolChore.dollars) > 0;
    if (hasBoth && !rewardType) {
      // Ask which reward they want before committing the claim
      this._setState({ claimingMember: memberId });
      return;
    }
    const takePoints = hasBoth ? rewardType === 'points' : num(poolChore.points) > 0;
    const takeDollars = hasBoth ? rewardType === 'dollars' : num(poolChore.dollars) > 0;

    if (!this._data.chores) this._data.chores = [];
    this._data.chores.push({
      id: this._uid(),
      title: poolChore.title,
      emoji: poolChore.emoji,
      autoEmoji: poolChore.autoEmoji,
      autoEmojiTitle: poolChore.autoEmojiTitle,
      points: takePoints ? num(poolChore.points) : 0,
      dollars: takeDollars ? num(poolChore.dollars) : 0,
      assignedTo: [memberId],
      memberStates: {},
      recurrence: 'none',
      _poolRef: choreId,
      claimedDate: todayStr(),
    });
    poolChore.claimedBy = memberId;

    this._saveData();
    this._setState({ claimingChore: null, claimingMember: null, activeTab: memberId });
  }

  // ─── STYLES ──────────────────────────────────────────────────────────────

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
    /* When the grid pins a fixed height, scroll the content instead of
       cutting it off; with rows: 'auto' this has no visible effect. */
    .tab-content { flex: 1 1 auto; overflow-y: auto; }
    .header, .tab-bar, .sync-banner { flex-shrink: 0; }
    .sync-banner {
      background: #B71C1C; color: #fff;
      padding: 7px 14px; font-size: 0.86rem; font-weight: 600;
      text-align: center;
    }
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
    .icon-btn.dark.armed { background: #c62828; color: #fff; }
    .move-btn { font-size: 0.77rem; width: 26px; }
    .move-btn:disabled { opacity: 0.3; cursor: default; }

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
    .tab-avatar.pool-icon { background: linear-gradient(135deg, #4a148c, #9c27b0); font-size: 1.1rem; }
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
    .tab-name-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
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

    /* CONTENT */
    .tab-content { padding: 12px; }

    /* MEMBER PANEL */
    .stat-chip {
      font-size: 0.83rem; padding: 2px 8px; border-radius: 10px;
      background: rgba(0,51,102,0.1); color: var(--primary-text-color, #333);
      font-weight: 600;
    }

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
    .chore-item.claimed { opacity: 0.6; }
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
    .chore-item.pending { border-color: rgba(251,140,0,0.5); background: rgba(251,140,0,0.06); }
    .pending-label { color: #FB8C00; }
    .pending-item { border-color: rgba(251,140,0,0.5); }
    .pending-empty {
      padding: 8px 11px; border: 1px dashed var(--divider-color, #ddd);
      border-radius: 10px; display: block;
    }
    .icon-btn.approve { background: #43A047; color: #fff; }
    .icon-btn.approve:hover { background: #2e7d32; }
    .icon-btn.reject { background: #c62828; color: #fff; }
    .icon-btn.reject:hover { background: #b71c1c; }
    .chore-emoji { font-size: 1.38rem; flex-shrink: 0; }
    .chore-body { flex: 1; min-width: 0; }
    .chore-title { font-size: 0.99rem; font-weight: 500; display: block; }
    .chore-recur { font-size: 0.79rem; color: #0288D1; }
    .chore-rewards { display: flex; gap: 4px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; }
    .reward-badge { font-size: 0.77rem; padding: 2px 6px; border-radius: 8px; font-weight: 600; }
    .reward-badge.points { background: rgba(255,193,7,0.15); color: #E65100; }
    .reward-badge.dollars { background: rgba(67,160,71,0.15); color: #2E7D32; }

    /* CLAIM BTN */
    .claim-btn {
      padding: 5px 11px; background: #0288D1; color: #fff; border: none;
      border-radius: 7px; cursor: pointer; font-size: 0.86rem; font-weight: 600;
      flex-shrink: 0; transition: background 0.2s;
    }
    .claim-btn:hover:not(.disabled) { background: #01579B; }
    .claim-btn.disabled { background: var(--disabled-color, #ccc); cursor: not-allowed; color: #888; }

    /* POOL */
    .pool-header { margin-bottom: 10px; }
    .pool-eligible { font-size: 0.9rem; color: #2e7d32; font-weight: 600; }
    .pool-none { font-size: 0.9rem; color: var(--secondary-text-color, #888); }
    .section-label {
      font-size: 0.79rem; font-weight: 700; text-transform: uppercase;
      letter-spacing: 1px; color: #0288D1; margin: 12px 0 6px;
    }
    .claimed-list { opacity: 0.7; }

    /* CLAIM MODAL */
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

    /* CLAIM BANNER */
    .claim-banner {
      margin-top: 12px; padding: 11px 14px;
      background: linear-gradient(135deg, #43A047, #1B5E20);
      color: #fff; border-radius: 10px; cursor: pointer;
      font-size: 0.97rem; font-weight: 600; text-align: center;
    }
    .claim-banner:hover { opacity: 0.9; }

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
    .edit-form { display: flex; flex-direction: column; gap: 7px; }
    .emoji-input-row { display: flex; gap: 8px; align-items: center; }
    .emoji-input-row .form-input { flex: 1; min-width: 0; }
    .emoji-picker { margin-top: 8px; max-width: 100%; }
    .emoji-picker em-emoji-picker { width: 100%; }
    .form-title { font-size: 1.1rem; font-weight: 700; color: var(--primary-text-color, #003366); margin-bottom: 4px; }
    .edit-form label { font-size: 0.86rem; font-weight: 600; color: var(--secondary-text-color, #666); margin-top: 3px; }
    .edit-form .checkbox-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; cursor: pointer; }
    .edit-form .form-hint { font-size: 0.78rem; color: var(--secondary-text-color, #666); }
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
    .form-actions { display: flex; gap: 8px; margin-top: 6px; flex-wrap: wrap; }
    .member-totals {
      display: flex; gap: 16px; padding: 9px 12px;
      background: var(--secondary-background-color, #f5f5f5);
      border-radius: 7px; font-size: 0.94rem; font-weight: 600;
    }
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

    /* TOTALS FOOTER */
    .totals-footer {
      flex-shrink: 0;
      border-top: 2px solid #4FC3F7;
      background: linear-gradient(135deg, rgba(0,51,102,0.06), rgba(79,195,247,0.10));
      padding: 8px 10px 10px;
    }
    .totals-label {
      font-size: 0.72rem; font-weight: 700; text-transform: uppercase;
      letter-spacing: 1px; color: #0288D1; margin-bottom: 6px;
    }
    .totals-row { display: flex; gap: 7px; flex-wrap: wrap; }
    .total-chip {
      display: flex; align-items: center; gap: 7px;
      background: var(--secondary-background-color, #f9f9f9);
      border: 1px solid var(--divider-color, #e0e0e0);
      border-radius: 10px; padding: 5px 9px; cursor: pointer;
      color: var(--primary-text-color, #333); font-family: inherit;
      transition: border-color 0.2s;
    }
    .total-chip:hover { border-color: #0288D1; }
    .total-avatar {
      width: 26px; height: 26px; flex-shrink: 0;
      background: linear-gradient(135deg, #003366, #0288D1);
      color: #fff; border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      font-size: 0.88rem; font-weight: 700;
    }
    .total-name { font-size: 0.86rem; font-weight: 600; }
    .total-chip.solo { width: 100%; gap: 10px; padding: 7px 11px; }
    .total-chip.solo .total-name { flex: 1; text-align: left; font-size: 0.94rem; }
    .total-chip.solo .total-vals { flex-direction: row; gap: 10px; align-items: center; }
    .total-chip.solo .total-pts, .total-chip.solo .total-money { font-size: 0.9rem; }
    .total-cta {
      font-size: 0.79rem; font-weight: 600; padding: 3px 9px;
      border-radius: 10px; background: #0288D1; color: #fff; white-space: nowrap;
    }
    .total-vals { display: flex; flex-direction: column; line-height: 1.25; }
    .total-pts { font-size: 0.79rem; color: #E65100; font-weight: 600; }
    .total-money { font-size: 0.79rem; color: #2E7D32; font-weight: 600; }

    /* WALLET */
    .wallet-btn {
      font-size: 0.79rem; padding: 3px 9px; border-radius: 10px;
      background: #0288D1; color: #fff; border: none; cursor: pointer;
      font-weight: 600; font-family: inherit;
    }
    .wallet-btn:hover { background: #01579B; }
    .streak-chip { background: rgba(251,140,0,0.18); color: #E65100; }
    .wide-modal { max-width: 400px; }
    .wallet-balances { display: flex; gap: 10px; }
    .wallet-bal {
      flex: 1; text-align: center; padding: 10px;
      background: var(--secondary-background-color, #f5f5f5);
      border-radius: 10px;
    }
    .wallet-num { font-size: 1.26rem; font-weight: 700; }
    .wallet-cap { font-size: 0.77rem; color: var(--secondary-text-color, #888); }
    .streak-line {
      font-size: 0.86rem; color: var(--secondary-text-color, #777);
      text-align: center;
    }
    .inline-av { display: inline-flex; width: 26px; height: 26px; font-size: 0.88rem; vertical-align: middle; }
    .points-av { background: linear-gradient(135deg, #E65100, #FB8C00); }
    .money-av { background: linear-gradient(135deg, #1B5E20, #43A047); }
    .modal-member-btn[disabled] { opacity: 0.45; cursor: not-allowed; }
    .reward-choice { justify-content: flex-start; }
    .rewards-list {
      display: flex; flex-direction: column; gap: 6px;
      max-height: 300px; overflow-y: auto;
    }
    .reward-row {
      display: flex; align-items: center; gap: 10px;
      padding: 9px 11px; cursor: pointer; font-family: inherit;
      background: var(--secondary-background-color, #f9f9f9);
      border: 1px solid var(--divider-color, #e8e8e8);
      border-radius: 10px; color: var(--primary-text-color, #333);
      text-align: left;
    }
    .reward-row:hover:not(.locked) { border-color: #0288D1; background: rgba(2,136,209,0.06); }
    .reward-row.locked { opacity: 0.42; cursor: not-allowed; }
    .reward-emoji { font-size: 1.32rem; flex-shrink: 0; }
    .reward-label { flex: 1; font-size: 0.95rem; font-weight: 500; }
    .reward-cost {
      font-size: 0.83rem; font-weight: 700; color: #E65100;
      background: rgba(255,193,7,0.15); padding: 2px 7px; border-radius: 8px;
      white-space: nowrap;
    }
    .history-block { display: flex; flex-direction: column; gap: 4px; }
    .history-row {
      display: flex; justify-content: space-between; gap: 8px;
      font-size: 0.86rem; color: var(--secondary-text-color, #777);
    }
    .history-cost { font-weight: 600; white-space: nowrap; }
  `;

  static getStubConfig() {
    return { title: 'Family Chores', admin_password: '1234' };
  }

  static getConfigElement() {
    return document.createElement('chore-tracker-card-editor');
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
class ChoreTrackerCardEditor extends LitElement {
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
    .check-line { display: flex; align-items: center; gap: 8px; flex-direction: row; }
    .check-line input { width: auto; }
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
        <label class="check-row">
          <span class="check-line">
            <input type="checkbox" id="cfg-approval" .checked=${!!this._config.require_approval}
              @change=${() => this._valueChanged()} />
            Require admin approval for all chores
          </span>
          <span class="hint">When on, every chore needs admin approval before points are awarded. When off, you choose per chore in the admin console.</span>
        </label>
        <label class="check-row">
          <span class="check-line">
            <input type="checkbox" id="cfg-simple" .checked=${!!this._config.simple_mode}
              @change=${() => this._valueChanged()} />
            Simple checklist mode
          </span>
          <span class="hint">Hides points, money, streaks, rewards and extra chores so the card works as a plain chore list. Existing balances are kept if you turn it back off.</span>
        </label>
        <label class="check-row">
          <span class="check-line">
            <input type="checkbox" id="cfg-scoreboard" .checked=${!!this._config.show_family_totals}
              @change=${() => this._valueChanged()} />
            Show everyone's totals at the bottom
          </span>
          <span class="hint">Off by default: the footer shows only the selected member's points and money, so siblings can't compare balances. Turn on for a family scoreboard.</span>
        </label>
        <label>Dashboard URL path (advanced)
          <input id="cfg-urlpath" .value=${this._config.lovelace_url_path || ''} placeholder="auto-detected"
            @input=${() => this._valueChanged()} />
          <span class="hint">Leave empty unless sync can't find your dashboard automatically.</span>
        </label>
      </div>
    `;
  }

  _valueChanged() {
    const get = (id) => this.shadowRoot.getElementById(id)?.value?.trim() || '';
    // Preserve managed keys (data, storage_key) — only touch what we edit
    const config = { ...this._config };
    config.title = get('cfg-title') || 'Chore Tracker';
    config.admin_password = this.shadowRoot.getElementById('cfg-password')?.value ?? '1234';
    const urlPath = get('cfg-urlpath');
    if (urlPath) config.lovelace_url_path = urlPath;
    else delete config.lovelace_url_path;
    const approval = this.shadowRoot.getElementById('cfg-approval')?.checked;
    if (approval) config.require_approval = true;
    else delete config.require_approval;
    const simple = this.shadowRoot.getElementById('cfg-simple')?.checked;
    if (simple) config.simple_mode = true;
    else delete config.simple_mode;
    const scoreboard = this.shadowRoot.getElementById('cfg-scoreboard')?.checked;
    if (scoreboard) config.show_family_totals = true;
    else delete config.show_family_totals;
    this._config = config;
    this.dispatchEvent(new CustomEvent('config-changed', {
      detail: { config },
      bubbles: true,
      composed: true,
    }));
  }
}

if (!customElements.get('chore-tracker-card')) {
  customElements.define('chore-tracker-card', ChoreTrackerCard);
}
if (!customElements.get('chore-tracker-card-editor')) {
  customElements.define('chore-tracker-card-editor', ChoreTrackerCardEditor);
}

window.customCards = window.customCards || [];
if (!window.customCards.find(c => c.type === 'chore-tracker-card')) {
  window.customCards.push({
    type: 'chore-tracker-card',
    name: 'Chore Tracker Card',
    description: 'Track family chores with points and allowance rewards',
  });
}
