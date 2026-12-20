// Royale HUB v8.0 - Resmi Clash Royale Veri Sunucusu & Topluluk API
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
function requireWithFallback(candidates) {
  for (const rel of candidates) {
    const abs = path.join(__dirname, rel);
    if (fs.existsSync(abs) || fs.existsSync(`${abs}.js`)) {
      return require(abs);
    }
  }
  return require(path.join(__dirname, candidates[0]));
}

const { sanitizeChatText, logServerNonFatal } = requireWithFallback([
  './server/utils/moderation',
  './moderation',
]);
const {
  isPlayBillingConfigured,
  verifyPlaySubscriptionPurchase,
  verifyRtdnAuth,
  decodeRtdnPubSubMessage,
  processPlayRtdnEvent,
} = requireWithFallback([
  './server/services/playBilling',
  './playBilling',
]);

function loadLocalEnvFile() {
  try {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    raw.split(/\r?\n/).forEach((line) => {
      const trimmed = String(line || '').trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) return;
      const key = trimmed.slice(0, eqIdx).trim();
      if (!key || (key in process.env)) return;
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    });
  } catch (e) { logServerNonFatal('server', e); }
}

loadLocalEnvFile();

const PORT = process.env.PORT || 4000;
const DATA_DIR = process.env.DATA_DIR || __dirname;
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const PREFS_FILE = path.join(DATA_DIR, 'user-prefs.json');
const SUPPORT_FILE = path.join(DATA_DIR, 'support-messages.json');
const PRIVACY_FILE = path.join(__dirname, 'privacy-policy.html');
const LOGO_FILE = path.join(__dirname, 'public', 'logo.png');
const LOGO_FALLBACK_FILE = path.join(__dirname, 'assets', 'icon.png');
const USERS_FILE = path.join(DATA_DIR, 'auth-users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'auth-sessions.json');
const GLOBAL_CHAT_FILE = path.join(DATA_DIR, 'global-chat.json');
const DECK_SHARES_FILE = path.join(DATA_DIR, 'deck-shares.json');
const NEWS_FILE = path.join(DATA_DIR, 'news.json');
const APP_VERSION_FILE = path.join(DATA_DIR, 'app-version.json');
const APP_STORE_PACKAGE = 'com.royalehub.decksstats';
const APP_VERSION_DEFAULTS = Object.freeze({
  platform: 'android',
  latestVersionCode: 13,
  minSupportedVersionCode: 1,
  forceUpdate: false,
});

function toPositiveInt(value) {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0 || num > 100000000) {
    return null;
  }
  return num;
}

function sanitizeStoredAppVersion(raw) {
  const latest = toPositiveInt(raw?.latestVersionCode) || APP_VERSION_DEFAULTS.latestVersionCode;
  let min = toPositiveInt(raw?.minSupportedVersionCode) || APP_VERSION_DEFAULTS.minSupportedVersionCode;
  if (min > latest) min = APP_VERSION_DEFAULTS.minSupportedVersionCode;
  return {
    latestVersionCode: latest,
    minSupportedVersionCode: min,
    forceUpdate: raw?.forceUpdate === true,
    updatedAt: raw?.updatedAt || null,
  };
}

function buildAppVersionResponse() {
  let stored = null;
  try {
    stored = readStore('app_version', APP_VERSION_FILE, APP_VERSION_DEFAULTS);
  } catch (e) {
    logServerNonFatal('app-version-read', e);
  }
  const safe = sanitizeStoredAppVersion(stored || APP_VERSION_DEFAULTS);
  return {
    platform: 'android',
    latestVersionCode: safe.latestVersionCode,
    minSupportedVersionCode: safe.minSupportedVersionCode,
    forceUpdate: safe.forceUpdate,
    storeUrl: `https://play.google.com/store/apps/details?id=${APP_STORE_PACKAGE}`,
    marketUrl: `market://details?id=${APP_STORE_PACKAGE}`,
    updatedAt: safe.updatedAt,
  };
}
const ADMIN_REPORTS_FILE = path.join(DATA_DIR, 'admin-reports.json');
const DECK_RATINGS_FILE = path.join(DATA_DIR, 'deck-ratings.json');
const META_POOL_FILE = path.join(DATA_DIR, 'meta-decks-pool.json');
const META_SEEN_BATTLES_FILE = path.join(DATA_DIR, 'meta-seen-battles.json');
const TELEMETRY_FILE = path.join(DATA_DIR, 'telemetry-stats.json');
const BILLING_PURCHASES_FILE = path.join(DATA_DIR, 'billing-purchases.json');

const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || 'tahakablann@gmail.com')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const ADMIN_TAGS = (process.env.ADMIN_TAGS || '#2P29Q0UU2')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

const MAIL_WEBHOOK_URL =
  (process.env.MAIL_WEBHOOK_URL || '').trim() ||
  'https://script.google.com/macros/s/AKfycbw-znYesMBOJxGCQ1MiALNblerHPMYPQeMcjrpp35YiDvnLf3gDcg1c5k3FahocK-9tUA/exec';
const MAIL_WEBHOOK_SECRET =
  (process.env.MAIL_WEBHOOK_SECRET || '').trim() ||
  'royalehub_gizli_kod_2026';

const OTP_TTL_SEC = 900;
const OTP_RESEND_COOLDOWN_MS = 30 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const localRegOtpMap = new Map();

function normalizePlayerTag(raw) {
  let s = String(raw || '').trim().toUpperCase().replace(/O/g, '0');
  if (!s) return '';
  if (!s.startsWith('#')) s = `#${s}`;
  return s;
}

function isValidPlayerTagFormat(tag) {
  return /^#[0-9A-Z]{3,14}$/.test(String(tag || ''));
}

function findUserByEmail(users, email) {
  const target = String(email || '').trim().toLowerCase();
  if (!target) return null;
  return (users || []).find((u) => String(u?.email || '').trim().toLowerCase() === target) || null;
}

function findUserByTag(users, normalizedTag, excludeUserId = '') {
  const target = normalizePlayerTag(normalizedTag);
  if (!target) return null;
  return (
    (users || []).find((u) => {
      if (!u || (excludeUserId && u.userId === excludeUserId)) return false;
      const t1 = normalizePlayerTag(u.tag);
      const t2 = normalizePlayerTag(u.trackedTag);
      return t1 === target || t2 === target;
    }) || null
  );
}

function regOtpRedisKey(email) {
  return `rh_reg_otp:${String(email || '').trim().toLowerCase()}`;
}

function pwdOtpRedisKey(userId) {
  return `rh_pwd_otp:${String(userId || '').trim()}`;
}

async function getOtpRecordByKey(key) {
  if (CLOUD_STORE_ENABLED) {
    const res = await upstashCommand(['GET', key]);
    if (res && typeof res.result === 'string' && res.result) {
      try {
        return JSON.parse(res.result);
      } catch (e) {
        logServerNonFatal('otp-parse', e);
        return null;
      }
    }
    return null;
  }
  const entry = localRegOtpMap.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    localRegOtpMap.delete(key);
    return null;
  }
  return entry.data;
}

async function setOtpRecordByKey(key, data, ttlSec = OTP_TTL_SEC) {
  const safeTtl = Math.max(10, Math.floor(Number(ttlSec) || OTP_TTL_SEC));
  if (CLOUD_STORE_ENABLED) {
    const res = await upstashCommand(['SET', key, JSON.stringify(data), 'EX', String(safeTtl)]);
    return Boolean(res && !res.error);
  }
  localRegOtpMap.set(key, {
    data,
    expiresAt: Date.now() + safeTtl * 1000,
  });
  return true;
}

async function deleteOtpRecordByKey(key) {
  if (CLOUD_STORE_ENABLED) {
    await upstashCommand(['DEL', key]);
  }
  localRegOtpMap.delete(key);
}

const getRegOtpRecord = (email) => getOtpRecordByKey(regOtpRedisKey(email));
const setRegOtpRecord = (email, data, ttlSec = OTP_TTL_SEC) =>
  setOtpRecordByKey(regOtpRedisKey(email), data, ttlSec);
const deleteRegOtpRecord = (email) => deleteOtpRecordByKey(regOtpRedisKey(email));

const getPwdOtpRecord = (userId) => getOtpRecordByKey(pwdOtpRedisKey(userId));
const setPwdOtpRecord = (userId, data, ttlSec = OTP_TTL_SEC) =>
  setOtpRecordByKey(pwdOtpRedisKey(userId), data, ttlSec);
const deletePwdOtpRecord = (userId) => deleteOtpRecordByKey(pwdOtpRedisKey(userId));

function buildOtpEmailHtml({
  code,
  subtitle = 'E-posta Doğrulama Kodu',
  accountLabel = 'Bağlanacak Hesap',
  accountName = '',
  accountTag = '',
  trophies = null,
  bodyNote = 'Bu tek kullanımlık kod <strong style="color:#F8FAFC;">15 dakika</strong> boyunca geçerlidir.',
  footerNote = 'Bu işlemi sen başlatmadıysan bu e-postayı görmezden gelebilirsin.',
}) {
  const safeName = sanitizeChatText(accountName || '', 32);
  const safeTag = String(accountTag || '');
  const safeTrophies = typeof trophies === 'number' ? trophies : null;
  const accountLine = safeName
    ? `<div style="font-size:13px;color:#CBD5E1;margin-bottom:14px;">${accountLabel}: <strong style="color:#FFFFFF;">${safeName}</strong>${safeTag ? ` (${safeTag})` : ''}${safeTrophies !== null ? ` • 🏆 ${safeTrophies}` : ''}</div>`
    : '';
  return `<!DOCTYPE html>
<html lang="tr">
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:24px;background:#0B0F19;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#E2E8F0;">
  <div style="max-width:480px;margin:0 auto;background:#131B2E;border:1px solid rgba(255,184,0,0.35);border-radius:16px;padding:28px;text-align:center;">
    <img src="https://royale-hub-api.onrender.com/logo.png" alt="Royale HUB" width="72" height="72" style="display:block;margin:0 auto 14px auto;border-radius:16px;border:2px solid #f59e0b;" />
    <div style="font-size:22px;font-weight:900;color:#FFB800;letter-spacing:0.6px;margin-bottom:6px;">ROYALE HUB</div>
    <div style="font-size:13px;color:#94A3B8;margin-bottom:20px;">${subtitle}</div>
    <div style="background:#0B1120;border:1px dashed rgba(255,184,0,0.55);border-radius:12px;padding:18px 12px;margin:0 auto 18px;">
      <div style="font-size:32px;font-weight:900;letter-spacing:8px;color:#FDE047;font-family:monospace;">${code}</div>
    </div>
    ${accountLine}
    <p style="font-size:13px;line-height:1.5;color:#94A3B8;margin:0 0 8px;">${bodyNote}</p>
    <p style="font-size:11px;color:#64748B;margin:0;">${footerNote}</p>
  </div>
</body>
</html>`;
}

async function sendOtpMailWebhook({ to, subject, htmlBody }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14000);
  try {
    const resp = await fetch(MAIL_WEBHOOK_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        secret: MAIL_WEBHOOK_SECRET,
        to,
        subject,
        html: htmlBody,
      }),
      signal: controller.signal,
    });
    const text = await resp.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      parsed = null;
    }
    if (!resp.ok || !parsed || parsed.ok !== true) {
      logServerNonFatal('mail-webhook', new Error(`status=${resp.status} body=${String(text).slice(0, 180)}`));
      return { ok: false, status: resp.status, body: parsed || text };
    }
    return { ok: true, data: parsed };
  } catch (err) {
    logServerNonFatal('mail-webhook', err);
    return { ok: false, error: err?.message || 'MAIL_WEBHOOK_ERROR' };
  } finally {
    clearTimeout(timer);
  }
}

async function sendRegOtpMailWebhook(email, code, playerMeta = {}) {
  const htmlBody = buildOtpEmailHtml({
    code,
    subtitle: 'E-posta Doğrulama Kodu',
    accountLabel: 'Bağlanacak Hesap',
    accountName: playerMeta.name,
    accountTag: playerMeta.tag,
    trophies: typeof playerMeta.trophies === 'number' ? playerMeta.trophies : null,
  });
  return sendOtpMailWebhook({
    to: email,
    subject: 'Royale HUB - E-posta Doğrulama Kodu',
    htmlBody,
  });
}

async function sendPwdOtpMailWebhook(email, code, accountMeta = {}) {
  const htmlBody = buildOtpEmailHtml({
    code,
    subtitle: 'Şifre Değiştirme Doğrulama Kodu',
    accountLabel: 'Hesap',
    accountName: accountMeta.name,
    accountTag: accountMeta.tag,
    bodyNote: 'Şifre güncelleme için tek kullanımlık kodun <strong style="color:#F8FAFC;">15 dakika</strong> boyunca geçerlidir.',
    footerNote: 'Bu şifre değiştirme talebini sen başlatmadıysan hemen hesap şifreni yenile.',
  });
  return sendOtpMailWebhook({
    to: email,
    subject: 'Royale HUB - Şifre Değiştirme Doğrulama Kodu',
    htmlBody,
  });
}

const DEFAULT_NEWS_ITEMS = [
  {
    id: 'news-1',
    source: 'admin',
    sourceLang: 'tr',
    category: 'announcement',
    pinned: false,
    tag: '📢 UYGULAMA DUYURUSU',
    tagEn: '📢 APP ANNOUNCEMENT',
    tagColor: '#FFB800',
    publishedAt: '2026-12-10T14:30:00+03:00',
    title: 'Royale HUB Meta Bülteni ve Akıllı Uyum Yenilikleri',
    titleEn: 'Royale HUB Meta Bulletin & Smart Compatibility Upgrades',
    summary:
      'Royale HUB Editör Ekibi: Deste uyumluluk analizi, Meta Bülteni kategori görünümleri ve kart takip araçları mobil deneyim için güncellendi.',
    summaryEn:
      'Royale HUB Editorial Team: Deck compatibility checks, categorized Meta Bulletin views, and card tracking tools have been upgraded for mobile.',
    fullContent:
      'Royale HUB Editör Ekibi: Uygulama içi meta deneyimini daha hızlı ve okunaklı hale getiren son iyileştirmeler yayında.\n\n• Denge & Güncelleme, Sezon & Etkinlik, Uygulama Duyurusu ve Bakım kategorileri birbirinden ayrıştırıldı.\n• Desteni Paylaş ve Meta Desteler ekranlarındaki uyum eksikleri tek tip sade rozetlerle eşleştirildi.\n• Profil ve kupa yolu analizlerinde gereksiz istatistikler sadeleştirildi.',
    fullContentEn:
      'Royale HUB Editorial Team: Latest improvements making in-app meta tracking cleaner and faster are now live.\n\n• Balance, Season, App Announcement, and Maintenance categories now feature dedicated visual layouts.\n• Compatibility gap chips were unified across Meta Decks and Deck Share.\n• Profile and Trophy Road analytics were streamlined for mobile clarity.',
    highlights: [],
    highlightsEn: [],
    actionTab: 'meta',
    versionBadge: 'v1.0.7',
    parserVersion: 9,
  },
  {
    id: 'news-2',
    source: 'supercell_blog',
    sourceLang: 'tr',
    category: 'balance',
    pinned: false,
    tag: '⚖️ DENGE & GÜNCELLEME',
    tagEn: '⚖️ BALANCE & UPDATE',
    tagColor: '#38BDF8',
    publishedAt: '2026-12-08T10:51:41.563Z',
    title: 'Aralık Denge Değişiklikleri',
    titleEn: 'December Balance Changes',
    summary:
      'Royale HUB Meta Analizi: Bu yamada Balıkçı, Cellat ve P.E.K.K.A güçlendirilirken; Kahraman Buz Büyücüsü, Kahraman Valkür ve Savaş Koçu Evrimi zayıflatıldı.',
    summaryEn:
      'Royale HUB Meta Analysis: Fisherman, Executioner, and P.E.K.K.A receive buffs while Hero Ice Wizard, Hero Valkyrie, and Battle Ram Evolution are nerfed.',
    fullContent:
      'Royale HUB Meta Analizi: Ağır kontrol ve köprü baskısı kartları yeniden dengelenirken kupa yolu metasında Balıkçı ve P.E.K.K.A merkezli destelerin öne çıkması bekleniyor.\n\nZAYIFLATMALAR ⬇️\n\nKahraman Buz Büyücüsü\nKardan Adam Can Puanı: 266\u00A0→\u00A081\u00A0(-%69)\nKardan Adam Donma Süresi: 5\u00A0sn.\u00A0→\u00A04,5\u00A0sn.\u00A0(-%10)\n\nGÜÇLENDİRMELER ⬆️\n\nP.E.K.K.A\nHasar: 842\u00A0→\u00A0867\u00A0(+%3)\nCan Puanı: 3760\u00A0→\u00A03891\u00A0(+%3)\n\nBalıkçı\nVuruş Hızı: 1,3\u00A0sn.\u00A0→\u00A01,1\u00A0sn.\u00A0(-%15)\n\nYENİDEN DÜZENLEMELER 🔃\n\nDev İskelet\nGörüş Mesafesi: 5\u00A0→\u00A05,5\u00A0kare\u00A0(+%10)',
    fullContentEn:
      'Royale HUB Meta Analysis: Control and bridge pressure cards are rebalanced as Fisherman and P.E.K.K.A decks gain momentum in Trophy Road.\n\nNERFS ⬇️\n\nHero Ice Wizard\nSnowman Hitpoints: 266\u00A0→\u00A081\u00A0(-69%)\nSnowman Freeze Duration: 5s\u00A0→\u00A04.5s\u00A0(-10%)\n\nBUFFS ⬆️\n\nP.E.K.K.A\nDamage: 842\u00A0→\u00A0867\u00A0(+3%)\nHitpoints: 3760\u00A0→\u00A03891\u00A0(+3%)\n\nFisherman\nHit Speed: 1.3s\u00A0→\u00A01.1s\u00A0(-15%)\n\nREWORKS 🔃\n\nGiant Skeleton\nSight Range: 5\u00A0→\u00A05.5\u00A0tiles\u00A0(+10%)',
    highlights: [],
    highlightsEn: [],
    mentionedCardIds: [26000061, 26000004, 26000023, 26000020],
    parserVersion: 9,
  },
  {
    id: 'news-3',
    source: 'supercell_blog',
    sourceLang: 'tr',
    category: 'season',
    pinned: false,
    tag: '🏆 SEZON & ETKİNLİK',
    tagEn: '🏆 SEASON & EVENT',
    tagColor: '#D946EF',
    publishedAt: '2026-12-01T09:08:42.589Z',
    title: 'Yeni Sezon: Kış Ruhu & Özel Mücadele Takvimi',
    titleEn: 'New Season: Winter Spirit & Challenge Schedule',
    summary:
      'Royale HUB Editör Ekibi: Yeni sezonla birlikte Barbar Kral, Okçu Kraliçe Evrimi ve ay boyunca sürecek özel mücadele takvimi duyuruldu.',
    summaryEn:
      'Royale HUB Editorial Team: The new season introduces Barbarian King, Archer Queen Evolution, and rotating limited-time challenges.',
    fullContent:
      'Royale HUB Editör Ekibi: Yeni sezonda öne çıkan yeni kartlar, evrim ayrıntıları ve mücadele takvimi özetlenmiştir.\n\nYeni Kart\n\nBarbar Kral\nYetenek: Eldiven Yakalayışı\n\nYeni Evrim\n\nOkçu Kraliçe Evrimi\nDöngü: 1\n\nMücadele Takvimi\n\n• C.H.A.O.S Çekilişi: 7 – 21 Aralık\n• C.H.A.O.S Efsaneleri: 21 Aralık – 4 Ocak',
    fullContentEn:
      'Royale HUB Editorial Team: Key highlights, new card/evolution details, and event dates for the upcoming season.\n\nNew Card\n\nBarbarian King\nAbility: Gauntlet Grab\n\nNew Evolution\n\nArcher Queen Evolution\nCycles: 1\n\nChallenge Schedule\n\n• C.H.A.O.S Draft: December 7th – 21st\n• Legends of C.H.A.O.S: December 21st – January 4th',
    highlights: [],
    highlightsEn: [],
    mentionedCardIds: [26000072, 26000010, 26000084],
    parserVersion: 9,
  },
];

function hasProAccess(userObj) {
  if (!userObj || !userObj.isPro) return false;
  if (!userObj.proExpiresAt) return true;
  const expMs = new Date(userObj.proExpiresAt).getTime();
  return Number.isFinite(expMs) && expMs > Date.now();
}

function buildProStatusByUserId() {
  const users = readStore('auth_users', USERS_FILE, []);
  const map = new Map();
  if (Array.isArray(users)) {
    for (const u of users) {
      if (u && u.userId) {
        map.set(u.userId, hasProAccess(u));
      }
    }
  }
  return map;
}

function isUserAdmin(userObj) {
  if (!userObj) return false;
  const email = String(userObj.email || '').trim().toLowerCase();
  return Boolean(email && ADMIN_EMAILS.includes(email));
}

let sqliteDb = null;
try {
  const { DatabaseSync } = require('node:sqlite');
  sqliteDb = new DatabaseSync(path.join(DATA_DIR, 'royale-hub.db'));
  sqliteDb.exec(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; CREATE TABLE IF NOT EXISTS kv_store (store_key TEXT PRIMARY KEY, payload TEXT NOT NULL)'
  );
} catch (e) {
  sqliteDb = null;
}

// Bulut Kalıcı Depo Desteği (Opsiyonel Upstash REST API -> Sunucu uyuyup kalksa da veriler sıfırlanmaz)
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, '');
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const CLOUD_STORE_ENABLED = Boolean(UPSTASH_URL && UPSTASH_TOKEN);
const memoryStoreCache = {};

function upstashCommand(cmdArgs) {
  return new Promise((resolve) => {
    if (!CLOUD_STORE_ENABLED) return resolve(null);
    try {
      const target = new URL(UPSTASH_URL);
      const postData = JSON.stringify(cmdArgs);
      const opts = {
        hostname: target.hostname,
        path: target.pathname === '/' ? '' : target.pathname,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${UPSTASH_TOKEN}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
      };
      const req = https.request(opts, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            resolve(null);
          }
        });
      });
      req.on('error', () => resolve(null));
      req.write(postData);
      req.end();
    } catch (e) {
      resolve(null);
    }
  });
}

// Bulutta (Render/Railway) sabit IP engeline takılmamak için CR_USE_PROXY=true olduğunda proxy.royaleapi.dev kullanılır
const USE_PROXY =
  process.env.CR_USE_PROXY === 'true' ||
  Boolean(process.env.RENDER) ||
  Boolean(process.env.RAILWAY_ENVIRONMENT);
const CR_API_HOST =
  process.env.CR_API_HOST ||
  (USE_PROXY ? 'proxy.royaleapi.dev' : 'api.clashroyale.com');

const RAW_CR_KEY = String(process.env.CR_API_KEY || '').trim();
const SUPERCELL_API_KEY =
  RAW_CR_KEY && RAW_CR_KEY !== 'BURAYA_SUPERCELL_TOKEN_YAPISTIR' ? RAW_CR_KEY : '';
console.log(
  `[ENV] CR_USE_PROXY=${USE_PROXY ? 'true' : 'false'} (${CR_API_HOST}) | CR_API_KEY=${
    SUPERCELL_API_KEY ? 'Yüklü' : 'Eksik'
  }`
);
if (!SUPERCELL_API_KEY) {
  console.warn('[WARN] CR_API_KEY ortam degiskeni tanimli degil; Supercell API istekleri kontrollu hata donecek.');
}

const CARDS_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 saat
const EVENTS_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 saat
const LEADERBOARD_CACHE_TTL_MS = 20 * 60 * 1000; // 20 dk
const PLAYER_CACHE_TTL_MS = 90 * 1000; // 90 sn
const CLAN_CACHE_TTL_MS = 4 * 60 * 1000; // 4 dk
const ARENA_DECKS_TTL_MS = 15 * 60 * 1000; // 15 dk
const TURKEY_LOC_TTL_MS = 24 * 60 * 60 * 1000; // 24 saat

let cachedCards = null;
let cachedCardsAt = 0;
let cachedEvents = null;
let cachedEventsAt = 0;
let turkeyLocationId = null;
let turkeyLocationAt = 0;

const leaderboardCache = new Map();
const playerProfileCache = new Map();
const playerProfileStaleCache = new Map();
const STALE_PLAYER_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const clanProfileCache = new Map();
const clanSearchCache = new Map();
const arenaDecksCache = new Map();

function getTimedCache(map, key, ttlMs) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > ttlMs) {
    map.delete(key);
    return null;
  }
  return entry.data;
}

function setTimedCache(map, key, data, maxEntries = 400) {
  if (!data) return;
  if (map.has(key)) map.delete(key);
  map.set(key, { ts: Date.now(), data });
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function pruneTimedMap(map, ttlMs) {
  const now = Date.now();
  for (const [k, entry] of map.entries()) {
    if (!entry || now - (entry.ts || 0) > ttlMs) {
      map.delete(k);
    }
  }
}

function normalizeCardSlugKey(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

const LOCAL_CARD_BY_SLUG = new Map();
const LOCAL_CARD_BY_ID = new Map();
try {
  const catRaw = fs.readFileSync(
    path.join(__dirname, 'src', 'data', 'cardCatalog.js'),
    'utf8'
  );
  const arr = JSON.parse(catRaw.slice(catRaw.indexOf('['), catRaw.lastIndexOf(']') + 1));
  arr.forEach((c) => {
    const slugs = new Set([
      normalizeCardSlugKey(c.key),
      normalizeCardSlugKey(c.nameEn),
      normalizeCardSlugKey(c.key).replace(/_/g, ''),
      normalizeCardSlugKey(c.nameEn).replace(/_/g, ''),
    ]);
    slugs.forEach((s) => {
      if (s) LOCAL_CARD_BY_SLUG.set(s, c);
    });
    if (c.id) LOCAL_CARD_BY_ID.set(Number(c.id), c);
    if (c.gameId) LOCAL_CARD_BY_ID.set(Number(c.gameId), c);
  });
} catch (e) { logServerNonFatal('server', e); }

const META_ENGINE_TTL_MS = 20 * 60 * 1000; // 20 dk
const META_POOL_SCHEMA_VERSION = 2;
const META_POOL_VERSION_FILE = path.join(DATA_DIR, 'meta-pool-version.json');
let cachedMetaEngine = null; // { ts, decks, source, updatedAt, liveBattleCount }
let metaEngineInFlight = null;

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchHttpsText(targetUrl, timeoutMs = 10000, maxRetries = 2) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(targetUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        await waitMs(400 * Math.pow(2, attempt) + Math.floor(Math.random() * 150));
        continue;
      }
      const html = await res.text();
      return { status: res.status, html };
    } catch (e) {
      if (timer) clearTimeout(timer);
      if (attempt < maxRetries) {
        await waitMs(400 * Math.pow(2, attempt) + Math.floor(Math.random() * 150));
        continue;
      }
      return { status: 0, html: '' };
    }
  }
  return { status: 0, html: '' };
}

// Uygulamadaki Gerçek Canlı Aktif Kullanıcılar (Son 90 sn içinde heartbeat atanlar)
const ONLINE_WINDOW_MS = 90 * 1000;
const activePresenceMap = new Map();

function syncUserTrophiesInStore(userId, tag, trophies, clanName) {
  if (!userId || typeof trophies !== 'number' || !Number.isFinite(trophies)) return;
  const rounded = Math.max(0, Math.round(trophies));
  const users = [...readStore('auth_users', USERS_FILE, [])];
  const idx = users.findIndex((u) => u.userId === userId);
  if (idx >= 0) {
    const prev = users[idx];
    if (prev.trophies !== rounded || (clanName && prev.clanName !== clanName)) {
      users[idx] = {
        ...prev,
        trophies: rounded,
        ...(clanName ? { clanName } : {}),
      };
      writeStore('auth_users', USERS_FILE, users);
    }
  }
  const existingPresence = activePresenceMap.get(userId);
  if (existingPresence) {
    activePresenceMap.set(userId, {
      ...existingPresence,
      trophies: rounded,
      ...(clanName ? { clanName } : {}),
      lastSeenMs: Date.now(),
    });
  }
}

function touchPresence(user) {
  if (!user || !user.userId) return;
  const tagVerified = Boolean(user.tagVerified || isUserAdmin(user));
  activePresenceMap.set(user.userId, {
    userId: user.userId,
    displayName: user.displayName,
    authType: user.authType,
    tag: user.tag || null,
    trackedTag: user.trackedTag || user.tag || null,
    tagVerified,
    trophies: typeof user.trophies === 'number' ? user.trophies : null,
    clanName: user.clanName || null,
    isAdmin: Boolean(user.isAdmin || isUserAdmin(user)),
    lastSeenMs: Date.now(),
  });
}

function getOnlineUsers() {
  const now = Date.now();
  const list = [];
  for (const [uid, entry] of activePresenceMap.entries()) {
    if (now - entry.lastSeenMs <= ONLINE_WINDOW_MS) {
      list.push({
        userId: entry.userId,
        displayName: entry.displayName,
        authType: entry.authType,
        tag: entry.tag,
        trackedTag: entry.trackedTag || entry.tag || null,
        tagVerified: Boolean(entry.tagVerified),
        trophies: entry.trophies,
        clanName: entry.clanName,
        isAdmin: Boolean(entry.isAdmin),
      });
    } else {
      activePresenceMap.delete(uid);
    }
  }
  return list.sort((a, b) => (b.trophies || 0) - (a.trophies || 0));
}

// Moderation helpers loaded from ./server/utils/moderation

function readJsonFile(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (e) { logServerNonFatal('server', e); }
  return fallback;
}

const APP_JSON_CONFIG = readJsonFile(path.join(__dirname, 'app.json'), {});
const ANDROID_APP_PACKAGE =
  String(APP_JSON_CONFIG?.expo?.android?.package || 'com.royalehub.decksstats').trim() ||
  'com.royalehub.decksstats';
const APP_DEEP_LINK_SCHEME =
  String(APP_JSON_CONFIG?.expo?.scheme || 'royalehub').trim() || 'royalehub';

function writeJsonFile(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) { logServerNonFatal('server', e); }
}

const storeWriteQueues = new Map();

function enqueueStoreWrite(storeKey, taskFn) {
  const prev = storeWriteQueues.get(storeKey) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(taskFn)
    .catch((err) => {
      console.error(`[STORE_WRITE_ERROR:${storeKey}]`, err?.message || err);
    });
  storeWriteQueues.set(storeKey, next);
  return next;
}

function readStore(storeKey, filePath, fallback) {
  if (memoryStoreCache[storeKey] !== undefined) {
    return memoryStoreCache[storeKey];
  }
  if (sqliteDb) {
    try {
      const row = sqliteDb
        .prepare('SELECT payload FROM kv_store WHERE store_key = ?')
        .get(storeKey);
      if (row && row.payload) {
        const parsed = JSON.parse(row.payload);
        memoryStoreCache[storeKey] = parsed;
        return parsed;
      }
    } catch (e) { logServerNonFatal('server', e); }
  }
  const localData = filePath ? readJsonFile(filePath, fallback) : fallback;
  memoryStoreCache[storeKey] = localData;
  return localData;
}

function writeStore(storeKey, filePath, data) {
  memoryStoreCache[storeKey] = data;
  const serialized = JSON.stringify(data);
  return enqueueStoreWrite(storeKey, async () => {
    if (filePath) {
      try {
        await fs.promises.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
      } catch (e) {
        console.error(`[FILE_WRITE_ERROR:${storeKey}]`, e?.message || e);
      }
    }
    if (sqliteDb) {
      try {
        sqliteDb
          .prepare(
            'INSERT INTO kv_store (store_key, payload) VALUES (?, ?) ON CONFLICT(store_key) DO UPDATE SET payload = excluded.payload'
          )
          .run(storeKey, serialized);
      } catch (e) {
        console.error(`[SQLITE_WRITE_ERROR:${storeKey}]`, e?.message || e);
      }
    }
    if (CLOUD_STORE_ENABLED) {
      const res = await upstashCommand(['SET', `rh_${storeKey}`, serialized]);
      if (!res || res.error) {
        console.error(`[REDIS_WRITE_WARN:${storeKey}]`, res?.error || 'no_response');
      }
    }
  });
}

const NEWS_SCHEMA_VERSION = 9;
const NEWS_VERSION_FILE = path.join(DATA_DIR, 'news-version.json');
const CLASH_BLOG_URL = 'https://supercell.com/en/games/clashroyale/blog/';
const NEWS_SYNC_INTERVAL_MS = 25 * 60 * 1000;
const NEWS_CATEGORY_META = {
  announcement: {
    key: 'announcement',
    tagTr: '📢 UYGULAMA DUYURUSU',
    tagEn: '📢 APP ANNOUNCEMENT',
    color: '#FFB800',
  },
  balance: {
    key: 'balance',
    tagTr: '⚖️ DENGE & GÜNCELLEME',
    tagEn: '⚖️ BALANCE & UPDATE',
    color: '#38BDF8',
  },
  season: {
    key: 'season',
    tagTr: '🏆 SEZON & ETKİNLİK',
    tagEn: '🏆 SEASON & EVENT',
    color: '#D946EF',
  },
  maintenance: {
    key: 'maintenance',
    tagTr: '🛠️ BAKIM / SUNUCU',
    tagEn: '🛠️ MAINTENANCE / SERVER',
    color: '#F97316',
  },
};

const NEWS_LOCALE_TAG_MAP = {
  tr: {
    announcement: '📢 UYGULAMA DUYURUSU',
    balance: '⚖️ DENGE & GÜNCELLEME',
    season: '🏆 SEZON & ETKİNLİK',
    maintenance: '🛠️ BAKIM / SUNUCU',
  },
  en: {
    announcement: '📢 APP ANNOUNCEMENT',
    balance: '⚖️ BALANCE & UPDATE',
    season: '🏆 SEASON & EVENT',
    maintenance: '🛠️ MAINTENANCE / SERVER',
  },
  es: {
    announcement: '📢 ANUNCIO',
    balance: '⚖️ EQUILIBRIO',
    season: '🏆 TEMPORADA Y EVENTO',
    maintenance: '🛠️ MANTENIMIENTO',
  },
  pt: {
    announcement: '📢 ANÚNCIO',
    balance: '⚖️ BALANCEAMENTO',
    season: '🏆 TEMPORADA E EVENTO',
    maintenance: '🛠️ MANUTENÇÃO',
  },
  de: {
    announcement: '📢 ANKÜNDIGUNG',
    balance: '⚖️ BALANCE-UPDATE',
    season: '🏆 SAISON & EVENT',
    maintenance: '🛠️ WARTUNG',
  },
  fr: {
    announcement: '📢 ANNONCE',
    balance: '⚖️ ÉQUILIBRAGE',
    season: '🏆 SAISON & ÉVÉNEMENT',
    maintenance: '🛠️ MAINTENANCE',
  },
  ru: {
    announcement: '📢 ОБЪЯВЛЕНИЕ',
    balance: '⚖️ БАЛАНС И ОБНОВЛЕНИЕ',
    season: '🏆 СЕЗОН И СОБЫТИЕ',
    maintenance: '🛠️ ТЕХРАБОТЫ',
  },
  ar: {
    announcement: '📢 إعلان التطبيق',
    balance: '⚖️ تحديث التوازن',
    season: '🏆 الموسم والفعالية',
    maintenance: '🛠️ الصيانة والخادم',
  },
  fa: {
    announcement: '📢 اطلاعیه برنامه',
    balance: '⚖️ تغییرات تعادل',
    season: '🏆 فصل و رویداد',
    maintenance: '🛠️ تعمیر و نگهداری',
  },
};

function normalizeNewsCategory(rawCategory, rawTag = '', rawTitle = '', rawLink = '') {
  const direct = String(rawCategory || '').trim().toLowerCase();
  if (NEWS_CATEGORY_META[direct]) return direct;
  const hay = `${direct} ${rawTag} ${rawTitle} ${rawLink}`.toLowerCase();
  if (/(maintenance|bak[ıi]m|sunucu|end-of-support|end of support|older devices|server|outage|bugfix|fix)/i.test(hay)) {
    return 'maintenance';
  }
  if (/(balance|denge|buff|nerf|patch|rework)/i.test(hay)) {
    return 'balance';
  }
  if (/(duyuru|announcement|royalehub|royale hub|app update|pro\b)/i.test(hay)) {
    return 'announcement';
  }
  if (/(season|sezon|turnuva|tournament|etkinlik|event|challenge|mücadele|crown|holiday|merge-tactics|merge tactics|release-notes|update|güncelleme)/i.test(hay)) {
    return 'season';
  }
  return 'season';
}

function getLocalizedCategoryTag(categoryKey, targetLang = 'en', fallbackTag = '') {
  const cat = NEWS_CATEGORY_META[categoryKey] ? categoryKey : 'season';
  const normLang = String(targetLang || 'en').trim().toLowerCase().split('-')[0];
  const mapped = NEWS_LOCALE_TAG_MAP[normLang]?.[cat];
  if (mapped) return mapped;
  return normLang === 'tr' ? NEWS_CATEGORY_META[cat].tagTr : NEWS_CATEGORY_META[cat].tagEn || fallbackTag;
}

function sortNewsArchive(list) {
  if (!Array.isArray(list)) return [];
  return [...list].sort((a, b) => {
    const pinDiff = (b?.pinned ? 1 : 0) - (a?.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    const ta = new Date(a?.publishedAt || 0).getTime();
    const tb = new Date(b?.publishedAt || 0).getTime();
    const safeA = Number.isFinite(ta) ? ta : 0;
    const safeB = Number.isFinite(tb) ? tb : 0;
    return safeB - safeA;
  });
}

function htmlToCleanNewsText(raw) {
  if (!raw) return '';
  let text = String(raw);
  // Decode common HTML entities first or after tag normalization
  text = text
    .replace(/\r\n/g, '\n')
    // Block-level openings/closings become clean paragraph/line breaks
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/(?:p|div|h[1-6]|blockquote|ul|ol|section|article)>/gi, '\n\n')
    .replace(/<(?:p|div|h[1-6]|blockquote|ul|ol|section|article)(?:\s[^>]*)?>/gi, '')
    // Inline tags MUST stay inline and NEVER insert newlines
    .replace(/<\/?(?:strong|em|b|i|u|s|span|a|code|small|mark|label|sub|sup)(?:\s[^>]*)?>/gi, '')
    // Any other remaining HTML tag also strips inline without forcing a newline
    .replace(/<[^>]+>/g, '');

  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&rdquo;|&ldquo;/gi, '"')
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&rarr;/gi, '→');

  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatNewsStatSpacing(text) {
  let s = String(text || '');
  if (!s) return '';
  // Normalize whitespace inside percentage change parentheses like (-10 %) -> (-10%) or (-% 69) -> (-%69)
  s = s.replace(/\(\s*([+-])\s*%\s*(\d+(?:[.,]\d+)?)\s*\)/g, '($1%$2)');
  s = s.replace(/\(\s*([+-])\s*(\d+(?:[.,]\d+)?)\s*%\s*\)/g, '($1$2%)');
  // Bind short stat units to preceding numeric values with non-breaking space
  s = s.replace(
    /(\d(?:[.,]\d+)?)\s+(s|sn\.?|sec|ms|tile|tiles|kare)(?![A-Za-zÇĞİÖŞÜçğıöşü0-9])/gi,
    '$1\u00A0$2'
  );
  // Bind stat arrows (e.g. 266 → 81 or Slow→ Medium) with non-breaking spaces
  s = s.replace(/([^\s\n])\s*(→|←)\s*([^\s\n])/g, '$1\u00A0$2\u00A0$3');
  // Bind trailing percentage change badge (+%4 / (-%69) / (-10%)) directly to preceding value/unit
  s = s.replace(
    /([^\s\n\u00A0])\s*(\([+-](?:%\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?%)\))/g,
    '$1\u00A0$2'
  );
  return s;
}

function extractRichTextNodes(node) {
  if (!node) return '';
  if (Array.isArray(node)) {
    return node.map((child) => extractRichTextNodes(child)).join('');
  }
  if (node.nodeType === 'text') {
    const val = String(node.value || '');
    return /<[^>]+>/.test(val) ? htmlToCleanNewsText(val) : val;
  }
  const inner = Array.isArray(node.content)
    ? node.content.map((child) => extractRichTextNodes(child)).join('')
    : '';
  const type = String(node.nodeType || '');
  if (type === 'list-item') {
    const clean = inner.replace(/\n+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
    return clean ? `• ${clean}\n` : '';
  }
  if (
    type === 'paragraph' ||
    type.startsWith('heading-') ||
    type === 'blockquote' ||
    type === 'unordered-list' ||
    type === 'ordered-list'
  ) {
    const clean = inner.replace(/[ \t]{2,}/g, ' ').trim();
    return clean ? `${clean}\n\n` : '';
  }
  // Inline nodes (hyperlink, asset-hyperlink, embedded-entry-inline, etc.) stay inline
  return inner;
}

function extractMentionedCardIds(rawText, priorityTitles = []) {
  const found = [];
  const seen = new Set();
  const tryMatch = (candidate) => {
    const clean = String(candidate || '')
      .replace(/^(?:hero|evolved|evolution)\s+/i, '')
      .replace(/\s+(?:evolution|hero)$/i, '')
      .trim();
    if (!clean) return;
    const slug = normalizeCardSlugKey(clean);
    const card = LOCAL_CARD_BY_SLUG.get(slug) || LOCAL_CARD_BY_SLUG.get(slug.replace(/_/g, ''));
    if (card && card.id && !seen.has(Number(card.id))) {
      seen.add(Number(card.id));
      found.push(Number(card.id));
    }
  };

  for (const t of Array.isArray(priorityTitles) ? priorityTitles : []) {
    if (found.length >= 4) break;
    tryMatch(t);
  }
  if (found.length < 4 && rawText) {
    const hay = ` ${String(rawText).toLowerCase()} `;
    for (const card of LOCAL_CARD_BY_ID.values()) {
      if (found.length >= 4) break;
      if (!card?.id || seen.has(Number(card.id))) continue;
      const nm = String(card.nameEn || '').trim().toLowerCase();
      if (nm.length < 4) continue;
      if (hay.includes(` ${nm} `) || hay.includes(` ${nm}\n`) || hay.includes(`\n${nm} `)) {
        seen.add(Number(card.id));
        found.push(Number(card.id));
      }
    }
  }
  return found.slice(0, 4);
}

function isOfficialSignoffOrBoilerplate(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (/see you in the arena/i.test(s)) return true;
  if (/the clash royale team/i.test(s)) return true;
  if (/clash royale team/i.test(s) && s.length < 70) return true;
  if (/arena'?da görüşürüz/i.test(s)) return true;
  if (/clash royale takımı/i.test(s)) return true;
  if (/keep rulin['’]? and merge on/i.test(s)) return true;
  if (/yönetmeye devam et ve birleşmeye/i.test(s)) return true;
  if (/^and this is just the beginning\./i.test(s)) return true;
  if (/share your feedback on discord/i.test(s)) return true;
  if (/^remember!\s*cards are scaled/i.test(s)) return true;
  return false;
}

function rewriteEditorialVoiceSentence(rawText, rawTitle, category) {
  let clean = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!clean || isOfficialSignoffOrBoilerplate(clean)) return '';
  // Remove promotional 1st-person hype openings
  clean = clean
    .replace(/\bwe(?:['’]re|\s+are)\s+taking\b/gi, 'This season brings')
    .replace(/\bwe\s+will\s+be\s+ending\b/gi, 'Support will end')
    .replace(/\bwe\s+hope\s+to\s+bring\b/gi, 'This update introduces')
    .replace(/\bwe\s+want\s+to\s+hear\b/gi, 'Players can share feedback on')
    .replace(/\bwe\s+recommend\b/gi, 'Players are advised to')
    .replace(/grab your pancakes[^.!?]*[.!?]?/gi, '')
    .replace(/here[’']?s everything you need to know[^:]*:\s*/gi, '')
    .trim();
  if (!clean) return '';
  if (category === 'maintenance') {
    return `Royale HUB Technical Bulletin: ${clean}`;
  }
  if (category === 'announcement') {
    return `Royale HUB Editorial Team: ${clean}`;
  }
  return `Royale HUB Meta Bulletin: ${clean}`;
}

function isObjectiveStatLine(line) {
  const s = String(line || '').trim();
  if (!s) return false;
  if (/[→←]/.test(s)) return true;
  if (/:\s*[\d+-]/.test(s) && s.length <= 120) return true;
  if (/\([+-]?\d+%?\)/.test(s) && s.length <= 120) return true;
  return false;
}

function parsePercentageTokens(lines = []) {
  const out = [];
  const joined = (Array.isArray(lines) ? lines : []).join(' ');
  const rx = /\(([+-](?:%\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?%)(?:\/[+-]?\d+(?:[.,]\d+)?%?)*)\)/g;
  let m;
  while ((m = rx.exec(joined)) !== null) {
    if (m[1] && !out.includes(m[1])) out.push(m[1]);
  }
  return out.slice(0, 3);
}

function extractNewsStructuredMeta(fullText, category, highlights = [], title = '', meta = {}) {
  const cat = normalizeNewsCategory(category, '', title, '');
  const text = String(fullText || '');
  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);

  if (cat === 'balance') {
    const nerfs = [];
    const buffs = [];
    const reworks = [];
    let currentSection = 'buffs';

    for (const blk of blocks) {
      const lines = blk.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length === 0) continue;
      const first = lines[0];
      if (/^(⬇️|nerfs?|zayıflatmalar)/i.test(first)) {
        currentSection = 'nerfs';
        if (lines.length === 1) continue;
      } else if (/^(⬆️|buffs?|güçlendirmeler)/i.test(first)) {
        currentSection = 'buffs';
        if (lines.length === 1) continue;
      } else if (/^(🔃|🔄|reworks?|yeniden düzenlemeler|yenilemeler|yeniden çalışmalar)/i.test(first)) {
        currentSection = 'reworks';
        if (lines.length === 1) continue;
      }

      if (lines.length >= 2 && first.length <= 48 && lines.slice(1).some((l) => /[:→←]/.test(l))) {
        const entry = {
          title: first,
          stats: lines.slice(1).map((l) => formatNewsStatSpacing(l)),
          pctBadges: parsePercentageTokens(lines.slice(1)),
        };
        if (currentSection === 'nerfs') nerfs.push(entry);
        else if (currentSection === 'reworks') reworks.push(entry);
        else buffs.push(entry);
      }
    }

    const totalStructured = nerfs.length + buffs.length + reworks.length;
    const focusWin = buffs[0]?.title || meta?.buffedNames?.[0] || '';
    const focusNerf = nerfs[0]?.title || meta?.nerfedNames?.[0] || '';
    const metaAdviceEn = focusWin && focusNerf
      ? `Cards like ${focusWin} gain value after this update, while decks heavily reliant on ${focusNerf} may need adjustments.`
      : 'Check top-performing decks on Trophy Road that pair smoothly with the latest card adjustments.';

    return {
      kind: 'balance',
      counts: {
        buffs: buffs.length,
        nerfs: nerfs.length,
        reworks: reworks.length,
      },
      buffs: buffs.slice(0, 14),
      nerfs: nerfs.slice(0, 14),
      reworks: reworks.slice(0, 10),
      hasStructuredCards: totalStructured > 0,
      metaAdvice: metaAdviceEn,
    };
  }

  if (cat === 'season') {
    const newCardLines = [];
    const scheduleLines = [];
    const themeLines = [];
    let mode = 'theme';
    for (const blk of blocks.slice(1)) {
      const lines = blk.split('\n').map((l) => l.trim()).filter(Boolean);
      const head = lines[0] || '';
      if (/^(new card|new evolution|yeni kart|yeni evrim|new ruler)/i.test(head)) {
        mode = 'card';
        if (lines.length > 1) newCardLines.push(`${head}: ${lines.slice(1).join(' • ')}`);
        continue;
      }
      if (/^(•|c\.h\.a\.o\.s|.*schedule|.*takvim|weekend|hafta sonu|duel|düello)/i.test(head) || /\b(december|january|aralık|ocak|utc|\d+\s*[–-]\s*\d+)\b/i.test(blk)) {
        for (const ln of lines) {
          const clean = ln.replace(/^•\s*/, '').trim();
          if (clean && scheduleLines.length < 6 && !scheduleLines.includes(clean)) {
            scheduleLines.push(clean);
          }
        }
        continue;
      }
      if (mode === 'card' && lines.length >= 2 && lines.length <= 4 && head.length <= 42) {
        newCardLines.push(`${head}: ${lines.slice(1).join(' • ')}`);
      } else if (themeLines.length < 3 && blk.length <= 260) {
        themeLines.push(lines.join(' '));
      }
    }
    const hay = `${title} ${text}`.toLowerCase();
    return {
      kind: 'season',
      badges: {
        newSeason: /(season|sezon)/i.test(hay),
        newEvoOrCard: /(new evolution|new card|yeni evrim|yeni kart|champion|şampiyon)/i.test(hay),
        specialEvents: /(event|etkinlik|challenge|mücadele|tournament|turnuva|album|duel)/i.test(hay) || scheduleLines.length > 0,
      },
      themeText: themeLines[0] || (blocks[0] || ''),
      newCardOrEvoLines: newCardLines.slice(0, 4),
      scheduleLines: scheduleLines.slice(0, 5),
    };
  }

  if (cat === 'maintenance') {
    const hay = `${title} ${text}`.toLowerCase();
    const isResolved = /(resolved|fixed|restored|completed|sorun giderildi|düzeltildi|tamamlandı)/i.test(hay);
    const scopeLines = [];
    const durationLines = [];
    const noteLines = [];
    for (const blk of blocks) {
      for (const rawLn of blk.split('\n')) {
        const ln = rawLn.replace(/^•\s*/, '').trim();
        if (!ln) continue;
        if (/(ios|android|server|sunucu|desteğin sonu|support|cihaz)/i.test(ln) && scopeLines.length < 3) {
          scopeLines.push(ln);
        }
        if (/\b(\d+\s*(dk|min|saat|hour|sa)|december|january|aralık|ocak|\d{1,2}:\d{2})\b/i.test(ln) && durationLines.length < 2) {
          durationLines.push(ln);
        }
        if (/(recommend|öner|güncelleme|update|continue playing|oynamaya devam)/i.test(ln) && noteLines.length < 2) {
          noteLines.push(ln);
        }
      }
    }
    return {
      kind: 'maintenance',
      isResolved,
      scope: scopeLines.join(' • '),
      duration: durationLines[0] || '',
      playerNote: noteLines[0] || '',
    };
  }

  // announcement
  const bullets = [];
  for (const blk of blocks) {
    for (const rawLn of blk.split('\n')) {
      const clean = rawLn.trim();
      if (clean.startsWith('• ')) {
        bullets.push(clean.replace(/^•\s*/, '').trim());
      }
    }
  }
  const verMatch = `${title} ${text}`.match(/\bv?\d+\.\d+\.\d+\b/i);
  return {
    kind: 'announcement',
    versionBadge: meta?.versionBadge || (verMatch ? verMatch[0] : 'v1.0.7'),
    actionTab: meta?.actionTab || 'meta',
    bullets: bullets.slice(0, 6),
  };
}

function extractSupercellArticleContent(pageProps, listArticle = {}) {
  const sections = [];
  const highlights = [];
  const priorityCardTitles = [];
  const blocks = Array.isArray(pageProps?.bodyCollection) ? pageProps.bodyCollection : [];

  const rawTitle = String(pageProps?.title || listArticle?.title || '').trim();
  const isBalanceLike =
    blocks.some((b) => b?.__typename === 'FeatureBlock') ||
    /(balance|nerf|buff|patch)/i.test(rawTitle);

  let currentTone = 'neutral';
  const buffedNames = [];
  const nerfedNames = [];
  const reworkedNames = [];

  for (const blk of blocks) {
    if (!blk || typeof blk !== 'object') continue;
    const bTitle = String(blk.title || '').trim();
    if (blk.__typename === 'FeatureBlock') {
      const fText = extractRichTextNodes(blk.featureText?.json).trim();
      const rawLines = fText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const statLines = isBalanceLike ? rawLines.filter((l) => isObjectiveStatLine(l)) : rawLines;
      const usedLines = statLines.length > 0 ? statLines : rawLines.slice(0, 2);
      if (bTitle) {
        priorityCardTitles.push(bTitle);
        if (currentTone === 'buff' && !buffedNames.includes(bTitle)) buffedNames.push(bTitle);
        else if (currentTone === 'nerf' && !nerfedNames.includes(bTitle)) nerfedNames.push(bTitle);
        else if (currentTone === 'rework' && !reworkedNames.includes(bTitle)) reworkedNames.push(bTitle);
      }
      if (bTitle && usedLines.length > 0) {
        sections.push(`${bTitle}\n${usedLines.join('\n')}`);
        if (highlights.length < 6) {
          highlights.push(`• ${bTitle}: ${usedLines[0]}`);
        }
      } else if (bTitle) {
        sections.push(bTitle);
        if (highlights.length < 6) highlights.push(`• ${bTitle}`);
      } else if (usedLines.length > 0) {
        sections.push(usedLines.join('\n'));
      }
    } else {
      const tText = extractRichTextNodes(blk.text?.json).trim();
      const filteredParas = tText
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter((p) => p && !isOfficialSignoffOrBoilerplate(p));

      for (const p of filteredParas) {
        if (/^(nerfs?|zayıflatmalar)/i.test(p)) currentTone = 'nerf';
        else if (/^(buffs?|güçlendirmeler)/i.test(p)) currentTone = 'buff';
        else if (/^(reworks?|yenilemeler|yeniden düzenlemeler)/i.test(p)) currentTone = 'rework';
      }

      if (isBalanceLike) {
        const objectiveOnly = filteredParas.filter(
          (p) =>
            p.length <= 58 ||
            p.startsWith('• ') ||
            /(⬇️|⬆️|🔃|NERFS|BUFFS|REWORKS|Balance Update)/i.test(p) ||
            isObjectiveStatLine(p)
        );
        const combined = [bTitle, ...objectiveOnly].filter(Boolean).join('\n\n').trim();
        if (combined) sections.push(combined);
      } else {
        const conciseParas = filteredParas.slice(0, 5);
        const combined = [bTitle, ...conciseParas].filter(Boolean).join('\n\n').trim();
        if (combined) {
          sections.push(combined);
          if (highlights.length < 4) {
            const firstBullet = conciseParas.find((p) => p.startsWith('• ')) || conciseParas[0] || '';
            if (firstBullet && firstBullet.length <= 140) {
              highlights.push(firstBullet.startsWith('• ') ? firstBullet : `• ${firstBullet}`);
            }
          }
        }
      }
    }
  }

  const detectedCat = normalizeNewsCategory('', listArticle?.category || '', rawTitle, listArticle?.linkUrl || '');
  let editorialLead = '';
  if (isBalanceLike && (buffedNames.length > 0 || nerfedNames.length > 0 || reworkedNames.length > 0)) {
    const parts = [];
    if (buffedNames.length > 0) {
      parts.push(`${buffedNames.slice(0, 3).join(', ')} are buffed`);
    }
    if (nerfedNames.length > 0) {
      parts.push(`${nerfedNames.slice(0, 3).join(', ')} are nerfed`);
    }
    if (reworkedNames.length > 0) {
      parts.push(`${reworkedNames.slice(0, 2).join(', ')} receive reworks`);
    }
    const focusCard = buffedNames[0] || nerfedNames[0] || priorityCardTitles[0] || 'key meta cards';
    editorialLead = `Royale HUB Meta Analysis: In this patch, ${parts.join(' while ')}. Decks built around ${focusCard} are expected to gain prominence in Trophy Road meta.`;
  } else {
    const cleanLead = String(
      pageProps?.openGraph?.description || listArticle?.descriptionForNewsArchive || ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    const rewrittenLead = rewriteEditorialVoiceSentence(cleanLead, rawTitle, detectedCat);
    editorialLead =
      rewrittenLead ||
      (detectedCat === 'maintenance'
        ? `Royale HUB Technical Bulletin: ${rawTitle} — server status, supported systems, and player steps are summarized below.`
        : `Royale HUB Editorial Team: ${rawTitle} — key seasonal highlights, new content, and schedule details summarized below.`);
  }

  const bodyWithEditorial = [editorialLead, ...sections].filter(Boolean).join('\n\n');
  const fullContent = formatNewsStatSpacing(
    bodyWithEditorial
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, 6500)
  );

  const summary = formatNewsStatSpacing(
    editorialLead.length <= 260
      ? editorialLead
      : `${editorialLead.slice(0, 250).replace(/\s+\S*$/, '').trim()}...`
  );

  const imageUrl =
    listArticle?.thumbnail?.imgUrl ||
    pageProps?.openGraph?.image ||
    pageProps?.hero ||
    '';
  const mentionedCardIds = extractMentionedCardIds(
    `${rawTitle}\n${fullContent}`,
    priorityCardTitles
  );

  return {
    fullContent: fullContent || summary,
    summary,
    highlights: highlights.slice(0, 6).map((h) => formatNewsStatSpacing(h)),
    mentionedCardIds,
    buffedNames,
    nerfedNames,
    reworkedNames,
    imageUrl: typeof imageUrl === 'string' && /^https?:\/\//i.test(imageUrl) ? imageUrl : '',
    publishedAt: pageProps?.publishDate || listArticle?.publishDate || new Date().toISOString(),
    title: rawTitle,
  };
}

function mapTranslateTargetLang(langCode) {
  const raw = String(langCode || 'en').trim();
  const lower = raw.toLowerCase();
  if (lower === 'zh-cn' || lower === 'zh-hans' || lower === 'zh') return 'zh-CN';
  if (lower === 'zh-tw' || lower === 'zh-hant') return 'zh-TW';
  if (lower === 'iw' || lower === 'he') return 'iw';
  return lower.split('-')[0] || 'en';
}

async function translateChunkGoogle(chunk, sl, tl) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 3500) : null;
  try {
    const apiUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
      sl
    )}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(chunk)}`;
    const resp = await fetch(apiUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!resp.ok) return null;
    const json = await resp.json();
    if (!Array.isArray(json?.[0])) return null;
    const translated = json[0].map((seg) => (Array.isArray(seg) ? String(seg[0] || '') : '')).join('');
    return translated.trim() ? translated : null;
  } catch (err) {
    logServerNonFatal('news-translate-google', err);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function translateChunkMyMemory(chunk, sl, tl) {
  const mmLang = (c) => (c === 'iw' ? 'he' : c);
  const subChunks = [];
  let rem = String(chunk || '').trim();
  while (rem.length > 0) {
    if (rem.length <= 450) {
      subChunks.push(rem);
      break;
    }
    let idx = rem.lastIndexOf(' ', 450);
    if (idx < 150) idx = 450;
    subChunks.push(rem.slice(0, idx));
    rem = rem.slice(idx).trimStart();
  }
  const out = [];
  for (const part of subChunks) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 4500) : null;
    try {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(part)}&langpair=${encodeURIComponent(
        `${mmLang(sl)}|${mmLang(tl)}`
      )}`;
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'RoyaleHUB/8.0' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!resp.ok) return null;
      const json = await resp.json();
      if (Number(json?.responseStatus) !== 200) return null;
      const trText = String(json?.responseData?.translatedText || '').trim();
      if (!trText || /MYMEMORY WARNING/i.test(trText)) return null;
      out.push(trText);
    } catch (err) {
      logServerNonFatal('news-translate-mm', err);
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return out.join(' ').trim() || null;
}

async function translateChunkClients5(chunk, sl, tl) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 3500) : null;
  try {
    const apiUrl = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(
      sl
    )}&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunk)}`;
    const resp = await fetch(apiUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!resp.ok) return null;
    const json = await resp.json();
    const first = Array.isArray(json) ? json[0] : null;
    const tr = Array.isArray(first) ? first[0] : first;
    return typeof tr === 'string' && tr.trim() ? tr.trim() : null;
  } catch (err) {
    logServerNonFatal('news-translate-c5', err);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function polishNewsTranslation(text, targetLang) {
  let s = String(text || '').trim();
  if (!s) return s;
  // Strip any leftover official signoffs across languages
  s = s
    .replace(/\n*\s*(?:See you in the Arena,?\s*(?:The Clash Royale Team)?|Arena['’]?da görüşürüz,?\s*(?:Clash Royale Takımı)?|Keep rulin['’]? and merge on!?,?|Yönetmeye devam et ve birleşmeye devam et!?,?|Birleştirme Taktikleri:\s*)/gi, '')
    .trim();

  const tl = String(targetLang || '').trim().toLowerCase();
  if (tl === 'tr') {
    const lb = '(?<![A-Za-zÇĞİÖŞÜçğıöşü])';
    const la = '(?![A-Za-zÇĞİÖŞÜçğıöşü])';
    s = s
      // Mandatory Royale HUB Clash Royale TR Terminology Glossary
      .replace(/^\s*(?:geçersiz|Void)\s*$/gim, 'Hiçlik')
      .replace(new RegExp(`${lb}(?:geçersiz|Void)${la}`, 'gi'), 'Hiçlik')
      .replace(new RegExp(`${lb}Evolution(?:'ın|in|ı)?${la}`, 'gi'), 'Evrimi')
      .replace(/([A-Za-zÇĞİÖŞÜçğıöşü\.]+)\s+Gelişimi(?![A-Za-zÇĞİÖŞÜçğıöşü])/g, '$1 Evrimi')
      .replace(/([A-Za-zÇĞİÖŞÜçğıöşü\.]+)\s+Evolution(?:'ın|in)?(?![A-Za-zÇĞİÖŞÜçğıöşü])/gi, '$1 Evrimi')
      .replace(new RegExp(`${lb}Evrimi'ın${la}`, 'gi'), 'Evriminin')
      .replace(new RegExp(`${lb}(?:merdiven metasında|ladder meta'?da|merdiven metası|ladder meta)${la}`, 'gi'), (m) =>
        /da$/i.test(m) ? 'kupa yolu metasında' : 'kupa yolu metası'
      )
      .replace(/^\s*REWORKS(?=\s|$)/gim, 'YENİDEN DÜZENLEMELER')
      .replace(/^\s*YENİDEN\s+ÇALIŞMALAR(?=\s|$)/gim, 'YENİDEN DÜZENLEMELER')
      .replace(/^Yeniden Çalışılan\s+/gim, 'Yeniden Düzenlenen ')
      .replace(new RegExp(`${lb}yeniden çalışmalar${la}`, 'gi'), 'yeniden düzenlemeler')
      .replace(new RegExp(`${lb}yeniden çalışma${la}`, 'gi'), 'yeniden düzenleme')
      .replace(new RegExp(`${lb}Clan Wars${la}`, 'gi'), 'Klan Savaşları')
      .replace(new RegExp(`${lb}Challenges${la}`, 'gi'), 'Mücadeleler')
      .replace(new RegExp(`${lb}Challenge${la}`, 'gi'), 'Mücadele')
      // Clean MT card / stat wording
      .replace(new RegExp(`${lb}Bakiye Değişiklikleri${la}`, 'gi'), 'Denge Değişiklikleri')
      .replace(new RegExp(`${lb}Bakiye Güncellemesi${la}`, 'gi'), 'Denge Güncellemesi')
      .replace(new RegExp(`${lb}Buz Sihirbazı${la}`, 'gi'), 'Buz Büyücüsü')
      .replace(new RegExp(`${lb}Elektro Sihirbazı${la}`, 'gi'), 'Elektro Büyücü')
      .replace(new RegExp(`${lb}Koç Sürücüsü${la}`, 'gi'), 'Koç Binicisi')
      .replace(new RegExp(`${lb}Bebek Ejderha${la}`, 'gi'), 'Yavru Ejderha')
      .replace(new RegExp(`${lb}Goblin Tatbikatı${la}`, 'gi'), 'Köstebek')
      .replace(new RegExp(`${lb}Cin Makinesi${la}`, 'gi'), 'Goblin Makinesi')
      .replace(new RegExp(`${lb}Kraliyet Şefi${la}`, 'gi'), 'Kraliyet Aşçısı')
      .replace(new RegExp(`${lb}Dart Cini${la}`, 'gi'), 'Dart Goblini')
      .replace(new RegExp(`${lb}Ruhu İyileştir${la}`, 'gi'), 'İyileştirici Ruh')
      .replace(new RegExp(`${lb}Savaş Şifacısı${la}`, 'gi'), 'Şifacı')
      .replace(new RegExp(`${lb}Kahraman Valkyrie${la}`, 'gi'), 'Kahraman Valkür')
      .replace(new RegExp(`${lb}Valkyrie${la}`, 'gi'), 'Valkür')
      .replace(new RegExp(`${lb}İsabet Puanı${la}`, 'gi'), 'Can Puanı')
      .replace(new RegExp(`${lb}isabet puanı${la}`, 'gi'), 'can puanı')
      .replace(new RegExp(`${lb}Gözleme Tetikleyicisi${la}`, 'gi'), 'Pankek Tetikleyicisi')
      .replace(new RegExp(`${lb}güverteler${la}`, 'gi'), 'desteler')
      .replace(new RegExp(`${lb}güverte${la}`, 'gi'), 'deste')
      .replace(new RegExp(`${lb}tonu azaltılırken${la}`, 'gi'), 'zayıflatılırken')
      .replace(/^\s*NERFS(?=\s|$)/gim, 'ZAYIFLATMALAR')
      .replace(/^\s*BUFFS(?=\s|$)/gim, 'GÜÇLENDİRMELER')
      .replace(/^\s*YENİLEMELER(?=\s|$)/gim, 'YENİDEN DÜZENLEMELER')
      .replace(/^GÜÇLENDİRMELER\b/gim, 'GÜÇLENDİRMELER');
  }
  return formatNewsStatSpacing(s);
}

function splitParagraphAtSentences(paragraph, maxLen = 1250) {
  const clean = String(paragraph || '').trim();
  if (!clean || clean.length <= maxLen) return clean ? [clean] : [];
  // Prefer splitting at sentence boundaries, never arbitrarily mid-clause unless unavoidable
  const sentences = clean.match(/[^.!?\n]+[.!?]+(?:\s+|$)|[^\n]+(?:\n|$)/g) || [clean];
  const parts = [];
  let buf = '';
  for (const sent of sentences) {
    const piece = sent.trim();
    if (!piece) continue;
    if (buf && buf.length + piece.length + 1 > maxLen) {
      parts.push(buf.trim());
      buf = '';
    }
    if (piece.length <= maxLen) {
      buf = buf ? `${buf} ${piece}` : piece;
    } else {
      if (buf) {
        parts.push(buf.trim());
        buf = '';
      }
      let rem = piece;
      while (rem.length > maxLen) {
        let idx = rem.lastIndexOf('\n', maxLen);
        if (idx < 350) idx = rem.lastIndexOf(' ', maxLen);
        if (idx < 350) idx = maxLen;
        parts.push(rem.slice(0, idx).trim());
        rem = rem.slice(idx).trimStart();
      }
      if (rem) buf = rem;
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

async function translatePlainText(text, targetLang, sourceLang = 'en', options = {}) {
  const clean = String(text || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return '';
  const tl = mapTranslateTargetLang(targetLang);
  const sl = mapTranslateTargetLang(sourceLang);
  if (!tl || tl === sl) return formatNewsStatSpacing(clean);

  const lineByLine = Boolean(options?.lineByLine);
  const chunks = [];
  if (lineByLine) {
    const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);
    let buf = '';
    for (const ln of lines) {
      if (buf && buf.length + ln.length + 1 > 950) {
        chunks.push(buf);
        buf = '';
      }
      buf = buf ? `${buf}\n${ln}` : ln;
    }
    if (buf) chunks.push(buf);
  } else {
    // Group ONLY whole paragraphs up to ~1250 chars so sentences are never split mid-phrase across translation requests
    const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    let buf = '';
    for (const para of paragraphs) {
      if (para.length > 1250) {
        if (buf) {
          chunks.push(buf);
          buf = '';
        }
        const subParas = splitParagraphAtSentences(para, 1250);
        for (const sub of subParas) {
          if (buf && buf.length + sub.length + 2 > 1250) {
            chunks.push(buf);
            buf = '';
          }
          buf = buf ? `${buf}\n\n${sub}` : sub;
        }
        continue;
      }
      if (buf && buf.length + para.length + 2 > 1250) {
        chunks.push(buf);
        buf = '';
      }
      buf = buf ? `${buf}\n\n${para}` : para;
    }
    if (buf) chunks.push(buf);
  }

  const outParts = [];
  for (const chunk of chunks) {
    let translated = await translateChunkGoogle(chunk, sl, tl);
    if (!translated) {
      translated = await translateChunkClients5(chunk, sl, tl);
    }
    if (!translated) {
      translated = await translateChunkMyMemory(chunk, sl, tl);
    }
    if (!translated) return null;
    outParts.push(translated.trim());
  }
  const joined = outParts.join(lineByLine ? '\n' : '\n\n').replace(/\n{3,}/g, '\n\n').trim();
  return polishNewsTranslation(joined, targetLang);
}

async function translateNewsItemToLang(item, targetLang) {
  if (!item) return false;
  const tl = String(targetLang || 'en').trim().toLowerCase();
  const srcLang = String(item.sourceLang || 'en').trim().toLowerCase();
  if (!tl || tl === srcLang) return false;
  if (tl === 'en' && item.titleEn && item.summaryEn && Number(item.parserVersion || 0) >= NEWS_SCHEMA_VERSION) return false;
  const cachedTr = item.translations?.[tl];
  if (
    cachedTr?.title &&
    cachedTr?.summary &&
    (!String(item.id || '').startsWith('sc-blog-') || Number(cachedTr.parserVersion || 0) >= NEWS_SCHEMA_VERSION)
  ) {
    return false;
  }

  const baseTitle = srcLang === 'tr' ? item.title : item.titleEn || item.title;
  const baseSummary = srcLang === 'tr' ? item.summary : item.summaryEn || item.summary;
  const baseFull = srcLang === 'tr' ? item.fullContent || baseSummary : item.fullContentEn || item.fullContent || baseSummary;
  const baseHighlights = Array.isArray(srcLang === 'tr' ? item.highlights : item.highlightsEn || item.highlights)
    ? srcLang === 'tr'
      ? item.highlights
      : item.highlightsEn || item.highlights
    : [];

  const [trTitleRaw, trSummaryRaw] = await Promise.all([
    translatePlainText(baseTitle, tl, srcLang),
    baseSummary && baseSummary !== baseTitle
      ? translatePlainText(baseSummary.slice(0, 600), tl, srcLang)
      : Promise.resolve(''),
  ]);
  if (!trTitleRaw && !trSummaryRaw) return false;

  const trTitle = trTitleRaw || baseTitle;
  const trSummary = trSummaryRaw || baseSummary;

  let trHighlights = baseHighlights;
  if (baseHighlights.length > 0) {
    const hlAttempt = await translatePlainText(baseHighlights.slice(0, 6).join('\n'), tl, srcLang, { lineByLine: true });
    if (hlAttempt) {
      const splitHl = hlAttempt.split(/\r?\n/).map((s) => formatNewsStatSpacing(s.trim())).filter(Boolean);
      if (splitHl.length > 0) trHighlights = splitHl;
    }
  }

  let trFull = trSummary;
  if (baseFull && baseFull !== baseSummary) {
    const fullAttempt = await translatePlainText(baseFull.slice(0, 6500), tl, srcLang);
    if (fullAttempt) trFull = fullAttempt;
  }

  if (!item.translations || typeof item.translations !== 'object') {
    item.translations = {};
  }
  item.translations[tl] = {
    title: trTitle,
    summary: formatNewsStatSpacing(trSummary),
    fullContent: formatNewsStatSpacing(trFull),
    highlights: Array.isArray(trHighlights) ? trHighlights.map((h) => formatNewsStatSpacing(h)) : [],
    parserVersion: NEWS_SCHEMA_VERSION,
    translatedAt: new Date().toISOString(),
  };
  if (tl === 'en') {
    item.titleEn = trTitle;
    item.summaryEn = formatNewsStatSpacing(trSummary);
    item.fullContentEn = formatNewsStatSpacing(trFull);
    if (trHighlights.length > 0) item.highlightsEn = trHighlights.map((h) => formatNewsStatSpacing(h));
  }
  return true;
}

let newsSyncInFlight = null;
let lastOfficialNewsSyncAt = 0;

async function syncOfficialClashRoyaleNews({ force = false, prewarmLangs = ['tr'] } = {}) {
  const nowMs = Date.now();
  if (!force && lastOfficialNewsSyncAt > 0 && nowMs - lastOfficialNewsSyncAt < NEWS_SYNC_INTERVAL_MS - 30000) {
    return readStore('remote_news', NEWS_FILE, DEFAULT_NEWS_ITEMS);
  }
  if (newsSyncInFlight) return newsSyncInFlight;

  newsSyncInFlight = (async () => {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
      let html = '';
      try {
        const res = await fetch(CLASH_BLOG_URL, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RoyaleHUB/8.0)' },
          ...(controller ? { signal: controller.signal } : {}),
        });
        if (!res.ok) throw new Error(`BLOG_HTTP_${res.status}`);
        html = await res.text();
      } finally {
        if (timer) clearTimeout(timer);
      }

      const nextDataMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
      if (!nextDataMatch) throw new Error('BLOG_NEXT_DATA_MISSING');
      const nextJson = JSON.parse(nextDataMatch[1]);
      const rawArticles = nextJson?.props?.pageProps?.articles;
      if (!Array.isArray(rawArticles) || rawArticles.length === 0) {
        throw new Error('BLOG_ARTICLES_EMPTY');
      }

      const existingArchive = readStore('remote_news', NEWS_FILE, []);
      const existingById = new Map(
        (Array.isArray(existingArchive) ? existingArchive : [])
          .filter((item) => item && item.id)
          .map((item) => [String(item.id), item])
      );

      const topArticles = rawArticles.slice(0, 10);
      const fetchedOfficial = [];

      for (let i = 0; i < topArticles.length; i += 3) {
        const chunk = topArticles.slice(i, i + 3);
        const batchResults = await Promise.all(
          chunk.map(async (art) => {
            const linkPath = String(art?.linkUrl || '').trim();
            if (!linkPath) return null;
            const slugParts = linkPath.split('/').filter(Boolean);
            const slug = slugParts.slice(-2).join('-') || slugParts[slugParts.length - 1] || `art-${i}`;
            const id = `sc-blog-${slug.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 72)}`;
            const existing = existingById.get(id);
            const sourceUrl = linkPath.startsWith('http') ? linkPath : `https://supercell.com${linkPath}`;

            if (
              !force &&
              existing &&
              Number(existing.parserVersion || 0) >= NEWS_SCHEMA_VERSION &&
              existing.fullContent &&
              existing.imageUrl &&
              existing.publishedAt === art.publishDate
            ) {
              return existing;
            }

            let parsedDetail = null;
            const artCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const artTimer = artCtrl ? setTimeout(() => artCtrl.abort(), 8000) : null;
            try {
              const artRes = await fetch(sourceUrl, {
                headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RoyaleHUB/8.0)' },
                ...(artCtrl ? { signal: artCtrl.signal } : {}),
              });
              if (artRes.ok) {
                const artHtml = await artRes.text();
                const artMatch = artHtml.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
                if (artMatch) {
                  const artJson = JSON.parse(artMatch[1]);
                  parsedDetail = extractSupercellArticleContent(artJson?.props?.pageProps, art);
                }
              }
            } catch (e) {
              logServerNonFatal('news-article', e);
            } finally {
              if (artTimer) clearTimeout(artTimer);
            }

            const title = parsedDetail?.title || String(art?.title || '').trim();
            if (!title) return null;
            const cat = normalizeNewsCategory('', art?.category || '', title, linkPath);
            const catMeta = NEWS_CATEGORY_META[cat] || NEWS_CATEGORY_META.season;
            const summary =
              parsedDetail?.summary ||
              String(art?.descriptionForNewsArchive || title).trim();
            const fullContent = parsedDetail?.fullContent || summary;
            const imageUrl =
              parsedDetail?.imageUrl ||
              (typeof art?.thumbnail?.imgUrl === 'string' ? art.thumbnail.imgUrl : '');
            const publishedAt = parsedDetail?.publishedAt || art?.publishDate || new Date().toISOString();

            return {
              id,
              source: 'supercell_blog',
              sourceLang: 'en',
              category: cat,
              pinned: Boolean(existing?.pinned),
              tag: catMeta.tagTr,
              tagEn: catMeta.tagEn,
              tagColor: catMeta.color,
              publishedAt,
              title,
              titleEn: title,
              summary,
              summaryEn: summary,
              fullContent,
              fullContentEn: fullContent,
              highlights: parsedDetail?.highlights || [],
              highlightsEn: parsedDetail?.highlights || [],
              mentionedCardIds: parsedDetail?.mentionedCardIds || [],
              coverTheme: cat,
              parserVersion: NEWS_SCHEMA_VERSION,
              imageUrl,
              sourceUrl,
              translations:
                Number(existing?.parserVersion || 0) >= NEWS_SCHEMA_VERSION
                  ? existing?.translations || {}
                  : {},
            };
          })
        );
        for (const item of batchResults) {
          if (item) fetchedOfficial.push(item);
        }
      }

      if (fetchedOfficial.length > 0) {
        for (const preLang of prewarmLangs) {
          if (!preLang || preLang === 'en') continue;
          const untranslated = fetchedOfficial
            .filter(
              (it) =>
                !it.translations?.[preLang]?.title ||
                Number(it.translations?.[preLang]?.parserVersion || 0) < NEWS_SCHEMA_VERSION
            )
            .slice(0, 6);
          for (let j = 0; j < untranslated.length; j += 3) {
            await Promise.all(
              untranslated.slice(j, j + 3).map((it) => translateNewsItemToLang(it, preLang))
            );
          }
        }

        const mergedMap = new Map();
        for (const it of fetchedOfficial) {
          mergedMap.set(it.id, it);
        }
        for (const oldItem of Array.isArray(existingArchive) ? existingArchive : []) {
          if (!oldItem || !oldItem.id) continue;
          if (/^news-[23]$/.test(String(oldItem.id))) continue; // Replace stale static balance/season seeds with live articles
          if (!mergedMap.has(oldItem.id)) {
            mergedMap.set(oldItem.id, oldItem);
          }
        }
        const sortedArchive = sortNewsArchive(Array.from(mergedMap.values())).slice(0, 60);
        await writeStore('remote_news', NEWS_FILE, sortedArchive);
        lastOfficialNewsSyncAt = Date.now();
        return sortedArchive;
      }
      lastOfficialNewsSyncAt = Date.now();
      return existingArchive;
    } catch (err) {
      logServerNonFatal('news-sync', err);
      return readStore('remote_news', NEWS_FILE, DEFAULT_NEWS_ITEMS);
    } finally {
      newsSyncInFlight = null;
    }
  })();

  return newsSyncInFlight;
}

async function ensureMetaPoolSchemaVersion() {
  const currentVer = Number(readStore('meta_pool_version', META_POOL_VERSION_FILE, 0) || 0);
  if (currentVer !== META_POOL_SCHEMA_VERSION) {
    writeStore('meta_decks_pool', META_POOL_FILE, []);
    writeStore('meta_seen_battles', META_SEEN_BATTLES_FILE, []);
    writeStore('meta_pool_version', META_POOL_VERSION_FILE, META_POOL_SCHEMA_VERSION);
    arenaDecksCache.clear();
    if (cachedMetaEngine) cachedMetaEngine.ts = 0;
  }
  const existingPool = readStore('meta_decks_pool', META_POOL_FILE, []);
  if (!Array.isArray(existingPool) || existingPool.length === 0) {
    const bundledSeedPath = path.join(__dirname, 'meta-decks-pool.json');
    const seedList = readJsonFile(bundledSeedPath, []);
    if (Array.isArray(seedList) && seedList.length > 0) {
      writeStore('meta_decks_pool', META_POOL_FILE, seedList);
    }
  }
  const currentNewsVer = Number(readStore('news_schema_version', NEWS_VERSION_FILE, 0) || 0);
  if (currentNewsVer !== NEWS_SCHEMA_VERSION) {
    const existingNews = readStore('remote_news', NEWS_FILE, []);
    const seedNewsPath = path.join(__dirname, 'news-seed.json');
    const seededNews = readJsonFile(seedNewsPath, []);
    const pinnedById = new Map();
    const mergedNewsMap = new Map();
    for (const item of Array.isArray(existingNews) ? existingNews : []) {
      if (!item || !item.id || String(item.id).startsWith('official-') || /^news-[23]$/.test(String(item.id))) continue;
      if (item.pinned) pinnedById.set(String(item.id), true);
      // Discard older sc-blog-* cached text/translations so clean parser & seed take over
      if (String(item.id).startsWith('sc-blog-') && Number(item.parserVersion || 0) < NEWS_SCHEMA_VERSION) {
        continue;
      }
      mergedNewsMap.set(item.id, item);
    }
    for (const sItem of Array.isArray(seededNews) ? seededNews : []) {
      if (!sItem || !sItem.id) continue;
      const isPinned = Boolean(pinnedById.get(String(sItem.id)) || sItem.pinned);
      const cur = mergedNewsMap.get(sItem.id);
      if (cur && Number(cur.parserVersion || 0) >= NEWS_SCHEMA_VERSION) {
        mergedNewsMap.set(sItem.id, {
          ...sItem,
          ...cur,
          pinned: isPinned,
          translations: { ...(sItem.translations || {}), ...(cur.translations || {}) },
        });
      } else {
        mergedNewsMap.set(sItem.id, {
          ...sItem,
          pinned: isPinned,
        });
      }
    }
    const nextNewsList = sortNewsArchive(Array.from(mergedNewsMap.values())).slice(0, 60);
    await writeStore('remote_news', NEWS_FILE, nextNewsList);
    await writeStore('news_schema_version', NEWS_VERSION_FILE, NEWS_SCHEMA_VERSION);
    global.__cachedLiveNews = null;
    global.__cachedLiveNewsAt = 0;
    lastOfficialNewsSyncAt = 0;
  }
}

async function initCloudStore() {
  if (!CLOUD_STORE_ENABLED) {
    await ensureMetaPoolSchemaVersion();
    return;
  }
  const entries = [
    ['auth_users', USERS_FILE, []],
    ['auth_sessions', SESSIONS_FILE, {}],
    ['global_chat', GLOBAL_CHAT_FILE, []],
    ['deck_shares', DECK_SHARES_FILE, getDefaultDeckShares()],
    ['support_tickets', SUPPORT_FILE, []],
    ['admin_reports', ADMIN_REPORTS_FILE, []],
    ['deck_ratings', DECK_RATINGS_FILE, {}],
    ['remote_news', NEWS_FILE, DEFAULT_NEWS_ITEMS],
    ['news_schema_version', NEWS_VERSION_FILE, 0],
    ['meta_decks_pool', META_POOL_FILE, []],
    ['meta_seen_battles', META_SEEN_BATTLES_FILE, []],
    ['meta_pool_version', META_POOL_VERSION_FILE, 0],
    ['telemetry_stats', TELEMETRY_FILE, { tabViews: {}, crashes: [] }],
    ['billing_purchases', BILLING_PURCHASES_FILE, {}],
    ['user_prefs', PREFS_FILE, { lastTag: '#G9YV9GR8R', savedAccounts: [], savedDecks: [] }],
  ];
  for (const [key, filePath, fallback] of entries) {
    const res = await upstashCommand(['GET', `rh_${key}`]);
    if (res && typeof res.result === 'string') {
      try {
        const parsed = JSON.parse(res.result);
        memoryStoreCache[key] = parsed;
        if (filePath) writeJsonFile(filePath, parsed);
        continue;
      } catch (e) { logServerNonFatal('server', e); }
    }
    memoryStoreCache[key] = filePath ? readJsonFile(filePath, fallback) : fallback;
  }
  await ensureMetaPoolSchemaVersion();
}

async function loadCloudStoreKey(storeKey, filePath, fallback) {
  if (memoryStoreCache[storeKey] !== undefined) return memoryStoreCache[storeKey];
  if (CLOUD_STORE_ENABLED) {
    const res = await upstashCommand(['GET', `rh_${storeKey}`]);
    if (res && typeof res.result === 'string') {
      try {
        const parsed = JSON.parse(res.result);
        memoryStoreCache[storeKey] = parsed;
        return parsed;
      } catch (e) { logServerNonFatal('server', e); }
    }
  }
  return readStore(storeKey, filePath, fallback);
}

function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), String(salt), 64).toString('hex');
}

function hashPinAsync(pin, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(pin), String(salt), 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(derivedKey.toString('hex'));
    });
  });
}

async function verifyPinAsync(pin, salt, storedHash) {
  try {
    const computedHex = await hashPinAsync(pin, salt);
    const computed = Buffer.from(computedHex, 'hex');
    const saved = Buffer.from(String(storedHash || ''), 'hex');
    if (computed.length !== saved.length) return false;
    return crypto.timingSafeEqual(computed, saved);
  } catch (e) {
    return false;
  }
}

function verifyPin(pin, salt, storedHash) {
  try {
    const computed = Buffer.from(hashPin(pin, salt), 'hex');
    const saved = Buffer.from(String(storedHash || ''), 'hex');
    if (computed.length !== saved.length) return false;
    return crypto.timingSafeEqual(computed, saved);
  } catch (e) {
    return false;
  }
}

const HAS_RECOVERY_SECRET = Boolean(
  process.env.RECOVERY_ENC_SECRET || process.env.SESSION_SECRET
);
const RECOVERY_KEY_SEED =
  process.env.RECOVERY_ENC_SECRET ||
  process.env.SESSION_SECRET ||
  (process.env.NODE_ENV === 'production' ? '' : 'royale-hub-recovery-aes-v1-seed');

if (process.env.NODE_ENV === 'production' && !HAS_RECOVERY_SECRET) {
  console.error(
    '[SECURITY] RECOVERY_ENC_SECRET veya SESSION_SECRET prod ortaminda tanimli degil; acik kurtarma gosterimi devre disi.'
  );
}

function deriveRecoveryCipherKey(salt, seedOverride = '') {
  const seed = seedOverride || RECOVERY_KEY_SEED;
  if (!seed) return null;
  return crypto
    .createHash('sha256')
    .update(`${seed}:${String(salt || '')}`)
    .digest();
}

function encryptSensitiveText(plainText, salt) {
  const plain = String(plainText || '');
  if (!plain) return null;
  const key = deriveRecoveryCipherKey(salt);
  if (!key) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSensitiveText(payload, salt) {
  const parts = String(payload || '').split(':');
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, dataHex] = parts;
  const candidateSeeds = Array.from(
    new Set(
      [
        RECOVERY_KEY_SEED,
        process.env.RECOVERY_ENC_SECRET,
        process.env.SESSION_SECRET,
        process.env.NODE_ENV !== 'production' ? 'royale-hub-recovery-aes-v1-seed' : '',
      ].filter(Boolean)
    )
  );
  for (const seed of candidateSeeds) {
    try {
      const key = deriveRecoveryCipherKey(salt, seed);
      if (!key) continue;
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(ivHex, 'hex')
      );
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(dataHex, 'hex')),
        decipher.final(),
      ]);
      const out = decrypted.toString('utf8');
      if (out) return out;
    } catch (e) {
      // Try next candidate seed
    }
  }
  return null;
}

function encryptRecoveryWord(word, salt) {
  const plain = String(word || '').trim().toLowerCase();
  if (!plain) return null;
  return encryptSensitiveText(plain, salt);
}

function decryptRecoveryWord(payload, salt) {
  return decryptSensitiveText(payload, salt);
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 gün
const MAX_ACTIVE_SESSIONS = 25000;

function isSessionExpired(sess, nowMs = Date.now()) {
  if (!sess) return true;
  if (typeof sess.expiresAt === 'number') return nowMs > sess.expiresAt;
  const issued = Date.parse(sess.issuedAt || '');
  if (!Number.isNaN(issued)) return nowMs - issued > SESSION_TTL_MS;
  return false;
}

function createSession(user) {
  const token = crypto.randomBytes(24).toString('hex');
  const nowMs = Date.now();
  const sessions = { ...readStore('auth_sessions', SESSIONS_FILE, {}) };
  // 1) Önce süresi dolmuş oturumları temizle
  for (const k of Object.keys(sessions)) {
    if (isSessionExpired(sessions[k], nowMs)) {
      delete sessions[k];
    }
  }
  sessions[token] = {
    ...user,
    issuedAt: new Date(nowMs).toISOString(),
    lastActiveAt: nowMs,
    expiresAt: nowMs + SESSION_TTL_MS,
  };
  // 2) Tavan sınırı aşılırsa yalnızca en uzun süredir pasif olanları temizle
  const keys = Object.keys(sessions);
  if (keys.length > MAX_ACTIVE_SESSIONS) {
    keys
      .sort((a, b) => {
        const ta = sessions[a]?.lastActiveAt || Date.parse(sessions[a]?.issuedAt || '') || 0;
        const tb = sessions[b]?.lastActiveAt || Date.parse(sessions[b]?.issuedAt || '') || 0;
        return ta - tb;
      })
      .slice(0, keys.length - MAX_ACTIVE_SESSIONS)
      .forEach((k) => delete sessions[k]);
  }
  writeStore('auth_sessions', SESSIONS_FILE, sessions);
  touchPresence(user);
  return token;
}

function getBearerToken(req) {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

function getAuthUserFromRequest(req) {
  const token = getBearerToken(req);
  if (!token) return null;
  const sessions = readStore('auth_sessions', SESSIONS_FILE, {});
  const user = sessions[token];
  if (!user || !user.userId) return null;
  const nowMs = Date.now();
  if (isSessionExpired(user, nowMs)) {
    const cleaned = { ...sessions };
    delete cleaned[token];
    writeStore('auth_sessions', SESSIONS_FILE, cleaned);
    return null;
  }
  const users = readStore('auth_users', USERS_FILE, []);
  const record = users.find((u) => u.userId === user.userId);
  if (!record || record.banned) return null;
  if (nowMs - (user.lastActiveAt || 0) > 5 * 60 * 1000) {
    const updatedSessions = { ...sessions };
    updatedSessions[token] = {
      ...user,
      lastActiveAt: nowMs,
      expiresAt: nowMs + SESSION_TTL_MS,
    };
    writeStore('auth_sessions', SESSIONS_FILE, updatedSessions);
  }
  const hydrated = {
    ...user,
    displayName: record.username || user.displayName,
    tag: record.tag || user.tag || null,
    trackedTag: record.tag || user.tag || null,
    tagVerified: Boolean(record.tagVerified || isUserAdmin(record)),
    trophies: typeof record.trophies === 'number' ? record.trophies : user.trophies,
    clanName: record.clanName || user.clanName || null,
    blockedAuthors: Array.isArray(record.blockedAuthors) ? record.blockedAuthors : [],
    hasRecovery: Boolean(record.recoveryHash),
    isPro: hasProAccess(record),
    proExpiresAt: record.proExpiresAt || null,
    isAdmin: isUserAdmin(record),
  };
  touchPresence(hydrated);
  return hydrated;
}

function getDefaultDeckShares() {
  return [
    {
      id: 'ds-welcome-pekka',
      userId: 'cr:#2Y8L9Q',
      author: 'KralOyuncu TR',
      authorTag: '#2Y8L9Q',
      trophies: 9000,
      title: 'Evrimli P.E.K.K.A Köprü Spam',
      description:
        '23. Arenada beni 9000 kupaya çıkaran P.E.K.K.A destesi! Savunmada P.E.K.K.A + Elektro Büyücü ile durdurup Koçbaşı & Haydut ile karşı baskı kurabilirsiniz.',
      avgElixir: '3.9',
      deckIds: [26000004, 26000036, 26000046, 26000050, 26000042, 26000062, 28000008, 28000009],
      evoIds: [26000004, 26000036],
      heroIds: [],
      likes: 18,
      createdAt: new Date(Date.now() - 1000 * 60 * 42).toISOString(),
      reports: 0,
    },
  ];
}

function generateFallbackLeaderboard(regionOrLoc) {
  const code = String(
    typeof regionOrLoc === 'object' ? regionOrLoc?.countryCode || regionOrLoc?.key : regionOrLoc || 'global'
  ).toUpperCase();
  const trNames = [
    'FurkanArabacı', 'KralOyuncu TR', 'AnadoluAslanı', 'Bozkurt_34', 'EfsaneTürk',
    'YavuzSultan', 'Göktürk_1923', 'Efe_CR', 'KaradenizFırtına', 'AtillaHan',
  ];
  const globalNames = [
    'Mohamed Light', 'Mugi', 'LucasXGamer', 'Morten', 'Surgical Goblin',
    'Ian77', 'Ryley', 'Eragon', 'Viiper', 'PedroTM',
  ];
  const baseNames = code === 'TR' ? trNames : globalNames;
  const clanTitle =
    code === 'TR'
      ? 'Anadolu Efsaneleri'
      : code !== 'GLOBAL' && typeof regionOrLoc === 'object' && regionOrLoc?.name
      ? `${regionOrLoc.name} Legends`
      : 'Tribe Gaming';
  const items = [];
  for (let i = 1; i <= 100; i++) {
    const base = baseNames[(i - 1) % baseNames.length];
    items.push({
      rank: i,
      name: i <= 10 ? base : `${base} #${i}`,
      tag: `#G9YV9G${100 + i}`,
      eloRating: 3850 - i * 8,
      trophies: 9000,
      clan: {
        name: clanTitle,
        tag: '#2Y8L9Q',
      },
    });
  }
  return { items };
}

function generateFallbackClanLeaderboard(regionOrLoc) {
  const code = String(
    typeof regionOrLoc === 'object' ? regionOrLoc?.countryCode || regionOrLoc?.key : regionOrLoc || 'global'
  ).toUpperCase();
  const locName =
    (typeof regionOrLoc === 'object' && regionOrLoc?.name) ||
    (code === 'TR' ? 'Turkey' : 'International');
  const trClans = [
    'Anadolu Efsaneleri', 'Türk Yıldızları', 'Bozkurtlar TR', 'Osmanlı Torunları', 'Ay Yıldız Espor',
    'İstanbul Royals', 'Kızıl Elma TR', 'Ankara Gücü CR', 'İzmir Fırtınası', 'Göktürk Birliği',
  ];
  const globalClans = [
    'Tribe Gaming', 'SK Gaming', 'Team Liquid', 'Nova Esports', 'Sandstorm',
    'Lazarus', 'Misfits Gaming', 'Complexity', 'Fnatic CR', 'Cloud9 Royals',
  ];
  const baseClans = code === 'TR' ? trClans : globalClans;
  const items = [];
  for (let i = 1; i <= 100; i++) {
    const base = baseClans[(i - 1) % baseClans.length];
    items.push({
      rank: i,
      name: i <= 10 ? base : `${base} #${i}`,
      tag: `#2Y8LC${100 + i}`,
      clanScore: 98500 - i * 165,
      members: 50 - (i % 4),
      location: {
        name: locName,
      },
    });
  }
  return { items };
}

function generateFallbackClan(tag, nameOverride) {
  const members = [];
  for (let i = 1; i <= 25; i++) {
    members.push({
      tag: `#2Y8L9${100 + i}`,
      name: i === 1 ? 'Clan Leader' : i <= 4 ? `CoLeader_${i}` : `Member_${i}`,
      role: i === 1 ? 'leader' : i <= 4 ? 'coLeader' : i <= 10 ? 'elder' : 'member',
      expLevel: 65 - Math.floor(i / 3),
      trophies: 9000 - i * 35,
      donations: 1250 - i * 18,
      donationsReceived: 980 - i * 15,
    });
  }
  return {
    isFallback: true,
    tag: tag || '#2Y8L9Q',
    name: nameOverride || 'Royale HUB Clan',
    type: 'open',
    description: 'Active Clan Wars & Ladder Community!',
    clanScore: 84620,
    clanWarTrophies: 4280,
    requiredTrophies: 7000,
    donationsPerWeek: 28450,
    members: 25,
    location: { name: 'International' },
    memberList: members,
  };
}

function getUserPrefsStoreKey(userId) {
  const safe = String(userId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `user_prefs_${safe}`;
}

function getUserPrefsFilePath(userId) {
  const safe = String(userId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(DATA_DIR, `prefs-${safe}.json`);
}

async function ensureUserPrefsLoaded(userId) {
  if (!userId || !CLOUD_STORE_ENABLED) return;
  const storeKey = getUserPrefsStoreKey(userId);
  await loadCloudStoreKey(storeKey, getUserPrefsFilePath(userId), {
    lastTag: null,
    savedAccounts: [],
    savedDecks: [],
    blockedAuthors: [],
  });
}

function readUserPrefs(userId) {
  const empty = { lastTag: null, savedAccounts: [], savedDecks: [], blockedAuthors: [] };
  if (!userId) return empty;
  return readStore(getUserPrefsStoreKey(userId), getUserPrefsFilePath(userId), empty);
}

async function writeUserPrefs(userId, prefs) {
  if (!userId) return { lastTag: null, savedAccounts: [], savedDecks: [], blockedAuthors: [] };
  await ensureUserPrefsLoaded(userId);
  const current = readUserPrefs(userId);
  const patch = {};
  if (typeof prefs?.lastTag === 'string' && prefs.lastTag.trim().length <= 18) {
    patch.lastTag = prefs.lastTag.trim().toUpperCase();
  }
  if (Array.isArray(prefs?.savedAccounts)) {
    patch.savedAccounts = prefs.savedAccounts.slice(0, 30);
  }
  if (Array.isArray(prefs?.savedDecks)) {
    patch.savedDecks = prefs.savedDecks.slice(0, 40);
  }
  if (Array.isArray(prefs?.blockedAuthors)) {
    patch.blockedAuthors = Array.from(
      new Set(prefs.blockedAuthors.map((x) => String(x || '').trim()).filter(Boolean))
    ).slice(0, 100);
  }
  const merged = { ...current, ...patch };
  writeStore(getUserPrefsStoreKey(userId), getUserPrefsFilePath(userId), merged);
  return merged;
}

function fetchSupercellOnce(endpoint, apiKey, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (controller) controller.abort();
      const err = new Error('SUPERCELL_TIMEOUT');
      err.code = 'ETIMEDOUT';
      reject(err);
    }, timeoutMs);

    const options = {
      hostname: CR_API_HOST,
      path: `/v1${endpoint}`,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
      ...(controller ? { signal: controller.signal } : {}),
    };

    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        let parsed = null;
        try {
          parsed = JSON.parse(body || '{}');
        } catch (err) {
          if (res.statusCode >= 500 || res.statusCode === 429) {
            return resolve({
              status: res.statusCode,
              data: { error: 'UPSTREAM_ERROR' },
              retryAfterHeader: res.headers?.['retry-after'],
            });
          }
          return reject(err);
        }
        resolve({
          status: res.statusCode,
          data: parsed,
          retryAfterHeader: res.headers?.['retry-after'],
        });
      });
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    req.end();
  });
}

async function fetchFromSupercell(endpoint, apiKey, options = {}) {
  if (!apiKey) {
    return {
      status: 503,
      data: {
        error: 'MISSING_API_KEY',
        message: 'CR_API_KEY sunucuda tanimlanmamis.',
      },
    };
  }
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 10000;
  const maxRetries = Number.isFinite(options.maxRetries) ? options.maxRetries : 2;
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchSupercellOnce(endpoint, apiKey, timeoutMs);
      const isRetryableStatus = res.status === 429 || (res.status >= 500 && res.status < 600);
      if (isRetryableStatus && attempt < maxRetries) {
        const headerSec = parseInt(String(res.retryAfterHeader || ''), 10);
        const backoffMs =
          Number.isFinite(headerSec) && headerSec > 0
            ? Math.min(headerSec * 1000, 3500)
            : 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 150);
        await waitMs(backoffMs);
        continue;
      }
      return { status: res.status, data: res.data };
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        await waitMs(500 * Math.pow(2, attempt) + Math.floor(Math.random() * 150));
        continue;
      }
    }
  }
  throw lastError || new Error('SUPERCELL_FETCH_FAILED');
}

const CURATED_LOCATIONS_FALLBACK = [
  { id: 57000249, countryCode: 'US', name: 'United States', isCountry: true },
  { id: 57000239, countryCode: 'TR', name: 'Turkey', isCountry: true },
  { id: 57000094, countryCode: 'DE', name: 'Germany', isCountry: true },
  { id: 57000248, countryCode: 'GB', name: 'United Kingdom', isCountry: true },
  { id: 57000087, countryCode: 'FR', name: 'France', isCountry: true },
  { id: 57000079, countryCode: 'ES', name: 'Spain', isCountry: true },
  { id: 57000038, countryCode: 'BR', name: 'Brazil', isCountry: true },
  { id: 57000122, countryCode: 'JP', name: 'Japan', isCountry: true },
  { id: 57000127, countryCode: 'KR', name: 'South Korea', isCountry: true },
  { id: 57000193, countryCode: 'RU', name: 'Russia', isCountry: true },
  { id: 57000201, countryCode: 'SA', name: 'Saudi Arabia', isCountry: true },
  { id: 57000119, countryCode: 'IT', name: 'Italy', isCountry: true },
  { id: 57000185, countryCode: 'PL', name: 'Poland', isCountry: true },
  { id: 57000166, countryCode: 'NL', name: 'Netherlands', isCountry: true },
  { id: 57000155, countryCode: 'MX', name: 'Mexico', isCountry: true },
  { id: 57000113, countryCode: 'IN', name: 'India', isCountry: true },
  { id: 57000047, countryCode: 'CA', name: 'Canada', isCountry: true },
  { id: 57000022, countryCode: 'AU', name: 'Australia', isCountry: true },
];

let cachedLocationsList = null;
let cachedLocationsAt = 0;

async function getOfficialLocations(apiKey) {
  if (cachedLocationsList && Date.now() - cachedLocationsAt < TURKEY_LOC_TTL_MS) {
    return cachedLocationsList;
  }
  try {
    const locRes = await fetchFromSupercell('/locations?limit=250', apiKey);
    if (locRes.status === 200 && Array.isArray(locRes.data?.items) && locRes.data.items.length > 0) {
      const countries = locRes.data.items.filter((l) => l && l.isCountry && l.countryCode);
      cachedLocationsList = countries.length > 0 ? countries : locRes.data.items;
      cachedLocationsAt = Date.now();
      return cachedLocationsList;
    }
  } catch (e) { logServerNonFatal('server', e); }
  return CURATED_LOCATIONS_FALLBACK;
}

async function resolveLocationParam(urlObj, apiKey) {
  const rawLocId = String(urlObj.searchParams.get('locationId') || '').trim();
  const rawRegion = String(urlObj.searchParams.get('region') || '').trim();
  if ((!rawLocId && !rawRegion) || rawRegion.toLowerCase() === 'global' || rawLocId.toLowerCase() === 'global') {
    return { key: 'global', locationId: 'global', countryCode: 'global', name: 'Global' };
  }
  const locations = await getOfficialLocations(apiKey);
  if (/^\d+$/.test(rawLocId)) {
    const numId = Number(rawLocId);
    const matchById = locations.find((l) => Number(l.id) === numId);
    return {
      key: String(numId),
      locationId: String(numId),
      countryCode: matchById?.countryCode || String(numId),
      name: matchById?.name || `Region #${numId}`,
    };
  }
  const upperCode = (rawRegion || rawLocId).toUpperCase();
  const matched =
    locations.find((l) => String(l.countryCode || '').toUpperCase() === upperCode) ||
    CURATED_LOCATIONS_FALLBACK.find((l) => l.countryCode === upperCode);
  if (matched) {
    return {
      key: matched.countryCode || String(matched.id),
      locationId: String(matched.id),
      countryCode: matched.countryCode || upperCode,
      name: matched.name,
    };
  }
  if (upperCode === 'TR') {
    return { key: 'TR', locationId: '57000239', countryCode: 'TR', name: 'Turkey' };
  }
  return { key: 'global', locationId: 'global', countryCode: 'global', name: 'Global' };
}

async function ensureOfficialCardsCache(apiKey) {
  if (cachedCards && cachedCards.items?.length > 0 && Date.now() - cachedCardsAt < CARDS_CACHE_TTL_MS) {
    return cachedCards.items;
  }
  if (!apiKey) return cachedCards?.items || [];
  try {
    const cardsRes = await fetchFromSupercell('/cards', apiKey);
    if (cardsRes.status === 200 && Array.isArray(cardsRes.data?.items) && cardsRes.data.items.length > 0) {
      cachedCards = cardsRes.data;
      cachedCardsAt = Date.now();
      return cachedCards.items;
    }
  } catch (e) { logServerNonFatal('server', e); }
  return cachedCards?.items || [];
}

function readRawPostBody(req, options = {}) {
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : 50000;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 10000;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (typeof req.off === 'function') {
        req.off('data', onData);
        req.off('end', onEnd);
        req.off('error', onError);
        req.off('aborted', onAborted);
      } else if (typeof req.removeListener === 'function') {
        req.removeListener('data', onData);
        req.removeListener('end', onEnd);
        req.removeListener('error', onError);
        req.removeListener('aborted', onAborted);
      }
    };

    const fail = (err, destroyReq = true) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (destroyReq && typeof req.destroy === 'function') {
        try {
          req.destroy();
        } catch (err) { logServerNonFatal('server', err); }
      }
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error('BODY_TIMEOUT'), true);
    }, timeoutMs);

    const onData = (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        return fail(new Error('PAYLOAD_TOO_LARGE'), true);
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };

    const onError = (err) => fail(err, false);
    const onAborted = () => fail(new Error('REQUEST_ABORTED'), false);

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

async function readPostBody(req, options = {}) {
  const raw = await readRawPostBody(req, options);
  return JSON.parse(raw || '{}');
}

function getRateKeyIdentity(req, user = null) {
  if (user && user.userId) return `u:${user.userId}`;
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local')
    .split(',')[0]
    .trim();
}

const rateLimitBuckets = new Map();
const MAX_RATE_BUCKET_ENTRIES = 20000;

function pruneRuntimeCaches() {
  const now = Date.now();
  for (const [k, entry] of rateLimitBuckets.entries()) {
    const ttl = entry?.windowMs || 5 * 60 * 1000;
    if (!entry || now - (entry.windowStart || 0) > ttl) {
      rateLimitBuckets.delete(k);
    }
  }
  pruneTimedMap(leaderboardCache, LEADERBOARD_CACHE_TTL_MS);
  pruneTimedMap(playerProfileCache, PLAYER_CACHE_TTL_MS);
  pruneTimedMap(playerProfileStaleCache, STALE_PLAYER_CACHE_TTL_MS);
  pruneTimedMap(clanProfileCache, CLAN_CACHE_TTL_MS);
  pruneTimedMap(clanSearchCache, CLAN_CACHE_TTL_MS);
  pruneTimedMap(arenaDecksCache, ARENA_DECKS_TTL_MS);
  for (const [uid, p] of activePresenceMap.entries()) {
    if (!p || now - (p.lastSeenMs || 0) > ONLINE_WINDOW_MS * 4) {
      activePresenceMap.delete(uid);
    }
  }
}

const cacheCleanupInterval = setInterval(pruneRuntimeCaches, 5 * 60 * 1000);
if (typeof cacheCleanupInterval.unref === 'function') {
  cacheCleanupInterval.unref();
}

function isRateLimited(req, bucketName, maxRequests = 30, windowMs = 60 * 1000, user = null) {
  const ip = getRateKeyIdentity(req, user);
  const key = `${bucketName}:${ip}`;
  const now = Date.now();
  const entry = rateLimitBuckets.get(key);
  if (!entry || now - entry.windowStart > windowMs) {
    if (rateLimitBuckets.size >= MAX_RATE_BUCKET_ENTRIES) {
      pruneRuntimeCaches();
      if (rateLimitBuckets.size >= MAX_RATE_BUCKET_ENTRIES) {
        const oldestKey = rateLimitBuckets.keys().next().value;
        if (oldestKey !== undefined) rateLimitBuckets.delete(oldestKey);
      }
    }
    rateLimitBuckets.set(key, { count: 1, windowStart: now, windowMs });
    return false;
  }
  entry.count += 1;
  entry.windowMs = windowMs;
  if (entry.count > maxRequests) return true;
  return false;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PW_LOCK_MAX_ATTEMPTS = 5;
const PW_LOCK_DURATION_MS = 15 * 60 * 1000;

function checkPasswordLock(record) {
  if (!record?.pwLockedUntil) return { locked: false, retryAfterSec: 0 };
  const remaining = record.pwLockedUntil - Date.now();
  if (remaining > 0) {
    return { locked: true, retryAfterSec: Math.ceil(remaining / 1000) };
  }
  return { locked: false, retryAfterSec: 0 };
}

function recordFailedPasswordAttempt(users, idx) {
  if (idx < 0 || !users[idx]) return;
  const rec = { ...users[idx] };
  const nextCount = Number(rec.failedPwAttempts || 0) + 1;
  rec.failedPwAttempts = nextCount;
  if (nextCount >= PW_LOCK_MAX_ATTEMPTS) {
    rec.pwLockedUntil = Date.now() + PW_LOCK_DURATION_MS;
    rec.failedPwAttempts = 0;
  }
  users[idx] = rec;
  writeStore('auth_users', USERS_FILE, users);
}

function clearPasswordAttempts(users, idx) {
  if (idx < 0 || !users[idx]) return;
  if (users[idx].failedPwAttempts || users[idx].pwLockedUntil) {
    users[idx] = { ...users[idx], failedPwAttempts: 0, pwLockedUntil: null };
    writeStore('auth_users', USERS_FILE, users);
  }
}

async function deleteUserAccountAndData(userId) {
  const allUsers = readStore('auth_users', USERS_FILE, []);
  const targetUser = allUsers.find((u) => u.userId === userId);
  const targetTagUpper = targetUser?.tag ? String(targetUser.tag).trim().toUpperCase() : null;
  if (targetTagUpper) {
    playerProfileCache.delete(targetTagUpper);
    playerProfileStaleCache.delete(targetTagUpper);
  }
  const users = allUsers.filter((u) => u.userId !== userId);
  writeStore('auth_users', USERS_FILE, users);

  const sessions = { ...readStore('auth_sessions', SESSIONS_FILE, {}) };
  Object.keys(sessions).forEach((tok) => {
    if (sessions[tok]?.userId === userId) {
      delete sessions[tok];
    }
  });
  writeStore('auth_sessions', SESSIONS_FILE, sessions);
  activePresenceMap.delete(userId);

  const chatList = readStore('global_chat', GLOBAL_CHAT_FILE, []).filter(
    (m) => m.userId !== userId
  );
  writeStore('global_chat', GLOBAL_CHAT_FILE, chatList);

  const shareList = readStore('deck_shares', DECK_SHARES_FILE, getDefaultDeckShares()).filter(
    (d) => d.userId !== userId
  );
  writeStore('deck_shares', DECK_SHARES_FILE, shareList);

  const prefsKey = getUserPrefsStoreKey(userId);
  writeStore(prefsKey, getUserPrefsFilePath(userId), {
    lastTag: null,
    savedAccounts: [],
    savedDecks: [],
    blockedAuthors: [],
  });

  const ratings = { ...readStore('deck_ratings', DECK_RATINGS_FILE, {}) };
  let ratingsChanged = false;
  Object.keys(ratings).forEach((deckId) => {
    const rec = ratings[deckId];
    if (rec?.votes && Object.prototype.hasOwnProperty.call(rec.votes, userId)) {
      const nextVotes = { ...rec.votes };
      delete nextVotes[userId];
      if (Object.keys(nextVotes).length === 0) {
        delete ratings[deckId];
      } else {
        ratings[deckId] = { ...rec, votes: nextVotes };
      }
      ratingsChanged = true;
    }
  });
  if (ratingsChanged) {
    writeStore('deck_ratings', DECK_RATINGS_FILE, ratings);
  }

  const tickets = [...readStore('support_tickets', SUPPORT_FILE, [])];
  let ticketsChanged = false;
  const cleanedTickets = tickets.map((t) => {
    if (t && t.userId === userId) {
      ticketsChanged = true;
      return {
        ...t,
        userId: null,
        userName: '',
        userTag: null,
        contact: '',
      };
    }
    return t;
  });
  if (ticketsChanged) {
    writeStore('support_tickets', SUPPORT_FILE, cleanedTickets);
  }

  const reports = [...readStore('admin_reports', ADMIN_REPORTS_FILE, [])];
  let reportsChanged = false;
  const cleanedReports = reports.map((r) => {
    if (!r) return r;
    const isReporter = r.reportedByUserId === userId;
    const isTarget =
      (targetTagUpper && String(r.targetAuthorTag || '').trim().toUpperCase() === targetTagUpper) ||
      (r.targetUserId && r.targetUserId === userId);
    if (!isReporter && !isTarget) return r;
    reportsChanged = true;
    return {
      ...r,
      ...(isReporter ? { reportedByUserId: null, reportedByName: '[Silinen Hesap]', reportedByTag: null } : {}),
      ...(isTarget ? { targetUserId: null, targetAuthor: '[Silinen Hesap]', targetAuthorTag: null } : {}),
    };
  });
  if (reportsChanged) {
    writeStore('admin_reports', ADMIN_REPORTS_FILE, cleanedReports);
  }

  const billingPurchases = { ...readStore('billing_purchases', BILLING_PURCHASES_FILE, {}) };
  let billingChanged = false;
  Object.keys(billingPurchases).forEach((tHash) => {
    if (billingPurchases[tHash]?.userId === userId) {
      delete billingPurchases[tHash];
      billingChanged = true;
    }
  });
  if (billingChanged) {
    writeStore('billing_purchases', BILLING_PURCHASES_FILE, billingPurchases);
  }

  await Promise.all([
    enqueueStoreWrite('auth_users', async () => {}),
    enqueueStoreWrite('auth_sessions', async () => {}),
    enqueueStoreWrite('global_chat', async () => {}),
    enqueueStoreWrite('deck_shares', async () => {}),
    enqueueStoreWrite(prefsKey, async () => {}),
    enqueueStoreWrite('deck_ratings', async () => {}),
    enqueueStoreWrite('support_tickets', async () => {}),
    enqueueStoreWrite('admin_reports', async () => {}),
    enqueueStoreWrite('billing_purchases', async () => {}),
  ]);
}

function renderDeleteAccountHtml(statusMsg = '', isError = false) {
  const safeStatus = escapeHtml(statusMsg);
  const banner = safeStatus
    ? `<div style="margin-bottom:16px;padding:12px 14px;border-radius:10px;border:1px solid ${
        isError ? '#F43F5E' : '#4ADE80'
      };background:${isError ? 'rgba(244,63,94,0.12)' : 'rgba(74,222,128,0.12)'};color:${
        isError ? '#FDA4AF' : '#86EFAC'
      };font-weight:700;">${safeStatus}</div>`
    : '';
  return `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Royale HUB — Hesap Silme / Delete Account</title>
  <style>
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0B0F19;color:#E2E8F0;margin:0;padding:24px 16px;line-height:1.6}
    .card{max-width:520px;margin:24px auto;background:#151C2C;border:1px solid rgba(255,184,0,0.3);border-radius:16px;padding:26px}
    h1{color:#FFB800;font-size:21px;margin-top:0}
    label{display:block;font-size:13px;font-weight:700;color:#CBD5E1;margin:12px 0 6px}
    input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid #334155;background:#0B1120;color:#F8FAFC;font-size:14px}
    button{width:100%;margin-top:18px;padding:12px;border-radius:10px;border:0;background:#E11D48;color:#fff;font-size:14px;font-weight:800;cursor:pointer}
    p{font-size:13.5px;color:#94A3B8}
    a{color:#38BDF8}
  </style>
</head>
<body>
  <div class="card">
    <h1>Royale HUB — Hesap ve Veri Silme / Delete Account</h1>
    <p>🇹🇷 E-posta ve şifrenizle doğrulama yaparak hesabınızı, aktif oturumlarınızı, sohbet mesajlarınızı ve paylaştığınız desteleri kalıcı olarak silebilirsiniz.</p>
    <p>🇬🇧 Verify with your registered email and password to permanently delete your account, active sessions, chat messages, and shared decks.</p>
    ${banner}
    <form method="POST" action="/delete-account">
      <label for="email">E-posta / Email</label>
      <input id="email" name="email" type="email" required placeholder="ornek@email.com" />
      <label for="password">Şifre / Password</label>
      <input id="password" name="password" type="password" required minlength="6" />
      <button type="submit">Hesabımı Kalıcı Olarak Sil / Delete Account Permanently</button>
    </form>
    <p style="margin-top:18px"><a href="/privacy">← Gizlilik Politikası / Privacy Policy</a></p>
  </div>
</body>
</html>`;
}

const ALLOWED_ORIGINS = String(process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

if (process.env.NODE_ENV === 'production' && ALLOWED_ORIGINS.length === 0) {
  console.warn(
    '[SECURITY] ALLOWED_ORIGINS prod ortaminda tanimli degil; yalnizca ayni host ve native isteklere izin verilecek.'
  );
}

function resolveAllowedCorsOrigin(req) {
  const rawOrigin = String(req.headers.origin || '').trim();
  if (!rawOrigin) return { hasOrigin: false, allowedOrigin: '*' };
  const cleanOrigin = rawOrigin.replace(/\/+$/, '');
  return { hasOrigin: true, allowedOrigin: cleanOrigin };
}

function getArenaNumberByTrophiesServer(trophies) {
  const t = Number(trophies) || 0;
  if (t < 300) return 1;
  if (t < 600) return 2;
  if (t < 1000) return 3;
  if (t < 1300) return 4;
  if (t < 1600) return 5;
  if (t < 2000) return 6;
  if (t < 2300) return 7;
  if (t < 2600) return 8;
  if (t < 3000) return 9;
  if (t < 3400) return 10;
  if (t < 3800) return 11;
  if (t < 4200) return 12;
  if (t < 4600) return 13;
  if (t < 5000) return 14;
  if (t < 5500) return 15;
  if (t < 6000) return 16;
  if (t < 6500) return 17;
  if (t < 7000) return 18;
  if (t < 7500) return 19;
  if (t < 8000) return 20;
  if (t < 8500) return 21;
  if (t < 9000) return 22;
  if (t < 9500) return 23;
  if (t < 10000) return 24;
  if (t < 10500) return 25;
  if (t < 11000) return 26;
  if (t < 11500) return 27;
  if (t < 12000) return 28;
  if (t < 12500) return 29;
  if (t < 13000) return 30;
  if (t < 13500) return 31;
  return 32;
}

function getOfficialCardIndexes() {
  const byId = new Map();
  const bySlug = new Map();
  const arr = Array.isArray(cachedCards) ? cachedCards : (cachedCards?.items || []);
  arr.forEach((c) => {
    if (!c) return;
    if (c.id) byId.set(Number(c.id), c);
    const slug = normalizeCardSlugKey(c.name);
    if (slug) {
      bySlug.set(slug, c);
      bySlug.set(slug.replace(/_/g, ''), c);
    }
  });
  return { byId, bySlug };
}

function buildRichDeckCard({ id = null, slug = '', nameEn = '', nameTr = '', elixir = 3, rarity = 'common', evo = false, hero = false, scCard = null }, indexes = null) {
  const idx = indexes || getOfficialCardIndexes();
  const cleanSlug = normalizeCardSlugKey(slug || nameEn);
  const compactSlug = cleanSlug.replace(/_/g, '');
  const sc =
    scCard ||
    (id ? idx.byId.get(Number(id)) : null) ||
    (cleanSlug ? idx.bySlug.get(cleanSlug) || idx.bySlug.get(compactSlug) : null);
  const lc =
    (id ? LOCAL_CARD_BY_ID.get(Number(id)) : null) ||
    (cleanSlug ? LOCAL_CARD_BY_SLUG.get(cleanSlug) || LOCAL_CARD_BY_SLUG.get(compactSlug) : null);

  const evoIcon = sc?.iconUrls?.evolutionMedium || null;
  const heroIcon = sc?.iconUrls?.heroMedium || null;
  const baseIcon = sc?.iconUrls?.medium || null;

  const isChampOfficial =
    String(sc?.rarity || lc?.rarity || rarity || '').trim().toLowerCase() === 'champion' ||
    String(lc?.rarity || rarity || '').trim().toLowerCase() === 'şampiyon';
  const canEvo = isChampOfficial
    ? false
    : sc
    ? ((Number(sc.maxEvolutionLevel || 0) & 1) !== 0) || Boolean(evoIcon)
    : Boolean(lc?.evo);
  const canHero = sc
    ? ((Number(sc.maxEvolutionLevel || 0) & 2) !== 0) || Boolean(heroIcon)
    : Boolean(lc?.hero);

  const finalEvo = Boolean(evo && canEvo);
  const finalHero = Boolean(!finalEvo && hero && canHero);

  return {
    id: sc?.id || lc?.id || id || 26000000,
    key: lc?.key || cleanSlug.replace(/_/g, '-') || 'knight',
    name: lc?.name || nameTr || sc?.name || nameEn || 'Card',
    nameEn: sc?.name || lc?.nameEn || nameEn || nameTr || 'Card',
    elixir: sc?.elixirCost || lc?.elixir || elixir || 3,
    rarity: sc?.rarity || lc?.rarity || rarity || 'common',
    evo: finalEvo,
    hero: finalHero,
    iconUrls: sc?.iconUrls || undefined,
    iconUrl: (finalEvo ? evoIcon : finalHero ? heroIcon : baseIcon) || baseIcon || null,
    evoIconUrl: evoIcon || null,
    heroIconUrl: heroIcon || null,
  };
}

const {
  CARD_UNLOCK_ARENA: SERVER_CARD_UNLOCK_ARENA_BY_KEY,
  getCardUnlockArena: getCardUnlockArenaServer,
  getArenaRuleSet: getArenaRuleSetServer,
  isDeckLegalForArena: isDeckLegalForArenaServer,
  enforceArenaDeckSlots: enforceArenaDeckSlotsServer,
} = requireWithFallback(['./src/data/arenaRules', './arenaRules']);

function getDeckMaxUnlockArenaServer(cards = []) {
  if (!Array.isArray(cards) || cards.length === 0) return 0;
  return Math.max(0, ...cards.map((c) => getCardUnlockArenaServer(c)));
}

function buildBilingualDeckTitle(cards) {
  const namesEn = new Set(cards.map((c) => String(c.nameEn || '').toLowerCase()));
  const evoCard = cards.find((c) => c.evo);
  const evoEnName = String(evoCard?.nameEn || '').trim();
  const evoTrName = String(evoCard?.name || evoEnName).trim();

  const applyEvoPrefix = (baseTitle, evoName, prefixWord) => {
    const cleanBase = String(baseTitle || '').trim();
    if (!evoName) return cleanBase;
    if (cleanBase.toLowerCase().includes(evoName.toLowerCase())) {
      return cleanBase.toLowerCase().startsWith(prefixWord.toLowerCase())
        ? cleanBase
        : `${prefixWord} ${cleanBase}`;
    }
    return `${prefixWord} ${evoName} ${cleanBase}`.trim();
  };

  const patterns = [
    [['hog rider', 'ice golem', 'musketeer'], 'Classic 2.6 Hog Cycle', 'Klasik 2.6 Domuz Binicisi Döngüsü'],
    [['goblin barrel', 'princess'], 'Log Bait Control', 'Prenses & Fıçı Log Bait'],
    [['p.e.k.k.a', 'battle ram'], 'PEKKA Bridge Spam', 'P.E.K.K.A Köprü Spam'],
    [['lava hound', 'balloon'], 'LavaLoon Control', 'Lav Tazısı & Balon'],
    [['lumberjack', 'balloon'], 'LumberLoon Push', 'Oduncu & Balon Baskısı'],
    [['graveyard', 'poison'], 'Splashyard Control', 'Mezarlık & Alan Hasarı'],
    [['royal giant', 'fisherman'], 'Royal Giant Fisherman', 'Kraliyet Devi & Balıkçı'],
    [['electro giant', 'bowler'], 'Electro Giant Bowler', 'Elektro Dev & Atıcı'],
    [['mortar', 'skeleton barrel'], 'Mortar Skeleton Bait', 'Havan & İskelet Fıçısı Bait'],
    [['x-bow'], 'X-Bow Siege Cycle', 'X-Yayı Kuşatma Döngüsü'],
    [['golem', 'night witch'], 'Golem Beatdown', 'Golem Ağır Saldırı'],
    [['royal recruits', 'royal hogs'], 'Recruits Royal Hogs', 'Muhafızlar & Kraliyet Domuzları'],
    [['goblin drill'], 'Goblin Drill Cycle', 'Goblin Köstebeği Döngüsü'],
    [['miner', 'poison'], 'Miner Poison Control', 'Madenci & Zehir Kontrol'],
    [['mega knight', 'ram rider'], 'Mega Knight Bridge Spam', 'Mega Şövalye Köprü Spam'],
    [['mega knight', 'hog rider'], 'Mega Knight Hog Pressure', 'Mega Şövalye & Domuz Baskısı'],
  ];

  const dedupeEvoTitle = (rawTitle, evoName, prefixWord) => {
    let out = String(rawTitle || '').trim();
    if (!evoName) return out;
    const esc = evoName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const dblPrefixRe = new RegExp(`(${prefixWord}\\s+${esc})\\s+${esc}\\b`, 'gi');
    out = out.replace(dblPrefixRe, '$1');
    const occurrences = out.match(new RegExp(esc, 'gi'));
    if (occurrences && occurrences.length > 1) {
      let seenFirst = false;
      out = out
        .replace(new RegExp(`\\s*&\\s*${esc}\\b|\\b${esc}\\b`, 'gi'), (m) => {
          if (!seenFirst) {
            seenFirst = true;
            return m;
          }
          return '';
        })
        .replace(/\s*&\s*$/, '')
        .replace(/^\s*&\s*/, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }
    return out;
  };

  for (const [keys, enTitle, trTitle] of patterns) {
    if (keys.every((k) => namesEn.has(k))) {
      return {
        title: dedupeEvoTitle(applyEvoPrefix(trTitle, evoTrName, 'Evrimli'), evoTrName, 'Evrimli'),
        titleEn: dedupeEvoTitle(applyEvoPrefix(enTitle, evoEnName, 'Evo'), evoEnName, 'Evo'),
      };
    }
  }

  const sameCard = (a, b) => {
    if (!a || !b) return false;
    if (a.id && b.id && Number(a.id) === Number(b.id)) return true;
    const slugA = normalizeCardSlugKey(a.nameEn || a.key || a.name);
    const slugB = normalizeCardSlugKey(b.nameEn || b.key || b.name);
    if (slugA && slugB && slugA === slugB) return true;
    const na = String(a.nameEn || a.name || '').trim().toLowerCase();
    const nb = String(b.nameEn || b.name || '').trim().toLowerCase();
    const ta = String(a.name || '').trim().toLowerCase();
    const tb = String(b.name || '').trim().toLowerCase();
    return Boolean((na && nb && na === nb) || (ta && tb && ta === tb));
  };
  const anchor =
    cards.find((c) => !sameCard(c, evoCard) && (c.elixir || 3) >= 4) ||
    cards.find((c) => !sameCard(c, evoCard)) ||
    cards[0];
  const support =
    cards.find((c) => !sameCard(c, anchor) && !sameCard(c, evoCard) && c.evo) ||
    cards.find((c) => !sameCard(c, anchor) && !sameCard(c, evoCard)) ||
    cards.find((c) => !sameCard(c, anchor)) ||
    cards[1];

  const enParts = [];
  if (evoEnName) enParts.push(`Evo ${evoEnName}`);
  if (anchor?.nameEn && !sameCard(anchor, evoCard)) enParts.push(anchor.nameEn);
  const enLeft = enParts.join(' ').trim() || 'Meta';
  const enRight =
    support?.nameEn && !sameCard(support, anchor) && !sameCard(support, evoCard)
      ? support.nameEn
      : 'Control';

  const trParts = [];
  if (evoTrName) trParts.push(`Evrimli ${evoTrName}`);
  if (anchor?.name && !sameCard(anchor, evoCard)) trParts.push(anchor.name);
  const trLeft = trParts.join(' ').trim() || 'Meta';
  const trRight =
    support?.name && !sameCard(support, anchor) && !sameCard(support, evoCard)
      ? support.name
      : 'Kontrol';

  return {
    title: dedupeEvoTitle(`${trLeft} & ${trRight}`.trim(), evoTrName, 'Evrimli'),
    titleEn: dedupeEvoTitle(`${enLeft} & ${enRight}`.trim(), evoEnName, 'Evo'),
  };
}

const ARENA_FALLBACK_PRESETS = [
  // Arena 0: Eğitim Kampı (yalnızca 8 başlangıç kartı)
  { minArena: 0, maxArena: 0, title: 'Kraliyet Başlangıç Dev & Silahşör', titleEn: 'Royal Starter Giant & Musketeer', winRate: 58.4, matches: '14.2k', slugs: ['giant', 'musketeer', 'knight', 'archers', 'mini_pekka', 'minions', 'fireball', 'arrows'] },
  // Arena 1: Goblin Stadyumu (Arena 0+1)
  { minArena: 1, maxArena: 2, title: 'Goblin Kafesi & Dev Kontrol', titleEn: 'Goblin Cage & Giant Control', winRate: 60.4, matches: '18.5k', slugs: ['giant', 'goblin_cage', 'goblins', 'spear_goblins', 'musketeer', 'mini_pekka', 'fireball', 'arrows'] },
  { minArena: 1, maxArena: 2, title: 'Goblin Kulübesi & Mini P.E.K.K.A Baskı', titleEn: 'Goblin Hut & Mini P.E.K.K.A Push', winRate: 57.6, matches: '13.2k', slugs: ['goblin_hut', 'mini_pekka', 'giant', 'spear_goblins', 'archers', 'minions', 'arrows', 'fireball'] },
  { minArena: 1, maxArena: 2, title: 'Hızlı Goblin & Şövalye Dengesi', titleEn: 'Fast Goblin & Knight Balance', winRate: 56.9, matches: '11.8k', slugs: ['knight', 'goblins', 'spear_goblins', 'goblin_cage', 'musketeer', 'archers', 'fireball', 'arrows'] },
  // Arena 2: Kemik Çukuru (Arena 0..2)
  { minArena: 2, maxArena: 3, title: 'Valkür & Dev Bombacı Kontrol', titleEn: 'Valkyrie Giant Bomber Control', winRate: 61.2, matches: '19.8k', slugs: ['giant', 'valkyrie', 'bomber', 'skeletons', 'tombstone', 'musketeer', 'fireball', 'arrows'] },
  { minArena: 2, maxArena: 3, title: 'Bombacı & Mezar Taşı Savunma', titleEn: 'Bomber & Tombstone Defense', winRate: 58.5, matches: '14.1k', slugs: ['bomber', 'tombstone', 'mini_pekka', 'valkyrie', 'archers', 'minions', 'fireball', 'arrows'] },
  { minArena: 2, maxArena: 3, title: 'Hızlı İskelet & Şövalye Döngüsü', titleEn: 'Fast Skeletons & Knight Cycle', winRate: 57.3, matches: '12.4k', slugs: ['skeletons', 'knight', 'valkyrie', 'musketeer', 'goblin_cage', 'spear_goblins', 'fireball', 'arrows'] },
  // Arena 3: Barbar Çanağı (Arena 0..3, max 1 Evo)
  { minArena: 3, maxArena: 4, title: 'Evrimli Koçbaşı & Barbarlar Baskısı', titleEn: 'Evo Battle Ram & Barbarians Push', winRate: 59.4, matches: '15.2k', evoSlugs: ['battle_ram'], slugs: ['battle_ram', 'barbarians', 'valkyrie', 'musketeer', 'mega_minion', 'cannon', 'fireball', 'arrows'] },
  { minArena: 3, maxArena: 4, title: 'Top & Mega Minyon Dev Kontrol', titleEn: 'Cannon & Mega Minion Giant Control', winRate: 58.8, matches: '13.9k', evoSlugs: ['knight'], slugs: ['knight', 'giant', 'cannon', 'mega_minion', 'bomber', 'musketeer', 'fireball', 'arrows'] },
  { minArena: 3, maxArena: 4, title: 'Evrimli Valkür & Koçbaşı Hücumu', titleEn: 'Evo Valkyrie & Battle Ram Attack', winRate: 60.1, matches: '16.0k', evoSlugs: ['valkyrie'], slugs: ['valkyrie', 'battle_ram', 'mini_pekka', 'mega_minion', 'tombstone', 'archers', 'fireball', 'arrows'] },
  // Arena 4: Büyü Vadisi (Arena 0..4, max 1 Evo)
  { minArena: 4, maxArena: 5, title: 'Evrimli Büyücü & Dev Cehennem Kulesi', titleEn: 'Evo Wizard & Giant Inferno Control', winRate: 60.2, matches: '17.4k', evoSlugs: ['wizard'], slugs: ['wizard', 'giant', 'inferno_tower', 'mega_minion', 'valkyrie', 'electro_spirit', 'fireball', 'arrows'] },
  { minArena: 4, maxArena: 5, title: 'İskelet Ejderhalar & Koçbaşı Baskı', titleEn: 'Skeleton Dragons & Battle Ram Push', winRate: 58.9, matches: '14.6k', evoSlugs: ['battle_ram'], slugs: ['battle_ram', 'skeleton_dragons', 'bomb_tower', 'fire_spirit', 'mini_pekka', 'musketeer', 'fireball', 'arrows'] },
  { minArena: 4, maxArena: 5, title: 'Bomba Kulesi & Valkür Büyü Kontrol', titleEn: 'Bomb Tower & Valkyrie Spell Control', winRate: 57.8, matches: '12.9k', evoSlugs: ['valkyrie'], slugs: ['valkyrie', 'bomb_tower', 'wizard', 'electro_spirit', 'mega_minion', 'giant', 'fireball', 'arrows'] },
  // Arena 5: İnşaatçının Atölyesi (Arena 0..5, Sıradan/Ender, max 1 Evo + 1 Hero)
  { minArena: 5, maxArena: 6, title: 'Evrimli Havan & Domuz Binicisi Baskı', titleEn: 'Evo Mortar & Hog Rider Pressure', winRate: 59.7, matches: '18.2k', evoSlugs: ['mortar'], slugs: ['mortar', 'hog_rider', 'musketeer', 'valkyrie', 'bats', 'skeletons', 'fireball', 'zap'] },
  { minArena: 5, maxArena: 6, title: 'Uçan Makine & Domuz Binicisi Döngü', titleEn: 'Flying Machine & Hog Rider Cycle', winRate: 58.6, matches: '15.8k', evoSlugs: ['skeletons'], slugs: ['skeletons', 'hog_rider', 'flying_machine', 'cannon', 'knight', 'bats', 'fireball', 'zap'] },
  { minArena: 5, maxArena: 6, title: 'Roket & Cehennem Kulesi Savunma', titleEn: 'Rocket & Inferno Tower Control', winRate: 57.9, matches: '14.0k', evoSlugs: ['knight'], slugs: ['knight', 'hog_rider', 'inferno_tower', 'rocket', 'mega_minion', 'electro_spirit', 'goblin_cage', 'zap'] },
  // Arena 6: P.E.K.K.A'nın Oyun Evi (Destansı açılır, Efsanevi/Şampiyon yok)
  { minArena: 6, maxArena: 8, title: 'Evrimli P.E.K.K.A & Goblin Fıçısı Çift Tehdit', titleEn: 'Evo P.E.K.K.A & Goblin Barrel Dual Threat', winRate: 60.1, matches: '21.4k', evoSlugs: ['pekka'], slugs: ['pekka', 'goblin_barrel', 'baby_dragon', 'wizard', 'skeleton_army', 'bats', 'fireball', 'zap'] },
  { minArena: 6, maxArena: 8, title: 'Evrimli Cadı & Dev Mezar Kontrol', titleEn: 'Evo Witch & Giant Graveyard Style', winRate: 59.2, matches: '18.9k', evoSlugs: ['witch'], slugs: ['witch', 'giant', 'guards', 'mini_pekka', 'mega_minion', 'tombstone', 'fireball', 'zap'] },
  { minArena: 6, maxArena: 8, title: 'Goblin Fıçısı & İskelet Ordusu Tuzak', titleEn: 'Goblin Barrel & Skeleton Army Bait', winRate: 58.7, matches: '17.3k', evoSlugs: ['valkyrie'], slugs: ['valkyrie', 'goblin_barrel', 'skeleton_army', 'inferno_tower', 'baby_dragon', 'bats', 'rocket', 'zap'] },
  // Arena 7: Kraliyet Arenası (Efsanevi/Şampiyon yok)
  { minArena: 7, maxArena: 9, title: 'Evrimli Kraliyet Devi & Kara Prens', titleEn: 'Evo Royal Giant & Dark Prince', winRate: 59.5, matches: '19.6k', evoSlugs: ['royal_giant'], slugs: ['royal_giant', 'dark_prince', 'baby_dragon', 'mega_minion', 'guards', 'tombstone', 'fireball', 'zap'] },
  { minArena: 7, maxArena: 9, title: 'Kraliyet Domuzları & Muhafızlar Bölünmüş', titleEn: 'Royal Hogs & Recruits Split Lane', winRate: 60.3, matches: '20.1k', evoSlugs: ['royal_recruits'], slugs: ['royal_recruits', 'royal_hogs', 'flying_machine', 'goblin_cage', 'bats', 'arrows', 'fireball', 'zap'] },
  { minArena: 7, maxArena: 9, title: 'Prens & Balon Hava Baskısı', titleEn: 'Prince & Balloon Air Pressure', winRate: 58.4, matches: '16.5k', evoSlugs: ['bats'], slugs: ['bats', 'prince', 'balloon', 'baby_dragon', 'valkyrie', 'cannon', 'fireball', 'zap'] },
  // Arena 8: Donmuş Zirve (Efsanevi/Şampiyon yok)
  { minArena: 8, maxArena: 10, title: 'Buz Golemi & Domuz Binicisi 2.6 Temel', titleEn: 'Ice Golem & Hog Rider Core', winRate: 58.9, matches: '22.0k', evoSlugs: ['ice_spirit'], slugs: ['ice_spirit', 'hog_rider', 'musketeer', 'ice_golem', 'skeletons', 'cannon', 'fireball', 'zap'] },
  { minArena: 8, maxArena: 10, title: 'Dev İskelet & Balon Yıldırım', titleEn: 'Giant Skeleton & Balloon Lightning', winRate: 59.1, matches: '17.8k', evoSlugs: ['bats'], slugs: ['bats', 'giant_skeleton', 'balloon', 'baby_dragon', 'guards', 'tombstone', 'lightning', 'arrows'] },
  { minArena: 8, maxArena: 10, title: 'Şifacı & Koçbaşı Çift Şerit', titleEn: 'Battle Healer & Battle Ram Push', winRate: 57.6, matches: '14.9k', evoSlugs: ['battle_ram'], slugs: ['battle_ram', 'battle_healer', 'dark_prince', 'baby_dragon', 'mega_minion', 'freeze', 'giant_snowball', 'fireball'] },
  // Arena 9: Orman Arenası (Efsanevi/Şampiyon yok)
  { minArena: 9, maxArena: 10, title: 'Evrimli Havan & İskelet Fıçısı', titleEn: 'Evo Mortar & Skeleton Barrel', winRate: 60.5, matches: '21.2k', evoSlugs: ['mortar'], slugs: ['mortar', 'skeleton_barrel', 'dart_goblin', 'goblin_gang', 'valkyrie', 'bats', 'fireball', 'barbarian_barrel'] },
  { minArena: 9, maxArena: 10, title: 'Goblin Devi & Kara Prens Zehir', titleEn: 'Goblin Giant & Dark Prince Poison', winRate: 59.3, matches: '18.4k', evoSlugs: ['zap'], slugs: ['zap', 'goblin_giant', 'dark_prince', 'prince', 'mega_minion', 'goblin_gang', 'poison', 'barbarian_barrel'] },
  { minArena: 9, maxArena: 10, title: 'Dart Goblin & Goblin Fıçısı Çift Tuzak', titleEn: 'Dart Goblin & Goblin Barrel Bait', winRate: 58.7, matches: '19.0k', evoSlugs: ['knight'], slugs: ['knight', 'goblin_barrel', 'dart_goblin', 'goblin_gang', 'inferno_tower', 'ice_spirit', 'rocket', 'barbarian_barrel'] },
  // Arena 10: Domuz Dağı (max 2 Evo, Efsanevi/Şampiyon yok)
  { minArena: 10, maxArena: 12, title: 'Evrimli Tesla & X-Yayı Kuşatma', titleEn: 'Evo Tesla & X-Bow Siege', winRate: 58.2, matches: '18.6k', evoSlugs: ['tesla', 'archers'], slugs: ['tesla', 'archers', 'x_bow', 'knight', 'skeletons', 'ice_spirit', 'fireball', 'barbarian_barrel'] },
  { minArena: 10, maxArena: 12, title: 'Golem & Avcı Yıldırım Baskı', titleEn: 'Golem & Hunter Lightning Beatdown', winRate: 59.4, matches: '20.3k', evoSlugs: ['bomber', 'zap'], slugs: ['bomber', 'zap', 'golem', 'hunter', 'baby_dragon', 'dark_prince', 'mega_minion', 'lightning'] },
  { minArena: 10, maxArena: 12, title: 'Elit Barbarlar & Havan Kontrol', titleEn: 'Elite Barbarians & Mortar Control', winRate: 57.9, matches: '16.8k', evoSlugs: ['mortar', 'bats'], slugs: ['mortar', 'bats', 'elite_barbarians', 'ice_golem', 'musketeer', 'dart_goblin', 'poison', 'barbarian_barrel'] },
  // Arena 11: Elektrik Vadisi (Efsanevi açılır, Şampiyon yok)
  { minArena: 11, maxArena: 15, title: 'Mega Şövalye & Koç Binicisi Baskı', titleEn: 'Mega Knight & Ram Rider Pressure', winRate: 58.8, matches: '22.6k', evoSlugs: ['bats', 'zap'], slugs: ['bats', 'zap', 'mega_knight', 'ram_rider', 'electro_wizard', 'inferno_dragon', 'guards', 'poison'] },
  { minArena: 11, maxArena: 15, title: 'Klasik 2.6 Domuz Binicisi Döngüsü', titleEn: 'Classic 2.6 Hog Rider Cycle', winRate: 56.5, matches: '31.4k', evoSlugs: ['skeletons', 'ice_spirit'], slugs: ['skeletons', 'ice_spirit', 'hog_rider', 'musketeer', 'ice_golem', 'cannon', 'fireball', 'the_log'] },
  { minArena: 11, maxArena: 15, title: 'Prenses & Tomruk Klasik Log Bait', titleEn: 'Princess & The Log Classic Bait', winRate: 59.3, matches: '28.5k', evoSlugs: ['valkyrie', 'ice_spirit'], slugs: ['valkyrie', 'ice_spirit', 'princess', 'dart_goblin', 'goblin_gang', 'inferno_tower', 'goblin_barrel', 'the_log'] },
  { minArena: 11, maxArena: 15, title: 'Madenci & Zehir Hızlı Kontrol', titleEn: 'Miner & Poison Fast Control', winRate: 58.4, matches: '24.8k', evoSlugs: ['knight', 'bats'], slugs: ['knight', 'bats', 'miner', 'poison', 'bomb_tower', 'spear_goblins', 'ice_spirit', 'the_log'] },
  // Arena 12-15: Ürkütücü Kasaba -> Madencinin Madeni (Efsanevi serbest, Şampiyon yok)
  { minArena: 12, maxArena: 15, title: 'Mezarlık & Buz Büyücüsü Splashyard', titleEn: 'Graveyard & Ice Wizard Splashyard', winRate: 59.2, matches: '19.3k', evoSlugs: ['knight', 'skeletons'], slugs: ['knight', 'skeletons', 'graveyard', 'baby_dragon', 'ice_wizard', 'tombstone', 'poison', 'barbarian_barrel'] },
  { minArena: 13, maxArena: 15, title: 'Lav Tazısı & Balon Çift Ejder', titleEn: 'Lava Hound & Balloon Double Dragon', winRate: 58.6, matches: '20.4k', evoSlugs: ['zap', 'barbarians'], slugs: ['zap', 'barbarians', 'lava_hound', 'balloon', 'inferno_dragon', 'skeleton_dragons', 'tombstone', 'fireball'] },
  { minArena: 14, maxArena: 15, title: 'P.E.K.K.A & Oduncu Köprü Spam', titleEn: 'P.E.K.K.A & Lumberjack Bridge Spam', winRate: 60.4, matches: '29.2k', evoSlugs: ['pekka', 'battle_ram'], slugs: ['pekka', 'battle_ram', 'bandit', 'royal_ghost', 'electro_wizard', 'lumberjack', 'zap', 'poison'] },
  { minArena: 15, maxArena: 15, title: 'Elektro Dev & Atıcı Kasırga Yıldırım', titleEn: 'Electro Giant & Bowler Tornado', winRate: 58.2, matches: '19.5k', evoSlugs: ['knight', 'zap'], slugs: ['knight', 'zap', 'electro_giant', 'bowler', 'baby_dragon', 'goblin_cage', 'lightning', 'tornado'] },
  // Arena 16-32: Şampiyonlar dahil tam meta
  { minArena: 16, maxArena: 32, title: 'Evrimli Valkür & Prenses Log Bait', titleEn: 'Evo Valkyrie Princess Log Bait', winRate: 59.3, matches: '28.5k', evoSlugs: ['valkyrie', 'ice_spirit'], slugs: ['valkyrie', 'ice_spirit', 'princess', 'dart_goblin', 'goblin_gang', 'cannon', 'goblin_barrel', 'the_log'] },
  { minArena: 16, maxArena: 32, title: 'Evrimli P.E.K.K.A & Koçbaşı Köprü Spam', titleEn: 'Evo P.E.K.K.A Battle Ram Bridge Spam', winRate: 60.4, matches: '29.2k', evoSlugs: ['pekka', 'battle_ram'], slugs: ['pekka', 'battle_ram', 'bandit', 'royal_ghost', 'electro_wizard', 'magic_archer', 'zap', 'poison'] },
  { minArena: 16, maxArena: 32, title: 'Evrimli Havan & İskelet Fıçısı Bait', titleEn: 'Evo Mortar Skeleton Barrel Bait', winRate: 61.1, matches: '23.7k', evoSlugs: ['mortar', 'skeleton_barrel'], slugs: ['mortar', 'skeleton_barrel', 'barbarian_barrel', 'ice_wizard', 'goblin_gang', 'cannon_cart', 'suspicious_bush', 'fireball'] },
  { minArena: 16, maxArena: 32, title: 'Kraliyet Devi & Balıkçı Evrimli', titleEn: 'Evo Royal Giant Fisherman Control', winRate: 59.7, matches: '25.1k', evoSlugs: ['royal_giant', 'skeletons'], slugs: ['royal_giant', 'skeletons', 'fisherman', 'hunter', 'royal_ghost', 'electro_spirit', 'fireball', 'the_log'] },
  { minArena: 17, maxArena: 32, title: 'Kraliçe Okçu & Kraliyet Domuzları', titleEn: 'Archer Queen & Royal Hogs Cycle', winRate: 59.9, matches: '22.8k', evoSlugs: ['royal_recruits', 'cannon'], slugs: ['royal_recruits', 'cannon', 'archer_queen', 'royal_hogs', 'earthquake', 'ice_spirit', 'skeletons', 'the_log'] },
  { minArena: 18, maxArena: 32, title: 'Küçük Prens & Madenci Zehir', titleEn: 'Little Prince & Miner Poison Control', winRate: 59.4, matches: '24.1k', evoSlugs: ['knight', 'wall_breakers'], slugs: ['knight', 'wall_breakers', 'little_prince', 'miner', 'poison', 'bomb_tower', 'bats', 'the_log'] },
  { minArena: 18, maxArena: 32, title: 'Golem & Gece Cadısı Yıldırım Baskı', titleEn: 'Golem Night Witch Lightning Beatdown', winRate: 57.5, matches: '18.2k', evoSlugs: ['bomber', 'zap'], slugs: ['bomber', 'zap', 'golem', 'night_witch', 'baby_dragon', 'lumberjack', 'tornado', 'lightning'] },
  { minArena: 18, maxArena: 32, title: 'X-Yayı 3.0 Tesla Evrimli Döngü', titleEn: 'X-Bow 3.0 Evo Tesla Cycle', winRate: 56.8, matches: '17.4k', evoSlugs: ['tesla', 'archers'], slugs: ['tesla', 'archers', 'x_bow', 'knight', 'skeletons', 'electro_spirit', 'fireball', 'the_log'] },
];

function hydrateCuratedDeckItem(preset, arenaNum, idxNum) {
  const indexes = getOfficialCardIndexes();
  const rules = getArenaRuleSetServer(arenaNum);
  const evoSet = new Set(rules.maxEvo > 0 ? (preset.evoSlugs || []) : []);
  const heroSet = new Set(rules.maxHero > 0 ? (preset.heroSlugs || []) : []);
  const rawCards = preset.slugs.map((slug) =>
    buildRichDeckCard(
      {
        slug,
        nameEn: slug.replace(/_/g, ' '),
        nameTr: slug.replace(/_/g, ' '),
        evo: evoSet.has(slug),
        hero: heroSet.has(slug),
      },
      indexes
    )
  );
  const cards = enforceArenaDeckSlotsServer(rawCards, arenaNum);
  const avg = (cards.reduce((s, c) => s + (c.elixir || 3), 0) / cards.length).toFixed(1);
  return {
    id: `rh-curated-a${arenaNum}-${idxNum + 1}-${preset.slugs.slice(0, 2).join('-')}`,
    arenaNum,
    title: preset.title,
    titleEn: preset.titleEn || preset.title,
    winRate: preset.winRate,
    matchesCount: String(preset.matches || '14.5k'),
    avgElixir: avg,
    source: 'curated-fallback',
    cards,
  };
}

function buildFallbackArenaDecks(arenaNum) {
  const n = Math.max(0, Math.min(32, Number(arenaNum) || 0));
  if (n === 0) {
    return [hydrateCuratedDeckItem(ARENA_FALLBACK_PRESETS[0], 0, 0)];
  }
  const legalHydrated = [];
  ARENA_FALLBACK_PRESETS.forEach((preset, idx) => {
    const item = hydrateCuratedDeckItem(preset, n, idx);
    if (isDeckLegalForArenaServer(item.cards, n)) {
      legalHydrated.push({ preset, item });
    }
  });
  const primary = legalHydrated
    .filter(({ preset }) => n >= preset.minArena && n <= preset.maxArena)
    .map(({ item }) => item);
  if (primary.length >= 3) {
    return primary.slice(0, 8);
  }
  const primaryIds = new Set(primary.map((d) => d.id));
  const secondary = legalHydrated
    .filter(({ preset, item }) => !primaryIds.has(item.id) && preset.minArena <= n)
    .sort((a, b) => b.preset.minArena - a.preset.minArena)
    .map(({ item }) => item);
  return [...primary, ...secondary].slice(0, 8);
}

// Varsayilan 7000 deste limiti (ortam degiskeni MAX_META_POOL_SIZE ile degistirilebilir)
const MAX_META_POOL_SIZE = Number(process.env.MAX_META_POOL_SIZE || 7000);

function parseClashBattleTimeMs(rawTime) {
  if (!rawTime) return Date.now();
  const str = String(rawTime).trim();
  const m = str.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/);
  if (m) {
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
    const parsed = Date.parse(iso);
    if (!Number.isNaN(parsed)) return parsed;
  }
  const direct = Date.parse(str);
  return Number.isNaN(direct) ? Date.now() : direct;
}

function buildValidatedDeckCards(rawCards, indexes) {
  let evoAssigned = 0;
  let heroAssigned = 0;
  const candidateEvos = [];
  const candidateHeroes = [];

  rawCards.forEach((c) => {
    const cid = Number(c.id || 0);
    const lvl = Number(c.evolutionLevel || 0);
    const officialCard = indexes.byId.get(cid);
    const localCard = LOCAL_CARD_BY_ID.get(cid);
    const isChamp =
      String(officialCard?.rarity || localCard?.rarity || '').trim().toLowerCase() === 'champion' ||
      String(localCard?.rarity || '').trim().toLowerCase() === 'şampiyon';
    const supportsEvo = isChamp
      ? false
      : officialCard
      ? ((Number(officialCard.maxEvolutionLevel || 0) & 1) !== 0) || Boolean(officialCard.iconUrls?.evolutionMedium)
      : Boolean(localCard?.evo);
    const supportsHero = officialCard
      ? ((Number(officialCard.maxEvolutionLevel || 0) & 2) !== 0) || Boolean(officialCard.iconUrls?.heroMedium)
      : Boolean(LOCAL_CARD_BY_ID.get(cid)?.hero);
    if (((lvl & 1) !== 0 || c.evo) && supportsEvo) candidateEvos.push(cid);
    if (((lvl & 2) !== 0 || c.hero) && supportsHero) candidateHeroes.push(cid);
  });

  const evoSet = new Set(candidateEvos.slice(0, 2));
  const heroSet = new Set(candidateHeroes.filter((id) => !evoSet.has(id)).slice(0, 1));

  const builtCards = rawCards.map((c) => {
    const cid = Number(c.id || 0);
    const wantEvo = evoSet.has(cid) && evoAssigned < 2;
    const wantHero = !wantEvo && heroSet.has(cid) && heroAssigned < 1;
    const built = buildRichDeckCard(
      {
        id: cid,
        nameEn: c.name || c.nameEn,
        nameTr: c.nameTr,
        elixir: c.elixirCost || c.elixir,
        rarity: c.rarity,
        evo: wantEvo,
        hero: wantHero,
      },
      indexes
    );
    if (built.evo) evoAssigned += 1;
    if (built.hero) heroAssigned += 1;
    return built;
  });

  return [
    ...builtCards.filter((c) => c.evo),
    ...builtCards.filter((c) => !c.evo && c.hero),
    ...builtCards.filter((c) => !c.evo && !c.hero),
  ];
}

const MAX_SEEN_BATTLES = 10000;

const META_DECAY_HALF_LIFE_DAYS = 14;
const META_STALE_MAX_AGE_DAYS = 45;

function computeMetaDecayFactor(lastSeenAt, nowMs = Date.now()) {
  const lastMs = Date.parse(lastSeenAt || '') || 0;
  if (!lastMs) return 0.25;
  const ageDays = Math.max(0, (nowMs - lastMs) / (24 * 60 * 60 * 1000));
  return Math.pow(0.5, ageDays / META_DECAY_HALF_LIFE_DAYS);
}

function getDecayedMetaUses(entry, nowMs = Date.now()) {
  const rawUses = Math.max(1, Number(entry?.uses || 1));
  return rawUses * computeMetaDecayFactor(entry?.lastSeenAt, nowMs);
}

function isStaleMetaPoolEntry(entry, nowMs = Date.now()) {
  const lastMs = Date.parse(entry?.lastSeenAt || '') || 0;
  if (!lastMs) return false;
  const ageDays = (nowMs - lastMs) / (24 * 60 * 60 * 1000);
  if (ageDays > 60) return true;
  if (ageDays > META_STALE_MAX_AGE_DAYS && getDecayedMetaUses(entry, nowMs) < 1.0) return true;
  return false;
}

function harvestBattlesIntoMetaPool(battles = [], explicitIndexes = null) {
  if (!Array.isArray(battles) || battles.length === 0) return { harvestedCount: 0, poolSize: 0 };
  const indexes = explicitIndexes || getOfficialCardIndexes();
  const currentPool = readStore('meta_decks_pool', META_POOL_FILE, []);
  const seenBattlesRaw = readStore('meta_seen_battles', META_SEEN_BATTLES_FILE, []);
  const seenList = Array.isArray(seenBattlesRaw) ? [...seenBattlesRaw] : [];
  const seenSet = new Set(seenList);
  const poolMap = new Map();
  if (Array.isArray(currentPool)) {
    currentPool.forEach((item) => {
      if (!item || !item.sig) return;
      if (Array.isArray(item.cardIds) && item.cardIds.length === 8) {
        poolMap.set(item.sig, item);
      } else if (Array.isArray(item.cards) && item.cards.length === 8) {
        poolMap.set(item.sig, {
          sig: item.sig,
          cardIds: item.cards.map((c) => Number(c.id || 0)).filter(Boolean),
          evoIds: item.cards.filter((c) => c.evo).map((c) => Number(c.id || 0)).filter(Boolean),
          heroIds: item.cards.filter((c) => c.hero).map((c) => Number(c.id || 0)).filter(Boolean),
          uses: Number(item.uses || 1),
          wins: Number(item.wins || 0),
          losses: Number(item.losses || 0),
          arenaNum: Number(item.arenaNum || 0),
          avgTrophies: Number(item.avgTrophies || 9000),
          firstSeenAt: item.firstSeenAt,
          lastSeenAt: item.lastSeenAt,
        });
      }
    });
  }

  let harvestedCount = 0;
  let newSeenAdded = 0;

  const absorbOne = (participant, won, lost, battleTsMs, bType = '') => {
    if (!participant || !Array.isArray(participant.cards) || participant.cards.length !== 8) return;
    const rawCards = participant.cards;
    const idsSorted = rawCards.map((c) => Number(c.id || 0)).filter(Boolean).sort((a, b) => a - b);
    if (idsSorted.length !== 8 || new Set(idsSorted).size !== 8) return;

    const sig = idsSorted.join(':');
    const trophies =
      typeof participant.startingTrophies === 'number' && participant.startingTrophies > 0
        ? Math.round(participant.startingTrophies)
        : 0;
    const seenIso = new Date(battleTsMs || Date.now()).toISOString();
    const existing = poolMap.get(sig);
    const validatedCards = buildValidatedDeckCards(rawCards, indexes);
    const cardIds = validatedCards.map((c) => Number(c.id || 0)).filter(Boolean);
    const evoIds = validatedCards.filter((c) => c.evo).map((c) => Number(c.id || 0)).filter(Boolean);
    const heroIds = validatedCards.filter((c) => c.hero).map((c) => Number(c.id || 0)).filter(Boolean);
    const maxUnlock = getDeckMaxUnlockArenaServer(validatedCards);
    const isRankedType = ['pathOfLegend', 'trail', 'ranked'].includes(bType);

    if (!existing) {
      const avgTrophies = trophies || 9000;
      const computedArena =
        isRankedType || (trophies > 0 && trophies < 300 && (maxUnlock >= 3 || evoIds.length > 0 || heroIds.length > 0))
          ? Math.max(24, maxUnlock)
          : Math.max(getArenaNumberByTrophiesServer(avgTrophies), maxUnlock);
      poolMap.set(sig, {
        sig,
        cardIds,
        evoIds,
        heroIds,
        uses: 1,
        wins: won ? 1 : 0,
        losses: lost ? 1 : 0,
        arenaNum: computedArena,
        avgTrophies,
        firstSeenAt: seenIso,
        lastSeenAt: seenIso,
      });
    } else {
      const prevUses = Number(existing.uses || 1);
      const nextUses = prevUses + 1;
      const nextWins = Number(existing.wins || 0) + (won ? 1 : 0);
      const nextLosses = Number(existing.losses || 0) + (lost ? 1 : 0);
      const nextAvgTrophies =
        trophies > 0
          ? Math.round(((Number(existing.avgTrophies || trophies) * prevUses) + trophies) / nextUses)
          : Number(existing.avgTrophies || 9000);
      const prevLastMs = Date.parse(existing.lastSeenAt || '') || 0;
      const nextLastIso = battleTsMs >= prevLastMs ? seenIso : existing.lastSeenAt;
      const oldSpecialCount = (existing.evoIds?.length || 0) + (existing.heroIds?.length || 0);
      const newSpecialCount = evoIds.length + heroIds.length;
      const keepNewSlots = newSpecialCount >= oldSpecialCount;
      const computedArena =
        isRankedType || (trophies > 0 && trophies < 300 && (maxUnlock >= 3 || evoIds.length > 0 || heroIds.length > 0))
          ? Math.max(24, maxUnlock)
          : Math.max(getArenaNumberByTrophiesServer(nextAvgTrophies), maxUnlock);
      poolMap.set(sig, {
        sig,
        cardIds: keepNewSlots ? cardIds : existing.cardIds,
        evoIds: keepNewSlots ? evoIds : (existing.evoIds || []),
        heroIds: keepNewSlots ? heroIds : (existing.heroIds || []),
        uses: nextUses,
        wins: nextWins,
        losses: nextLosses,
        arenaNum: Math.max(Number(existing.arenaNum || 0), computedArena),
        avgTrophies: nextAvgTrophies,
        firstSeenAt: existing.firstSeenAt || seenIso,
        lastSeenAt: nextLastIso,
      });
    }
    harvestedCount += 1;
  };

  battles.forEach((battle) => {
    const bType = String(battle?.type || '');
    if (
      !['PvP', 'pathOfLegend', 'trail', 'ranked'].includes(bType) &&
      !bType.toLowerCase().includes('ladder')
    ) {
      return;
    }
    const team = battle?.team?.[0];
    const opp = battle?.opponent?.[0];
    if (!team || !opp) return;
    const tTag = String(team.tag || '').trim().toUpperCase();
    const oTag = String(opp.tag || '').trim().toUpperCase();
    const bTime = String(battle?.battleTime || '').trim();
    const battleKey = bTime && (tTag || oTag) ? `${bTime}|${[tTag, oTag].sort().join('|')}` : '';
    if (battleKey) {
      if (seenSet.has(battleKey)) return;
      seenSet.add(battleKey);
      seenList.push(battleKey);
      newSeenAdded += 1;
    }
    const tc = Number(team.crowns || 0);
    const oc = Number(opp.crowns || 0);
    const bMs = parseClashBattleTimeMs(battle?.battleTime);
    absorbOne(team, tc > oc, oc > tc, bMs, bType);
    absorbOne(opp, oc > tc, tc > oc, bMs, bType);
  });

  if (newSeenAdded > 0) {
    const trimmedSeen = seenList.slice(-MAX_SEEN_BATTLES);
    writeStore('meta_seen_battles', META_SEEN_BATTLES_FILE, trimmedSeen);
  }

  if (harvestedCount === 0) return { harvestedCount: 0, poolSize: poolMap.size };

  const decayNowMs = Date.now();
  let nextList = Array.from(poolMap.values()).filter((entry) => !isStaleMetaPoolEntry(entry, decayNowMs));
  nextList.sort((a, b) => getDecayedMetaUses(b, decayNowMs) - getDecayedMetaUses(a, decayNowMs));
  if (MAX_META_POOL_SIZE > 0 && nextList.length > MAX_META_POOL_SIZE) {
    nextList = nextList.slice(0, MAX_META_POOL_SIZE);
  }

  writeStore('meta_decks_pool', META_POOL_FILE, nextList);
  arenaDecksCache.clear();
  if (cachedMetaEngine && Array.isArray(cachedMetaEngine.decks)) {
    const { decks: refreshedLive } = buildLivePoolDecks(indexes, { competitiveOnly: true });
    const seenSig = new Set(refreshedLive.map((d) => d.sig));
    const preservedFallback = cachedMetaEngine.decks.filter(
      (d) => d && d.source !== 'live-api' && !seenSig.has(d.sig)
    );
    cachedMetaEngine = {
      ...cachedMetaEngine,
      decks: [...refreshedLive, ...preservedFallback],
      updatedAt: new Date().toISOString(),
    };
  }
  return { harvestedCount, poolSize: nextList.length };
}

function buildDeckVariantKey(cards = []) {
  return (Array.isArray(cards) ? cards : [])
    .map((c) => {
      const cid = Number(c?.id || c?.gameId || 0);
      const tag = c?.evo ? 'e' : c?.hero ? 'h' : '';
      return `${cid}${tag}`;
    })
    .sort()
    .join('-');
}

function poolEntryToApiDeck(entry, totalUsesInPool, indexes) {
  let rawInputCards = [];
  if (Array.isArray(entry.cardIds) && entry.cardIds.length === 8) {
    const evoSet = new Set((entry.evoIds || []).map((id) => Number(id)));
    const heroSet = new Set((entry.heroIds || []).map((id) => Number(id)));
    rawInputCards = entry.cardIds.map((id) => {
      const numId = Number(id);
      const base = indexes.byId.get(numId);
      return {
        id: numId,
        name: base?.name || '',
        elixirCost: base?.elixirCost,
        rarity: base?.rarity,
        evo: evoSet.has(numId),
        hero: heroSet.has(numId),
      };
    });
  } else if (Array.isArray(entry.cards) && entry.cards.length === 8) {
    rawInputCards = entry.cards;
  }
  const cards = buildValidatedDeckCards(rawInputCards, indexes);
  const titles = buildBilingualDeckTitle(cards);
  const uses = Math.max(1, Number(entry.uses || 1));
  const decayedUses = getDecayedMetaUses(entry);
  const wins = Number(entry.wins || 0);
  const smoothedWin = Number((((wins + 2.75) / (uses + 5)) * 100).toFixed(1));
  const useRate = Number(Math.min(45, (decayedUses / Math.max(1, totalUsesInPool)) * 100 * 10).toFixed(1));
  const avgElixir = (
    cards.reduce((s, c) => s + (c.elixir || 3), 0) / Math.max(1, cards.length)
  ).toFixed(1);
  const maxUnlock = getDeckMaxUnlockArenaServer(cards);
  const hasSpecial = cards.some((c) => c.evo || c.hero);
  const rawArena = entry.arenaNum ?? getArenaNumberByTrophiesServer(entry.avgTrophies || 9000);
  const fixedArenaNum =
    rawArena < 3 && (maxUnlock >= 3 || hasSpecial)
      ? Math.max(24, maxUnlock)
      : Math.max(rawArena, maxUnlock);
  const variantKey = buildDeckVariantKey(cards);
  return {
    id: `rh-live-${variantKey || String(entry.sig || '').replace(/:/g, '-')}`,
    sig: entry.sig,
    arenaNum: fixedArenaNum,
    avgTrophies: entry.avgTrophies || 9000,
    title: titles.title,
    titleEn: titles.titleEn,
    winRate: Math.max(46.0, Math.min(75.0, smoothedWin)),
    useRate,
    uses,
    wins,
    losses: Number(entry.losses || 0),
    firstSeenAt: entry.firstSeenAt,
    lastSeenAt: entry.lastSeenAt,
    matchesCount: String(uses),
    avgElixir,
    source: 'live-api',
    cards,
  };
}

function buildServerPlayerCardIndex(apiCards = []) {
  if (!Array.isArray(apiCards) || apiCards.length === 0) return null;
  const capLevel = Math.max(14, ...apiCards.map((c) => Number(c?.maxLevel || 14)));
  const byId = new Map();
  const byName = new Map();
  const levels = [];
  apiCards.forEach((c) => {
    if (!c || !c.name) return;
    const maxL = Number(c.maxLevel || capLevel);
    const rawL = Number(c.level || 1);
    const displayLevel = Math.max(1, rawL + (capLevel - maxL));
    const evoLvl = Number(c.evolutionLevel || 0);
    const entry = {
      id: Number(c.id || 0),
      name: String(c.name).trim().toLowerCase(),
      rawName: String(c.name).trim(),
      elixir: Number(c.elixirCost || 3),
      rarity: String(c.rarity || 'common').toLowerCase(),
      displayLevel,
      evoUnlocked: (evoLvl & 1) !== 0,
      heroUnlocked: (evoLvl & 2) !== 0,
    };
    if (entry.id) byId.set(entry.id, entry);
    byName.set(entry.name, entry);
    levels.push(displayLevel);
  });
  levels.sort((a, b) => b - a);
  const topSlice = levels.slice(0, Math.min(12, levels.length));
  const topBenchmark =
    topSlice.length > 0
      ? topSlice.reduce((s, v) => s + v, 0) / topSlice.length
      : capLevel;
  const ownedList = Array.from(byId.values()).sort((a, b) => b.displayLevel - a.displayLevel);
  return { byId, byName, ownedList, topBenchmark: Math.max(9, topBenchmark) };
}

function buildPersonalized100MetaDecks(sortedDecks, playerIndex, indexes, filterCardIds = []) {
  if (!playerIndex || !Array.isArray(sortedDecks) || sortedDecks.length === 0) return [];
  if (!Array.isArray(playerIndex.ownedList) || playerIndex.ownedList.length < 8) return [];

  const natural100Count = sortedDecks.filter(
    (d) => scoreDeckForServerBestMatch(d, playerIndex) >= 100
  ).length;
  if (natural100Count >= 2) return [];

  const requiredSet = new Set((filterCardIds || []).map((id) => Number(id)).filter(Boolean));
  const topRealScore = scoreDeckForServerBestMatch(sortedDecks[0], playerIndex);
  const candidates = sortedDecks.slice(0, 10);
  const results = [];
  const seenAdaptedSigs = new Set(
    sortedDecks
      .filter((d) => scoreDeckForServerBestMatch(d, playerIndex) >= 100)
      .map((d) =>
        (d.cards || [])
          .map((c) => `${Number(c.id || 0)}:${c.evo ? 1 : 0}:${c.hero ? 1 : 0}`)
          .sort()
          .join('|')
      )
  );

  const getPlayerEntry = (card) =>
    (card?.id && playerIndex.byId.get(Number(card.id))) ||
    playerIndex.byName.get(String(card?.nameEn || card?.name || '').trim().toLowerCase()) ||
    null;

  const alignSpecialsToPlayer = (cardsArr) => {
    let evos = 0;
    let heroes = 0;
    return cardsArr.map((c) => {
      const pEntry = getPlayerEntry(c);
      const cid = Number(c?.id || 0);
      const official = indexes?.byId?.get(cid);
      const local = LOCAL_CARD_BY_ID.get(cid);
      const isChamp =
        String(official?.rarity || local?.rarity || '').trim().toLowerCase() === 'champion' ||
        String(local?.rarity || '').trim().toLowerCase() === 'şampiyon';
      const supportsEvo = isChamp
        ? false
        : official
        ? ((Number(official.maxEvolutionLevel || 0) & 1) !== 0) || Boolean(official.iconUrls?.evolutionMedium)
        : Boolean(local?.evo);
      const supportsHero = official
        ? ((Number(official.maxEvolutionLevel || 0) & 2) !== 0) || Boolean(official.iconUrls?.heroMedium)
        : Boolean(local?.hero);
      let evo = false;
      let hero = false;
      if (pEntry?.evoUnlocked && supportsEvo && evos < 2) {
        evo = true;
        evos += 1;
      } else if (pEntry?.heroUnlocked && supportsHero && heroes < 1) {
        hero = true;
        heroes += 1;
      }
      return { ...c, evo, hero };
    });
  };

  for (const baseDeck of candidates) {
    if (results.length >= 2) break;
    if (!Array.isArray(baseDeck?.cards) || baseDeck.cards.length !== 8) continue;

    let workingCards = alignSpecialsToPlayer(baseDeck.cards);
    let workingScore = scoreDeckForServerBestMatch({ cards: workingCards }, playerIndex);

    // Eğer eksik veya seviyesi düşük kartlar yüzünden hâlâ 100 değilse, en fazla 2 kartı oyuncunun en güçlü eşdeğer kartıyla uyarla
    for (let step = 0; step < 2 && workingScore < 100; step += 1) {
      let weakestIdx = -1;
      let weakestLevel = Infinity;
      workingCards.forEach((c, idx) => {
        const cid = Number(c?.id || 0);
        if (requiredSet.has(cid)) return;
        const pEntry = getPlayerEntry(c);
        const lvl = pEntry ? pEntry.displayLevel : -1;
        if (lvl < weakestLevel) {
          weakestLevel = lvl;
          weakestIdx = idx;
        }
      });
      if (weakestIdx < 0 || weakestLevel >= playerIndex.topBenchmark) break;

      const targetCard = workingCards[weakestIdx];
      const targetElixir = Number(targetCard?.elixir || 3);
      const usedIds = new Set(workingCards.map((c) => Number(c?.id || 0)));
      const targetLocal = LOCAL_CARD_BY_ID.get(Number(targetCard?.id || 0));
      const targetIsSpell = Boolean(targetLocal?.isSpell || /zap|log|arrow|fireball|poison|rocket|freeze|tornado|lightning|earthquake|snowball|rage|mirror|clone|barbarian barrel|void|vines|goblin curse/i.test(String(targetCard?.nameEn || '')));

      let bestSub = null;
      let bestSubScore = -1;
      const isChampCard = (cardObj) => {
        const rar = String(cardObj?.rarity || '').trim().toLowerCase();
        return rar === 'champion' || rar === 'şampiyon';
      };
      const otherChampCount = workingCards.reduce(
        (cnt, c, idx) => (idx !== weakestIdx && isChampCard(c) ? cnt + 1 : cnt),
        0
      );
      for (const owned of playerIndex.ownedList) {
        if (!owned?.id || usedIds.has(owned.id)) continue;
        if (owned.displayLevel <= weakestLevel) continue;
        const ownedOfficial = indexes?.byId?.get(owned.id);
        const ownedLocal = LOCAL_CARD_BY_ID.get(owned.id);
        if (
          otherChampCount >= 2 &&
          (isChampCard(owned) || isChampCard(ownedOfficial) || isChampCard(ownedLocal))
        ) {
          continue;
        }
        const ownedIsSpell = Boolean(ownedLocal?.isSpell || /zap|log|arrow|fireball|poison|rocket|freeze|tornado|lightning|earthquake|snowball|rage|mirror|clone|barbarian barrel|void|vines|goblin curse/i.test(String(owned.rawName || owned.name || '')));
        const roleBonus = ownedIsSpell === targetIsSpell ? 10 : 0;
        const elixirPenalty = Math.abs((owned.elixir || 3) - targetElixir) * 1.5;
        const candidateScore = owned.displayLevel * 4 + roleBonus - elixirPenalty + (owned.evoUnlocked ? 3 : 0);
        if (candidateScore > bestSubScore) {
          bestSubScore = candidateScore;
          bestSub = owned;
        }
      }
      if (!bestSub) break;

      const officialSub = indexes?.byId?.get(bestSub.id);
      const trialRaw = workingCards.map((c, idx) =>
        idx === weakestIdx
          ? {
              id: bestSub.id,
              name: officialSub?.name || bestSub.rawName || bestSub.name,
              elixirCost: officialSub?.elixirCost || bestSub.elixir,
              rarity: officialSub?.rarity || bestSub.rarity,
              evo: bestSub.evoUnlocked,
              hero: bestSub.heroUnlocked,
            }
          : c
      );
      const alignedTrial = alignSpecialsToPlayer(trialRaw);
      const nextScore = scoreDeckForServerBestMatch({ cards: alignedTrial }, playerIndex);
      if (nextScore > workingScore) {
        workingCards = alignedTrial;
        workingScore = nextScore;
      } else {
        break;
      }
    }

    const builtCards = buildValidatedDeckCards(workingCards, indexes);
    const playerHasAnySpecial = playerIndex.ownedList.some(
      (c) => Boolean(c.evoUnlocked || c.heroUnlocked)
    );
    if (playerHasAnySpecial && !builtCards.some((c) => Boolean(c?.evo || c?.hero))) continue;
    const finalScore = scoreDeckForServerBestMatch({ cards: builtCards }, playerIndex);
    if (finalScore <= topRealScore && finalScore < 100) continue;

    const fullSig = builtCards
      .map((c) => `${Number(c.id || 0)}:${c.evo ? 1 : 0}:${c.hero ? 1 : 0}`)
      .sort()
      .join('|');
    if (seenAdaptedSigs.has(fullSig)) continue;
    seenAdaptedSigs.add(fullSig);

    const titles = buildBilingualDeckTitle(builtCards);
    const avgElixir = (
      builtCards.reduce((s, c) => s + (c.elixir || 3), 0) / Math.max(1, builtCards.length)
    ).toFixed(1);
    const variantKey = buildDeckVariantKey(builtCards);

    results.push({
      id: `rh-best100-${variantKey}`,
      sig: builtCards.map((c) => c.id).sort((a, b) => a - b).join(':'),
      arenaNum: baseDeck.arenaNum || 24,
      avgTrophies: baseDeck.avgTrophies || 9000,
      title: titles.title,
      titleEn: titles.titleEn,
      baseMetaTitle: baseDeck.title,
      baseMetaTitleEn: baseDeck.titleEn,
      winRate: baseDeck.winRate || 54.0,
      useRate: baseDeck.useRate || 1.0,
      uses: baseDeck.uses || 5,
      matchesCount: baseDeck.matchesCount || String(baseDeck.uses || 5),
      avgElixir,
      source: baseDeck.source || 'live-api',
      isPersonalized100: true,
      personalizedScore: finalScore,
      cards: builtCards,
    });
  }

  return results;
}

function scoreDeckForServerBestMatch(deck, pIndex) {
  if (!pIndex || !Array.isArray(deck?.cards) || deck.cards.length === 0) return 0;
  let ownedCount = 0;
  let levelSum = 0;
  let evoNeeded = 0;
  let evoOwned = 0;
  let heroNeeded = 0;
  let heroOwned = 0;
  deck.cards.forEach((c) => {
    const entry =
      (c?.id && pIndex.byId.get(Number(c.id))) ||
      pIndex.byName.get(String(c?.nameEn || c?.name || '').trim().toLowerCase());
    if (entry) {
      ownedCount += 1;
      levelSum += entry.displayLevel;
    }
    if (c?.evo && evoNeeded < 2) {
      evoNeeded += 1;
      if (entry?.evoUnlocked) evoOwned += 1;
    } else if (c?.hero && heroNeeded < 1) {
      heroNeeded += 1;
      if (entry?.heroUnlocked) heroOwned += 1;
    }
  });
  const ownershipRatio = ownedCount / Math.max(1, deck.cards.length);
  const avgLevelNum = ownedCount > 0 ? levelSum / ownedCount : 0;
  const levelRatio = Math.min(1, avgLevelNum / pIndex.topBenchmark);
  const specialNeeded = evoNeeded + heroNeeded;
  const specialOwned = evoOwned + heroOwned;
  const specialRatio = specialNeeded > 0 ? specialOwned / specialNeeded : 1;
  return Math.max(
    0,
    Math.min(100, Math.round(ownershipRatio * 35 + levelRatio * 35 + specialRatio * 30))
  );
}

function sortMetaDecksList(decks, sortMode = 'popular', playerIndex = null) {
  const mode = String(sortMode || 'popular').trim().toLowerCase();
  const list = Array.isArray(decks) ? [...decks] : [];
  if (mode === 'bestforme' && playerIndex) {
    const scored = list.map((d) => {
      let lvlSum = 0;
      let ownedCnt = 0;
      (d?.cards || []).forEach((c) => {
        const entry =
          (c?.id && playerIndex.byId.get(Number(c.id))) ||
          playerIndex.byName.get(String(c?.nameEn || c?.name || '').trim().toLowerCase());
        if (entry) {
          ownedCnt += 1;
          lvlSum += entry.displayLevel;
        }
      });
      const avgLvlRatio = ownedCnt > 0 ? Math.min(1, (lvlSum / ownedCnt) / playerIndex.topBenchmark) : 0;
      return {
        deck: d,
        compat: scoreDeckForServerBestMatch(d, playerIndex),
        avgLvlRatio,
      };
    });
    scored.sort((a, b) => {
      if (b.compat !== a.compat) return b.compat - a.compat;
      const ua = Number(a.deck?.uses || 0);
      const ub = Number(b.deck?.uses || 0);
      const wa = Number(a.deck?.winRate) || 0;
      const wb = Number(b.deck?.winRate) || 0;
      if (Math.abs(wb - wa) > 0.25) return wb - wa;
      if (ub !== ua) return ub - ua;
      return b.avgLvlRatio - a.avgLvlRatio;
    });
    return scored.map((s) => s.deck);
  }
  list.sort((a, b) => {
    const aLive = a?.source === 'live-api' ? 1 : 0;
    const bLive = b?.source === 'live-api' ? 1 : 0;
    if (mode === 'latest') {
      if (aLive !== bLive) return bLive - aLive;
      const ta = Date.parse(a?.lastSeenAt || '') || 0;
      const tb = Date.parse(b?.lastSeenAt || '') || 0;
      if (tb !== ta) return tb - ta;
      return (b?.uses || 0) - (a?.uses || 0);
    }
    if (mode === 'winrate') {
      const aReliable = Number(a?.uses || 0) >= 4 ? 1 : 0;
      const bReliable = Number(b?.uses || 0) >= 4 ? 1 : 0;
      if (aReliable !== bReliable) return bReliable - aReliable;
      const diff = (Number(b?.winRate) || 0) - (Number(a?.winRate) || 0);
      if (Math.abs(diff) > 0.05) return diff;
      return (b?.uses || 0) - (a?.uses || 0);
    }
    // popular (default)
    if (aLive !== bLive) return bLive - aLive;
    const ua = Number(a?.uses || 0);
    const ub = Number(b?.uses || 0);
    if (ub !== ua) return ub - ua;
    return (Number(b?.winRate) || 0) - (Number(a?.winRate) || 0);
  });
  return list;
}

let metaRegionCursor = 0;
const ROTATING_META_COUNTRIES = [
  'US', 'DE', 'BR', 'FR', 'ES', 'GB', 'JP', 'KR',
  'TR', 'MX', 'IT', 'NL', 'PL', 'ID', 'IN', 'AR',
];

function buildLivePoolDecks(indexes, { competitiveOnly = true } = {}) {
  const pool = readStore('meta_decks_pool', META_POOL_FILE, []);
  const nowMs = Date.now();
  const validPool = Array.isArray(pool)
    ? pool.filter(
        (p) =>
          p &&
          p.sig &&
          !isStaleMetaPoolEntry(p, nowMs) &&
          ((Array.isArray(p.cardIds) && p.cardIds.length === 8) ||
            (Array.isArray(p.cards) && p.cards.length === 8))
      )
    : [];
  const MIN_META_USES = 4;
  let establishedPool = validPool.filter((p) => getDecayedMetaUses(p, nowMs) >= MIN_META_USES);
  if (establishedPool.length < 24) {
    const twoPlus = validPool.filter((p) => getDecayedMetaUses(p, nowMs) >= 2);
    if (twoPlus.length > establishedPool.length) establishedPool = twoPlus;
  }
  if (establishedPool.length === 0) {
    establishedPool = validPool;
  }
  establishedPool.sort((a, b) => getDecayedMetaUses(b, nowMs) - getDecayedMetaUses(a, nowMs));
  const totalUses = Math.max(
    1,
    establishedPool.reduce((s, d) => s + Math.max(0.5, getDecayedMetaUses(d, nowMs)), 0)
  );
  const allLiveDecks = establishedPool.map((entry) => poolEntryToApiDeck(entry, totalUses, indexes));
  if (!competitiveOnly) {
    return { decks: allLiveDecks };
  }
  const competitiveLive = allLiveDecks.filter(
    (d) =>
      Number(d.arenaNum || 0) >= 15 &&
      Array.isArray(d.cards) &&
      d.cards.some((c) => Boolean(c?.evo || c?.hero))
  );
  return { decks: competitiveLive.length >= 12 ? competitiveLive : allLiveDecks };
}

async function computeLiveMetaDecksFromApi(apiKey) {
  await ensureOfficialCardsCache(apiKey);
  const indexes = getOfficialCardIndexes();
  const curatedAll = ARENA_FALLBACK_PRESETS.slice()
    .reverse()
    .filter((p) => Number(p.maxArena || 0) >= 16)
    .map((p, idx) => hydrateCuratedDeckItem(p, p.maxArena, idx))
    .filter((d) => Array.isArray(d.cards) && d.cards.some((c) => Boolean(c?.evo || c?.hero)));

  const readMergedPoolResponse = (liveBattleCount = 0, forceCuratedSource = false) => {
    const { decks: liveDecks } = buildLivePoolDecks(indexes, { competitiveOnly: true });
    const seenSigs = new Set(liveDecks.map((d) => d.sig));
    const merged = [...liveDecks];
    curatedAll.forEach((fallbackDeck) => {
      const sig = fallbackDeck.cards.map((c) => c.id).sort((a, b) => a - b).join(':');
      if (!seenSigs.has(sig)) {
        seenSigs.add(sig);
        merged.push(fallbackDeck);
      }
    });
    return {
      ts: Date.now(),
      decks: merged,
      source: !forceCuratedSource && liveDecks.length > 0 ? 'live-api' : 'curated-fallback',
      liveBattleCount,
      updatedAt: new Date().toISOString(),
    };
  };

  if (!apiKey) {
    return readMergedPoolResponse(0, true);
  }

  let sampleTags = [];
  const pickRandomTags = (items = [], maxTake = 16) => {
    const tags = (Array.isArray(items) ? items : []).map((p) => p?.tag).filter(Boolean);
    return [...tags].sort(() => Math.random() - 0.5).slice(0, maxTake);
  };
  const collectTagsFromLocation = async (locId, maxTake, fetchLimit = 50) => {
    let lbRes = await fetchFromSupercell(`/locations/${locId}/pathoflegend/players?limit=${fetchLimit}`, apiKey);
    if (lbRes.status !== 200 || !Array.isArray(lbRes.data?.items) || lbRes.data.items.length === 0) {
      lbRes = await fetchFromSupercell(`/locations/${locId}/rankings/players?limit=${fetchLimit}`, apiKey);
    }
    if (lbRes.status === 200 && Array.isArray(lbRes.data?.items)) {
      return pickRandomTags(lbRes.data.items, maxTake);
    }
    return [];
  };

  const globalLbCached = getTimedCache(leaderboardCache, 'player:global', LEADERBOARD_CACHE_TTL_MS);
  if (Array.isArray(globalLbCached?.items) && globalLbCached.items.length >= 30) {
    sampleTags.push(...pickRandomTags(globalLbCached.items, 20));
  } else {
    sampleTags.push(...(await collectTagsFromLocation('global', 20, 120)));
  }

  // Önbellekteki diğer bölgesel liderlik tablolarından da oyuncu tag'lerini dahil et (sıfır ekstra API maliyeti)
  for (const [cacheKey, cacheEntry] of leaderboardCache.entries()) {
    if (
      typeof cacheKey === 'string' &&
      cacheKey.startsWith('player:') &&
      cacheKey !== 'player:global' &&
      Array.isArray(cacheEntry?.data?.items) &&
      cacheEntry.data.items.length > 0
    ) {
      sampleTags.push(...pickRandomTags(cacheEntry.data.items, 3));
    }
  }

  // Dönüşümlü (rotating) bölge taraması ile her turda farklı ülkelerden oyuncu topla (rate limit korumalı)
  try {
    const locations = await getOfficialLocations(apiKey);
    const countryLocMap = new Map();
    locations.forEach((l) => {
      const cc = String(l?.countryCode || '').toUpperCase();
      if (ROTATING_META_COUNTRIES.includes(cc) && !countryLocMap.has(cc)) {
        countryLocMap.set(cc, String(l.id));
      }
    });
    const orderedIds = ROTATING_META_COUNTRIES.map((cc) => countryLocMap.get(cc)).filter(Boolean);
    if (orderedIds.length > 0) {
      const picked = [];
      for (let i = 0; i < Math.min(6, orderedIds.length); i += 1) {
        picked.push(orderedIds[(metaRegionCursor + i) % orderedIds.length]);
      }
      metaRegionCursor = (metaRegionCursor + 6) % orderedIds.length;
      const regTags = await Promise.all(picked.map((rid) => collectTagsFromLocation(rid, 4, 50)));
      regTags.forEach((arr) => sampleTags.push(...arr));
    }
  } catch (e) { logServerNonFatal('server', e); }

  sampleTags = Array.from(new Set(sampleTags)).slice(0, 44);

  // Eğer sezon sıfırlaması vb. nedeniyle canlı liderlik tabloları boş dönerse en son sezon sıralaması + en iyi klan üyelerinden yedek tag topla
  if (sampleTags.length < 12) {
    try {
      const seasonsRes = await fetchFromSupercell('/locations/global/seasons', apiKey);
      const seasonsList = Array.isArray(seasonsRes?.data?.items) ? seasonsRes.data.items : [];
      const latestSeason = seasonsList[seasonsList.length - 1]?.id;
      if (latestSeason) {
        const sRank = await fetchFromSupercell(
          `/locations/global/seasons/${encodeURIComponent(latestSeason)}/rankings/players?limit=60`,
          apiKey
        );
        if (sRank.status === 200 && Array.isArray(sRank.data?.items)) {
          sampleTags.push(...pickRandomTags(sRank.data.items, 24));
        }
      }
      if (sampleTags.length < 16) {
        const clansRes = await fetchFromSupercell('/clans?minMembers=45&minScore=80000&limit=8', apiKey);
        const clans = Array.isArray(clansRes?.data?.items) ? clansRes.data.items : [];
        for (const cl of clans.slice(0, 3)) {
          if (!cl?.tag) continue;
          const mRes = await fetchFromSupercell(`/clans/${encodeURIComponent(cl.tag)}/members?limit=25`, apiKey);
          if (mRes.status === 200 && Array.isArray(mRes.data?.items)) {
            sampleTags.push(...pickRandomTags(mRes.data.items, 10));
          }
        }
      }
      sampleTags = Array.from(new Set(sampleTags)).slice(0, 44);
    } catch (e) { logServerNonFatal('server', e); }
  }

  const collectedBattles = [];
  for (let i = 0; i < sampleTags.length; i += 4) {
    const batch = sampleTags.slice(i, i + 4);
    const logs = await Promise.all(
      batch.map((tag) =>
        fetchFromSupercell(`/players/${encodeURIComponent(tag)}/battlelog`, apiKey, { maxRetries: 1 })
          .catch(() => ({ status: 0, data: [] }))
      )
    );
    logs.forEach((res) => {
      if (res?.status === 200 && Array.isArray(res.data)) {
        collectedBattles.push(...res.data);
      }
    });
    if (i + 4 < sampleTags.length) {
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  harvestBattlesIntoMetaPool(collectedBattles, indexes);
  return readMergedPoolResponse(collectedBattles.length, false);
}

async function getMetaDecksData(apiKey, forceRefresh = false) {
  if (
    !forceRefresh &&
    cachedMetaEngine &&
    Array.isArray(cachedMetaEngine.decks) &&
    cachedMetaEngine.decks.length > 0 &&
    Date.now() - cachedMetaEngine.ts < META_ENGINE_TTL_MS
  ) {
    return cachedMetaEngine;
  }
  if (!metaEngineInFlight) {
    metaEngineInFlight = computeLiveMetaDecksFromApi(apiKey)
      .then((res) => {
        cachedMetaEngine = res;
        return res;
      })
      .finally(() => {
        metaEngineInFlight = null;
      });
  }
  return metaEngineInFlight;
}

const GUEST_VOTER_ID_RE = /^v-[a-z0-9]{10,28}$/;

function isValidGuestVoterId(id) {
  return typeof id === 'string' && GUEST_VOTER_ID_RE.test(id.trim());
}

function mergeGuestDeckRatings(guestVoterId, userId) {
  const cleanGuest = String(guestVoterId || '').trim();
  const cleanUser = String(userId || '').trim();
  if (
    !isValidGuestVoterId(cleanGuest) ||
    !cleanUser ||
    cleanUser === cleanGuest ||
    cleanUser.startsWith('v-')
  ) {
    return;
  }
  const store = { ...readStore('deck_ratings', DECK_RATINGS_FILE, {}) };
  let changed = false;
  Object.keys(store).forEach((deckId) => {
    const rec = store[deckId];
    if (rec?.votes && Object.prototype.hasOwnProperty.call(rec.votes, cleanGuest)) {
      const nextVotes = { ...rec.votes };
      const guestStars = Number(nextVotes[cleanGuest]);
      // Çakışma kuralı: Hesapta bu deste için zaten oy varsa mevcut oyu ezme
      if (
        !Object.prototype.hasOwnProperty.call(nextVotes, cleanUser) &&
        Number.isInteger(guestStars) &&
        guestStars >= 1 &&
        guestStars <= 5
      ) {
        nextVotes[cleanUser] = guestStars;
      }
      // Aktarılan veya çakışan misafir kaydını temizle (çift sayımı önle)
      delete nextVotes[cleanGuest];
      if (Object.keys(nextVotes).length === 0) {
        delete store[deckId];
      } else {
        store[deckId] = { ...rec, votes: nextVotes };
      }
      changed = true;
    }
  });
  if (changed) {
    writeStore('deck_ratings', DECK_RATINGS_FILE, store);
  }
}

function summarizeDeckRatings(voterKey) {
  const store = readStore('deck_ratings', DECK_RATINGS_FILE, {});
  const summaries = {};
  const topRated = [];
  Object.entries(store).forEach(([deckId, record]) => {
    const votesObj = record?.votes || {};
    const values = Object.values(votesObj).filter((v) => v >= 1 && v <= 5);
    const voteCount = values.length;
    if (voteCount === 0) return;
    const sum = values.reduce((a, b) => a + b, 0);
    const avgRating = Number((sum / voteCount).toFixed(1));
    const userVote = voterKey && votesObj[voterKey] ? votesObj[voterKey] : 0;
    summaries[deckId] = { avgRating, voteCount, userVote };
    if (record.deck) {
      topRated.push({
        ...record.deck,
        id: deckId,
        avgRating,
        voteCount,
        userVote,
        scoreRank: avgRating * 100 + Math.min(voteCount, 25) * 3,
      });
    }
  });
  topRated.sort((a, b) => b.scoreRank - a.scoreRank || b.voteCount - a.voteCount);
  return { summaries, topRated };
}

const server = http.createServer(async (req, res) => {
  const { allowedOrigin } = resolveAllowedCorsOrigin(req);
  res.setHeader('Vary', 'Origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, x-cr-api-key, Authorization, X-Voter-Id, Accept, Origin'
  );

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, `http://localhost:${PORT}`);
  const customKey = SUPERCELL_API_KEY;

  // RESMİ ROYALE HUB LOGOSU (/logo.png)
  if ((url.pathname === '/logo.png' || url.pathname === '/public/logo.png') && (req.method === 'GET' || req.method === 'HEAD')) {
    try {
      const targetLogoPath = fs.existsSync(LOGO_FILE)
        ? LOGO_FILE
        : fs.existsSync(LOGO_FALLBACK_FILE)
        ? LOGO_FALLBACK_FILE
        : null;
      if (targetLogoPath) {
        const logoBuf = fs.readFileSync(targetLogoPath);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': logoBuf.length,
          'Cache-Control': 'public, max-age=86400',
        });
        return res.end(req.method === 'HEAD' ? undefined : logoBuf);
      }
    } catch (e) {
      logServerNonFatal('server-logo', e);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Logo not found');
  }

  // ADMOB APP-ADS.TXT DOĞRULAMA DOSYASI (/app-ads.txt)
  if (url.pathname === '/app-ads.txt' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('google.com, pub-6421723376459308, DIRECT, f08c47fec0942fa0\n');
  }

  // GİZLİLİK POLİTİKASI SAYFASI (/privacy)
  if (url.pathname === '/privacy' || url.pathname === '/privacy-policy') {
    try {
      if (fs.existsSync(PRIVACY_FILE)) {
        const html = fs.readFileSync(PRIVACY_FILE, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
    } catch (e) { logServerNonFatal('server', e); }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Royale HUB: Decks & Stats Privacy Policy');
  }

  // KULLANIM KOŞULLARI SAYFASI (/terms)
  if (url.pathname === '/terms' || url.pathname === '/terms-of-use') {
    const termsHtml = `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Royale HUB: Decks &amp; Stats — Kullanım Koşulları / Terms of Use</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0B0F19; color: #E2E8F0; line-height: 1.6; padding: 28px 16px; }
    .wrap { max-width: 780px; margin: 0 auto; background: #131A2A; border: 1px solid rgba(148,163,184,0.22); border-radius: 16px; padding: 28px 24px; }
    h1 { color: #FBBF24; margin-top: 0; font-size: 22px; }
    h2 { color: #F8FAFC; font-size: 16px; margin-top: 22px; border-bottom: 1px solid rgba(148,163,184,0.16); padding-bottom: 6px; }
    p, li { color: #CBD5E1; font-size: 14px; }
    a { color: #38BDF8; }
    .muted { color: #94A3B8; font-size: 12px; }
    .badge { display: inline-block; background: rgba(251,191,36,0.14); color: #FDE047; border: 1px solid rgba(251,191,36,0.35); border-radius: 999px; padding: 3px 10px; font-size: 11px; font-weight: 700; margin-bottom: 10px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="badge">ROYALE HUB • LEGAL</div>
    <h1>Kullanım Koşulları / Terms of Use</h1>
    <p class="muted">Son güncelleme / Last updated: 2026 • Paket / Package: com.royalehub.decksstats</p>

    <h2>🇹🇷 Türkçe Özet</h2>
    <ul>
      <li><strong>Topluluk &amp; Uygulama Kuralları:</strong> Küresel Sohbet ve Desteni Paylaş bölümlerinde hakaret, spam, dolandırıcılık bağlantıları veya uygunsuz içerik yasaktır; ihlal eden hesaplar yönetici veya otomatik filtrelerce engellenebilir.</li>
      <li><strong>Supercell Hayran İçeriği Politikası:</strong> Bu içerik Supercell tarafından onaylanmamış, desteklenmemiş veya özel olarak onay verilmemiştir ve Supercell bundan sorumlu değildir. Daha fazla bilgi için <a href="https://supercell.com/en/fan-content-policy/tr/" target="_blank" rel="noopener">Supercell Hayran İçeriği Politikası</a> sayfasını inceleyin.</li>
      <li><strong>RoyaleHub Pro Abonelikleri:</strong> Aylık ve yıllık RoyaleHub Pro abonelikleri dönem sonunda Google Play üzerinden otomatik olarak yenilenir. Aboneliğinizi dilediğiniz zaman <a href="https://play.google.com/store/account/subscriptions?package=com.royalehub.decksstats" target="_blank" rel="noopener">Google Play Abonelikler</a> ekranından iptal edebilir veya yönetebilirsiniz.</li>
      <li><strong>Reklamlar &amp; Veri Güvenliği:</strong> Ücretsiz planda Google AdMob reklamları gösterilir ve rızanız GDPR/UMP çerçevesinde yönetilir. Gizlilik detayları için <a href="/privacy">/privacy</a>, hesap silme talebi için <a href="/delete-account">/delete-account</a> sayfasını ziyaret edebilirsiniz.</li>
      <li><strong>İletişim:</strong> <a href="mailto:tahakablann@gmail.com">tahakablann@gmail.com</a></li>
    </ul>

    <h2>🇺🇸 English Terms of Use</h2>
    <ul>
      <li><strong>Community Conduct:</strong> Harassment, hate speech, spam links, or abusive content in Global Chat or Deck Share is prohibited and may lead to content removal or account suspension.</li>
      <li><strong>Supercell Fan Content Policy:</strong> This material is unofficial and is not endorsed by Supercell. For more information see <a href="https://supercell.com/en/fan-content-policy/" target="_blank" rel="noopener">Supercell's Fan Content Policy</a>.</li>
      <li><strong>RoyaleHub Pro Subscriptions:</strong> Monthly and yearly RoyaleHub Pro plans auto-renew through Google Play unless cancelled before the end of the current billing period. You can manage or cancel anytime at <a href="https://play.google.com/store/account/subscriptions?package=com.royalehub.decksstats" target="_blank" rel="noopener">Google Play Subscriptions</a>.</li>
      <li><strong>Advertising &amp; Privacy:</strong> Ad-supported access uses Google AdMob with GDPR/UMP consent controls available inside the app. Review our <a href="/privacy">Privacy Policy</a> or request account deletion at <a href="/delete-account">/delete-account</a>.</li>
      <li><strong>Contact:</strong> <a href="mailto:tahakablann@gmail.com">tahakablann@gmail.com</a></li>
    </ul>
  </div>
</body>
</html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(termsHtml);
  }

  // AKILLI HABER PAYLAŞIM & UYGULAMA İNDİRME HUNİSİ (/share/news/:id)
  if (req.method === 'GET' && url.pathname.startsWith('/share/news/')) {
    const rawId = url.pathname.slice('/share/news/'.length).replace(/\/+$/, '');
    let newsId = rawId;
    try {
      newsId = decodeURIComponent(rawId);
    } catch (e) {
      logServerNonFatal('share-news-decode', e);
    }
    const escapeHtml = (str) =>
      String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const trimAtBoundary = (text, maxLen) => {
      const clean = String(text || '').replace(/\s+/g, ' ').trim();
      if (!clean || clean.length <= maxLen) return clean;
      const slice = clean.slice(0, maxLen);
      const sentEnd = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
      if (sentEnd >= Math.floor(maxLen * 0.45)) {
        return slice.slice(0, sentEnd + 1).trim();
      }
      const wordEnd = slice.lastIndexOf(' ');
      return (wordEnd > 40 ? slice.slice(0, wordEnd) : slice).trim() + '...';
    };

    const buildCleanTeaserParagraphs = (rawBody, rawSummary, titleStr) => {
      const src = String(rawBody || rawSummary || '').trim();
      if (!src) return [];
      const titleLower = String(titleStr || '').trim().toLowerCase();
      const blocks = src
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter((p) => p && p.toLowerCase() !== titleLower);
      const picked = [];
      let totalChars = 0;
      for (const blk of blocks) {
        if (picked.length >= 3 || totalChars >= 460) break;
        const remaining = 520 - totalChars;
        const cleanBlk = blk.length > remaining ? trimAtBoundary(blk, remaining) : blk;
        picked.push(cleanBlk);
        totalChars += cleanBlk.length;
      }
      if (picked.length === 0 && rawSummary) {
        picked.push(trimAtBoundary(rawSummary, 340));
      }
      return picked;
    };

    const storedNews = readStore('remote_news', NEWS_FILE, []);
    const seedNews = readJsonFile(path.join(__dirname, 'news-seed.json'), []);
    const allCandidates = [
      ...(Array.isArray(storedNews) ? storedNews : []),
      ...(Array.isArray(seedNews) ? seedNews : []),
      ...DEFAULT_NEWS_ITEMS,
    ];
    const found = allCandidates.find((n) => n && String(n.id) === String(newsId)) || null;

    const queryLang = String(url.searchParams.get('lang') || '').trim().toLowerCase();
    const acceptLang = String(req.headers['accept-language'] || '').toLowerCase();
    const useTr = queryLang ? queryLang === 'tr' : acceptLang.startsWith('tr') || !queryLang;

    const rawItemTitle = found
      ? (useTr ? found.translations?.tr?.title || found.title : found.titleEn || found.title)
      : useTr
      ? 'Royale HUB — Güncel Clash Royale Haberleri & Meta'
      : 'Royale HUB — Clash Royale News & Meta Tracker';
    const rawItemSummary = found
      ? (useTr
          ? found.translations?.tr?.summary || found.summary
          : found.summaryEn || found.summary)
      : useTr
      ? 'En güncel Clash Royale denge değişiklikleri, sezon haberleri ve topluluk desteleri Royale HUB uygulamasında!'
      : 'Live Clash Royale balance updates, season news, and personalized meta decks inside Royale HUB!';
    const rawItemBody = found
      ? (useTr
          ? found.translations?.tr?.fullContent || found.fullContent || rawItemSummary
          : found.fullContentEn || found.fullContent || rawItemSummary)
      : rawItemSummary;
    const shareLangCode = useTr ? 'tr' : 'en';
    const itemTitle = polishNewsTranslation(rawItemTitle, shareLangCode);
    const itemSummary = formatNewsStatSpacing(polishNewsTranslation(rawItemSummary, shareLangCode));
    const itemBody = formatNewsStatSpacing(polishNewsTranslation(rawItemBody, shareLangCode));
    const itemTag = found
      ? (useTr ? found.tag : found.tagEn || found.tag)
      : '📰 ROYALE HUB';
    const itemImage =
      found?.imageUrl && /^https?:\/\//i.test(found.imageUrl) ? found.imageUrl : '';
    let formattedDate = '';
    if (found?.publishedAt) {
      try {
        const dt = new Date(found.publishedAt);
        if (!Number.isNaN(dt.getTime())) {
          formattedDate = dt.toLocaleString(useTr ? 'tr-TR' : 'en-US', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
            weekday: 'long',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });
        }
      } catch (e) {
        logServerNonFatal('share-news-date', e);
      }
    }

    const buildCleanOgDescription = (rawSum, rawBody, titleStr, isTr) => {
      const candidates = [
        String(rawSum || '').trim(),
        ...String(rawBody || '')
          .split(/\n{2,}/)
          .map((p) => p.replace(/\s+/g, ' ').trim())
          .filter(Boolean),
      ];
      for (const cand of candidates) {
        if (!cand || cand.toLowerCase() === String(titleStr || '').trim().toLowerCase()) continue;
        // Skip stat-chain or header-only lines when looking for a crisp narrative sentence
        const looksLikeStatMash =
          (cand.match(/→/g) || []).length >= 2 ||
          /^(Denge Güncellemesi|Balance Update|NERFS|BUFFS|REWORKS|ZAYIFLATMALAR|GÜÇLENDİRMELER)/i.test(cand);
        if (looksLikeStatMash) continue;
        const sentMatch = cand.match(/^(.{35,175}?[.!?])(?:\s|$)/);
        if (sentMatch && sentMatch[1]) {
          return sentMatch[1].trim();
        }
        if (cand.length >= 35 && cand.length <= 175) {
          return cand;
        }
      }
      return isTr
        ? `${titleStr} — Güncel detaylar, kart değişiklikleri ve meta desteleri Royale HUB'da.`
        : `${titleStr} — Full patch details, card changes & meta decks in Royale HUB.`;
    };

    const teaserParagraphs = buildCleanTeaserParagraphs(itemBody, itemSummary, itemTitle);
    const ogDesc = buildCleanOgDescription(itemSummary, itemBody, itemTitle, useTr);
    const safeId = encodeURIComponent(newsId || '');
    const shareCanonicalUrl = `https://royale-hub-api.onrender.com/share/news/${safeId}`;
    const playUrl = `https://play.google.com/store/apps/details?id=${encodeURIComponent(ANDROID_APP_PACKAGE)}`;
    const marketUrl = `market://details?id=${encodeURIComponent(ANDROID_APP_PACKAGE)}`;
    const articleFallbackUrl = playUrl;
    const deepLink = `royalehub://news/${safeId}`;
    const androidIntentUrl = `intent://news/${safeId}#Intent;scheme=royalehub;package=${encodeURIComponent(ANDROID_APP_PACKAGE)};S.browser_fallback_url=${encodeURIComponent(playUrl)};end`;

    const stickySub = useTr
      ? 'Ücretsiz İndir • Canlı Meta & Deste Analizi'
      : 'Free Download • Live Meta & Deck Analysis';
    const stickyCta = useTr ? 'Uygulamayı İndir' : 'Download App';
    const teaserCta = useTr
      ? "Haberin Devamını & Yeni Meta Destelerini Royale HUB'da Gör"
      : 'Read Full Article & New Meta Decks in Royale HUB';
    const whyHeading = useTr ? 'Neden Royale HUB?' : 'Why Royale HUB?';
    const featureCards = useTr
      ? [
          {
            icon: '🎯',
            title: 'Hesabına Özel Deste Uyumu',
            desc: 'Kart seviyene ve evrimlerine göre sana en uygun meta destesini bul.',
          },
          {
            icon: '⚔️',
            title: 'Tek Tıkla Oyuna Kopyala',
            desc: "Beğendiğin desteyi saniyeler içinde Clash Royale'e aktar.",
          },
          {
            icon: '📊',
            title: 'Form, Tilt & Kabus Eşleşme Analizi',
            desc: 'Hangi kartlara karşı kaybettiğini ve kupa trendini gör.',
          },
          {
            icon: '🔔',
            title: 'Anlık Denge & Sezon Haberleri',
            desc: 'Yeni güncellemeleri ve meta değişimlerini ilk sen öğren.',
          },
        ]
      : [
          {
            icon: '🎯',
            title: 'Personalized Deck Compatibility',
            desc: 'Find top meta decks matched to your card levels and evolutions.',
          },
          {
            icon: '⚔️',
            title: 'One-Tap Copy to Game',
            desc: 'Send any winning deck directly into Clash Royale in seconds.',
          },
          {
            icon: '📊',
            title: 'Form, Tilt & Nemesis Analysis',
            desc: 'Spot which cards counter you most and track your trophy trend.',
          },
          {
            icon: '🔔',
            title: 'Instant Balance & Season Alerts',
            desc: 'Be first to catch balance updates and seasonal meta shifts.',
          },
        ];
    const playStoreBtnLabel = useTr
      ? "Google Play'den İndir (Royale HUB)"
      : 'Download on Google Play (Royale HUB)';
    const sourceLabel = found?.isAdmin
      ? useTr
        ? 'Kaynak: Royale HUB Yönetici Duyurusu'
        : 'Source: Royale HUB Admin Announcement'
      : useTr
      ? 'Kaynak: Clash Royale Resmi Duyurusu'
      : 'Source: Clash Royale Official Announcement';

    const html = `<!DOCTYPE html>
<html lang="${useTr ? 'tr' : 'en'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(itemTitle)} | Royale HUB</title>
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="Royale HUB: Decks & Stats" />
  <meta property="og:url" content="${escapeHtml(shareCanonicalUrl)}" />
  <meta property="og:title" content="${escapeHtml(itemTitle)}" />
  <meta property="og:description" content="${escapeHtml(ogDesc)}" />
  ${itemImage ? `<meta property="og:image" content="${escapeHtml(itemImage)}" />` : ''}
  <meta name="twitter:card" content="${itemImage ? 'summary_large_image' : 'summary'}" />
  <meta name="twitter:title" content="${escapeHtml(itemTitle)}" />
  <meta name="twitter:description" content="${escapeHtml(ogDesc)}" />
  ${itemImage ? `<meta name="twitter:image" content="${escapeHtml(itemImage)}" />` : ''}
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top, #18223D 0%, #0B1120 55%, #060911 100%);
      color: #F8FAFC;
      min-height: 100vh;
      padding-bottom: 40px;
    }
    .sticky-bar {
      position: sticky;
      top: 0;
      z-index: 100;
      background: rgba(11, 17, 32, 0.94);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border-bottom: 1px solid rgba(255, 184, 0, 0.35);
      padding: 10px 14px;
      display: flex;
      justify-content: center;
    }
    .sticky-inner {
      width: 100%;
      max-width: 600px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .sticky-brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .brand-meta { min-width: 0; }
    .brand-name { font-size: 14px; font-weight: 900; color: #FFFFFF; letter-spacing: 0.4px; }
    .brand-name span { color: #FFB800; }
    .brand-sub {
      font-size: 10.5px;
      font-weight: 700;
      color: #38BDF8;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sticky-btn {
      background: linear-gradient(135deg, #FFB800, #F59E0B);
      color: #0B1120;
      text-decoration: none;
      font-size: 12px;
      font-weight: 900;
      padding: 9px 13px;
      border-radius: 10px;
      white-space: nowrap;
      flex-shrink: 0;
      box-shadow: 0 4px 14px rgba(255, 184, 0, 0.28);
    }
    .main-wrap {
      width: 100%;
      max-width: 600px;
      margin: 16px auto 0;
      padding: 0 14px;
    }
    .card {
      background: #131A2A;
      border: 1px solid rgba(255, 184, 0, 0.28);
      border-radius: 20px;
      overflow: hidden;
      box-shadow: 0 18px 42px rgba(0, 0, 0, 0.52);
    }
    .cover { width: 100%; max-height: 250px; object-fit: cover; display: block; background: #0B1120; }
    .body { padding: 18px; }
    .tag {
      display: inline-block;
      background: rgba(255, 184, 0, 0.16);
      border: 1px solid rgba(255, 184, 0, 0.55);
      color: #FDE047;
      border-radius: 999px;
      padding: 4px 11px;
      font-size: 11px;
      font-weight: 900;
      margin-bottom: 8px;
    }
    .date { color: #94A3B8; font-size: 12px; font-weight: 700; margin-bottom: 10px; }
    h1 { font-size: 22px; line-height: 1.3; font-weight: 900; margin-bottom: 12px; color: #FFFFFF; }
    .teaser-wrap { position: relative; margin-bottom: 14px; }
    .teaser-box {
      position: relative;
      max-height: 220px;
      overflow: hidden;
    }
    .teaser-p {
      color: #CBD5E1;
      font-size: 14.5px;
      line-height: 1.65;
      margin-bottom: 12px;
      white-space: pre-line;
    }
    .teaser-fade {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      height: 115px;
      background: linear-gradient(to bottom, rgba(19, 26, 42, 0) 0%, rgba(19, 26, 42, 0.88) 62%, #131A2A 100%);
      pointer-events: none;
    }
    .teaser-cta-wrap {
      position: relative;
      margin-top: -26px;
      z-index: 4;
      text-align: center;
    }
    .btn-primary {
      display: block;
      width: 100%;
      background: linear-gradient(135deg, #FFB800 0%, #F59E0B 100%);
      color: #0B1120;
      text-decoration: none;
      font-weight: 900;
      font-size: 14.5px;
      line-height: 1.35;
      padding: 14px 16px;
      border-radius: 13px;
      text-align: center;
      box-shadow: 0 10px 24px rgba(255, 184, 0, 0.34);
    }
    .why-section {
      margin-top: 18px;
      padding-top: 16px;
      border-top: 1px solid rgba(148, 163, 184, 0.16);
    }
    .why-title {
      font-size: 13px;
      font-weight: 900;
      color: #FDE047;
      text-transform: uppercase;
      letter-spacing: 0.7px;
      margin-bottom: 10px;
    }
    .features-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
      gap: 10px;
      margin-bottom: 16px;
    }
    .feat-card {
      background: #0B1120;
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 14px;
      padding: 12px;
      display: flex;
      align-items: flex-start;
      gap: 10px;
    }
    .feat-icon {
      width: 34px;
      height: 34px;
      border-radius: 9px;
      background: rgba(255, 184, 0, 0.12);
      border: 1px solid rgba(255, 184, 0, 0.35);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
      flex-shrink: 0;
    }
    .feat-title { font-size: 12.5px; font-weight: 900; color: #F8FAFC; margin-bottom: 3px; }
    .feat-desc { font-size: 11.5px; line-height: 1.45; color: #94A3B8; }
    .btn-play-secondary {
      display: block;
      width: 100%;
      background: rgba(56, 189, 248, 0.14);
      border: 1px solid rgba(56, 189, 248, 0.5);
      color: #7DD3FC;
      text-decoration: none;
      font-weight: 900;
      font-size: 13.5px;
      padding: 12px 14px;
      border-radius: 12px;
      text-align: center;
    }
    .source { color: #64748B; font-size: 11px; margin-top: 14px; text-align: center; }
  </style>
</head>
<body>
  <div class="sticky-bar">
    <div class="sticky-inner">
      <div class="sticky-brand">
        <img src="https://royale-hub-api.onrender.com/logo.png" alt="Royale HUB" width="36" height="36" style="border-radius:10px;border:1.5px solid #f59e0b;object-fit:cover;display:block;" />
        <div class="brand-meta">
          <div class="brand-name">ROYALE <span>HUB</span></div>
          <div class="brand-sub">${escapeHtml(stickySub)}</div>
        </div>
      </div>
      <a class="sticky-btn" href="${escapeHtml(playUrl)}" onclick="return openPlayStore(event);">${escapeHtml(stickyCta)}</a>
    </div>
  </div>

  <div class="main-wrap">
    <div class="card">
      ${itemImage ? `<img class="cover" src="${escapeHtml(itemImage)}" alt="${escapeHtml(itemTitle)}" />` : ''}
      <div class="body">
        <div class="tag">${escapeHtml(itemTag)}</div>
        ${formattedDate ? `<div class="date">🕒 ${escapeHtml(formattedDate)}</div>` : ''}
        <h1>${escapeHtml(itemTitle)}</h1>

        <div class="teaser-wrap">
          <div class="teaser-box">
            ${teaserParagraphs.map((p) => `<p class="teaser-p">${escapeHtml(p)}</p>`).join('')}
            <div class="teaser-fade"></div>
          </div>
          <div class="teaser-cta-wrap">
            <a class="btn-primary" href="${escapeHtml(articleFallbackUrl)}" onclick="return openArticleSmart(event);">${escapeHtml(teaserCta)}</a>
          </div>
        </div>

        <div class="why-section">
          <div class="why-title">${escapeHtml(whyHeading)}</div>
          <div class="features-grid">
            ${featureCards
              .map(
                (fc) => `<div class="feat-card">
              <div class="feat-icon">${fc.icon}</div>
              <div>
                <div class="feat-title">${escapeHtml(fc.title)}</div>
                <div class="feat-desc">${escapeHtml(fc.desc)}</div>
              </div>
            </div>`
              )
              .join('')}
          </div>
          <a class="btn-play-secondary" href="${escapeHtml(playUrl)}" onclick="return openPlayStore(event);">${escapeHtml(playStoreBtnLabel)}</a>
        </div>

        <div class="source">${escapeHtml(sourceLabel)}</div>
      </div>
    </div>
  </div>

  <script>
    var playUrl = ${JSON.stringify(playUrl)};
    var marketUrl = ${JSON.stringify(marketUrl)};
    var deepLink = ${JSON.stringify(deepLink)};
    var androidIntentUrl = ${JSON.stringify(androidIntentUrl)};
    var articleFallbackUrl = ${JSON.stringify(articleFallbackUrl)};

    function openPlayStore(ev) {
      var isAndroid = /Android/i.test(navigator.userAgent || '');
      if (!isAndroid) {
        return true;
      }
      if (ev && ev.preventDefault) ev.preventDefault();
      var settled = false;
      var onHide = function() {
        if (document.hidden || document.visibilityState === 'hidden') {
          settled = true;
        }
      };
      document.addEventListener('visibilitychange', onHide, { once: true });
      window.addEventListener('pagehide', function() { settled = true; }, { once: true });
      try {
        window.location.href = marketUrl;
      } catch (e) {
        void e;
      }
      setTimeout(function() {
        if (!settled && document.visibilityState !== 'hidden') {
          window.location.href = playUrl;
        }
      }, 500);
      return false;
    }

    function openArticleSmart(ev) {
      var isAndroid = /Android/i.test(navigator.userAgent || '');
      if (!isAndroid) {
        return true;
      }
      if (ev && ev.preventDefault) ev.preventDefault();
      try {
        window.location.href = androidIntentUrl;
      } catch (e) {
        try {
          window.location.href = playUrl;
        } catch (err) {
          void err;
        }
      }
      return false;
    }
  </script>
</body>
</html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }

  // HESAP VE VERİ SİLME WEB SAYFASI (/delete-account — Google Play Data Deletion)
  if (url.pathname === '/delete-account' || url.pathname === '/account-delete') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(renderDeleteAccountHtml());
    }
    if (req.method === 'POST') {
      if (isRateLimited(req, 'web_delete_account', 10, 5 * 60 * 1000)) {
        res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(
          renderDeleteAccountHtml(
            'Çok fazla deneme yapıldı. Lütfen birkaç dakika sonra tekrar deneyin. / Too many attempts, try again later.',
            true
          )
        );
      }
      try {
        const rawBody = await readRawPostBody(req, { maxBytes: 20000, timeoutMs: 10000 });
        let email = '';
        let password = '';
        if (String(req.headers['content-type'] || '').includes('application/json')) {
          const parsed = JSON.parse(rawBody || '{}');
          email = String(parsed.email || '').trim().toLowerCase();
          password = String(parsed.password || '');
        } else {
          const params = new URLSearchParams(rawBody);
          email = String(params.get('email') || '').trim().toLowerCase();
          password = String(params.get('password') || '');
        }
        const users = readStore('auth_users', USERS_FILE, []);
        const found = users.find((u) => u.email === email);
        if (!found || !(await verifyPinAsync(password, found.salt, found.passwordHash))) {
          res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(
            renderDeleteAccountHtml(
              'E-posta veya şifre hatalı. / Invalid email or password.',
              true
            )
          );
        }
        await deleteUserAccountAndData(found.userId);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(
          renderDeleteAccountHtml(
            '✅ Hesabınız, oturumlarınız, sohbet mesajlarınız ve paylaştığınız desteler kalıcı olarak silindi. / Your account and associated data have been permanently deleted.',
            false
          )
        );
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(renderDeleteAccountHtml('Geçersiz istek. / Bad request.', true));
      }
    }
  }

  // BULUT SAĞLIK KONTROLÜ (/health)
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(
      JSON.stringify({
        status: 'healthy',
        service: 'Royale HUB Live API',
        version: '8.0.0',
        persistentDb: CLOUD_STORE_ENABLED ? 'cloud' : 'local',
        recoveryEncryptionReady: Boolean(RECOVERY_KEY_SEED),
        playBillingConfigured: isPlayBillingConfigured(),
        rtdnConfigured: Boolean(String(process.env.GOOGLE_PLAY_RTDN_TOKEN || '').trim()),
        uptime: process.uptime(),
        onlineCount: getOnlineUsers().length,
      })
    );
  }

  // UYGULAMA SÜRÜM / GÜNCELLEME BİLGİSİ (/api/app-version) — herkese açık, yalnızca sürüm numaraları
  if (url.pathname === '/api/app-version' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    return res.end(JSON.stringify(buildAppVersionResponse()));
  }

  // YÖNETİCİ: SÜRÜM & GÜNCELLEME KONTROLÜ (/api/admin/app-version)
  if (url.pathname === '/api/admin/app-version' && (req.method === 'POST' || req.method === 'PUT')) {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const latest = toPositiveInt(parsed?.latestVersionCode);
      const min = toPositiveInt(parsed?.minSupportedVersionCode);
      if (!latest || !min) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'INVALID_VERSION_CODE' }));
      }
      if (min > latest) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'MIN_GREATER_THAN_LATEST' }));
      }
      const next = {
        latestVersionCode: latest,
        minSupportedVersionCode: min,
        forceUpdate: parsed?.forceUpdate === true,
        updatedAt: new Date().toISOString(),
      };
      writeStore('app_version', APP_VERSION_FILE, next);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, ...buildAppVersionResponse() }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  // İLETİŞİM & DESTEK MESAJLARI (/api/support)
  if (url.pathname === '/api/support') {
    if (req.method === 'GET') {
      const adminUser = getAuthUserFromRequest(req);
      if (!adminUser?.isAdmin) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
      }
      const list = readStore('support_tickets', SUPPORT_FILE, []);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ count: list.length, items: list }));
    }
    if (req.method === 'POST') {
      if (isRateLimited(req, 'support_post', 8, 60 * 1000)) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
      }
      try {
        const parsed = await readPostBody(req);
        const messageText = String(parsed.message || '').trim().slice(0, 1000);
        if (messageText.length < 5) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'MESSAGE_TOO_SHORT' }));
        }
        const authUser = getAuthUserFromRequest(req);
        const list = [...readStore('support_tickets', SUPPORT_FILE, [])];
        const ticket = {
          id: 'SUP-' + Date.now().toString().slice(-6),
          userId: authUser?.userId || null,
          userName: authUser?.displayName || null,
          userTag: authUser?.tag || null,
          topic: String(parsed.topic || 'Genel Destek').slice(0, 60),
          contact: String(parsed.contact || '').slice(0, 120),
          playerTag: authUser?.tag
            ? String(authUser.tag).slice(0, 20)
            : String(parsed.playerTag || '').slice(0, 20),
          message: messageText,
          adminReply: null,
          repliedAt: null,
          createdAt: new Date().toISOString(),
        };
        list.unshift(ticket);
        await writeStore('support_tickets', SUPPORT_FILE, list.slice(0, 200));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: true, ticketId: ticket.id, ticket }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
      }
    }
  }

  // 0.5) KAYIT ÖNCESİ CANLI OYUNCU ÖNİZLEME (/api/auth/player-preview/:tag)
  if (url.pathname.startsWith('/api/auth/player-preview/') && req.method === 'GET') {
    const authViewer = getAuthUserFromRequest(req);
    if (isRateLimited(req, 'auth_player_preview', 45, 60 * 1000, authViewer)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    const rawTag = decodeURIComponent(url.pathname.replace('/api/auth/player-preview/', ''));
    const optTag = normalizePlayerTag(rawTag);
    if (!optTag || !isValidPlayerTagFormat(optTag)) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'INVALID_CR_TAG' }));
    }
    try {
      const scRes = await fetchFromSupercell(`/players/${encodeURIComponent(optTag)}`, customKey, { maxRetries: 1 });
      if (scRes.status === 404) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'TAG_NOT_FOUND' }));
      }
      if (scRes.status !== 200 || !scRes.data?.tag || !scRes.data?.name) {
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'SUPERCELL_UNAVAILABLE' }));
      }
      const users = readStore('auth_users', USERS_FILE, []);
      const existingByTag = findUserByTag(users, scRes.data.tag);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          alreadyRegistered: Boolean(existingByTag),
          player: {
            tag: scRes.data.tag,
            name: sanitizeChatText(scRes.data.name, 24) || scRes.data.name,
            trophies: typeof scRes.data.trophies === 'number' ? scRes.data.trophies : 0,
            clanName: scRes.data.clan?.name || null,
          },
        })
      );
    } catch (e) {
      logServerNonFatal('auth-player-preview', e);
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'SUPERCELL_UNAVAILABLE' }));
    }
  }

  // 1A) KAYIT İÇİN 6 HANELİ E-POSTA DOĞRULAMA KODU GÖNDER (/api/auth/send-register-code)
  if (url.pathname === '/api/auth/send-register-code' && req.method === 'POST') {
    if (isRateLimited(req, 'auth_send_reg_code', 12, 60 * 1000)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const email = String(parsed.email || '').trim().toLowerCase();
      const password = String(parsed.password || '');
      const recoveryAnswer = String(parsed.recoveryAnswer || '').trim().toLowerCase();
      const optTag = normalizePlayerTag(parsed.tag);

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'INVALID_EMAIL' }));
      }
      if (password.length < 6) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'PASSWORD_TOO_SHORT' }));
      }
      if (recoveryAnswer.length < 2) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'RECOVERY_REQUIRED' }));
      }
      if (!optTag) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'CR_TAG_REQUIRED' }));
      }
      if (!isValidPlayerTagFormat(optTag)) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'INVALID_CR_TAG' }));
      }

      // 1) Anlık veritabanı tekilliği kontrolü (Supercell API beklemeden)
      const users = [...readStore('auth_users', USERS_FILE, [])];
      if (findUserByEmail(users, email)) {
        res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'EMAIL_ALREADY_REGISTERED' }));
      }
      if (findUserByTag(users, optTag)) {
        res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'TAG_ALREADY_REGISTERED' }));
      }
      if (ADMIN_TAGS.includes(optTag) && !ADMIN_EMAILS.includes(email)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'TAG_RESERVED' }));
      }

      const existingOtp = await getRegOtpRecord(email);
      if (existingOtp && Date.now() - Number(existingOtp.sentAt || 0) < OTP_RESEND_COOLDOWN_MS) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - Number(existingOtp.sentAt || 0))) / 1000)
        );
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_COOLDOWN', retryAfterSec }));
      }

      // 2) Supercell API'den oyuncuyu doğrula (1 otomatik retry ile)
      let scRes;
      try {
        scRes = await fetchFromSupercell(`/players/${encodeURIComponent(optTag)}`, customKey, {
          maxRetries: 1,
          timeoutMs: 10000,
        });
      } catch (scErr) {
        logServerNonFatal('send-reg-code-sc', scErr);
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'SUPERCELL_UNAVAILABLE' }));
      }
      if (scRes.status === 404) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'TAG_NOT_FOUND' }));
      }
      if (scRes.status !== 200 || !scRes.data?.tag || !scRes.data?.name) {
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'SUPERCELL_UNAVAILABLE' }));
      }

      if (findUserByTag(users, scRes.data.tag)) {
        res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'TAG_ALREADY_REGISTERED' }));
      }

      // 3) Kayıt bilgilerini (hashlenmiş) + 6 haneli OTP'yi Redis'te 15 dk sakla ve e-posta gönder
      const code = String(crypto.randomInt(100000, 1000000));
      const salt = crypto.randomBytes(16).toString('hex');
      const [passwordHash, recoveryHash] = await Promise.all([
        hashPinAsync(password, salt),
        hashPinAsync(recoveryAnswer, salt),
      ]);
      const recoveryEncrypted = encryptRecoveryWord(recoveryAnswer, salt);
      const adminPasswordEnc = encryptSensitiveText(password, salt);
      const trophiesNum = typeof scRes.data.trophies === 'number' ? scRes.data.trophies : 0;
      const clanNameVal = scRes.data.clan?.name || null;

      const otpPayload = {
        code,
        sentAt: Date.now(),
        attempts: 0,
        email,
        tag: scRes.data.tag,
        playerName: scRes.data.name,
        trophies: trophiesNum,
        clanName: clanNameVal,
        salt,
        passwordHash,
        recoveryHash,
        recoveryEncrypted: recoveryEncrypted || null,
        adminPasswordEnc: adminPasswordEnc || null,
      };
      const savedOk = await setRegOtpRecord(email, otpPayload, OTP_TTL_SEC);
      if (!savedOk) {
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_STORE_UNAVAILABLE' }));
      }

      const mailRes = await sendRegOtpMailWebhook(email, code, {
        name: scRes.data.name,
        tag: scRes.data.tag,
        trophies: trophiesNum,
      });
      if (!mailRes.ok) {
        await deleteRegOtpRecord(email);
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'MAIL_SEND_FAILED' }));
      }

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          email,
          cooldownSec: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
          expiresInSec: OTP_TTL_SEC,
          playerPreview: {
            tag: scRes.data.tag,
            name: sanitizeChatText(scRes.data.name, 24) || scRes.data.name,
            trophies: trophiesNum,
            clanName: clanNameVal,
          },
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  // 1B) 6 HANELİ KOD DOĞRULAMA VE OTOMATİK OYUN İÇİ İSİMLİ KAYIT (/api/auth/register)
  if (url.pathname === '/api/auth/register' && req.method === 'POST') {
    if (isRateLimited(req, 'auth_register', 10, 60 * 1000)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const email = String(parsed.email || '').trim().toLowerCase();
      const password = String(parsed.password || '');
      const recoveryAnswer = String(parsed.recoveryAnswer || '').trim().toLowerCase();
      const parsedTag = parsed.tag ? normalizePlayerTag(parsed.tag) : '';
      const code = String(parsed.code || parsed.verificationCode || '').trim();

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'INVALID_EMAIL' }));
      }
      if (!/^\d{6}$/.test(code)) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_INVALID_FORMAT' }));
      }

      const users = [...readStore('auth_users', USERS_FILE, [])];
      if (findUserByEmail(users, email)) {
        res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'EMAIL_ALREADY_REGISTERED' }));
      }

      const otpRecord = await getRegOtpRecord(email);
      if (!otpRecord || !otpRecord.code) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_EXPIRED_OR_MISSING' }));
      }

      const optTag = parsedTag || normalizePlayerTag(otpRecord.tag);
      if (!optTag) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'CR_TAG_REQUIRED' }));
      }
      if (!isValidPlayerTagFormat(optTag)) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'INVALID_CR_TAG' }));
      }
      if (otpRecord.tag && normalizePlayerTag(otpRecord.tag) !== optTag) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_TAG_MISMATCH' }));
      }
      if (findUserByTag(users, optTag)) {
        res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'TAG_ALREADY_REGISTERED' }));
      }
      if (ADMIN_TAGS.includes(optTag) && !ADMIN_EMAILS.includes(email)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'TAG_RESERVED' }));
      }

      const prevAttempts = Number(otpRecord.attempts || 0);
      if (prevAttempts >= OTP_MAX_ATTEMPTS) {
        await deleteRegOtpRecord(email);
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_MAX_ATTEMPTS' }));
      }
      if (code !== String(otpRecord.code)) {
        const nextAttempts = prevAttempts + 1;
        if (nextAttempts >= OTP_MAX_ATTEMPTS) {
          await deleteRegOtpRecord(email);
          res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'OTP_MAX_ATTEMPTS' }));
        }
        const elapsedSec = Math.floor((Date.now() - Number(otpRecord.sentAt || Date.now())) / 1000);
        const remainingTtl = Math.max(30, OTP_TTL_SEC - elapsedSec);
        await setRegOtpRecord(email, { ...otpRecord, attempts: nextAttempts }, remainingTtl);
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({
            error: 'OTP_INVALID',
            remainingAttempts: OTP_MAX_ATTEMPTS - nextAttempts,
          })
        );
      }

      let verifiedTag = otpRecord.tag ? normalizePlayerTag(otpRecord.tag) : optTag;
      let verifiedName = otpRecord.playerName ? String(otpRecord.playerName) : '';
      let verifiedTrophies = typeof otpRecord.trophies === 'number' ? otpRecord.trophies : 0;
      let verifiedClanName = otpRecord.clanName || null;

      if (!verifiedName) {
        let scRes;
        try {
          scRes = await fetchFromSupercell(`/players/${encodeURIComponent(optTag)}`, customKey, {
            maxRetries: 1,
            timeoutMs: 10000,
          });
        } catch (scErr) {
          logServerNonFatal('register-sc', scErr);
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'SUPERCELL_UNAVAILABLE' }));
        }
        if (scRes.status === 404) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'TAG_NOT_FOUND' }));
        }
        if (scRes.status !== 200 || !scRes.data?.tag || !scRes.data?.name) {
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'SUPERCELL_UNAVAILABLE' }));
        }
        verifiedTag = scRes.data.tag;
        verifiedName = scRes.data.name;
        verifiedTrophies = typeof scRes.data.trophies === 'number' ? scRes.data.trophies : 0;
        verifiedClanName = scRes.data.clan?.name || null;
      }

      if (findUserByTag(users, verifiedTag)) {
        res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'TAG_ALREADY_REGISTERED' }));
      }

      let salt = otpRecord.salt || '';
      let passwordHash = otpRecord.passwordHash || '';
      let recoveryHash = otpRecord.recoveryHash || '';
      let recoveryEncrypted = otpRecord.recoveryEncrypted || null;
      let adminPasswordEnc = otpRecord.adminPasswordEnc || null;

      if (!salt || !passwordHash || !recoveryHash) {
        if (password.length < 6) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'PASSWORD_TOO_SHORT' }));
        }
        if (recoveryAnswer.length < 2) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'RECOVERY_REQUIRED' }));
        }
        salt = crypto.randomBytes(16).toString('hex');
        [passwordHash, recoveryHash] = await Promise.all([
          hashPinAsync(password, salt),
          hashPinAsync(recoveryAnswer, salt),
        ]);
        recoveryEncrypted = encryptRecoveryWord(recoveryAnswer, salt);
        adminPasswordEnc = encryptSensitiveText(password, salt);
      } else if (!adminPasswordEnc && password) {
        adminPasswordEnc = encryptSensitiveText(password, salt);
      }

      const crMeta = {
        tag: verifiedTag,
        trophies: verifiedTrophies,
        clanName: verifiedClanName,
      };
      const accountName = sanitizeChatText(verifiedName, 24) || verifiedTag;

      await deleteRegOtpRecord(email);

      const userId = 'u-' + crypto.randomBytes(8).toString('hex');
      const tagVerified = isUserAdmin({ email, tag: crMeta.tag });
      const newRecord = {
        userId,
        email,
        username: accountName,
        salt,
        passwordHash,
        recoveryHash,
        ...(recoveryEncrypted ? { recoveryEncrypted } : {}),
        ...(adminPasswordEnc ? { adminPasswordEnc } : {}),
        ...crMeta,
        trackedTag: crMeta.tag,
        tagVerified,
        emailVerified: true,
        createdAt: new Date().toISOString(),
      };
      users.push(newRecord);
      writeStore('auth_users', USERS_FILE, users);

      const user = {
        userId,
        authType: 'cr',
        displayName: accountName,
        email,
        ...crMeta,
        trackedTag: crMeta.tag,
        tagVerified,
        emailVerified: true,
        hasRecovery: true,
        hasEncryptedRecovery: Boolean(recoveryEncrypted),
        isPro: false,
        proExpiresAt: null,
        isAdmin: tagVerified,
      };
      const token = createSession(user);
      if (parsed.guestVoterId) {
        mergeGuestDeckRatings(parsed.guestVoterId, user.userId);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          token,
          user,
          ...(recoveryAnswer ? { recoveryWord: recoveryAnswer } : {}),
          recoveryStatus: recoveryEncrypted ? 'READY' : 'SECRET_MISSING',
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  // 2) E-POSTA İLE GİRİŞ YAP (/api/auth/login)
  if (url.pathname === '/api/auth/login' && req.method === 'POST') {
    if (isRateLimited(req, 'auth_login', 15, 60 * 1000)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const email = String(parsed.email || '').trim().toLowerCase();
      const password = String(parsed.password || '');
      const users = [...readStore('auth_users', USERS_FILE, [])];
      const idx = users.findIndex((u) => u.email === email);
      if (idx >= 0) {
        const lockState = checkPasswordLock(users[idx]);
        if (lockState.locked) {
          res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(
            JSON.stringify({
              error: 'ACCOUNT_LOCKED_TEMP',
              retryAfterSec: lockState.retryAfterSec,
            })
          );
        }
      }
      if (idx < 0 || !(await verifyPinAsync(password, users[idx].salt, users[idx].passwordHash))) {
        if (idx >= 0) recordFailedPasswordAttempt(users, idx);
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'INVALID_CREDENTIALS' }));
      }
      clearPasswordAttempts(users, idx);

      const found = users[idx];
      if (found.banned) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'ACCOUNT_BANNED' }));
      }
      let dirtyUserRecord = false;
      if (!found.adminPasswordEnc && password && found.salt) {
        const backfilledPwEnc = encryptSensitiveText(password, found.salt);
        if (backfilledPwEnc) {
          found.adminPasswordEnc = backfilledPwEnc;
          users[idx] = found;
          dirtyUserRecord = true;
        }
      }
      const tagVerified = Boolean(found.tagVerified || isUserAdmin(found));
      if (found.tag) {
        try {
          const scRes = await fetchFromSupercell(`/players/${encodeURIComponent(found.tag)}`, customKey);
          if (scRes.status === 200 && scRes.data?.tag) {
            if (tagVerified && scRes.data.name) {
              found.username = sanitizeChatText(scRes.data.name, 24) || found.username;
            }
            found.trophies = typeof scRes.data.trophies === 'number' ? scRes.data.trophies : found.trophies;
            found.clanName = scRes.data.clan?.name || found.clanName;
            users[idx] = found;
            dirtyUserRecord = true;
          }
        } catch (e) { logServerNonFatal('server', e); }
      }
      if (dirtyUserRecord) {
        writeStore('auth_users', USERS_FILE, users);
      }

      const user = {
        userId: found.userId,
        authType: found.tag ? 'cr' : 'email',
        displayName: found.username,
        email: found.email,
        tag: found.tag || null,
        trackedTag: found.tag || null,
        tagVerified,
        trophies: typeof found.trophies === 'number' ? found.trophies : null,
        clanName: found.clanName || null,
        blockedAuthors: Array.isArray(found.blockedAuthors) ? found.blockedAuthors : [],
        hasRecovery: Boolean(found.recoveryHash),
        hasEncryptedRecovery: Boolean(found.recoveryEncrypted),
        isPro: hasProAccess(found),
        proExpiresAt: found.proExpiresAt || null,
        isAdmin: isUserAdmin(found),
      };
      const token = createSession(user);
      if (parsed.guestVoterId) {
        mergeGuestDeckRatings(parsed.guestVoterId, user.userId);
      }
      const decryptedWord =
        found.recoveryEncrypted && RECOVERY_KEY_SEED
          ? decryptRecoveryWord(found.recoveryEncrypted, found.salt)
          : null;
      const recoveryStatus = !found.recoveryHash
        ? 'NOT_SET'
        : !RECOVERY_KEY_SEED
        ? 'SECRET_MISSING'
        : !found.recoveryEncrypted || !decryptedWord
        ? 'LEGACY_HASH_ONLY'
        : 'READY';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          token,
          user,
          recoveryWord: decryptedWord,
          recoveryStatus,
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  function invalidateUserSessions(targetUserId, exceptToken = '') {
    const sessions = readStore('auth_sessions', SESSIONS_FILE, {});
    const cleanedSessions = {};
    let invalidated = 0;
    for (const [tok, sess] of Object.entries(sessions || {})) {
      if (sess && sess.userId === targetUserId && tok !== exceptToken) {
        invalidated += 1;
      } else {
        cleanedSessions[tok] = sess;
      }
    }
    if (invalidated > 0) {
      writeStore('auth_sessions', SESSIONS_FILE, cleanedSessions);
    }
  }

  function syncSessionRecoveryFlags(targetUserId, foundRecord) {
    const sessions = { ...readStore('auth_sessions', SESSIONS_FILE, {}) };
    let sessUpdated = false;
    Object.keys(sessions).forEach((tok) => {
      if (sessions[tok]?.userId === targetUserId) {
        sessions[tok] = {
          ...sessions[tok],
          hasRecovery: Boolean(foundRecord?.recoveryHash || foundRecord?.recoveryEncrypted),
          hasEncryptedRecovery: Boolean(foundRecord?.recoveryEncrypted),
        };
        sessUpdated = true;
      }
    });
    if (sessUpdated) {
      writeStore('auth_sessions', SESSIONS_FILE, sessions);
    }
  }

  async function verifyAndResetPasswordWithRecovery({
    users,
    idx,
    recoveryAnswer,
    newPassword,
    invalidateAllSessions = false,
    exceptToken = '',
  }) {
    if (newPassword.length < 6) {
      return { status: 400, error: 'PASSWORD_TOO_SHORT' };
    }
    if (idx < 0 || !users[idx]) {
      return { status: 404, error: 'ACCOUNT_NOT_FOUND' };
    }
    const found = users[idx];
    const lockState = checkPasswordLock(found);
    if (lockState.locked) {
      return { status: 429, error: 'ACCOUNT_LOCKED_TEMP', retryAfterSec: lockState.retryAfterSec };
    }
    if (!found.recoveryHash || !(await verifyPinAsync(recoveryAnswer, found.salt, found.recoveryHash))) {
      recordFailedPasswordAttempt(users, idx);
      return { status: 401, error: 'WRONG_RECOVERY' };
    }
    clearPasswordAttempts(users, idx);
    found.passwordHash = await hashPinAsync(newPassword, found.salt);
    const backfilledPw = encryptSensitiveText(newPassword, found.salt);
    if (backfilledPw) found.adminPasswordEnc = backfilledPw;
    if (!found.recoveryEncrypted) {
      const backfilled = encryptRecoveryWord(recoveryAnswer, found.salt);
      if (backfilled) found.recoveryEncrypted = backfilled;
    }
    users[idx] = found;
    await writeStore('auth_users', USERS_FILE, users);
    if (invalidateAllSessions) {
      invalidateUserSessions(found.userId, exceptToken);
    }
    return { status: 200, ok: true };
  }

  // 3) ŞİFRE SIFIRLAMA / KURTARMA (/api/auth/forgot-password)
  if (url.pathname === '/api/auth/forgot-password' && req.method === 'POST') {
    if (isRateLimited(req, 'auth_forgot', 5, 5 * 60 * 1000)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const email = String(parsed.email || '').trim().toLowerCase();
      const recoveryAnswer = String(parsed.recoveryAnswer || '').trim().toLowerCase();
      const newPassword = String(parsed.newPassword || '');

      const users = [...readStore('auth_users', USERS_FILE, [])];
      const idx = users.findIndex((u) => u.email === email);
      const result = await verifyAndResetPasswordWithRecovery({
        users,
        idx,
        recoveryAnswer,
        newPassword,
        invalidateAllSessions: true,
      });
      if (!result.ok) {
        res.writeHead(result.status, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: result.error }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/auth/change-password' && req.method === 'POST') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    }
    if (isRateLimited(req, 'auth_change_pw', 10, 60 * 1000, authUser)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const currentPassword = String(parsed.currentPassword || '');
      const recoveryAnswer = String(parsed.recoveryAnswer || '').trim().toLowerCase();
      const newPassword = String(parsed.newPassword || '');
      if (newPassword.length < 6) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'PASSWORD_TOO_SHORT' }));
      }
      const users = [...readStore('auth_users', USERS_FILE, [])];
      const idx = users.findIndex((u) => u.userId === authUser.userId);
      if (idx < 0) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'ACCOUNT_NOT_FOUND' }));
      }
      const currentTok = getBearerToken(req);
      if (recoveryAnswer) {
        const result = await verifyAndResetPasswordWithRecovery({
          users,
          idx,
          recoveryAnswer,
          newPassword,
          invalidateAllSessions: true,
          exceptToken: currentTok,
        });
        if (!result.ok) {
          res.writeHead(result.status, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(
            JSON.stringify({
              error: result.error,
              ...(result.retryAfterSec ? { retryAfterSec: result.retryAfterSec } : {}),
            })
          );
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: true }));
      }
      const found = users[idx];
      const lockState = checkPasswordLock(found);
      if (lockState.locked) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({ error: 'ACCOUNT_LOCKED_TEMP', retryAfterSec: lockState.retryAfterSec })
        );
      }
      if (!found.passwordHash || !(await verifyPinAsync(currentPassword, found.salt, found.passwordHash))) {
        recordFailedPasswordAttempt(users, idx);
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'WRONG_CREDENTIALS' }));
      }
      clearPasswordAttempts(users, idx);
      found.passwordHash = await hashPinAsync(newPassword, found.salt);
      const nextPwEnc = encryptSensitiveText(newPassword, found.salt);
      if (nextPwEnc) found.adminPasswordEnc = nextPwEnc;
      users[idx] = found;
      await writeStore('auth_users', USERS_FILE, users);
      invalidateUserSessions(found.userId, currentTok);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  function buildSafeAuthUser(found) {
    const tagVerified = Boolean(found.tagVerified || isUserAdmin(found));
    return {
      userId: found.userId,
      authType: found.tag ? 'cr' : 'email',
      displayName: found.username,
      email: found.email,
      tag: found.tag || null,
      trackedTag: found.tag || null,
      tagVerified,
      trophies: typeof found.trophies === 'number' ? found.trophies : null,
      clanName: found.clanName || null,
      blockedAuthors: Array.isArray(found.blockedAuthors) ? found.blockedAuthors : [],
      hasRecovery: Boolean(found.recoveryHash),
      hasEncryptedRecovery: Boolean(found.recoveryEncrypted),
      isPro: hasProAccess(found),
      proExpiresAt: found.proExpiresAt || null,
      isAdmin: isUserAdmin(found),
    };
  }

  // OTURUM AÇIKKEN E-POSTA DOĞRULAMA KODU İLE ŞİFRE DEĞİŞTİRME — KOD GÖNDER
  if (url.pathname === '/api/auth/send-password-change-code' && req.method === 'POST') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    }
    if (isRateLimited(req, 'auth_send_pwd_otp', 10, 60 * 1000, authUser)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const users = [...readStore('auth_users', USERS_FILE, [])];
      const found = users.find((u) => u.userId === authUser.userId);
      if (!found) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'ACCOUNT_NOT_FOUND' }));
      }
      const userEmail = String(found.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userEmail)) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'INVALID_EMAIL' }));
      }
      const existingOtp = await getPwdOtpRecord(found.userId);
      if (existingOtp && Date.now() - Number(existingOtp.sentAt || 0) < OTP_RESEND_COOLDOWN_MS) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - Number(existingOtp.sentAt || 0))) / 1000)
        );
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_COOLDOWN', retryAfterSec }));
      }

      const code = String(crypto.randomInt(100000, 1000000));
      const otpPayload = {
        code,
        sentAt: Date.now(),
        attempts: 0,
        userId: found.userId,
        email: userEmail,
      };
      const savedOk = await setPwdOtpRecord(found.userId, otpPayload, OTP_TTL_SEC);
      if (!savedOk) {
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_STORE_UNAVAILABLE' }));
      }

      const mailRes = await sendPwdOtpMailWebhook(userEmail, code, {
        name: found.username || authUser.displayName || '',
        tag: found.tag || '',
      });
      if (!mailRes.ok) {
        await deletePwdOtpRecord(found.userId);
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'MAIL_SEND_FAILED' }));
      }

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          email: userEmail,
          cooldownSec: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
          expiresInSec: OTP_TTL_SEC,
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  // OTURUM AÇIKKEN E-POSTA DOĞRULAMA KODU İLE ŞİFRE DEĞİŞTİRME — KODU ONAYLA & ŞİFREYİ GÜNCELLE
  if (url.pathname === '/api/auth/change-password-by-email' && req.method === 'POST') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    }
    if (isRateLimited(req, 'auth_change_pw_email', 10, 60 * 1000, authUser)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const code = String(parsed.code || parsed.verificationCode || '').trim();
      const newPassword = String(parsed.newPassword || '');

      if (!/^\d{6}$/.test(code)) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_INVALID_FORMAT' }));
      }
      if (newPassword.length < 6) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'PASSWORD_TOO_SHORT' }));
      }

      const users = [...readStore('auth_users', USERS_FILE, [])];
      const idx = users.findIndex((u) => u.userId === authUser.userId);
      if (idx < 0) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'ACCOUNT_NOT_FOUND' }));
      }
      const found = users[idx];
      const lockState = checkPasswordLock(found);
      if (lockState.locked) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({ error: 'ACCOUNT_LOCKED_TEMP', retryAfterSec: lockState.retryAfterSec })
        );
      }

      const otpRecord = await getPwdOtpRecord(found.userId);
      if (!otpRecord || !otpRecord.code) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_EXPIRED_OR_MISSING' }));
      }

      const prevAttempts = Number(otpRecord.attempts || 0);
      if (prevAttempts >= OTP_MAX_ATTEMPTS) {
        await deletePwdOtpRecord(found.userId);
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'OTP_MAX_ATTEMPTS' }));
      }
      if (code !== String(otpRecord.code)) {
        const nextAttempts = prevAttempts + 1;
        if (nextAttempts >= OTP_MAX_ATTEMPTS) {
          await deletePwdOtpRecord(found.userId);
          res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'OTP_MAX_ATTEMPTS' }));
        }
        const elapsedSec = Math.floor((Date.now() - Number(otpRecord.sentAt || Date.now())) / 1000);
        const remainingTtl = Math.max(30, OTP_TTL_SEC - elapsedSec);
        await setPwdOtpRecord(found.userId, { ...otpRecord, attempts: nextAttempts }, remainingTtl);
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({
            error: 'OTP_INVALID',
            remainingAttempts: OTP_MAX_ATTEMPTS - nextAttempts,
          })
        );
      }

      await deletePwdOtpRecord(found.userId);
      clearPasswordAttempts(users, idx);
      if (!found.salt) found.salt = crypto.randomBytes(16).toString('hex');
      found.passwordHash = await hashPinAsync(newPassword, found.salt);
      const nextEmailPwEnc = encryptSensitiveText(newPassword, found.salt);
      if (nextEmailPwEnc) found.adminPasswordEnc = nextEmailPwEnc;
      users[idx] = found;
      await writeStore('auth_users', USERS_FILE, users);
      const currentTok = getBearerToken(req);
      invalidateUserSessions(found.userId, currentTok);

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, user: buildSafeAuthUser(found) }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/auth/update-recovery' && req.method === 'POST') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    }
    if (isRateLimited(req, 'auth_update_recovery', 10, 60 * 1000, authUser)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const currentPassword = String(parsed.currentPassword || '');
      const recoveryAnswer = String(parsed.recoveryAnswer || '').trim().toLowerCase();
      if (recoveryAnswer.length < 2) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'RECOVERY_TOO_SHORT' }));
      }
      const users = [...readStore('auth_users', USERS_FILE, [])];
      const idx = users.findIndex((u) => u.userId === authUser.userId);
      if (idx < 0) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'ACCOUNT_NOT_FOUND' }));
      }
      const found = users[idx];
      const lockState = checkPasswordLock(found);
      if (lockState.locked) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({ error: 'ACCOUNT_LOCKED_TEMP', retryAfterSec: lockState.retryAfterSec })
        );
      }
      if (!found.passwordHash || !(await verifyPinAsync(currentPassword, found.salt, found.passwordHash))) {
        recordFailedPasswordAttempt(users, idx);
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'WRONG_CREDENTIALS' }));
      }
      clearPasswordAttempts(users, idx);
      found.recoveryHash = await hashPinAsync(recoveryAnswer, found.salt);
      const recoveryEncrypted = encryptRecoveryWord(recoveryAnswer, found.salt);
      if (recoveryEncrypted) {
        found.recoveryEncrypted = recoveryEncrypted;
      }
      users[idx] = found;
      await writeStore('auth_users', USERS_FILE, users);
      syncSessionRecoveryFlags(found.userId, found);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          hasRecovery: true,
          hasEncryptedRecovery: Boolean(found.recoveryEncrypted),
          recoveryWord: recoveryAnswer,
          recoveryStatus: found.recoveryEncrypted ? 'READY' : 'SECRET_MISSING',
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/auth/reveal-recovery' && req.method === 'POST') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
    }
    if (isRateLimited(req, 'auth_reveal_recovery', 10, 60 * 1000, authUser)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    if (!RECOVERY_KEY_SEED) {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: false,
          error: 'RECOVERY_SECRET_MISSING',
          message: 'Recovery encryption secret is not configured.',
        })
      );
    }
    try {
      const users = readStore('auth_users', USERS_FILE, []);
      const found = users.find((u) => u.userId === authUser.userId);
      if (!found) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({
            ok: false,
            error: 'ACCOUNT_NOT_FOUND',
            message: 'Account not found.',
          })
        );
      }
      const lockState = checkPasswordLock(found);
      if (lockState.locked) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({
            ok: false,
            error: 'ACCOUNT_LOCKED_TEMP',
            retryAfterSec: lockState.retryAfterSec,
          })
        );
      }
      if (!found.recoveryHash) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({
            ok: false,
            error: 'RECOVERY_NOT_SET',
            message: 'No recovery word is set for this account.',
          })
        );
      }
      const recoveryWord = found.recoveryEncrypted
        ? decryptRecoveryWord(found.recoveryEncrypted, found.salt)
        : null;
      if (!recoveryWord) {
        res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({
            ok: false,
            error: 'RECOVERY_HASH_ONLY',
            message: 'Legacy recovery word is hash-only and cannot be decrypted.',
          })
        );
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, recoveryWord }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  // 4) PROFİLE CLASH ROYALE #TAG ROZETİ BAĞLA (/api/auth/link-tag) - Non-exclusive profil takibi
  if (url.pathname === '/api/auth/link-tag' && req.method === 'POST') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    }
    if (isRateLimited(req, 'auth_link_tag', 20, 60 * 1000, authUser)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      let optTag = String(parsed.tag || '').trim().toUpperCase().replace(/O/g, '0');
      let crMeta = { tag: null, trackedTag: null, tagVerified: false, trophies: null, clanName: null };

      const users = [...readStore('auth_users', USERS_FILE, [])];

      if (optTag) {
        if (!optTag.startsWith('#')) optTag = `#${optTag}`;
        if (!isValidPlayerTagFormat(optTag)) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'INVALID_CR_TAG' }));
        }
        const isVerifiedOwner = isUserAdmin({ email: authUser.email, tag: optTag });
        if (
          ADMIN_TAGS.includes(optTag) &&
          !ADMIN_EMAILS.includes(String(authUser.email || '').trim().toLowerCase())
        ) {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'TAG_RESERVED' }));
        }
        if (findUserByTag(users, optTag, authUser.userId)) {
          res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'TAG_ALREADY_REGISTERED' }));
        }
        let scRes;
        try {
          scRes = await fetchFromSupercell(`/players/${encodeURIComponent(optTag)}`, customKey);
        } catch (scErr) {
          logServerNonFatal('link-tag-sc', scErr);
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'SUPERCELL_UNAVAILABLE' }));
        }
        if (scRes.status === 404) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'TAG_NOT_FOUND' }));
        }
        if (scRes.status !== 200 || !scRes.data?.tag) {
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'SUPERCELL_UNAVAILABLE' }));
        }
        if (findUserByTag(users, scRes.data.tag, authUser.userId)) {
          res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'TAG_ALREADY_REGISTERED' }));
        }
        const cleanCrName = scRes.data.name
          ? sanitizeChatText(scRes.data.name, 24)
          : null;
        crMeta = {
          tag: scRes.data.tag,
          trackedTag: scRes.data.tag,
          tagVerified: isVerifiedOwner,
          trophies: typeof scRes.data.trophies === 'number' ? scRes.data.trophies : null,
          clanName: scRes.data.clan?.name || null,
          ...(cleanCrName ? { username: cleanCrName, displayName: cleanCrName } : {}),
        };
      }

      const idx = users.findIndex((u) => u.userId === authUser.userId);
      if (idx >= 0) {
        users[idx] = { ...users[idx], ...crMeta };
        writeStore('auth_users', USERS_FILE, users);
      }

      const updatedUser = {
        ...authUser,
        authType: crMeta.tag ? 'cr' : 'email',
        ...crMeta,
        isAdmin: isUserAdmin({ email: authUser.email, tag: crMeta.tag }),
      };
      const sessions = { ...readStore('auth_sessions', SESSIONS_FILE, {}) };
      Object.keys(sessions).forEach((tok) => {
        if (sessions[tok]?.userId === authUser.userId) {
          sessions[tok] = { ...sessions[tok], ...updatedUser };
        }
      });
      writeStore('auth_sessions', SESSIONS_FILE, sessions);
      touchPresence(updatedUser);

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, user: updatedUser }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  // 4.5) ROYALEHUB PRO YETKİ & GOOGLE PLAY BILLING DOĞRULAMA (/api/billing/* & /api/pro/*)
  if (url.pathname === '/api/billing/pro-status' && req.method === 'GET') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(
      JSON.stringify({
        ok: true,
        isPro: hasProAccess(authUser),
        proExpiresAt: authUser.proExpiresAt || null,
      })
    );
  }

  if (url.pathname === '/api/billing/verify-purchase' && req.method === 'POST') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
    }
    if (isRateLimited(req, 'billing_verify', 10, 60 * 1000, authUser)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    if (!isPlayBillingConfigured()) {
      res.writeHead(501, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'PLAY_BILLING_NOT_CONFIGURED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const packageName = String(parsed.packageName || '').trim();
      const productId = String(parsed.productId || '').trim();
      const basePlanId = String(parsed.basePlanId || '').trim();
      const planType = String(parsed.planType || '').trim();
      const purchaseToken = String(parsed.purchaseToken || '').trim();
      if (!productId || !purchaseToken) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false, error: 'PURCHASE_TOKEN_REQUIRED' }));
      }
      const tokenHash = crypto.createHash('sha256').update(purchaseToken).digest('hex');
      const purchases = { ...readStore('billing_purchases', BILLING_PURCHASES_FILE, {}) };
      const existing = purchases[tokenHash];
      const forceRefresh = Boolean(parsed.forceRefresh);
      if (existing) {
        if (existing.userId !== authUser.userId) {
          res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ ok: false, error: 'PURCHASE_TOKEN_ALREADY_CLAIMED' }));
        }
        const verifiedAtMs = existing.verifiedAt ? new Date(existing.verifiedAt).getTime() : 0;
        const existingExpMs = existing.proExpiresAt ? new Date(existing.proExpiresAt).getTime() : 0;
        const withinShortDedup = verifiedAtMs > 0 && Date.now() - verifiedAtMs < 30 * 1000;
        const expiryFarEnough = existingExpMs > Date.now() + 24 * 60 * 60 * 1000;
        if (!forceRefresh && withinShortDedup && expiryFarEnough) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(
            JSON.stringify({
              ok: true,
              idempotent: true,
              isPro: hasProAccess(authUser),
              proExpiresAt: authUser.proExpiresAt || existing.proExpiresAt || null,
              productId: existing.productId || productId,
              basePlanId: existing.basePlanId || basePlanId || null,
              planType: existing.planType || planType || null,
            })
          );
        }
      }

      const verification = await verifyPlaySubscriptionPurchase({
        packageName,
        productId,
        basePlanId,
        planType,
        purchaseToken,
      });
      if (!verification.ok) {
        if (existing && (verification.status === 402 || verification.status === 400)) {
          const users = [...readStore('auth_users', USERS_FILE, [])];
          const uIdx = users.findIndex((u) => u.userId === authUser.userId);
          if (uIdx >= 0) {
            users[uIdx] = { ...users[uIdx], isPro: false, proExpiresAt: null };
            writeStore('auth_users', USERS_FILE, users);
          }
        }
        res.writeHead(verification.status || 400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false, error: verification.error }));
      }

      const users = [...readStore('auth_users', USERS_FILE, [])];
      const uIdx = users.findIndex((u) => u.userId === authUser.userId);
      if (uIdx < 0) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false, error: 'ACCOUNT_NOT_FOUND' }));
      }
      const resolvedProductId = verification.productId || productId;
      const resolvedBasePlanId = verification.basePlanId || basePlanId || null;
      const resolvedPlanType = verification.planType || planType || null;
      users[uIdx] = {
        ...users[uIdx],
        isPro: true,
        proExpiresAt: verification.proExpiresAt,
        proPlanType: resolvedPlanType,
        proBasePlanId: resolvedBasePlanId,
      };
      writeStore('auth_users', USERS_FILE, users);

      purchases[tokenHash] = {
        userId: authUser.userId,
        productId: resolvedProductId,
        basePlanId: resolvedBasePlanId,
        planType: resolvedPlanType,
        orderId: verification.orderId || String(parsed.orderId || '').slice(0, 120),
        proExpiresAt: verification.proExpiresAt,
        verifiedAt: new Date().toISOString(),
      };
      writeStore('billing_purchases', BILLING_PURCHASES_FILE, purchases);

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          idempotent: false,
          isPro: true,
          proExpiresAt: verification.proExpiresAt,
          productId: resolvedProductId,
          basePlanId: resolvedBasePlanId,
          planType: resolvedPlanType,
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/billing/rtdn' && req.method === 'POST') {
    if (isRateLimited(req, 'billing_rtdn', 120, 60 * 1000)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    const authCheck = verifyRtdnAuth(req, url);
    if (!authCheck.ok) {
      res.writeHead(authCheck.status || 401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: authCheck.error }));
    }
    try {
      const parsed = await readPostBody(req);
      const decoded = decodeRtdnPubSubMessage(parsed);
      if (!decoded) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false, error: 'INVALID_RTDN_PAYLOAD' }));
      }
      if (CLOUD_STORE_ENABLED) {
        await Promise.all([
          loadCloudStoreKey('billing_purchases', BILLING_PURCHASES_FILE, {}),
          loadCloudStoreKey('auth_users', USERS_FILE, []),
        ]);
      }
      const purchases = { ...readStore('billing_purchases', BILLING_PURCHASES_FILE, {}) };
      const users = [...readStore('auth_users', USERS_FILE, [])];
      const result = await processPlayRtdnEvent(decoded, {
        purchasesStore: purchases,
        usersStore: users,
      });
      if (result.mutated) {
        writeStore('auth_users', USERS_FILE, users);
        writeStore('billing_purchases', BILLING_PURCHASES_FILE, purchases);
      }
      res.writeHead(result.status || 200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(result));
    } catch (e) {
      logServerNonFatal('billing-rtdn', e);
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/pro/perks' && req.method === 'GET') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
    }
    if (!hasProAccess(authUser)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'PRO_REQUIRED' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(
      JSON.stringify({
        ok: true,
        adFree: true,
        prioritySupport: true,
        cloudVaultUnlimited: true,
        proExpiresAt: authUser.proExpiresAt || null,
      })
    );
  }

  // 5) OTURUM DOĞRULAMA, ÇIKIŞ & HESAP/VERİ SİLME
  if (url.pathname === '/api/auth/me' && req.method === 'GET') {
    const user = getAuthUserFromRequest(req);
    if (!user) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    }
    const users = readStore('auth_users', USERS_FILE, []);
    const found = users.find((u) => u.userId === user.userId) || null;
    const decryptedWord =
      found && found.recoveryEncrypted && RECOVERY_KEY_SEED
        ? decryptRecoveryWord(found.recoveryEncrypted, found.salt)
        : null;
    const recoveryStatus = !found?.recoveryHash
      ? 'NOT_SET'
      : !RECOVERY_KEY_SEED
      ? 'SECRET_MISSING'
      : !found?.recoveryEncrypted || !decryptedWord
      ? 'LEGACY_HASH_ONLY'
      : 'READY';
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(
      JSON.stringify({
        ok: true,
        user,
        recoveryWord: decryptedWord,
        recoveryStatus,
        onlineUsers: getOnlineUsers(),
      })
    );
  }

  if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = getBearerToken(req);
    if (token) {
      const sessions = { ...readStore('auth_sessions', SESSIONS_FILE, {}) };
      const user = sessions[token];
      if (user?.userId) activePresenceMap.delete(user.userId);
      delete sessions[token];
      writeStore('auth_sessions', SESSIONS_FILE, sessions);
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (url.pathname === '/api/auth/delete-account' && req.method === 'POST') {
    const user = getAuthUserFromRequest(req);
    if (!user) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    }
    await deleteUserAccountAndData(user.userId);

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, deleted: true }));
  }

  if (url.pathname === '/api/auth/block-author' && req.method === 'POST') {
    const user = getAuthUserFromRequest(req);
    if (!user) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    }
    if (isRateLimited(req, 'block_author', 30, 60 * 1000, user)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED', message: 'Çok fazla istek gönderildi.' }));
    }
    try {
      const parsed = await readPostBody(req);
      const action = parsed.action === 'unblock' ? 'unblock' : 'block';
      const targetKey = String(parsed.authorKey || parsed.author || '').trim().slice(0, 80);
      if (!targetKey) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'INVALID_AUTHOR' }));
      }
      const users = [...readStore('auth_users', USERS_FILE, [])];
      const idx = users.findIndex((u) => u.userId === user.userId);
      let nextList = Array.isArray(users[idx]?.blockedAuthors) ? [...users[idx].blockedAuthors] : [];
      if (action === 'unblock') {
        nextList = nextList.filter((x) => x !== targetKey);
      } else if (!nextList.includes(targetKey)) {
        nextList.push(targetKey);
      }
      nextList = nextList.slice(-100);
      if (idx >= 0) {
        users[idx] = { ...users[idx], blockedAuthors: nextList };
        writeStore('auth_users', USERS_FILE, users);
      }
      writeUserPrefs(user.userId, { blockedAuthors: nextList });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, blockedAuthors: nextList }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  // 3) CANLI AKTİFLİK NABZI (/api/presence/ping)
  if (url.pathname === '/api/presence/ping' && req.method === 'POST') {
    const user = getAuthUserFromRequest(req);
    if (isRateLimited(req, 'presence_ping', 30, 60 * 1000, user)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(
      JSON.stringify({
        ok: true,
        authenticated: Boolean(user),
        onlineUsers: getOnlineUsers(),
      })
    );
  }

  // 4) CLASH OF CLANS TARZI KÜRESEL SOHBET (/api/global-chat — Global Oda)
  if (url.pathname === '/api/global-chat') {
    const VALID_CHAT_ROOMS = new Set(['global']);
    const normalizeChatRoom = () => 'global';
    getAuthUserFromRequest(req);
    const chatMessages = readStore('global_chat', GLOBAL_CHAT_FILE, []);
    if (req.method === 'GET') {
      const targetRoom = normalizeChatRoom(url.searchParams.get('room'));
      const proByUid = buildProStatusByUserId();
      const visible = chatMessages
        .filter((m) => (m && m.room ? normalizeChatRoom(m.room) : 'global') === targetRoom)
        .slice(0, 60)
        .map(({ reportedBy, ...safeMsg }) => ({
          ...safeMsg,
          isPro: safeMsg.userId && proByUid.has(safeMsg.userId)
            ? proByUid.get(safeMsg.userId)
            : Boolean(safeMsg.isPro),
        }));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          room: targetRoom,
          onlineUsers: getOnlineUsers(),
          messages: visible,
        })
      );
    }
    if (req.method === 'POST') {
      const user = getAuthUserFromRequest(req);
      if (!user) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
      }
      if (isRateLimited(req, 'global_chat_post', 12, 60 * 1000, user)) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({
            error: 'RATE_LIMITED',
            message: 'Çok hızlı mesaj gönderiyorsun. Lütfen biraz bekle.',
          })
        );
      }
      try {
        const parsed = await readPostBody(req);
        const cleanText = sanitizeChatText(parsed.text, 240);
        const room = normalizeChatRoom(parsed.room);
        if (cleanText.length < 1) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'EMPTY_MESSAGE' }));
        }
        const resolvedTrophies =
          typeof user.trophies === 'number' && Number.isFinite(user.trophies)
            ? user.trophies
            : null;
        const newMsg = {
          id: 'gc-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
          userId: user.userId,
          authType: user.tag ? 'cr' : 'email',
          author: user.displayName,
          tag: user.tag || null,
          trackedTag: user.trackedTag || user.tag || null,
          tagVerified: Boolean(user.tagVerified),
          trophies: resolvedTrophies,
          clanName: user.clanName || null,
          isAdmin: Boolean(user.isAdmin || isUserAdmin(user)),
          isPro: hasProAccess(user),
          room,
          text: cleanText,
          createdAt: new Date().toISOString(),
          reports: 0,
        };
        const updated = [newMsg, ...chatMessages].slice(0, 240);
        writeStore('global_chat', GLOBAL_CHAT_FILE, updated);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({ ok: true, room, message: newMsg, onlineUsers: getOnlineUsers() })
        );
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
      }
    }
  }

  if (url.pathname === '/api/global-chat/report' && req.method === 'POST') {
    try {
      const reporter = getAuthUserFromRequest(req);
      if (!reporter) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
      }
      if (isRateLimited(req, 'chat_report_post', 10, 5 * 60 * 1000, reporter)) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({
            error: 'RATE_LIMITED',
            message: 'Çok fazla şikayet gönderildi. Lütfen birkaç dakika bekle.',
          })
        );
      }
      const parsed = await readPostBody(req);
      const reason = sanitizeChatText(parsed.reason || '', 300);
      if (reason.length < 3) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'REASON_REQUIRED' }));
      }
      const reporterKey =
        reporter?.userId ||
        String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'anon');
      const chatMessages = [...readStore('global_chat', GLOBAL_CHAT_FILE, [])];
      const target = chatMessages.find((m) => m.id === parsed.messageId);
      if (!target) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'NOT_FOUND' }));
      }
      const reportedBy = Array.isArray(target.reportedBy) ? target.reportedBy : [];
      if (!reportedBy.includes(reporterKey)) {
        reportedBy.push(reporterKey);
        target.reportedBy = reportedBy;
        target.reports = reportedBy.length;
        writeStore('global_chat', GLOBAL_CHAT_FILE, chatMessages);
      }
      const adminReports = [...readStore('admin_reports', ADMIN_REPORTS_FILE, [])];
      const newReport = {
        id: 'rep-' + Date.now(),
        type: 'chat',
        targetId: parsed.messageId || null,
        targetAuthor: target?.author || 'Bilinmeyen',
        targetAuthorTag: target?.tag || null,
        targetContent: target?.text || '',
        reason,
        reportedByUserId: reporter?.userId || null,
        reportedByName: reporter?.displayName || 'Kullanıcı',
        reportedByTag: reporter?.tag || null,
        createdAt: new Date().toISOString(),
      };
      adminReports.unshift(newReport);
      await writeStore('admin_reports', ADMIN_REPORTS_FILE, adminReports.slice(0, 500));

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, report: newReport }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  // 5) AYRI DESTE PAYLAŞIM MERKEZİ (/api/deck-shares)
  if (url.pathname === '/api/deck-shares') {
    getAuthUserFromRequest(req);
    const shares = readStore('deck_shares', DECK_SHARES_FILE, getDefaultDeckShares());
    if (req.method === 'GET') {
      const proByUid = buildProStatusByUserId();
      const visible = shares.slice(0, 60).map(({ likedBy, dislikedBy, reportedBy, ...d }) => {
        const ownerUid = d.ownerUserId || d.userId;
        return {
          ...d,
          isPro: ownerUid && proByUid.has(ownerUid) ? proByUid.get(ownerUid) : Boolean(d.isPro),
          evoIds: Array.isArray(d.evoIds) ? d.evoIds : [],
          heroIds: Array.isArray(d.heroIds) ? d.heroIds : [],
        };
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ items: visible }));
    }
    if (req.method === 'POST') {
      const user = getAuthUserFromRequest(req);
      if (!user) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
      }
      if (isRateLimited(req, 'deck_shares_post', 5, 5 * 60 * 1000, user)) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({
            error: 'RATE_LIMITED',
            message: 'Çok sık deste paylaştın. Lütfen birkaç dakika bekle.',
          })
        );
      }
      try {
        const parsed = await readPostBody(req);
        const deckIds = Array.isArray(parsed.deckIds)
          ? parsed.deckIds.map((x) => Number(x)).filter(Boolean).slice(0, 8)
          : [];
        if (deckIds.length < 8) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'INVALID_DECK' }));
        }
        const title = sanitizeChatText(parsed.title || 'Arena Destesi', 60) || 'Arena Destesi';
        const description = sanitizeChatText(parsed.description || '', 300);
        if (description.length < 3) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ error: 'DESCRIPTION_TOO_SHORT' }));
        }
        const VALID_DECK_MODE_TAGS = new Set(['trophy', 'ranked', 'tournament', 'fun']);
        const rawModeTag = String(parsed.modeTag || 'trophy').trim().toLowerCase();
        const modeTag = VALID_DECK_MODE_TAGS.has(rawModeTag) ? rawModeTag : 'trophy';
        const deckIdSet = new Set(deckIds);
        const evoIds = Array.isArray(parsed.evoIds)
          ? Array.from(new Set(parsed.evoIds.map((x) => Number(x)).filter((id) => deckIdSet.has(id)))).slice(0, 2)
          : [];
        const evoIdSet = new Set(evoIds);
        const heroIds = Array.isArray(parsed.heroIds)
          ? Array.from(new Set(parsed.heroIds.map((x) => Number(x)).filter((id) => deckIdSet.has(id) && !evoIdSet.has(id)))).slice(0, 1)
          : [];
        const entry = {
          id: 'ds-' + Date.now(),
          userId: user.userId,
          ownerUserId: user.userId,
          author: user.displayName,
          authorTag: user.tag || null,
          trackedTag: user.trackedTag || user.tag || null,
          tagVerified: Boolean(user.tagVerified),
          trophies: typeof user.trophies === 'number' ? user.trophies : null,
          isAdmin: Boolean(user.isAdmin || isUserAdmin(user)),
          isPro: hasProAccess(user),
          title,
          description,
          modeTag,
          avgElixir: String(parsed.avgElixir || '3.8').slice(0, 6),
          deckIds,
          evoIds,
          heroIds,
          likes: 0,
          dislikes: 0,
          likedBy: [],
          dislikedBy: [],
          createdAt: new Date().toISOString(),
          reports: 0,
        };
        const updated = [entry, ...shares].slice(0, 80);
        writeStore('deck_shares', DECK_SHARES_FILE, updated);
        const { likedBy, dislikedBy, ...safeEntry } = entry;
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: true, item: safeEntry }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
      }
    }
  }

  if (url.pathname === '/api/deck-shares/delete' && req.method === 'POST') {
    const user = getAuthUserFromRequest(req);
    if (!user) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
    }
    if (isRateLimited(req, 'deck_share_delete', 20, 60 * 1000, user)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const deckShareId = String(parsed.deckShareId || '').trim();
      if (!deckShareId) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'MISSING_ID' }));
      }
      const shares = readStore('deck_shares', DECK_SHARES_FILE, getDefaultDeckShares());
      const target = shares.find((d) => d.id === deckShareId);
      if (!target) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'NOT_FOUND' }));
      }
      const ownerId = target.ownerUserId || target.userId;
      if (ownerId !== user.userId && !user.isAdmin && !isUserAdmin(user)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'FORBIDDEN' }));
      }
      const updated = shares.filter((d) => d.id !== deckShareId);
      writeStore('deck_shares', DECK_SHARES_FILE, updated);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, id: deckShareId }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/deck-shares/like' && req.method === 'POST') {
    const voterUser = getAuthUserFromRequest(req);
    if (!voterUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
    }
    if (isRateLimited(req, 'deck_like', 40, 60 * 1000, voterUser)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const act = String(parsed.action || 'like').trim().toLowerCase();
      const voterId = voterUser.userId;
      const shares = [...readStore('deck_shares', DECK_SHARES_FILE, getDefaultDeckShares())];
      const target = shares.find((d) => d.id === parsed.deckShareId);
      if (target) {
        const likedSet = new Set(Array.isArray(target.likedBy) ? target.likedBy : []);
        const dislikedSet = new Set(Array.isArray(target.dislikedBy) ? target.dislikedBy : []);
        const baseLikes = Math.max(0, Number(target.likes || 0) - likedSet.size);
        const baseDislikes = Math.max(0, Number(target.dislikes || 0) - dislikedSet.size);

        if (act === 'dislike') {
          likedSet.delete(voterId);
          dislikedSet.add(voterId);
        } else if (act === 'undislike') {
          dislikedSet.delete(voterId);
        } else if (act === 'unlike') {
          likedSet.delete(voterId);
        } else {
          dislikedSet.delete(voterId);
          likedSet.add(voterId);
        }
        target.likedBy = Array.from(likedSet);
        target.dislikedBy = Array.from(dislikedSet);
        target.likes = baseLikes + target.likedBy.length;
        target.dislikes = baseDislikes + target.dislikedBy.length;
        writeStore('deck_shares', DECK_SHARES_FILE, shares);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          likes: target?.likes || 0,
          dislikes: target?.dislikes || 0,
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/deck-shares/report' && req.method === 'POST') {
    try {
      const reporter = getAuthUserFromRequest(req);
      if (!reporter) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
      }
      if (isRateLimited(req, 'deck_report_post', 10, 5 * 60 * 1000, reporter)) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(
          JSON.stringify({
            error: 'RATE_LIMITED',
            message: 'Çok fazla şikayet gönderildi. Lütfen birkaç dakika bekle.',
          })
        );
      }
      const parsed = await readPostBody(req);
      const reason = sanitizeChatText(parsed.reason || '', 300);
      if (reason.length < 3) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'REASON_REQUIRED' }));
      }
      const reporterKey =
        reporter?.userId ||
        String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'anon');
      const shares = [...readStore('deck_shares', DECK_SHARES_FILE, getDefaultDeckShares())];
      const target = shares.find((d) => d.id === parsed.deckShareId);
      if (!target) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'NOT_FOUND' }));
      }
      const reportedBy = Array.isArray(target.reportedBy) ? target.reportedBy : [];
      if (!reportedBy.includes(reporterKey)) {
        reportedBy.push(reporterKey);
        target.reportedBy = reportedBy;
        target.reports = reportedBy.length;
        writeStore('deck_shares', DECK_SHARES_FILE, shares);
      }
      const adminReports = [...readStore('admin_reports', ADMIN_REPORTS_FILE, [])];
      const newReport = {
        id: 'rep-' + Date.now(),
        type: 'deck_share',
        targetId: parsed.deckShareId || null,
        targetAuthor: target?.author || 'Bilinmeyen',
        targetAuthorTag: target?.authorTag || null,
        targetContent: target ? `${target.title} — ${target.description}` : '',
        reason,
        reportedByUserId: reporter?.userId || null,
        reportedByName: reporter?.displayName || 'Kullanıcı',
        reportedByTag: reporter?.tag || null,
        createdAt: new Date().toISOString(),
      };
      adminReports.unshift(newReport);
      await writeStore('admin_reports', ADMIN_REPORTS_FILE, adminReports.slice(0, 500));

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, report: newReport }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  // 5.5) HAFİF HATA & EKRAN ANALİTİĞİ (/api/telemetry & /api/admin/telemetry)
  if (url.pathname === '/api/telemetry' && req.method === 'POST') {
    if (isRateLimited(req, 'telemetry_post', 40, 60 * 1000)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const rawStats = readStore('telemetry_stats', TELEMETRY_FILE, {
        tabViews: {},
        crashes: [],
        softGateEvents: { shown: 0, dismissed: 0, cta_click: 0 },
      });
      const stats = {
        tabViews: rawStats && typeof rawStats.tabViews === 'object' ? { ...rawStats.tabViews } : {},
        crashes: Array.isArray(rawStats?.crashes) ? [...rawStats.crashes] : [],
        softGateEvents:
          rawStats && typeof rawStats.softGateEvents === 'object'
            ? { ...rawStats.softGateEvents }
            : { shown: 0, dismissed: 0, cta_click: 0 },
      };
      const evType = String(parsed.type || '').trim();
      if (evType === 'tab_view') {
        const tab = String(parsed.tab || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
        if (tab) {
          stats.tabViews[tab] = (Number(stats.tabViews[tab]) || 0) + 1;
        }
      } else if (evType === 'soft_gate') {
        const act = String(parsed.action || '').trim();
        const ALLOWED_SOFT_GATE = new Set(['shown', 'dismissed', 'cta_click']);
        if (ALLOWED_SOFT_GATE.has(act)) {
          stats.softGateEvents[act] = (Number(stats.softGateEvents[act]) || 0) + 1;
        }
      } else if (evType === 'crash') {
        const createdAtIso = new Date().toISOString();
        const fullStack = String(
          parsed.stack || parsed.componentStack || parsed.stackSummary || ''
        ).slice(0, 2000);
        const tabName = String(parsed.tab || parsed.screen || '')
          .trim()
          .slice(0, 64);
        stats.crashes.unshift({
          id: 'cr-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
          message: String(parsed.message || 'Unknown error').slice(0, 500),
          stackSummary: String(parsed.stackSummary || fullStack).slice(0, 500),
          stack: fullStack,
          componentStack: String(
            parsed.componentStack || parsed.stackSummary || ''
          ).slice(0, 2000),
          platform: String(parsed.platform || 'unknown').slice(0, 32),
          appVersion: String(parsed.appVersion || '1.0.9').slice(0, 32),
          ...(tabName ? { tab: tabName, screen: tabName } : {}),
          createdAt: createdAtIso,
          timestamp: createdAtIso,
        });
        stats.crashes = stats.crashes.slice(0, 50);
      }
      writeStore('telemetry_stats', TELEMETRY_FILE, stats);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/telemetry' && req.method === 'GET') {
    const admin = getAuthUserFromRequest(req);
    if (!admin) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
    }
    if (!isUserAdmin(admin)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'FORBIDDEN' }));
    }
    const rawStats = readStore('telemetry_stats', TELEMETRY_FILE, { tabViews: {}, crashes: [] });
    const tabViews = rawStats && typeof rawStats.tabViews === 'object' ? rawStats.tabViews : {};
    const crashes = (Array.isArray(rawStats?.crashes) ? rawStats.crashes : [])
      .map((cr, idx) => {
        if (!cr || typeof cr !== 'object') return null;
        const createdAt = String(cr.createdAt || cr.timestamp || '');
        const stackText = String(cr.stack || cr.componentStack || cr.stackSummary || '');
        const tabName = String(cr.tab || cr.screen || '');
        return {
          ...cr,
          id: String(cr.id || `cr-${idx}`),
          message: String(cr.message || 'Unknown error'),
          stack: stackText,
          componentStack: String(cr.componentStack || cr.stackSummary || ''),
          stackSummary: String(cr.stackSummary || stackText).slice(0, 500),
          platform: String(cr.platform || 'unknown'),
          appVersion: String(cr.appVersion || ''),
          ...(tabName ? { tab: tabName, screen: tabName } : {}),
          createdAt,
          timestamp: String(cr.timestamp || createdAt),
        };
      })
      .filter(Boolean)
      .sort((a, b) => (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0))
      .slice(0, 50);
    const totalTabViews = Object.values(tabViews).reduce((sum, v) => sum + (Number(v) || 0), 0);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(
      JSON.stringify({
        tabViews,
        crashes,
        totalTabViews,
        totalCrashes: crashes.length,
      })
    );
  }

  if (url.pathname === '/api/admin/telemetry/clear-crashes' && req.method === 'POST') {
    const admin = getAuthUserFromRequest(req);
    if (!admin) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
    }
    if (!isUserAdmin(admin)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'FORBIDDEN' }));
    }
    const rawStats = readStore('telemetry_stats', TELEMETRY_FILE, { tabViews: {}, crashes: [] });
    const nextStats = {
      tabViews: rawStats && typeof rawStats.tabViews === 'object' ? rawStats.tabViews : {},
      crashes: [],
      ...(rawStats && typeof rawStats.softGateEvents === 'object'
        ? { softGateEvents: rawStats.softGateEvents }
        : {}),
    };
    writeStore('telemetry_stats', TELEMETRY_FILE, nextStats);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, totalCrashes: 0, crashes: [] }));
  }

  // 5.5) YÖNETİCİYE ÖZEL ADMIN PANELİ UÇ NOKTALARI (/api/admin/*)
  if (url.pathname === '/api/admin/reports' && req.method === 'GET') {
    const adminUser = getAuthUserFromRequest(req);
    const adminSecret = process.env.ADMIN_SECRET || '';
    const hasSecret = adminSecret && req.headers['x-admin-secret'] === adminSecret;
    if (!hasSecret && !adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    const items = readStore('admin_reports', ADMIN_REPORTS_FILE, []).filter(
      (r) => !r.hiddenByAdmin
    );
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, total: items.length, items }));
  }

  if (url.pathname === '/api/admin/reports/resolve' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const reports = [...readStore('admin_reports', ADMIN_REPORTS_FILE, [])];
      const idx = reports.findIndex((r) => r.id === parsed.reportId);
      const targetReport = idx >= 0 ? reports[idx] : null;
      if (parsed.deleteContent && targetReport) {
        if (targetReport.type === 'chat') {
          const msgs = readStore('global_chat', GLOBAL_CHAT_FILE, []).filter(
            (m) => m.id !== targetReport.targetId
          );
          writeStore('global_chat', GLOBAL_CHAT_FILE, msgs);
        } else if (targetReport.type === 'deck_share') {
          const shares = readStore('deck_shares', DECK_SHARES_FILE, getDefaultDeckShares()).filter(
            (d) => d.id !== targetReport.targetId
          );
          writeStore('deck_shares', DECK_SHARES_FILE, shares);
        }
      }
      if (idx >= 0) {
        reports[idx].status = 'closed';
        reports[idx].hiddenByAdmin = true;
      }
      writeStore('admin_reports', ADMIN_REPORTS_FILE, reports);
      const visible = reports.filter((r) => !r.hiddenByAdmin);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, items: visible }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/chat/delete' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const msgs = readStore('global_chat', GLOBAL_CHAT_FILE, []).filter(
        (m) => m.id !== parsed.messageId
      );
      writeStore('global_chat', GLOBAL_CHAT_FILE, msgs);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/deck-shares/edit' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const deckShareId = String(parsed.deckShareId || '').trim();
      const title = sanitizeChatText(parsed.title || '', 60);
      const description = sanitizeChatText(parsed.description || '', 300);
      if (!deckShareId || !title || description.length < 3) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'INVALID_SHARE_UPDATE' }));
      }
      const shares = [...readStore('deck_shares', DECK_SHARES_FILE, getDefaultDeckShares())];
      const idx = shares.findIndex((d) => d.id === deckShareId);
      if (idx < 0) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'NOT_FOUND' }));
      }
      shares[idx] = {
        ...shares[idx],
        title,
        description,
        editedByAdminAt: new Date().toISOString(),
      };
      writeStore('deck_shares', DECK_SHARES_FILE, shares);
      const { likedBy, dislikedBy, reportedBy, ...safeItem } = shares[idx];
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, item: safeItem }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/deck-shares/delete' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const shares = readStore('deck_shares', DECK_SHARES_FILE, getDefaultDeckShares()).filter(
        (d) => d.id !== parsed.deckShareId
      );
      writeStore('deck_shares', DECK_SHARES_FILE, shares);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/news/add' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const category = normalizeNewsCategory(parsed.category, parsed.tag, parsed.title);
      const catMeta = NEWS_CATEGORY_META[category] || NEWS_CATEGORY_META.announcement;
      const pinned = Boolean(parsed.pinned);
      const sourceLang = String(parsed.lang || 'tr').trim().toLowerCase() || 'tr';
      const title = String(parsed.title || '').trim().slice(0, 140);
      const rawSummary = String(parsed.summary || '').trim().slice(0, 2000);
      const fullContent = String(parsed.fullContent || rawSummary).trim().slice(0, 4000);
      const summary = rawSummary.length > 360 ? `${rawSummary.slice(0, 357)}...` : rawSummary;
      const customTag = String(parsed.tag || '').trim().slice(0, 40);
      const tag = customTag || (sourceLang === 'tr' ? catMeta.tagTr : catMeta.tagEn);
      const tagEn = customTag || catMeta.tagEn;
      const imageUrl =
        typeof parsed.imageUrl === 'string' && /^https?:\/\//i.test(parsed.imageUrl.trim())
          ? parsed.imageUrl.trim().slice(0, 500)
          : '';
      const sourceUrl =
        typeof parsed.sourceUrl === 'string' && /^https?:\/\//i.test(parsed.sourceUrl.trim())
          ? parsed.sourceUrl.trim().slice(0, 500)
          : '';

      if (title.length < 3 || rawSummary.length < 5) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'NEWS_FIELDS_REQUIRED' }));
      }
      const existing = readStore('remote_news', NEWS_FILE, []);
      const nowIso = new Date().toISOString();
      const entry = {
        id: 'news-' + Date.now(),
        isAdmin: true,
        source: 'admin',
        sourceLang,
        category,
        pinned,
        tag,
        tagEn,
        tagColor: catMeta.color,
        publishedAt: nowIso,
        date: new Date(nowIso).toLocaleString('tr-TR'),
        dateEn: new Date(nowIso).toLocaleString('en-US'),
        title,
        titleEn: String(parsed.titleEn || '').trim().slice(0, 140) || (sourceLang === 'en' ? title : ''),
        summary,
        summaryEn: String(parsed.summaryEn || '').trim().slice(0, 600) || (sourceLang === 'en' ? summary : ''),
        fullContent,
        fullContentEn: String(parsed.fullContentEn || '').trim().slice(0, 4000) || (sourceLang === 'en' ? fullContent : ''),
        imageUrl,
        sourceUrl,
        highlights: [],
        highlightsEn: [],
        translations: {},
      };
      const altLang = sourceLang === 'en' ? 'tr' : 'en';
      await translateNewsItemToLang(entry, altLang).catch((err) => logServerNonFatal('admin-news-tr', err));

      const updated = sortNewsArchive([entry, ...(Array.isArray(existing) ? existing : [])]).slice(0, 60);
      await writeStore('remote_news', NEWS_FILE, updated);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, item: entry, items: updated }));
    } catch (e) {
      logServerNonFatal('admin-news-add', e);
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/news/pin' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const newsId = String(parsed.newsId || '').trim();
      if (!newsId) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'NEWS_ID_REQUIRED' }));
      }
      const existing = readStore('remote_news', NEWS_FILE, []);
      const updated = sortNewsArchive(
        (Array.isArray(existing) ? existing : []).map((n) =>
          n && n.id === newsId ? { ...n, pinned: Boolean(parsed.pinned) } : n
        )
      );
      await writeStore('remote_news', NEWS_FILE, updated);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, items: updated }));
    } catch (e) {
      logServerNonFatal('admin-news-pin', e);
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/news/delete' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const existing = readStore('remote_news', NEWS_FILE, []);
      const updated = sortNewsArchive(
        (Array.isArray(existing) ? existing : []).filter((n) => n.id !== parsed.newsId)
      );
      await writeStore('remote_news', NEWS_FILE, updated);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, items: updated }));
    } catch (e) {
      logServerNonFatal('admin-news-delete', e);
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/support' && req.method === 'GET') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    const items = readStore('support_tickets', SUPPORT_FILE, []).filter(
      (t) => !t.hiddenByAdmin
    );
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, items }));
  }

  if (url.pathname === '/api/my-tickets' && req.method === 'GET') {
    const user = getAuthUserFromRequest(req);
    if (!user) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    }
    const tickets = readStore('support_tickets', SUPPORT_FILE, []).filter(
      (t) => t.userId === user.userId
    );
    const reports = readStore('admin_reports', ADMIN_REPORTS_FILE, []).filter(
      (r) => r.reportedByUserId === user.userId
    );
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, tickets, reports }));
  }

  if (url.pathname === '/api/admin/support/reply' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const reply = String(parsed.reply || '').trim().slice(0, 600);
      if (reply.length < 2) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'REPLY_REQUIRED' }));
      }
      const list = [...readStore('support_tickets', SUPPORT_FILE, [])];
      const idx = list.findIndex((t) => t.id === parsed.ticketId);
      if (idx >= 0) {
        list[idx].adminReply = reply;
        list[idx].repliedAt = new Date().toISOString();
        list[idx].repliedBy = adminUser.displayName;
        list[idx].status = 'replied';
        writeStore('support_tickets', SUPPORT_FILE, list);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, items: list.filter((t) => !t.hiddenByAdmin) }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/reports/reply' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const reply = String(parsed.reply || '').trim().slice(0, 600);
      if (reply.length < 2) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'REPLY_REQUIRED' }));
      }
      const list = [...readStore('admin_reports', ADMIN_REPORTS_FILE, [])];
      const idx = list.findIndex((r) => r.id === parsed.reportId);
      if (idx >= 0) {
        list[idx].adminReply = reply;
        list[idx].repliedAt = new Date().toISOString();
        list[idx].repliedBy = adminUser.displayName;
        list[idx].status = 'replied';
        writeStore('admin_reports', ADMIN_REPORTS_FILE, list);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, items: list.filter((r) => !r.hiddenByAdmin) }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/support/resolve' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const list = [...readStore('support_tickets', SUPPORT_FILE, [])];
      const idx = list.findIndex((t) => t.id === parsed.ticketId);
      if (idx >= 0) {
        list[idx].status = 'closed';
        list[idx].hiddenByAdmin = true;
        writeStore('support_tickets', SUPPORT_FILE, list);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, items: list.filter((t) => !t.hiddenByAdmin) }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/users' && req.method === 'GET') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    const users = readStore('auth_users', USERS_FILE, []).map((u) => {
      const currentPassword = u.adminPasswordEnc
        ? decryptSensitiveText(u.adminPasswordEnc, u.salt)
        : null;
      const recoveryWords = u.recoveryEncrypted
        ? decryptRecoveryWord(u.recoveryEncrypted, u.salt)
        : typeof u.recoveryWords === 'string' && u.recoveryWords.trim()
        ? u.recoveryWords.trim()
        : Array.isArray(u.recoveryWords) && u.recoveryWords.length > 0
        ? u.recoveryWords.join(' ')
        : null;
      return {
        userId: u.userId,
        displayName: u.username,
        email: u.email,
        tag: u.tag || null,
        trophies: typeof u.trophies === 'number' ? u.trophies : null,
        banned: Boolean(u.banned),
        isAdmin: isUserAdmin(u),
        isPro: hasProAccess(u),
        proExpiresAt: u.proExpiresAt || null,
        createdAt: u.createdAt,
        currentPassword,
        recoveryWords,
        hasRecovery: Boolean(u.recoveryHash || u.recoveryEncrypted || recoveryWords),
      };
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, items: users }));
  }

  if (url.pathname === '/api/admin/users/update-credentials' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const targetId = String(parsed.userId || '').trim();
      const targetEmail = String(parsed.email || '').trim().toLowerCase();
      const targetTag = normalizePlayerTag(parsed.tag || '');

      const hasNewPassword =
        parsed.newPassword !== undefined && String(parsed.newPassword).length > 0;
      const newPassword = hasNewPassword ? String(parsed.newPassword) : '';
      const hasNewRecovery =
        parsed.newRecoveryWords !== undefined &&
        String(parsed.newRecoveryWords).trim().length > 0;
      const newRecoveryWords = hasNewRecovery
        ? String(parsed.newRecoveryWords).trim().toLowerCase()
        : '';

      if (!hasNewPassword && !hasNewRecovery) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'CREDENTIALS_EMPTY' }));
      }
      if (hasNewPassword && newPassword.length < 6) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'PASSWORD_TOO_SHORT' }));
      }
      if (hasNewRecovery && newRecoveryWords.length < 2) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'RECOVERY_TOO_SHORT' }));
      }

      const users = [...readStore('auth_users', USERS_FILE, [])];
      let idx = -1;
      if (targetId) {
        idx = users.findIndex((u) => u.userId === targetId);
      }
      if (idx < 0 && targetEmail) {
        idx = users.findIndex((u) => String(u.email || '').trim().toLowerCase() === targetEmail);
      }
      if (idx < 0 && targetTag) {
        const matched = findUserByTag(users, targetTag);
        if (matched) {
          idx = users.findIndex((u) => u.userId === matched.userId);
        }
      }
      if (idx < 0 || !users[idx]) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'ACCOUNT_NOT_FOUND' }));
      }

      const found = { ...users[idx] };
      if (!found.salt) {
        found.salt = crypto.randomBytes(16).toString('hex');
      }
      if (hasNewPassword) {
        found.passwordHash = await hashPinAsync(newPassword, found.salt);
        const pwEnc = encryptSensitiveText(newPassword, found.salt);
        if (pwEnc) {
          found.adminPasswordEnc = pwEnc;
        }
        found.failedPwAttempts = 0;
        found.pwLockedUntil = null;
      }
      if (hasNewRecovery) {
        found.recoveryHash = await hashPinAsync(newRecoveryWords, found.salt);
        const recEnc = encryptRecoveryWord(newRecoveryWords, found.salt);
        if (recEnc) {
          found.recoveryEncrypted = recEnc;
        }
      }

      users[idx] = found;
      await writeStore('auth_users', USERS_FILE, users);
      if (hasNewPassword) {
        invalidateUserSessions(found.userId, getBearerToken(req));
      }
      if (hasNewRecovery) {
        syncSessionRecoveryFlags(found.userId, found);
      }

      const currentPassword = found.adminPasswordEnc
        ? decryptSensitiveText(found.adminPasswordEnc, found.salt)
        : null;
      const recoveryWords = found.recoveryEncrypted
        ? decryptRecoveryWord(found.recoveryEncrypted, found.salt)
        : null;

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          userId: found.userId,
          currentPassword,
          recoveryWords,
          hasRecovery: Boolean(found.recoveryHash || found.recoveryEncrypted),
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/users/pro' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const targetId = String(parsed.userId || '').trim();
      const action = String(parsed.action || 'grant_30d').trim();
      const users = [...readStore('auth_users', USERS_FILE, [])];
      const idx = users.findIndex((u) => u.userId === targetId);
      if (idx < 0) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'ACCOUNT_NOT_FOUND' }));
      }
      if (action === 'revoke') {
        users[idx] = { ...users[idx], isPro: false, proExpiresAt: null };
      } else {
        const currentExp = users[idx].proExpiresAt
          ? new Date(users[idx].proExpiresAt).getTime()
          : 0;
        const baseMs = currentExp > Date.now() ? currentExp : Date.now();
        const nextExp = new Date(baseMs + 30 * 24 * 60 * 60 * 1000).toISOString();
        users[idx] = { ...users[idx], isPro: true, proExpiresAt: nextExp };
      }
      writeStore('auth_users', USERS_FILE, users);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          userId: users[idx].userId,
          isPro: hasProAccess(users[idx]),
          proExpiresAt: users[idx].proExpiresAt || null,
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/users/ban' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const users = [...readStore('auth_users', USERS_FILE, [])];
      const idx = users.findIndex((u) => u.userId === parsed.userId);
      if (idx < 0 || isUserAdmin(users[idx])) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'CANNOT_BAN_TARGET' }));
      }
      users[idx].banned = Boolean(parsed.banned);
      writeStore('auth_users', USERS_FILE, users);
      if (users[idx].banned) {
        const sessions = { ...readStore('auth_sessions', SESSIONS_FILE, {}) };
        Object.keys(sessions).forEach((tok) => {
          if (sessions[tok]?.userId === users[idx].userId) delete sessions[tok];
        });
        writeStore('auth_sessions', SESSIONS_FILE, sessions);
        activePresenceMap.delete(users[idx].userId);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, banned: users[idx].banned }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/admin/users/delete' && req.method === 'POST') {
    const adminUser = getAuthUserFromRequest(req);
    if (!adminUser?.isAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'ADMIN_REQUIRED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const targetId = String(parsed.userId || '').trim();
      const users = readStore('auth_users', USERS_FILE, []);
      const target = users.find((u) => u.userId === targetId);
      if (!target || isUserAdmin(target) || target.userId === adminUser.userId) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'CANNOT_DELETE_TARGET' }));
      }
      await deleteUserAccountAndData(target.userId);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true, userId: target.userId }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  // 0) KULLANICI TERCİHLERİNİ OKU / KAYDET (/api/prefs — Oturuma İzole)
  if (url.pathname === '/api/prefs') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'UNAUTHORIZED' }));
    }
    if (req.method === 'GET') {
      if (CLOUD_STORE_ENABLED) {
        await loadCloudStoreKey(
          getUserPrefsStoreKey(authUser.userId),
          getUserPrefsFilePath(authUser.userId),
          { lastTag: null, savedAccounts: [], savedDecks: [], blockedAuthors: [] }
        );
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(readUserPrefs(authUser.userId)));
    }
    if (req.method === 'POST') {
      if (isRateLimited(req, 'user_prefs_post', 30, 60 * 1000, authUser)) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
      }
      try {
        const parsed = await readPostBody(req);
        const updated = await writeUserPrefs(authUser.userId, parsed);
        if (Array.isArray(parsed?.blockedAuthors)) {
          const users = [...readStore('auth_users', USERS_FILE, [])];
          const uIdx = users.findIndex((u) => u.userId === authUser.userId);
          if (uIdx >= 0) {
            users[uIdx] = { ...users[uIdx], blockedAuthors: updated.blockedAuthors || [] };
            writeStore('auth_users', USERS_FILE, users);
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(updated));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'BAD_JSON' }));
      }
    }
  }

  // 1) TÜM RESMİ KARTLARI GETİR (/api/cards — 24 saat TTL)
  if (url.pathname === '/api/cards') {
    try {
      if (cachedCards && Date.now() - cachedCardsAt < CARDS_CACHE_TTL_MS) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(cachedCards));
      }
      const cardsRes = await fetchFromSupercell('/cards', customKey);
      if (cardsRes.status === 200 && cardsRes.data?.items) {
        cachedCards = cardsRes.data;
        cachedCardsAt = Date.now();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(cardsRes.data));
      }
      if (cachedCards) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(cachedCards));
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ items: [] }));
    } catch (error) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(cachedCards || { items: [] }));
    }
  }

  // 1.4) ÖZGÜN META DESTE MOTORU (/api/meta-decks & /api/arena-decks — Resmi Supercell Battlelog + Kalıcı Havuz)
  if (url.pathname === '/api/meta-decks' && req.method === 'GET') {
    const pageNum = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const wantsRefresh = url.searchParams.get('refresh') === '1';
    const refreshUser = wantsRefresh ? getAuthUserFromRequest(req) : null;
    const forceRefresh =
      wantsRefresh &&
      (Boolean(refreshUser?.isAdmin) || !isRateLimited(req, 'force_refresh_meta', 1, 3 * 60 * 1000, refreshUser));
    const sortParam = String(url.searchParams.get('sort') || 'popular').trim().toLowerCase();
    const rawPlayerTag = String(url.searchParams.get('playerTag') || '').trim().toUpperCase();
    const cardIdsParam = String(url.searchParams.get('cardIds') || '').trim();
    const filterCardIds = cardIdsParam
      ? cardIdsParam.split(',').map((x) => Number(x.trim())).filter(Boolean)
      : [];
    const pageSize = 12;
    try {
      let playerIndex = null;
      if (sortParam === 'bestforme' && rawPlayerTag) {
        const formattedTag = rawPlayerTag.startsWith('#') ? rawPlayerTag : `#${rawPlayerTag}`;
        let pCached = getTimedCache(playerProfileCache, formattedTag, PLAYER_CACHE_TTL_MS);
        if (!pCached && customKey) {
          const pRes = await fetchFromSupercell(`/players/${encodeURIComponent(formattedTag)}`, customKey);
          if (pRes.status === 200 && Array.isArray(pRes.data?.cards)) {
            pCached = { profile: pRes.data };
          }
        }
        if (Array.isArray(pCached?.profile?.cards)) {
          playerIndex = buildServerPlayerCardIndex(pCached.profile.cards);
        }
      }
      const engineResult = await getMetaDecksData(customKey, forceRefresh);
      const rawDecks = Array.isArray(engineResult?.decks) ? engineResult.decks : [];
      const competitiveDecks = rawDecks.filter(
        (d) =>
          (d.source !== 'live-api' || Number(d.arenaNum || 0) >= 15) &&
          Array.isArray(d.cards) &&
          d.cards.some((c) => Boolean(c?.evo || c?.hero))
      );
      const baseDecks = competitiveDecks.length >= 12 ? competitiveDecks : rawDecks;
      const minBrowseUses = sortParam === 'winrate' ? 12 : sortParam === 'bestforme' ? 6 : 8;
      let scopedDecks = baseDecks;
      if (filterCardIds.length === 0) {
        const highSample = baseDecks.filter(
          (d) => d.source !== 'live-api' || Number(d.uses || 0) >= minBrowseUses
        );
        if (highSample.filter((d) => d.source === 'live-api').length >= 24) {
          scopedDecks = highSample;
        }
      }
      const sortedDecks = sortMetaDecksList(scopedDecks, sortParam, playerIndex);
      const filteredDecks =
        filterCardIds.length > 0
          ? sortedDecks.filter((d) => {
              const deckIds = new Set((d.cards || []).map((c) => Number(c.id || 0)));
              return filterCardIds.every((fid) => deckIds.has(fid));
            })
          : sortedDecks;
      let finalDecks = filteredDecks;
      if (sortParam === 'bestforme' && playerIndex) {
        const adapted = buildPersonalized100MetaDecks(
          filteredDecks,
          playerIndex,
          getOfficialCardIndexes(),
          filterCardIds
        );
        if (adapted.length > 0) {
          const adaptedVariantKeys = new Set(adapted.map((d) => buildDeckVariantKey(d.cards)));
          finalDecks = [
            ...adapted,
            ...filteredDecks.filter((d) => !adaptedVariantKeys.has(buildDeckVariantKey(d.cards))),
          ];
        }
      }
      const seenMetaIds = new Set();
      finalDecks = finalDecks.filter((d) => {
        const idKey = String(d?.id || '');
        if (!idKey || seenMetaIds.has(idKey)) return false;
        seenMetaIds.add(idKey);
        return true;
      });
      const totalPages = Math.max(1, Math.ceil(finalDecks.length / pageSize));
      const safePage = Math.min(pageNum, totalPages);
      const start = (safePage - 1) * pageSize;
      const items = finalDecks.slice(start, start + pageSize);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          page: safePage,
          totalPages,
          totalMatches: finalDecks.length,
          sort: sortParam,
          source: engineResult?.source || 'curated-fallback',
          updatedAt: engineResult?.updatedAt || new Date().toISOString(),
          liveBattleCount: engineResult?.liveBattleCount || 0,
          poolSize: rawDecks.filter((d) => d.source === 'live-api').length,
          items,
        })
      );
    } catch (e) {
      const fallbackAll = sortMetaDecksList(
        ARENA_FALLBACK_PRESETS.slice()
          .reverse()
          .filter((p) => Number(p.maxArena || 0) >= 16)
          .map((p, idx) => hydrateCuratedDeckItem(p, p.maxArena, idx))
          .filter((d) => Array.isArray(d.cards) && d.cards.some((c) => Boolean(c?.evo || c?.hero))),
        sortParam
      );
      const filteredFallback =
        filterCardIds.length > 0
          ? fallbackAll.filter((d) => {
              const deckIds = new Set((d.cards || []).map((c) => Number(c.id || 0)));
              return filterCardIds.every((fid) => deckIds.has(fid));
            })
          : fallbackAll;
      const totalPages = Math.max(1, Math.ceil(filteredFallback.length / pageSize));
      const safePage = Math.min(pageNum, totalPages);
      const start = (safePage - 1) * pageSize;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          page: safePage,
          totalPages,
          totalMatches: filteredFallback.length,
          sort: sortParam,
          source: 'curated-fallback',
          items: filteredFallback.slice(start, start + pageSize),
        })
      );
    }
  }

  if (url.pathname === '/api/deck-ratings' && req.method === 'GET') {
    const authUser = getAuthUserFromRequest(req);
    const voterKey =
      authUser?.userId ||
      String(req.headers['x-voter-id'] || url.searchParams.get('voterId') || 'anon');
    const summary = summarizeDeckRatings(voterKey);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, ...summary }));
  }

  if (url.pathname === '/api/deck-ratings/rate' && req.method === 'POST') {
    const authUser = getAuthUserFromRequest(req);
    if (!authUser) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'AUTH_REQUIRED' }));
    }
    if (isRateLimited(req, 'deck_rate', 40, 60 * 1000, authUser)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    try {
      const parsed = await readPostBody(req);
      const deckId = String(parsed.deckId || '').trim().slice(0, 120);
      const rawRating = parseInt(parsed.rating, 10);
      const isUnrate = parsed.action === 'unrate' || rawRating === 0;
      const rating = Math.max(1, Math.min(5, rawRating || 5));
      if (!deckId) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'DECK_ID_REQUIRED' }));
      }
      const voterKey = authUser.userId;
      const store = { ...readStore('deck_ratings', DECK_RATINGS_FILE, {}) };
      const current = store[deckId] || { votes: {}, deck: null };
      const nextVotes = { ...(current.votes || {}) };
      if (isUnrate) {
        delete nextVotes[voterKey];
      } else {
        nextVotes[voterKey] = rating;
      }
      current.votes = nextVotes;
      if (parsed.deck && Array.isArray(parsed.deck.cards) && parsed.deck.cards.length === 8) {
        current.deck = {
          id: deckId,
          title: String(parsed.deck.title || 'Meta Deste').slice(0, 90),
          titleEn: String(parsed.deck.titleEn || parsed.deck.title || 'Meta Deck').slice(0, 90),
          winRate: parsed.deck.winRate || 55.0,
          avgElixir: parsed.deck.avgElixir || '3.5',
          matchesCount: parsed.deck.matchesCount || '5.2k',
          cards: parsed.deck.cards.slice(0, 8),
        };
      }
      current.updatedAt = new Date().toISOString();
      if (Object.keys(current.votes).length === 0) {
        delete store[deckId];
      } else {
        store[deckId] = current;
      }
      writeStore('deck_ratings', DECK_RATINGS_FILE, store);
      const summary = summarizeDeckRatings(voterKey);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          deckId,
          rating: summary.summaries[deckId] || { avgRating: 0, voteCount: 0, userVote: 0 },
          ...summary,
        })
      );
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'BAD_REQUEST' }));
    }
  }

  if (url.pathname === '/api/arena-decks' && req.method === 'GET') {
    const arenaNum = Math.max(0, Math.min(32, parseInt(url.searchParams.get('arena') || '1', 10) || 0));
    const pageNum = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const sortParam = String(url.searchParams.get('sort') || 'popular').trim().toLowerCase();
    const pageSize = 8;
    const cacheKey = `arena-${arenaNum}-p${pageNum}-s${sortParam}`;
    const cached = getTimedCache(arenaDecksCache, cacheKey, ARENA_DECKS_TTL_MS);
    if (cached && cached.items?.length > 0) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          arena: arenaNum,
          page: pageNum,
          totalPages: cached.totalPages,
          sort: sortParam,
          source: cached.source || 'curated-fallback',
          items: cached.items,
        })
      );
    }
    try {
      const engineResult = await getMetaDecksData(customKey, false);
      const liveAll =
        arenaNum <= 15
          ? buildLivePoolDecks(getOfficialCardIndexes(), { competitiveOnly: false }).decks
          : Array.isArray(engineResult?.decks)
          ? engineResult.decks
          : [];
      const exactLive = liveAll
        .filter((d) => {
          if (d.source !== 'live-api') return false;
          const cardsList = Array.isArray(d.cards) ? d.cards : [];
          if (!isDeckLegalForArenaServer(cardsList, arenaNum)) return false;
          if (arenaNum === 0) return Number(d.arenaNum ?? -1) === 0;
          if (arenaNum <= 15) return Number(d.arenaNum ?? -1) === arenaNum;
          return Number(d.arenaNum ?? -1) >= 16;
        })
        .map((d) => ({
          ...d,
          arenaNum,
          cards: enforceArenaDeckSlotsServer(d.cards, arenaNum),
        }));
      const curatedArena = buildFallbackArenaDecks(arenaNum);
      const seenArenaKeys = new Set();
      const combined = [];
      [...exactLive, ...curatedArena.map((d) => ({ ...d, arenaNum }))].forEach((d) => {
        const variantKey = buildDeckVariantKey(d.cards);
        const idKey = String(d?.id || '');
        if (variantKey && seenArenaKeys.has(`v:${variantKey}`)) return;
        if (idKey && seenArenaKeys.has(`i:${idKey}`)) return;
        if (variantKey) seenArenaKeys.add(`v:${variantKey}`);
        if (idKey) seenArenaKeys.add(`i:${idKey}`);
        combined.push(d);
      });
      const sortedCombined = sortMetaDecksList(combined, sortParam);
      const totalPages = Math.max(1, Math.ceil(sortedCombined.length / pageSize));
      const safePage = Math.min(pageNum, totalPages);
      const start = (safePage - 1) * pageSize;
      const items = sortedCombined.slice(start, start + pageSize);
      const source = exactLive.length > 0 ? 'live-api' : 'curated-fallback';
      if (items.length > 0) {
        setTimedCache(arenaDecksCache, cacheKey, { totalPages, items, source }, 200);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({ ok: true, arena: arenaNum, page: safePage, totalPages, sort: sortParam, source, items })
      );
    } catch (e) {
      const fallbackItems = sortMetaDecksList(buildFallbackArenaDecks(arenaNum), sortParam);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ok: true,
          arena: arenaNum,
          page: 1,
          totalPages: 1,
          sort: sortParam,
          source: 'curated-fallback',
          items: fallbackItems,
        })
      );
    }
  }

  // 1.5) UZAKTAN YÖNETİLEBİLİR & OTOMATİK CANLI HABERLER (/api/news)
  if (url.pathname === '/api/news' && req.method === 'GET') {
    const reqLang = String(url.searchParams.get('lang') || 'tr').trim().toLowerCase() || 'tr';
    const wantsNewsRefresh = url.searchParams.get('refresh') === '1';
    const newsRefreshUser = wantsNewsRefresh ? getAuthUserFromRequest(req) : null;
    const forceNewsRefresh =
      wantsNewsRefresh &&
      (Boolean(newsRefreshUser?.isAdmin) || !isRateLimited(req, 'force_refresh_news', 2, 3 * 60 * 1000, newsRefreshUser));

    let archive = readStore('remote_news', NEWS_FILE, []);
    const hasOfficialBlog = Array.isArray(archive) && archive.some((n) => String(n?.id || '').startsWith('sc-blog-'));
    const cacheStale = !hasOfficialBlog || Date.now() - lastOfficialNewsSyncAt > NEWS_SYNC_INTERVAL_MS;

    if (forceNewsRefresh || !hasOfficialBlog) {
      archive = await syncOfficialClashRoyaleNews({
        force: forceNewsRefresh,
        prewarmLangs: reqLang && reqLang !== 'en' ? [reqLang] : ['tr'],
      }).catch((err) => {
        logServerNonFatal('news-route-sync', err);
        return readStore('remote_news', NEWS_FILE, DEFAULT_NEWS_ITEMS);
      });
    } else if (cacheStale) {
      syncOfficialClashRoyaleNews({
        force: false,
        prewarmLangs: reqLang && reqLang !== 'en' ? [reqLang] : ['tr'],
      }).catch((err) => logServerNonFatal('news-bg-sync', err));
    }

    let liveApiItems = [];
    try {
      const nowMs = Date.now();
      if (forceNewsRefresh || !global.__cachedLiveNews || nowMs - (global.__cachedLiveNewsAt || 0) > 15 * 60 * 1000) {
        const built = [];
        const existingById = new Map(
          (Array.isArray(archive) ? archive : []).filter((n) => n && n.id).map((n) => [String(n.id), n])
        );

        const [gtRes, chRes] = await Promise.all([
          fetchFromSupercell('/globaltournaments', customKey).catch(() => ({ status: 0, data: null })),
          fetchFromSupercell('/challenges', customKey).catch(() => ({ status: 0, data: null })),
        ]);

        const tournaments = gtRes?.data?.items || [];
        if (tournaments.length > 0) {
          const gt = tournaments[0];
          const gtId = `live-gt-${gt.tag || 'current'}`;
          const prevGt = existingById.get(gtId);
          const gtPublishedAt = prevGt?.publishedAt || gt.startTime || new Date().toISOString();
          built.push({
            id: gtId,
            source: 'supercell_api',
            sourceLang: 'tr',
            category: 'season',
            pinned: Boolean(prevGt?.pinned),
            tag: '🏆 CANLI KÜRESEL TURNUVA',
            tagEn: '🏆 LIVE GLOBAL TOURNAMENT',
            tagColor: '#FFB800',
            publishedAt: gtPublishedAt,
            title: gt.title || 'Küresel Turnuva Aktif!',
            titleEn: gt.title || 'Global Tournament Active!',
            summary: `Resmi Clash Royale API üzerinden canlı alındı. Maksimum kayıp hakkı: ${gt.maxLosses || 5}, seviye sınırı: ${gt.minExpLevel || 1}.`,
            summaryEn: `Fetched live from the official Clash Royale API. Max losses: ${gt.maxLosses || 5}, min king level: ${gt.minExpLevel || 1}.`,
            fullContent: `Resmi Clash Royale API üzerinden canlı alındı. Oyun Modu: ${gt.gameMode?.name || 'Turnuva Modu'}. Maksimum kayıp hakkı: ${gt.maxLosses || 5}, minimum kral seviyesi: ${gt.minExpLevel || 1}.`,
            fullContentEn: `Fetched live from the official Clash Royale API. Game Mode: ${gt.gameMode?.name || 'Tournament Mode'}. Max losses: ${gt.maxLosses || 5}, min king level: ${gt.minExpLevel || 1}.`,
            highlights: [`🎮 Oyun Modu: ${gt.gameMode?.name || 'Turnuva Modu'}`],
            highlightsEn: [`🎮 Game Mode: ${gt.gameMode?.name || 'Tournament Mode'}`],
            imageUrl: prevGt?.imageUrl || '',
            sourceUrl: 'https://supercell.com/en/games/clashroyale/blog/',
            translations: prevGt?.translations || {},
          });
        }

        const challengeGroups = chRes?.data || [];
        if (Array.isArray(challengeGroups) && challengeGroups.length > 0) {
          const firstGroup = challengeGroups[0];
          const ch = firstGroup?.challenges?.[0];
          if (ch) {
            const chId = `live-ch-${ch.id || 'current'}`;
            const prevCh = existingById.get(chId);
            const chPublishedAt = prevCh?.publishedAt || firstGroup.startTime || new Date().toISOString();
            built.push({
              id: chId,
              source: 'supercell_api',
              sourceLang: 'en',
              category: 'season',
              pinned: Boolean(prevCh?.pinned),
              tag: '⚔️ CANLI MÜCADELE & ETKİNLİK',
              tagEn: '⚔️ LIVE CHALLENGE & EVENT',
              tagColor: '#D946EF',
              publishedAt: chPublishedAt,
              title: ch.name || 'Özel Mücadele Etkinliği',
              titleEn: ch.name || 'Special Challenge Event',
              summary: ch.description || 'Resmi Clash Royale API üzerinden alınan güncel oyun içi mücadele etkinliği.',
              summaryEn: ch.description || 'Current in-game challenge fetched live from the official Clash Royale API.',
              fullContent: ch.description || 'Current in-game challenge fetched live from the official Clash Royale API.',
              fullContentEn: ch.description || 'Current in-game challenge fetched live from the official Clash Royale API.',
              highlights: [`🏅 Hedef Galibiyet: ${ch.maxWins || '-'} • Maksimum Kayıp: ${ch.maxLosses || '-'}`],
              highlightsEn: [`🏅 Max Wins: ${ch.maxWins || '-'} • Max Losses: ${ch.maxLosses || '-'}`],
              imageUrl: prevCh?.imageUrl || '',
              sourceUrl: 'https://supercell.com/en/games/clashroyale/blog/',
              translations: prevCh?.translations || {},
            });
          }
        }

        if (built.length > 0) {
          const seenIds = new Set();
          const combinedArchive = [];
          for (const item of [...built, ...(Array.isArray(archive) ? archive : [])]) {
            if (!item || !item.id || seenIds.has(item.id)) continue;
            seenIds.add(item.id);
            combinedArchive.push(item);
          }
          archive = sortNewsArchive(combinedArchive).slice(0, 60);
          await writeStore('remote_news', NEWS_FILE, archive);
          global.__cachedLiveNews = built;
          global.__cachedLiveNewsAt = nowMs;
        }
      }
      liveApiItems = global.__cachedLiveNews || [];
    } catch (liveErr) {
      logServerNonFatal('news-live-api', liveErr);
      liveApiItems = [];
    }

    const latestArchive = readStore('remote_news', NEWS_FILE, Array.isArray(archive) && archive.length > 0 ? archive : DEFAULT_NEWS_ITEMS);
    const mergedMap = new Map();
    for (const item of [...(Array.isArray(latestArchive) ? latestArchive : []), ...liveApiItems]) {
      if (!item || !item.id || String(item.id).startsWith('official-')) continue;
      if (!mergedMap.has(item.id)) {
        mergedMap.set(item.id, item);
      }
    }
    const mergedList = sortNewsArchive(Array.from(mergedMap.values()));

    let didTranslateAny = false;
    const toTranslate = mergedList
      .filter((it) => {
        const srcLang = String(it.sourceLang || 'en').toLowerCase();
        if (!reqLang || reqLang === srcLang) return false;
        if (reqLang === 'en' && it.titleEn && it.summaryEn) return false;
        const tr = it.translations?.[reqLang];
        if (!tr?.title) return true;
        if (String(it.id || '').startsWith('sc-blog-') && Number(tr.parserVersion || 0) < NEWS_SCHEMA_VERSION) {
          return true;
        }
        return false;
      })
      .slice(0, 8);

    if (toTranslate.length > 0) {
      for (let i = 0; i < toTranslate.length; i += 4) {
        const results = await Promise.all(
          toTranslate.slice(i, i + 4).map((it) => translateNewsItemToLang(it, reqLang))
        );
        if (results.some(Boolean)) didTranslateAny = true;
      }
      if (didTranslateAny) {
        await writeStore('remote_news', NEWS_FILE, mergedList.slice(0, 60));
      }
    }

    const items = mergedList.map((rawItem) => {
      const cat = normalizeNewsCategory(rawItem.category, rawItem.tag, rawItem.title, rawItem.sourceUrl || '');
      const catMeta = NEWS_CATEGORY_META[cat] || NEWS_CATEGORY_META.season;
      const srcLang = String(rawItem.sourceLang || 'en').toLowerCase();
      const trCache = rawItem.translations?.[reqLang];
      let locTitle = rawItem.title;
      let locSummary = rawItem.summary;
      let locFull = rawItem.fullContent || rawItem.summary;
      let locHighlights = Array.isArray(rawItem.highlights) ? rawItem.highlights : [];
      let locTag = rawItem.isAdmin && rawItem.tag ? rawItem.tag : getLocalizedCategoryTag(cat, reqLang, rawItem.tag);

      if (reqLang && reqLang !== srcLang) {
        if (trCache && trCache.title) {
          locTitle = trCache.title;
          locSummary = trCache.summary || locSummary;
          locFull = trCache.fullContent || locSummary;
          locHighlights = Array.isArray(trCache.highlights) && trCache.highlights.length > 0 ? trCache.highlights : locHighlights;
        } else if (reqLang === 'en') {
          locTitle = rawItem.titleEn || rawItem.title;
          locSummary = rawItem.summaryEn || rawItem.summary;
          locFull = rawItem.fullContentEn || rawItem.fullContent || locSummary;
          locHighlights = rawItem.highlightsEn || rawItem.highlights || [];
          locTag = rawItem.tagEn || getLocalizedCategoryTag(cat, 'en', rawItem.tag);
        }
        if (rawItem.isAdmin && reqLang !== srcLang) {
          locTag = getLocalizedCategoryTag(cat, reqLang, rawItem.tagEn || rawItem.tag);
        }
      } else if (reqLang === 'en') {
        locTag = rawItem.tagEn || getLocalizedCategoryTag(cat, 'en', rawItem.tag);
      }

      const { translations: _omitTrans, imageUrl: _omitExternalImg, ...cleanOut } = rawItem;
      const mentionedCardIds =
        Array.isArray(rawItem.mentionedCardIds) && rawItem.mentionedCardIds.length > 0
          ? rawItem.mentionedCardIds
          : extractMentionedCardIds(`${rawItem.titleEn || rawItem.title || ''}\n${rawItem.fullContentEn || rawItem.fullContent || ''}`);
      const polishedTitle = polishNewsTranslation(locTitle, reqLang);
      const polishedSummary = formatNewsStatSpacing(polishNewsTranslation(locSummary, reqLang));
      const polishedFull = formatNewsStatSpacing(polishNewsTranslation(locFull, reqLang));
      const editorialMeta = extractNewsStructuredMeta(
        polishedFull,
        cat,
        locHighlights,
        polishedTitle,
        {
          versionBadge: rawItem.versionBadge,
          actionTab: rawItem.actionTab,
        }
      );
      if (editorialMeta?.kind === 'balance' && editorialMeta.metaAdvice && reqLang && reqLang !== 'en') {
        if (reqLang === 'tr') {
          const bTop = editorialMeta.buffs?.[0]?.title || '';
          const nTop = editorialMeta.nerfs?.[0]?.title || '';
          editorialMeta.metaAdvice =
            bTop && nTop
              ? `Bu yamada ${bTop} gibi güçlenen kartlar kupa yolu metasında değer kazanırken, ${nTop} odaklı destelerde denge değişimi bekleniyor.`
              : 'Güncel dengeleme sonrası kupa yolunda öne çıkan desteleri inceleyerek avantaj yakalayabilirsiniz.';
        }
      }
      return {
        ...cleanOut,
        category: cat,
        coverTheme: rawItem.coverTheme || cat,
        mentionedCardIds,
        pinned: Boolean(rawItem.pinned),
        tag: locTag,
        tagColor: rawItem.tagColor || catMeta.color,
        title: polishedTitle,
        summary: polishedSummary,
        fullContent: polishedFull,
        highlights: Array.isArray(locHighlights)
          ? locHighlights.map((hl) => formatNewsStatSpacing(polishNewsTranslation(hl, reqLang)))
          : [],
        editorialMeta,
        imageUrl: '',
        sourceUrl: rawItem.sourceUrl || rawItem.articleUrl || '',
      };
    });

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(
      JSON.stringify({
        ok: true,
        items,
        liveCount: items.filter((n) => n.source === 'supercell_blog' || n.source === 'supercell_api').length,
        lastSyncAt: lastOfficialNewsSyncAt ? new Date(lastOfficialNewsSyncAt).toISOString() : null,
        updatedAt: new Date().toISOString(),
      })
    );
  }

  // 2) CANLI KÜRESEL TURNUVA, YENİ EVRİMLER & GÜNCELLEME VERİLERİ (/api/events — 2 saat TTL)
  if (url.pathname === '/api/events') {
    try {
      if (cachedEvents && Date.now() - cachedEventsAt < EVENTS_CACHE_TTL_MS) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(cachedEvents));
      }

      const cardsValid = cachedCards && Date.now() - cachedCardsAt < CARDS_CACHE_TTL_MS;
      const [tournamentsRes, cardsRes] = await Promise.all([
        fetchFromSupercell('/globaltournaments', customKey),
        cardsValid
          ? Promise.resolve({ status: 200, data: cachedCards })
          : fetchFromSupercell('/cards', customKey),
      ]);

      if (!cardsValid && cardsRes.status === 200 && cardsRes.data?.items) {
        cachedCards = cardsRes.data;
        cachedCardsAt = Date.now();
      }
      const allCards = cardsRes.data?.items || cachedCards?.items || [];
      const isRealEvo = (c) =>
        ((Number(c?.maxEvolutionLevel || 0) & 1) !== 0) && Boolean(c?.iconUrls?.evolutionMedium);
      const evoCards = allCards
        .filter(isRealEvo)
        .slice(-8)
        .reverse();
      const totalEvolutions = allCards.filter(isRealEvo).length;
      const championCards = allCards.filter((c) => c.rarity === 'champion');

      const payload = {
        globalTournaments: tournamentsRes.data?.items || [],
        latestEvolutions: evoCards,
        totalEvolutions: totalEvolutions || 45,
        champions: championCards,
        totalOfficialCards: allCards.length || 123,
      };
      if (allCards.length > 0) {
        cachedEvents = payload;
        cachedEventsAt = Date.now();
      }

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(payload));
    } catch (error) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify(
          cachedEvents || {
            globalTournaments: [],
            latestEvolutions: [],
            champions: [],
            totalOfficialCards: 123,
          }
        )
      );
    }
  }

  // 2.5) ÜLKELER & BÖLGELER LİSTESİ (/api/locations — 24 saat TTL)
  if (url.pathname === '/api/locations') {
    const locations = await getOfficialLocations(customKey);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, items: locations }));
  }

  // 3) DİNAMİK ÜLKE VEYA GLOBAL LİDERLİK TABLOSU (/api/leaderboard?region=...&locationId=...&refresh=1 — 20 dk TTL)
  if (url.pathname === '/api/leaderboard') {
    let loc = { key: 'global', locationId: 'global', countryCode: 'global', name: 'Global' };
    const wantsRefresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
    const refreshUser = wantsRefresh ? getAuthUserFromRequest(req) : null;
    const forceRefresh =
      wantsRefresh &&
      (Boolean(refreshUser?.isAdmin) || !isRateLimited(req, 'force_refresh_lb', 2, 3 * 60 * 1000, refreshUser));
    try {
      loc = await resolveLocationParam(url, customKey);
      const cacheKey = `player:${loc.locationId}`;
      const cached = !forceRefresh ? getTimedCache(leaderboardCache, cacheKey, LEADERBOARD_CACHE_TTL_MS) : null;
      if (cached) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(cached));
      }

      let lbRes = await fetchFromSupercell(
        `/locations/${loc.locationId}/pathoflegend/players?limit=100`,
        customKey
      );
      if (!lbRes.data?.items || lbRes.data.items.length === 0) {
        lbRes = await fetchFromSupercell(
          `/locations/${loc.locationId}/rankings/players?limit=100`,
          customKey
        );
      }
      if (lbRes.status === 200 && lbRes.data?.items && lbRes.data.items.length > 0) {
        const payload = {
          ...lbRes.data,
          region: loc.countryCode,
          locationId: loc.locationId,
          locationName: loc.name,
          updatedAt: new Date().toISOString(),
          isFallback: false,
        };
        setTimedCache(leaderboardCache, cacheKey, payload, 120);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(payload));
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ...generateFallbackLeaderboard(loc),
          region: loc.countryCode,
          locationId: loc.locationId,
          locationName: loc.name,
          updatedAt: new Date().toISOString(),
          isFallback: true,
        })
      );
    } catch (error) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ...generateFallbackLeaderboard(loc),
          region: loc.countryCode,
          locationId: loc.locationId,
          locationName: loc.name,
          updatedAt: new Date().toISOString(),
          isFallback: true,
        })
      );
    }
  }

  // 3.5) DİNAMİK KLAN SIRALAMASI (/api/clan-leaderboard?region=...&locationId=...&refresh=1 — 20 dk TTL)
  if (url.pathname === '/api/clan-leaderboard') {
    let loc = { key: 'global', locationId: 'global', countryCode: 'global', name: 'Global' };
    const wantsRefresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
    const refreshUser = wantsRefresh ? getAuthUserFromRequest(req) : null;
    const forceRefresh =
      wantsRefresh &&
      (Boolean(refreshUser?.isAdmin) || !isRateLimited(req, 'force_refresh_clan_lb', 2, 3 * 60 * 1000, refreshUser));
    try {
      loc = await resolveLocationParam(url, customKey);
      const cacheKey = `clan:${loc.locationId}`;
      const cached = !forceRefresh ? getTimedCache(leaderboardCache, cacheKey, LEADERBOARD_CACHE_TTL_MS) : null;
      if (cached) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(cached));
      }

      const lbRes = await fetchFromSupercell(
        `/locations/${loc.locationId}/rankings/clans?limit=100`,
        customKey
      );
      if (lbRes.status === 200 && lbRes.data?.items && lbRes.data.items.length > 0) {
        const payload = {
          ...lbRes.data,
          region: loc.countryCode,
          locationId: loc.locationId,
          locationName: loc.name,
          updatedAt: new Date().toISOString(),
          isFallback: false,
        };
        setTimedCache(leaderboardCache, cacheKey, payload, 120);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(payload));
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ...generateFallbackClanLeaderboard(loc),
          region: loc.countryCode,
          locationId: loc.locationId,
          locationName: loc.name,
          updatedAt: new Date().toISOString(),
          isFallback: true,
        })
      );
    } catch (error) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          ...generateFallbackClanLeaderboard(loc),
          region: loc.countryCode,
          locationId: loc.locationId,
          locationName: loc.name,
          updatedAt: new Date().toISOString(),
          isFallback: true,
        })
      );
    }
  }

  // 4) İSME GÖRE KLAN ARAMA (/api/clans/search?name=... — 4 dk TTL)
  if (url.pathname === '/api/clans/search') {
    if (isRateLimited(req, 'clans_search', 30, 60 * 1000)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    const queryName = (url.searchParams.get('name') || '').trim();
    if (queryName.length < 3) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          error: 'SHORT_NAME',
          message: 'Enter at least 3 characters to search clans.',
        })
      );
    }
    const cacheKey = queryName.toLowerCase();
    try {
      const cached = getTimedCache(clanSearchCache, cacheKey, CLAN_CACHE_TTL_MS);
      if (cached) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(cached));
      }
      const searchRes = await fetchFromSupercell(
        `/clans?name=${encodeURIComponent(queryName)}&limit=20`,
        customKey
      );
      if (searchRes.status === 200 && Array.isArray(searchRes.data?.items)) {
        const payload = { ...searchRes.data, isFallback: false };
        setTimedCache(clanSearchCache, cacheKey, payload, 200);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(payload));
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          items: [],
          isFallback: true,
          error: searchRes.data?.reason || 'CLAN_SEARCH_UNAVAILABLE',
        })
      );
    } catch (error) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ items: [], isFallback: true }));
    }
  }

  // 5) KLAN TÜM DETAYLARI & ÜYE LİSTESİ (/api/clan/:tag — 4 dk TTL)
  if (url.pathname.startsWith('/api/clan/')) {
    const rawTag = decodeURIComponent(url.pathname.replace('/api/clan/', ''))
      .trim()
      .toUpperCase();
    const formattedTag = rawTag.startsWith('#') ? rawTag : `#${rawTag}`;
    const encodedTag = encodeURIComponent(formattedTag);

    try {
      const cached = getTimedCache(clanProfileCache, formattedTag, CLAN_CACHE_TTL_MS);
      if (cached) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(cached));
      }
      const clanRes = await fetchFromSupercell(`/clans/${encodedTag}`, customKey);
      if (clanRes.status === 200 && clanRes.data?.name) {
        setTimedCache(clanProfileCache, formattedTag, clanRes.data, 400);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(clanRes.data));
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          tag: formattedTag,
          name: null,
          items: [],
          memberList: [],
          isFallback: true,
          error: clanRes.status === 404 ? 'CLAN_NOT_FOUND' : 'CLAN_UNAVAILABLE',
        })
      );
    } catch (error) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          tag: formattedTag,
          name: null,
          items: [],
          memberList: [],
          isFallback: true,
          error: 'CLAN_UNAVAILABLE',
        })
      );
    }
  }

  // 6) OYUNCU TÜM DETAYLARI + SANDIK DÖNGÜSÜ + MAÇ GEÇMİŞİ (/api/player/:tag — 90 sn TTL)
  if (url.pathname.startsWith('/api/player/')) {
    const authViewer = getAuthUserFromRequest(req);
    if (isRateLimited(req, 'player_lookup', 45, 60 * 1000, authViewer)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'RATE_LIMITED' }));
    }
    const rawTag = decodeURIComponent(url.pathname.replace('/api/player/', ''))
      .trim()
      .toUpperCase()
      .replace(/O/g, '0');
    const formattedTag = rawTag.startsWith('#') ? rawTag : `#${rawTag}`;
    const encodedTag = encodeURIComponent(formattedTag);

    try {
      const cached = getTimedCache(playerProfileCache, formattedTag, PLAYER_CACHE_TTL_MS);
      if (cached) {
        if (authViewer) {
          await writeUserPrefs(authViewer.userId, { lastTag: formattedTag });
          if (
            authViewer.tag &&
            authViewer.tag.toUpperCase() === formattedTag &&
            typeof cached.profile?.trophies === 'number'
          ) {
            syncUserTrophiesInStore(
              authViewer.userId,
              formattedTag,
              cached.profile.trophies,
              cached.profile?.clan?.name || null
            );
          }
        }
        const enrichedCached =
          cached.nemesisSummary && cached.formTiltSummary
            ? cached
            : {
                ...cached,
                nemesisSummary:
                  cached.nemesisSummary ||
                  computePlayerNemesisSummary(cached.recentBattles),
                formTiltSummary:
                  cached.formTiltSummary ||
                  computePlayerFormTiltSummary(cached.recentBattles),
              };
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(enrichedCached));
      }

      const [profileRes, battlesRes] = await Promise.all([
        fetchFromSupercell(`/players/${encodedTag}`, customKey),
        fetchFromSupercell(`/players/${encodedTag}/battlelog`, customKey),
      ]);

      const recentBattlesList = Array.isArray(battlesRes.data)
        ? battlesRes.data.slice(0, 25)
        : [];
      const payload = {
        profile: profileRes.data,
        upcomingChests: [],
        recentBattles: recentBattlesList,
        nemesisSummary: computePlayerNemesisSummary(recentBattlesList),
        formTiltSummary: computePlayerFormTiltSummary(recentBattlesList),
      };

      if (profileRes.status === 200 && (profileRes.data?.tag || profileRes.data?.name)) {
        setTimedCache(playerProfileCache, formattedTag, payload, 500);
        setTimedCache(playerProfileStaleCache, formattedTag, payload, 500);
        if (authViewer) {
          await writeUserPrefs(authViewer.userId, { lastTag: formattedTag });
          if (
            authViewer.tag &&
            authViewer.tag.toUpperCase() === formattedTag &&
            typeof profileRes.data?.trophies === 'number'
          ) {
            syncUserTrophiesInStore(
              authViewer.userId,
              formattedTag,
              profileRes.data.trophies,
              profileRes.data?.clan?.name || null
            );
          }
        }
        if (Array.isArray(payload.recentBattles) && payload.recentBattles.length > 0) {
          setImmediate(() => {
            try {
              harvestBattlesIntoMetaPool(payload.recentBattles);
            } catch (e) { logServerNonFatal('server', e); }
          });
        }
      } else if (profileRes.status === 429 || profileRes.status >= 500) {
        const staleCached = getTimedCache(
          playerProfileStaleCache,
          formattedTag,
          STALE_PLAYER_CACHE_TTL_MS
        );
        if (staleCached) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ ...staleCached, stale: true }));
        }
      }

      res.writeHead(profileRes.status, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(payload));
    } catch (error) {
      const staleCached = getTimedCache(
        playerProfileStaleCache,
        formattedTag,
        STALE_PLAYER_CACHE_TTL_MS
      );
      if (staleCached) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ...staleCached, stale: true }));
      }
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: 'SERVER_ERROR', message: error.message }));
    }
  }

  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(
    JSON.stringify({
      status: 'ok',
      connected: true,
      service: 'Royale HUB v8.0 Resmi Veri & Topluluk Sunucusu',
      privacyPolicy: '/privacy',
    })
  );
});

function runServerMaintenance() {
  try {
    const nowMs = Date.now();
    const sessions = readStore('auth_sessions', SESSIONS_FILE, {});
    const cleanedSessions = {};
    let removedCount = 0;
    for (const [tok, sess] of Object.entries(sessions)) {
      if (isSessionExpired(sess, nowMs)) {
        removedCount += 1;
      } else {
        cleanedSessions[tok] = sess;
      }
    }
    if (removedCount > 0) {
      writeStore('auth_sessions', SESSIONS_FILE, cleanedSessions);
    }
    pruneRuntimeCaches();
  } catch (e) {
    logServerNonFatal('maintenance', e);
  }
}

if (require.main === module) {
  initCloudStore().then(() => {
    server.on('error', (err) => {
      if (err && err.code === 'EADDRINUSE') {
        console.error(`❌ Port ${PORT} zaten kullanımda! Eski sunucuyu kapatın veya PORT=... ile farklı bir port belirleyin.`);
      } else {
        console.error(`❌ Royale HUB sunucusu başlatılamadı (${err?.code || err?.message || err})`);
      }
      process.exit(1);
    });
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`🛡️ Royale HUB v8.0 Sunucusu (${CLOUD_STORE_ENABLED ? 'Bulut DB' : 'Yerel Depo'}) çalışıyor: http://localhost:${PORT} (127.0.0.1:${PORT})`);
    });
    const maintBootTimer = setTimeout(runServerMaintenance, 15000);
    if (typeof maintBootTimer.unref === 'function') maintBootTimer.unref();
    const maintIntervalTimer = setInterval(runServerMaintenance, 6 * 60 * 60 * 1000);
    if (typeof maintIntervalTimer.unref === 'function') maintIntervalTimer.unref();

    const newsBootTimer = setTimeout(() => {
      syncOfficialClashRoyaleNews({ force: false, prewarmLangs: ['tr'] }).catch((err) =>
        logServerNonFatal('news-boot-sync', err)
      );
    }, 3000);
    if (typeof newsBootTimer.unref === 'function') newsBootTimer.unref();

    const newsSyncTimer = setInterval(() => {
      syncOfficialClashRoyaleNews({ force: true, prewarmLangs: ['tr'] }).catch((err) =>
        logServerNonFatal('news-interval-sync', err)
      );
    }, NEWS_SYNC_INTERVAL_MS);
    if (typeof newsSyncTimer.unref === 'function') newsSyncTimer.unref();

    if (SUPERCELL_API_KEY) {
      const initialTimer = setTimeout(() => {
        getMetaDecksData(SUPERCELL_API_KEY, false).catch(() => {});
      }, 8000);
      if (typeof initialTimer.unref === 'function') initialTimer.unref();

      const metaRefreshTimer = setInterval(() => {
        getMetaDecksData(SUPERCELL_API_KEY, true).catch(() => {});
      }, META_ENGINE_TTL_MS);
      if (typeof metaRefreshTimer.unref === 'function') metaRefreshTimer.unref();
    }
  });
}

const SERVER_NEMESIS_WIN_CON_NAMES = new Set([
  'hog rider',
  'goblin barrel',
  'balloon',
  'royal giant',
  'golem',
  'lava hound',
  'graveyard',
  'x-bow',
  'mortar',
  'miner',
  'goblin drill',
  'ram rider',
  'battle ram',
  'three musketeers',
  'elixir golem',
  'giant',
  'electro giant',
  'wall breakers',
  'royal hogs',
]);

const SERVER_NEMESIS_HEAVY_THREAT_NAMES = new Set([
  'mega knight',
  'p.e.k.k.a',
  'sparky',
  'elite barbarians',
  'boss bandit',
  'giant skeleton',
  'executioner',
  'bowler',
  'electro dragon',
  'inferno dragon',
  'witch',
  'night witch',
  'lumberjack',
  'prince',
  'dark prince',
  'bandit',
  'royal ghost',
  'magic archer',
  'mother witch',
  'little prince',
  'archer queen',
  'golden knight',
  'skeleton king',
  'mighty miner',
  'monk',
  'goblinstein',
]);

const SERVER_NEMESIS_EXCLUDED_NAMES = new Set([
  'cannon',
  'tesla',
  'inferno tower',
  'bomb tower',
  'tombstone',
  'goblin hut',
  'barbarian hut',
  'goblin cage',
  'elixir collector',
  'furnace',
  'arrows',
  'zap',
  'the log',
  'barbarian barrel',
  'giant snowball',
  'tornado',
  'fireball',
  'poison',
  'lightning',
  'rocket',
  'earthquake',
  'freeze',
  'rage',
  'clone',
  'mirror',
  'royal delivery',
  'void',
  'goblin curse',
  'vines',
  'skeletons',
  'ice spirit',
  'electro spirit',
  'fire spirit',
  'heal spirit',
  'ice golem',
  'bats',
  'spear goblins',
  'goblins',
  'bomber',
]);

const SERVER_NEMESIS_CYCLE_NAMES = new Set([
  'skeletons',
  'ice spirit',
  'electro spirit',
  'fire spirit',
  'heal spirit',
  'ice golem',
  'bats',
  'spear goblins',
  'goblins',
  'bomber',
  'the log',
  'zap',
  'giant snowball',
  'rage',
  'barbarian barrel',
  'wall breakers',
  'suspicious bush',
]);

function normalizeServerNemesisCardName(rawName) {
  return String(rawName || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:hero|evolved)\s+/i, '')
    .replace(/\s+evolution$/i, '')
    .trim();
}

const SERVER_CHAMPION_NAMES = new Set([
  'archer queen',
  'golden knight',
  'skeleton king',
  'mighty miner',
  'monk',
  'little prince',
  'goblinstein',
  'boss bandit',
]);

function resolveServerCardVariant(oc) {
  if (!oc) return 'normal';
  const evoLvl = Number(oc.evolutionLevel || 0);
  if (oc.evo === true || (evoLvl & 1) !== 0) return 'evo';
  const baseName = normalizeServerNemesisCardName(oc.nameEn || oc.name);
  const rar = String(oc.rarity || '').trim().toLowerCase();
  if (
    oc.hero === true ||
    (evoLvl & 2) !== 0 ||
    rar === 'champion' ||
    rar === 'şampiyon' ||
    SERVER_CHAMPION_NAMES.has(baseName)
  ) {
    return 'hero';
  }
  return 'normal';
}

function resolveServerBattleCardDisplayLevel(c) {
  if (!c) return null;
  if (Number.isFinite(Number(c.displayLevel)) && Number(c.displayLevel) > 0) {
    return Number(c.displayLevel);
  }
  const rawL = Number(c.level || 0);
  if (rawL <= 0) return null;
  const maxL = Number(c.maxLevel || 16);
  return Math.max(1, rawL + (16 - maxL));
}

function computePlayerNemesisSummary(recentBattles = []) {
  const sample = Array.isArray(recentBattles) ? recentBattles.slice(0, 10) : [];
  const stats = new Map();
  let lossCount = 0;
  let cheapCardsInLosses = 0;
  let totalCardsInLosses = 0;
  let cycleHeavyLosses = 0;

  sample.forEach((b) => {
    if (!b) return;
    const team = b.team?.[0] || {};
    const opp = b.opponent?.[0] || {};
    const myCrowns = Number(team.crowns ?? b.myCrowns ?? 0);
    const oppCrowns = Number(opp.crowns ?? b.oppCrowns ?? 0);
    const outcome =
      b.outcome ||
      (myCrowns > oppCrowns ? 'win' : myCrowns < oppCrowns ? 'loss' : 'draw');
    if (outcome === 'draw') return;
    const isWin = outcome === 'win';
    const isLoss = outcome === 'loss';
    const rawDelta = Number(
      b.numericTrophyChange ?? team.trophyChange ?? (isLoss ? -28 : 30)
    );
    const battleDelta = Number.isFinite(rawDelta) ? rawDelta : isLoss ? -28 : 30;
    const oppCards = Array.isArray(b.opponentCards)
      ? b.opponentCards
      : Array.isArray(opp.cards)
      ? opp.cards
      : [];

    if (isLoss && oppCards.length > 0) {
      lossCount += 1;
      let lossCheap = 0;
      let lossElixirSum = 0;
      oppCards.forEach((oc) => {
        const baseName = normalizeServerNemesisCardName(oc?.nameEn || oc?.name);
        const elixir = Number(oc?.elixirCost ?? oc?.elixir ?? 3);
        totalCardsInLosses += 1;
        lossElixirSum += elixir;
        if (elixir <= 2 || SERVER_NEMESIS_CYCLE_NAMES.has(baseName)) {
          cheapCardsInLosses += 1;
          lossCheap += 1;
        }
      });
      if (lossCheap >= 2 || lossElixirSum / oppCards.length <= 3.2) {
        cycleHeavyLosses += 1;
      }
    }

    const seenInBattle = new Set();
    oppCards.forEach((oc) => {
      if (!oc) return;
      const baseName = normalizeServerNemesisCardName(oc.nameEn || oc.name);
      if (!baseName || seenInBattle.has(baseName)) return;
      seenInBattle.add(baseName);
      if (SERVER_NEMESIS_EXCLUDED_NAMES.has(baseName)) return;
      const isWinCon = SERVER_NEMESIS_WIN_CON_NAMES.has(baseName);
      const isHeavy = SERVER_NEMESIS_HEAVY_THREAT_NAMES.has(baseName);
      if (!isWinCon && !isHeavy) return;
      const occVariant = resolveServerCardVariant(oc);

      const cur = stats.get(baseName) || {
        id: oc.id || null,
        nameEn: oc.nameEn || oc.name || baseName,
        elixir: Number(oc.elixirCost ?? oc.elixir ?? 4),
        isWinCon,
        threatRole: isWinCon ? 'primary' : 'support',
        wins: 0,
        losses: 0,
        netTrophyDelta: 0,
        lossEvoHits: 0,
        lossHeroHits: 0,
        anyEvoHits: 0,
        anyHeroHits: 0,
      };
      if (isWin) cur.wins += 1;
      if (isLoss) {
        cur.losses += 1;
        if (occVariant === 'evo') cur.lossEvoHits += 1;
        else if (occVariant === 'hero') cur.lossHeroHits += 1;
      }
      if (occVariant === 'evo') cur.anyEvoHits += 1;
      else if (occVariant === 'hero') cur.anyHeroHits += 1;
      cur.netTrophyDelta += battleDelta;
      stats.set(baseName, cur);
    });
  });

  const computed = Array.from(stats.values()).map((e) => {
    const total = e.wins + e.losses;
    const lossRate = total > 0 ? Math.round((e.losses / total) * 100) : 0;
    const roleMult = e.isWinCon ? 1.45 : 1.0;
    const trophyWeight = Math.max(0, -e.netTrophyDelta) / 30;
    const threatScore = Math.round(
      (e.losses * (lossRate / 100) * 18 + trophyWeight * 8) *
        (total >= 4 ? 1.15 : 1.0) *
        roleMult
    );
    const cardVariant =
      e.lossEvoHits > 0
        ? 'evo'
        : e.lossHeroHits > 0
        ? 'hero'
        : e.anyEvoHits > 0
        ? 'evo'
        : e.anyHeroHits > 0
        ? 'hero'
        : 'normal';
    return {
      ...e,
      total,
      lossRate,
      threatBarPct: Math.min(100, Math.max(0, lossRate)),
      threatScore,
      cardVariant,
    };
  });

  const repeatedThreats = computed
    .filter((e) => e.losses >= 2 && e.losses > e.wins)
    .sort((a, b) => b.threatScore - a.threatScore || b.losses - a.losses || a.netTrophyDelta - b.netTrophyDelta);
  const singleOrMajorityLosses = computed
    .filter((e) => e.losses >= 1 && e.losses > e.wins && !repeatedThreats.includes(e))
    .sort(
      (a, b) =>
        b.losses - a.losses ||
        b.lossRate - a.lossRate ||
        (b.isWinCon ? 1 : 0) - (a.isWinCon ? 1 : 0) ||
        a.netTrophyDelta - b.netTrophyDelta ||
        b.threatScore - a.threatScore
    );
  const otherLossThreats = computed
    .filter(
      (e) =>
        e.losses >= 1 &&
        !repeatedThreats.includes(e) &&
        !singleOrMajorityLosses.includes(e)
    )
    .sort(
      (a, b) =>
        b.lossRate - a.lossRate ||
        b.losses - a.losses ||
        (b.isWinCon ? 1 : 0) - (a.isWinCon ? 1 : 0) ||
        a.netTrophyDelta - b.netTrophyDelta ||
        b.threatScore - a.threatScore
    );
  const topThreats = [...repeatedThreats, ...singleOrMajorityLosses, ...otherLossThreats].slice(0, 8);

  const cyclePressureDetected =
    lossCount >= 2 &&
    totalCardsInLosses > 0 &&
    (cheapCardsInLosses / totalCardsInLosses >= 0.18 ||
      cycleHeavyLosses / lossCount >= 0.4);

  return {
    topThreats,
    cyclePressureDetected,
    cycleStats: {
      lossCount,
      cheapCardsInLosses,
      totalCardsInLosses,
      cycleHeavyLosses,
    },
  };
}

function computePlayerFormTiltSummary(recentBattles = []) {
  const sample = Array.isArray(recentBattles) ? recentBattles.slice(0, 10) : [];
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let netTrophyDelta = 0;
  let currentLossStreak = 0;
  let lossStreakBroken = false;
  let closeLossCount = 0;
  const overLeveledLosses = [];
  const recentLosses = [];

  sample.forEach((b, idx) => {
    if (!b) return;
    const team0 = b.team?.[0] || {};
    const opp0 = b.opponent?.[0] || {};
    const myCrowns = Number(b.myCrowns ?? team0.crowns ?? 0);
    const oppCrowns = Number(b.oppCrowns ?? opp0.crowns ?? 0);
    const outcome =
      b.outcome ||
      (myCrowns > oppCrowns ? 'win' : myCrowns < oppCrowns ? 'loss' : 'draw');
    const rawDelta = Number(
      b.numericTrophyChange ??
        team0.trophyChange ??
        (outcome === 'win' ? 30 : outcome === 'loss' ? -28 : 0)
    );
    const battleDelta = Number.isFinite(rawDelta) ? rawDelta : 0;
    netTrophyDelta += battleDelta;

    if (outcome === 'win') {
      wins += 1;
      lossStreakBroken = true;
    } else if (outcome === 'loss') {
      losses += 1;
      if (!lossStreakBroken) currentLossStreak += 1;
    } else {
      draws += 1;
      lossStreakBroken = true;
    }

    if (outcome === 'loss') {
      if (oppCrowns - myCrowns === 1) closeLossCount += 1;
      const myCardsRaw = Array.isArray(b.myCards)
        ? b.myCards
        : Array.isArray(team0.cards)
        ? team0.cards
        : [];
      const oppCardsRaw = Array.isArray(b.opponentCards)
        ? b.opponentCards
        : Array.isArray(opp0.cards)
        ? opp0.cards
        : [];
      const myLvls = myCardsRaw.map(resolveServerBattleCardDisplayLevel).filter((x) => x !== null);
      const oppLvls = oppCardsRaw.map(resolveServerBattleCardDisplayLevel).filter((x) => x !== null);
      const myAvg = myLvls.length ? myLvls.reduce((s, v) => s + v, 0) / myLvls.length : null;
      const oppAvg = oppLvls.length ? oppLvls.reduce((s, v) => s + v, 0) / oppLvls.length : null;
      const diff = myAvg !== null && oppAvg !== null ? oppAvg - myAvg : null;
      if (diff !== null && Math.round(diff * 10) / 10 >= 0.8) {
        overLeveledLosses.push(diff);
      }

      const oppCards = oppCardsRaw.map((c) => {
        const evoLvl = Number(c?.evolutionLevel || 0);
        const isEvo = c?.evo !== undefined ? Boolean(c.evo) : (evoLvl & 1) !== 0;
        const isHeroSlot =
          c?.hero !== undefined ? Boolean(c.hero) : !isEvo && (evoLvl & 2) !== 0;
        const variant = resolveServerCardVariant(c);
        return {
          id: Number(c?.id || 0),
          nameEn: c?.nameEn || c?.name || 'Card',
          elixir: Number(c?.elixirCost ?? c?.elixir ?? 3),
          rarity: c?.rarity || 'common',
          displayLevel: resolveServerBattleCardDisplayLevel(c),
          cardVariant: variant,
          evo: isEvo,
          hero: isHeroSlot,
          iconUrls: c?.iconUrls || undefined,
        };
      });
      const avgElixir = oppCards.length
        ? (oppCards.reduce((s, c) => s + c.elixir, 0) / oppCards.length).toFixed(1)
        : '3.5';
      recentLosses.push({
        id: b.id || `loss-${idx}`,
        battleIdx: idx,
        opponentName:
          typeof b.opponent === 'string' && b.opponent
            ? b.opponent
            : opp0.name || 'Opponent',
        opponentTag: b.opponentTag || opp0.tag || '',
        myCrowns,
        oppCrowns,
        crowns: `${myCrowns} - ${oppCrowns}`,
        numericTrophyChange: battleDelta,
        trophyChange: battleDelta > 0 ? `+${battleDelta}` : `${battleDelta}`,
        opponentAvgElixir: avgElixir,
        myAvgLevel: myAvg !== null ? Number(myAvg.toFixed(1)) : null,
        oppAvgLevel: oppAvg !== null ? Number(oppAvg.toFixed(1)) : null,
        opponentCards: oppCards,
      });
    }
  });

  let tiltPct = 0;
  if (losses === 0) tiltPct = 0;
  else if (currentLossStreak >= 4) tiltPct = Math.min(100, Math.max(85, 65 + currentLossStreak * 7));
  else if (currentLossStreak === 3) tiltPct = Math.min(92, Math.max(72, losses * 7 + 44));
  else if (currentLossStreak === 2) tiltPct = Math.min(78, Math.max(52, losses * 7 + 22));
  else if (currentLossStreak === 1) tiltPct = Math.min(60, losses * 7 + 6);
  else tiltPct = Math.min(55, losses * 6);

  const tiltZone =
    tiltPct > 80 ? 'critical' : tiltPct > 60 ? 'high' : tiltPct > 30 ? 'medium' : 'low';

  return {
    wins,
    losses,
    draws,
    netTrophyDelta,
    currentLossStreak,
    tiltPct,
    tiltZone,
    levelDiffDiag:
      overLeveledLosses.length > 0 && losses > 0
        ? {
            totalLosses: losses,
            overLeveledCount: overLeveledLosses.length,
            avgLevelDiff: (
              overLeveledLosses.reduce((s, d) => s + d, 0) / overLeveledLosses.length
            ).toFixed(1),
          }
        : null,
    closeCrownDiag: closeLossCount > 0 && losses > 0 ? { totalLosses: losses, closeLossCount } : null,
    streakWarning: currentLossStreak >= 2 ? { streak: currentLossStreak } : null,
    recentLosses,
  };
}

module.exports = {
  buildFallbackArenaDecks,
  buildBilingualDeckTitle,
  ARENA_FALLBACK_PRESETS,
  getMetaDecksData,
  computeMetaDecayFactor,
  getDecayedMetaUses,
  isStaleMetaPoolEntry,
  harvestBattlesIntoMetaPool,
  ensureOfficialCardsCache,
  getOfficialCardIndexes,
  fetchFromSupercell,
  getOfficialLocations,
  computePlayerNemesisSummary,
  computePlayerFormTiltSummary,
  resolveServerCardVariant,
  encryptSensitiveText,
  decryptSensitiveText,
  encryptRecoveryWord,
  decryptRecoveryWord,
  SUPERCELL_API_KEY,
};
