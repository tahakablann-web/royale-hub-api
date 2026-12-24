// Royale HUB — kullanım, aksiyon hunisi ve çökme kayıtları (saf fonksiyonlar; ağ/dosya erişimi yok)
// Her fonksiyon saklanan kaydın tamamını alır ve tamamını döndürür; tanınmayan alanlar korunur.

const DAY_MS = 24 * 60 * 60 * 1000;
const TURKEY_OFFSET_MS = 3 * 60 * 60 * 1000;
const KEEP_DAYS = 14;
const MAX_CRASH_GROUPS = 100;
const MAX_BREADCRUMBS = 8;
const MAX_DETAIL_KEYS = 100;
const OTHER_KEY = 'other';

const ALLOWED_ACTIONS = new Set([
  'deck_copy',
  'tag_search_ok',
  'tag_search_err',
  'counter_find',
  'random_decks',
  'paywall_open',
  'pro_purchase_try',
  'pro_purchase_ok',
  'store_review',
  'deck_edit',
  'deck_save',
  'deck_share',
  'deck_rate',
  'card_filter',
  'meta_sort',
  'clan_search',
  'chat_send',
  'support_send',
  'register',
  'login',
]);
const ALLOWED_SOFT_GATE = new Set(['shown', 'dismissed', 'cta_click']);
const CRASH_KINDS = new Set(['render', 'fatal', 'error', 'promise']);

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function getDayKey(nowMs = Date.now()) {
  return new Date(nowMs + TURKEY_OFFSET_MS).toISOString().slice(0, 10);
}

function getLastDayKeys(count, nowMs = Date.now()) {
  return Array.from({ length: count }, (_, i) => getDayKey(nowMs - (count - 1 - i) * DAY_MS));
}

function cleanKey(value) {
  return String(value || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
}

// Hata metinlerine karışabilecek kişisel bilgiler (e-posta, oyuncu etiketi, oturum anahtarı) saklanmaz.
function redactText(value, maxLength) {
  return String(value || '')
    .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+\.[a-z]{2,}/gi, '[e-posta]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [gizli]')
    .replace(/(?:#|%23)[0289PYLQGRJCUV]{3,14}\b/gi, '[etiket]')
    .replace(/(https?:\/\/[^\s?)]+)\?[^\s):]*/gi, '$1')
    .slice(0, maxLength);
}

function cleanDetail(value) {
  return redactText(value, 60).replace(/[<>{}\\\u0000-\u001f]/g, '').trim();
}

function bump(counts, key) {
  return { ...counts, [key]: (Number(counts[key]) || 0) + 1 };
}

// { totals, daily } sayacını bir artırır; günlük kayıtlardan yalnızca son 14 gün tutulur.
function bumpCounter(counter, key, nowMs) {
  const source = asObject(counter);
  const dayKey = getDayKey(nowMs);
  const daily = { ...asObject(source.daily) };
  daily[dayKey] = bump(asObject(daily[dayKey]), key);
  const oldestDay = getDayKey(nowMs - (KEEP_DAYS - 1) * DAY_MS);
  Object.keys(daily).forEach((day) => {
    if (day < oldestDay) delete daily[day];
  });
  return { ...source, totals: bump(asObject(source.totals), key), daily };
}

// Bir hareketin ayrıntı kırılımı (ör. hangi sekme, hangi kart); farklı ayrıntı sayısı sınırlıdır.
function bumpDetail(details, name, value, nowMs) {
  const detail = cleanDetail(value);
  if (!detail) return asObject(details);
  const counter = asObject(asObject(details)[name]);
  const known = Object.keys(asObject(counter.totals));
  const key = known.includes(detail) || known.length < MAX_DETAIL_KEYS ? detail : OTHER_KEY;
  return { ...asObject(details), [name]: bumpCounter(counter, key, nowMs) };
}

function sumDays(daily, dayKeys) {
  const out = {};
  dayKeys.forEach((day) => {
    Object.entries(asObject(asObject(daily)[day])).forEach(([key, count]) => {
      out[key] = (out[key] || 0) + (Number(count) || 0);
    });
  });
  return out;
}

function summarizeCounter(counter, nowMs) {
  const { totals, daily } = asObject(counter);
  return {
    today: sumDays(daily, [getDayKey(nowMs)]),
    last7d: sumDays(daily, getLastDayKeys(7, nowMs)),
    total: { ...asObject(totals) },
  };
}

function getCrashKey(crash) {
  return `${String(crash?.platform || 'unknown').toLowerCase()}|${String(crash?.appVersion || '')}|${String(
    crash?.message || 'Unknown error'
  )}`;
}

function toTime(value) {
  return Date.parse(value || '') || 0;
}

function toCrashGroup(raw, index) {
  const lastSeenAt = String(raw.lastSeenAt || raw.createdAt || raw.timestamp || '');
  const stack = String(raw.stack || raw.componentStack || raw.stackSummary || '');
  const tab = String(raw.tab || raw.screen || '');
  return {
    ...raw,
    id: String(raw.id || `cr-${index}`),
    message: String(raw.message || 'Unknown error'),
    platform: String(raw.platform || 'unknown'),
    appVersion: String(raw.appVersion || ''),
    kind: CRASH_KINDS.has(raw.kind) ? raw.kind : 'render',
    count: Math.max(1, Number(raw.count) || 1),
    firstSeenAt: String(raw.firstSeenAt || lastSeenAt),
    lastSeenAt,
    // Eski uygulama sürümlerinin paneli bu iki alanı okur.
    createdAt: lastSeenAt,
    timestamp: lastSeenAt,
    stack,
    stackSummary: String(raw.stackSummary || stack).slice(0, 500),
    componentStack: String(raw.componentStack || ''),
    breadcrumbs: Array.isArray(raw.breadcrumbs) ? raw.breadcrumbs : [],
    status: raw.status === 'resolved' ? 'resolved' : 'open',
    ...(tab ? { tab, screen: tab } : {}),
  };
}

function mergeCrash(older, newer) {
  const [first, last] = toTime(older.lastSeenAt) <= toTime(newer.lastSeenAt) ? [older, newer] : [newer, older];
  const firstSeenAt = toTime(first.firstSeenAt) <= toTime(last.firstSeenAt) ? first.firstSeenAt : last.firstSeenAt;
  return { ...first, ...last, id: older.id, count: older.count + newer.count, firstSeenAt };
}

// Aynı hata tek kayıtta toplanır; eski biçimdeki tekil kayıtlar da burada birleşir.
function getCrashGroups(stats) {
  const groups = new Map();
  (Array.isArray(stats?.crashes) ? stats.crashes : []).forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const crash = toCrashGroup(raw, index);
    const key = getCrashKey(crash);
    const existing = groups.get(key);
    groups.set(key, existing ? mergeCrash(existing, crash) : crash);
  });
  return [...groups.values()].sort((a, b) => toTime(b.lastSeenAt) - toTime(a.lastSeenAt));
}

function limitCrashGroups(groups) {
  if (groups.length <= MAX_CRASH_GROUPS) return groups;
  // Yer açmak gerekirse önce çözülmüş, sonra en eski hatalar düşer.
  const kept = new Set(
    [...groups]
      .sort(
        (a, b) =>
          Number(a.status === 'resolved') - Number(b.status === 'resolved') ||
          toTime(b.lastSeenAt) - toTime(a.lastSeenAt)
      )
      .slice(0, MAX_CRASH_GROUPS)
  );
  return groups.filter((group) => kept.has(group));
}

function recordCrash(stats, event, nowMs) {
  const nowIso = new Date(nowMs).toISOString();
  const tab = cleanKey(event.tab || event.screen);
  const stack = redactText(event.stack || event.componentStack || event.stackSummary, 4000);
  const crash = toCrashGroup(
    {
      id: `cr-${nowMs}-${Math.floor(Math.random() * 1000)}`,
      message: redactText(event.message || 'Unknown error', 500),
      stack,
      stackSummary: redactText(event.stackSummary || stack, 500),
      componentStack: redactText(event.componentStack, 2000),
      platform: cleanKey(event.platform) || 'unknown',
      appVersion: String(event.appVersion || '').replace(/[^\w.+-]/g, '').slice(0, 32),
      kind: event.kind,
      breadcrumbs: (Array.isArray(event.breadcrumbs) ? event.breadcrumbs : [])
        .slice(-MAX_BREADCRUMBS)
        .map((step) => String(step || '').replace(/[^\w:.-]/g, '').slice(0, 60))
        .filter(Boolean),
      createdAt: nowIso,
      ...(tab ? { tab } : {}),
    },
    0
  );
  const key = getCrashKey(crash);
  const groups = getCrashGroups(stats);
  const existing = groups.find((group) => getCrashKey(group) === key);
  if (!existing) return { ...stats, crashes: limitCrashGroups([crash, ...groups]) };
  const updated = { ...mergeCrash(existing, crash), status: 'open' };
  if (existing.status === 'resolved') {
    updated.reopenedAt = nowIso;
    delete updated.resolvedAt;
  }
  return { ...stats, crashes: [updated, ...groups.filter((group) => group !== existing)] };
}

function applyTelemetryEvent(rawStats, event, nowMs = Date.now()) {
  const stats = asObject(rawStats);
  const type = String(event?.type || '').trim();
  if (type === 'tab_view') {
    const tab = cleanKey(event.tab);
    if (!tab || tab === 'admin') return stats;
    const { totals, daily } = bumpCounter({ totals: stats.tabViews, daily: stats.tabViewsDaily }, tab, nowMs);
    return { ...stats, tabViews: totals, tabViewsDaily: daily };
  }
  if (type === 'action') {
    const action = String(event.action || '').trim();
    if (!ALLOWED_ACTIONS.has(action)) return stats;
    let actionDetails = bumpDetail(stats.actionDetails, action, event.meta, nowMs);
    if (action === 'deck_copy') actionDetails = bumpDetail(actionDetails, 'deck_name', event.deck, nowMs);
    return { ...stats, actionFunnel: bumpCounter(stats.actionFunnel, action, nowMs), actionDetails };
  }
  if (type === 'soft_gate') {
    const action = String(event.action || '').trim();
    if (!ALLOWED_SOFT_GATE.has(action)) return stats;
    return { ...stats, softGateEvents: bump(asObject(stats.softGateEvents), action) };
  }
  if (type === 'crash') return recordCrash(stats, event, nowMs);
  return stats;
}

function buildAdminTelemetry(rawStats, nowMs = Date.now()) {
  const stats = asObject(rawStats);
  const tabViews = asObject(stats.tabViews);
  const crashes = getCrashGroups(stats);
  const actionDaily = asObject(asObject(stats.actionFunnel).daily);
  return {
    tabViews,
    totalTabViews: Object.values(tabViews).reduce((sum, count) => sum + (Number(count) || 0), 0),
    tabViewsByRange: summarizeCounter({ totals: tabViews, daily: stats.tabViewsDaily }, nowMs),
    actionFunnel: {
      ...summarizeCounter(stats.actionFunnel, nowMs),
      daily: getLastDayKeys(KEEP_DAYS, nowMs).map((day) => ({ day, counts: asObject(actionDaily[day]) })),
    },
    actionDetails: Object.fromEntries(
      Object.entries(asObject(stats.actionDetails)).map(([name, counter]) => [name, summarizeCounter(counter, nowMs)])
    ),
    crashes,
    totalCrashes: crashes.length,
  };
}

function matchCrash(selector) {
  const ids = new Set(
    (Array.isArray(selector?.ids) ? selector.ids : selector?.id ? [selector.id] : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean)
  );
  const groupKey = String(selector?.groupKey || '').trim();
  return (crash) => ids.has(crash.id) || Boolean(groupKey && getCrashKey(crash) === groupKey);
}

function deleteCrash(rawStats, selector) {
  const matches = matchCrash(selector);
  return { ...asObject(rawStats), crashes: getCrashGroups(rawStats).filter((crash) => !matches(crash)) };
}

function setCrashStatus(rawStats, selector, resolved, nowMs = Date.now()) {
  const matches = matchCrash(selector);
  return {
    ...asObject(rawStats),
    crashes: getCrashGroups(rawStats).map((crash) => {
      if (!matches(crash)) return crash;
      const { resolvedAt, reopenedAt, ...rest } = crash;
      return resolved
        ? { ...rest, status: 'resolved', resolvedAt: new Date(nowMs).toISOString() }
        : { ...rest, status: 'open' };
    }),
  };
}

function clearCrashes(rawStats) {
  return { ...asObject(rawStats), crashes: [] };
}

module.exports = {
  applyTelemetryEvent,
  buildAdminTelemetry,
  deleteCrash,
  setCrashStatus,
  clearCrashes,
};
