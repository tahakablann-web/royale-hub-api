// Royale HUB — Clash Royale haberlerini kendi kendine izleyen haber masası.
//
// Supercell'in yazısı ve haber fotoğrafı alınmaz: sayfadan yalnızca kart, sayı, tarih ve başlık gibi
// bilgiler çıkarılır. Cümleleri ve kapağı uygulama kendisi kurar (src/utils/newsView.js, NewsCover.js).
// Çeviri parça parça yapılır ve sayıları bozan çeviri kullanılmaz.
// Ağ, dosya ve çeviri erişimi dışarıdan verilir; bu yüzden modül ağ olmadan sınanabilir.

const crypto = require('crypto');

const SITE = 'https://supercell.com';
const BLOG_PATH = '/en/games/clashroyale/blog/';
// Çıkarma kuralları değişince artırılır; eski kayıtlar bir sonraki kontrolde kendiliğinden yenilenir.
const DESK_VERSION = 6;
const MAX_ARTICLES = 10;
const MAX_ARCHIVE = 40;
// Türkçe dışındaki çeviriler yalnızca bellekte tutulur; buluttaki kayıt sınırsız büyümez.
const MAX_EXTRA_LANG_ITEMS = 15;
const TRANSLATE_GROUP_LINES = 25;
const TRANSLATE_GROUP_CHARS = 900;
const MAX_REMOVED = 200;
const RETRY_BASE_MS = 20 * 60 * 1000;
const RETRY_MAX_MS = 24 * 60 * 60 * 1000;

const MONTHS_EN = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const MONTHS_TR = [
  'Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran',
  'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık',
];
const MONTH_RX = '(January|February|March|April|May|June|July|August|September|October|November|December)';
const DAY_RX = '(\\d{1,2})(?:st|nd|rd|th)?';
const DATE_RANGE_RX = new RegExp(`${MONTH_RX} ${DAY_RX}\\s*[–—-]\\s*(?:${MONTH_RX} )?${DAY_RX}\\s*$`, 'i');
const SINGLE_DATE_RX = new RegExp(`${MONTH_RX} ${DAY_RX}`, 'i');

const TONES = ['nerf', 'buff', 'rework', 'fix'];

// ---------------------------------------------------------------- sayfayı okuma

function readPageProps(html) {
  const match = String(html || '').match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) throw new Error('BLOG_PAGE_CHANGED');
  const props = JSON.parse(match[1])?.props?.pageProps;
  if (!props) throw new Error('BLOG_PAGE_CHANGED');
  return props;
}

const tidy = (text) => String(text || '').replace(/[\u00A0\s]+/g, ' ').trim();

function plainText(node) {
  if (!node) return '';
  if (Array.isArray(node)) return node.map(plainText).join('');
  if (node.nodeType === 'text') return String(node.value || '').replace(/<[^>]+>/g, '');
  return plainText(node.content);
}

// Zengin metni sıralı satırlara çevirir: { type: 'h2' | 'h3' | 'li' | 'p', text }
function richLines(json) {
  const out = [];
  const visit = (node, inList) => {
    if (!node) return;
    const type = String(node.nodeType || '');
    if (type === 'list-item') {
      const own = (node.content || []).filter((c) => !/list$/.test(String(c?.nodeType || '')));
      const text = tidy(plainText(own));
      if (text) out.push({ type: 'li', text });
      (node.content || []).filter((c) => /list$/.test(String(c?.nodeType || ''))).forEach((c) => visit(c, true));
      return;
    }
    if (type === 'table') {
      (node.content || []).forEach((row) => {
        const cells = (row?.content || []).map((cell) => tidy((cell?.content || []).map(plainText).join(' ')));
        if (cells.some(Boolean)) out.push({ type: 'row', text: cells.join(' | '), cells });
      });
      return;
    }
    if (type === 'paragraph' || type.startsWith('heading-')) {
      const kind = type === 'paragraph' ? 'p' : Number(type.slice(8)) <= 2 ? 'h2' : 'h3';
      plainText(node.content)
        .split(/\r?\n|\\n/)
        .map(tidy)
        .filter(Boolean)
        .forEach((text) => out.push({ type: inList ? 'li' : kind, text }));
      return;
    }
    (Array.isArray(node.content) ? node.content : []).forEach((child) => visit(child, inList));
  };
  visit(json, false);
  return out;
}

// ---------------------------------------------------------------- tarih

function toIsoDay(year, monthIndex, day) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// Haberde yıl yazmaz; yayın tarihine en yakın yıl seçilir (Aralık haberindeki "4 Ocak" gelecek yıldır).
function resolveDay(monthName, day, publishedAt) {
  const base = new Date(publishedAt);
  const monthIndex = MONTHS_EN.indexOf(String(monthName).toLowerCase());
  const dayNum = Number(day);
  if (monthIndex < 0 || !(dayNum >= 1 && dayNum <= 31) || Number.isNaN(base.getTime())) return '';
  const year = [-1, 0, 1]
    .map((shift) => base.getUTCFullYear() + shift)
    .sort(
      (a, b) =>
        Math.abs(Date.UTC(a, monthIndex, dayNum) - base.getTime()) -
        Math.abs(Date.UTC(b, monthIndex, dayNum) - base.getTime())
    )[0];
  return toIsoDay(year, monthIndex, dayNum);
}

function parseDateRange(text, publishedAt) {
  const match = String(text || '').match(DATE_RANGE_RX);
  if (!match) return null;
  const start = resolveDay(match[1], match[2], publishedAt);
  let end = resolveDay(match[3] || match[1], match[4], publishedAt);
  if (start && end && end < start) end = `${Number(end.slice(0, 4)) + 1}${end.slice(4)}`;
  if (!start || !end) return null;
  return { start, end, name: tidy(text.slice(0, match.index).replace(/[:–—-]\s*$/, '')) };
}

function formatDay(iso, lang) {
  const [, month, day] = String(iso || '').split('-').map(Number);
  if (!month || !day) return '';
  if (lang === 'tr') return `${day} ${MONTHS_TR[month - 1]}`;
  const name = MONTHS_EN[month - 1];
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${day}`;
}

// ---------------------------------------------------------------- bilgileri çıkarma

function splitCardName(title) {
  const raw = tidy(title);
  const variant = /\b(evolution|evolved)\b/i.test(raw) ? 'evo' : /^hero\b/i.test(raw) ? 'hero' : 'normal';
  const nameEn = raw.replace(/^(evolved|hero)\s+/i, '').replace(/\s+evolution$/i, '').trim();
  return { nameEn, variant };
}

function toneFromHeading(text) {
  const clean = text.replace(/[^\p{L}\s]/gu, ' ').trim();
  if (/^nerfs?\b/i.test(clean)) return 'nerf';
  if (/^buffs?\b/i.test(clean)) return 'buff';
  if (/^reworks?\b/i.test(clean)) return 'rework';
  if (/^(bug )?fixes\b/i.test(clean)) return 'fix';
  return '';
}

function toneFromLines(lines) {
  const down = lines.some((l) => /[▼⬇]/u.test(l));
  const up = lines.some((l) => /[▲⬆]/u.test(l));
  if (down && !up) return 'nerf';
  if (up && !down) return 'buff';
  return 'rework';
}

// Yalnızca "değer: eski → yeni" bilgisi alınır; kaynağın düz cümleleri saklanmaz.
function parseStatLine(line) {
  const clean = tidy(line.replace(/[▼▲⬇⬆\uFE0F]/gu, ''));
  const colon = clean.indexOf(':');
  if (colon > 0 && /→/.test(clean.slice(colon))) {
    return { label: clean.slice(0, colon).trim(), value: tidy(clean.slice(colon + 1).replace(/\s*→\s*/g, ' → ')) };
  }
  return null;
}

function extractBalance(blocks, publishedAt) {
  const batches = [];
  const openBatch = (date) => {
    const batch = { date, cards: [] };
    batches.push(batch);
    return batch;
  };
  let batch = null;
  let tone = '';
  for (const block of blocks) {
    if (block.__typename === 'FeatureBlock') {
      const lines = richLines(block.featureText?.json).map((l) => l.text);
      if (!tidy(block.title) || lines.length === 0) continue;
      if (!batch) batch = openBatch(String(publishedAt).slice(0, 10));
      batch.cards.push({
        ...splitCardName(block.title),
        tone: tone || toneFromLines(lines),
        stats: lines.slice(0, 8).map(parseStatLine).filter(Boolean),
      });
      continue;
    }
    for (const line of richLines(block.text?.json)) {
      if (/^balance (update|changes)\b/i.test(line.text)) {
        const date = line.text.match(SINGLE_DATE_RX);
        batch = openBatch(date ? resolveDay(date[1], date[2], publishedAt) : String(publishedAt).slice(0, 10));
        tone = '';
      } else if (line.type === 'h2' || line.type === 'h3') {
        tone = toneFromHeading(line.text);
      }
    }
  }
  return batches
    .filter((b) => b.cards.length > 0)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

const NEW_CARD_RX = /^new (card|champion|evolution|hero|ruler|tower troop)s?$/i;

function extractNewCards(lines, blocks) {
  const found = new Map();
  const add = (role, title) => {
    const { nameEn } = splitCardName(title);
    if (!nameEn || nameEn.length > 32) return;
    const key = `${/evolution/i.test(role) ? 'evo' : /hero/i.test(role) ? 'hero' : 'normal'}|${nameEn.toLowerCase()}`;
    if (found.has(key)) return;
    found.set(key, { role: role.toLowerCase(), nameEn, variant: key.split('|')[0] });
  };
  // "New Champion: Barbarian King" listesi, bölüm başlığından ("New Card") daha kesindir.
  lines.forEach((line) => {
    const match = line.text.match(/^new (champion|evolution|hero|ruler|card|tower troop):\s*(.{2,32})$/i);
    if (match) add(match[1], match[2]);
  });
  let role = '';
  for (const block of blocks) {
    if (block.__typename === 'FeatureBlock') {
      if (role && tidy(block.title)) add(role, block.title);
      continue;
    }
    richLines(block.text?.json).forEach((line) => {
      if (line.type !== 'h2' && line.type !== 'h3') return;
      const match = line.text.match(NEW_CARD_RX);
      role = match ? match[1] : '';
    });
  }
  return [...found.values()].slice(0, 6);
}

function extractEvents(lines, publishedAt) {
  const events = [];
  const seen = new Set();
  let heading = '';
  for (const line of lines) {
    const range = line.text.length <= 90 ? parseDateRange(line.text, publishedAt) : null;
    if (range) {
      const name = range.name || heading;
      const key = `${name}|${range.start}`;
      if (name && !seen.has(key)) {
        seen.add(key);
        events.push({ name, start: range.start, end: range.end });
      }
    } else if (line.type === 'h2' || line.type === 'h3') {
      heading = line.text;
    }
  }
  return events.slice(0, 12).sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

// Duyurulardaki kesin bilgiler: tarih, süre ve sistem sürümü.
function extractMarks(lines) {
  const text = lines.map((l) => l.text).join(' \n ');
  const rx = /\b(?:january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}(?:st|nd|rd|th)?\b|\b(?:iOS|Android) \d+(?:\.\d+)?|\b\d+ (?:minutes|hours|days)\b/gi;
  return [...new Set(text.match(rx) || [])].slice(0, 6);
}

function resolveKind(title, blocks, lines) {
  const toned = lines.some((l) => (l.type === 'h2' || l.type === 'h3') && ['nerf', 'buff'].includes(toneFromHeading(l.text)));
  const hasCards = blocks.some((b) => b.__typename === 'FeatureBlock');
  if (hasCards && (/\bbalance\b/i.test(title) || toned)) return 'balance';
  if (/\bseason\b/i.test(title)) return 'season';
  return 'info';
}

// Her konuda adı geçen kartlar (yalnızca adları). En uzun ad önce denenir: "Goblin Giant", "Giant" sayılmaz.
const MAX_TOPIC_CARDS = 150;
function extractTopicCards(blocks, topics, headingTypes, findCard) {
  const found = new Map(topics.map((topic) => [topic, new Map()]));
  let cards = null;
  const scan = (text) => {
    if (!cards) return;
    const words = text.replace(/['’]s\b/g, '').split(/[\s,;:!?()/"“”]+/).filter(Boolean);
    for (let i = 0; i < words.length; i += 1) {
      for (let size = Math.min(3, words.length - i); size > 0; size -= 1) {
        const name = words.slice(i, i + size).join(' ');
        if (!/^[A-Z]/.test(name)) break;
        const card = findCard(name) || findCard(name.replace(/\.$/, ''));
        if (!card) continue;
        const nameEn = card.nameEn || card.name;
        // "Evolved X" / "X Evolution" evrimli, "Hero X" kahraman resmiyle gösterilir.
        const before = words[i - 1] || '';
        const after = words[i + size] || '';
        let variant = 'normal';
        if (/^(evolved|evo)$/i.test(before) || /^(evolution|evo)\.?$/i.test(after)) variant = 'evo';
        else if (/^hero$/i.test(before)) variant = 'hero';
        cards.set(`${nameEn}|${variant}`, { nameEn, variant });
        i += size - 1;
        break;
      }
    }
  };
  blocks.forEach((block) => {
    if (block.__typename === 'FeatureBlock') scan(tidy(block.title));
    richLines(block.text?.json || block.featureText?.json).forEach((line) => {
      if (headingTypes.includes(line.type)) cards = found.get(line.text) || null;
      else scan(line.text);
    });
  });
  return topics.map((topic) => [...found.get(topic).values()].slice(0, MAX_TOPIC_CARDS));
}

function extractArticle(pageProps, listArticle = {}, findCard = () => null) {
  const title = tidy(pageProps?.title || listArticle.title);
  const publishedAt = new Date(pageProps?.publishDate || listArticle.publishDate || NaN);
  if (!title || Number.isNaN(publishedAt.getTime())) return null;
  const iso = publishedAt.toISOString();
  const blocks = (Array.isArray(pageProps?.bodyCollection) ? pageProps.bodyCollection : []).filter(Boolean);
  // Başlığı olan metin kutuları uzun değişiklik tablolarıdır; bilgi listesine alınmaz.
  const lines = blocks.flatMap((b) =>
    b.__typename === 'TextBlock' && (!tidy(b.title) || blocks.length <= 2) ? richLines(b.text?.json) : []
  );
  const kind = resolveKind(title, blocks, lines);
  const facts = { kind, mode: /merge tactics/i.test(title) ? 'merge' : 'main' };

  if (kind === 'balance') {
    facts.batches = extractBalance(blocks, iso);
  } else {
    facts.newCards = extractNewCards(lines, blocks);
    facts.events = extractEvents(lines, iso);
    if (kind === 'info') facts.marks = extractMarks(lines);
    facts.topics = [...new Set(lines.filter((l) => l.type === 'h2' || (kind === 'info' && l.type === 'h3')).map((l) => l.text))]
      .filter((text) => text.length <= 60 && !NEW_CARD_RX.test(text))
      .slice(0, 8);
    facts.topicCards = extractTopicCards(blocks, facts.topics, kind === 'info' ? ['h2', 'h3'] : ['h2'], findCard);
  }

  return { title, publishedAt: iso, facts };
}

function resolveCategory(kind, title, link) {
  if (kind !== 'info') return kind;
  return /(maintenance|server|outage|end-of-support|end of support)/i.test(`${title} ${link}`) ? 'maintenance' : 'season';
}

function buildId(linkUrl) {
  const slug = String(linkUrl || '').split('/').filter(Boolean).slice(-2).join('-');
  return `sc-blog-${slug.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 72)}`;
}

function fingerprint(article) {
  return crypto.createHash('sha1').update(JSON.stringify([article.title, article.facts])).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------- çeviri

const TR_EXACT = {
  'new season': 'Yeni Sezon',
  'new card': 'Yeni Kart',
  'new champion': 'Yeni Şampiyon',
  'new evolution': 'Yeni Evrim',
  'new hero': 'Yeni Kahraman',
  'new ruler': 'Yeni Hükümdar',
  'new skin': 'Yeni Görünüm',
  'more changes': 'Diğer Değişiklikler',
  'card levels': 'Kart Seviyeleri',
  'duel deck': 'Düello Destesi',
  common: 'Sıradan',
  rare: 'Ender',
  epic: 'Destansı',
  legendary: 'Efsanevi',
  'game modes': 'Oyun Modları',
  'album event': 'Albüm Etkinliği',
  'community events': 'Topluluk Etkinlikleri',
  'daily puzzles': 'Günlük Bulmacalar',
  'bug fixes': 'Hata Düzeltmeleri',
  rewards: 'Ödüller',
  leagues: 'Ligler',
  hitpoints: 'Can',
  damage: 'Hasar',
  speed: 'Hız',
  range: 'Menzil',
  'hit speed': 'Vuruş hızı',
  'first hit speed': 'İlk vuruş hızı',
  'first hit delay': 'İlk vuruş gecikmesi',
  'sight range': 'Görüş menzili',
  'spawn speed': 'Birlik çıkarma hızı',
  'passive spawn speed': 'Pasif birlik çıkarma hızı',
  'ability damage': 'Yetenek hasarı',
  'ability damage/sec': 'Yetenek hasarı (saniyede)',
  'damage reduction': 'Hasar azaltma',
  'dash distance': 'Atılma mesafesi',
  'crown tower damage': 'Taç Kulesi hasarı',
  'ability crown tower damage': 'Yeteneğin Taç Kulesi hasarı',
  'area damage': 'Alan hasarı',
  'charge damage': 'Hücum hasarı',
  'death damage': 'Ölüm hasarı',
  'shield hitpoints': 'Kalkan canı',
  'elixir cost': 'İksir bedeli',
  'bonus damage': 'Ek hasar',
  'snowman hitpoints': 'Kardan Adam canı',
  'spear damage': 'Mızrak hasarı',
  'rider hit speed': 'Binicinin vuruş hızı',
  duration: 'Süre',
  radius: 'Yarıçap',
  lifesteal: 'Can çalma',
  hp: 'Can',
  healing: 'İyileştirme',
  'healing/sec': 'İyileştirme (saniyede)',
  'damage/sec': 'Hasar (saniyede)',
  'damage per second': 'Hasar (saniyede)',
  'attack speed': 'Saldırı hızı',
  'movement speed': 'Hareket hızı',
  'move speed': 'Hareket hızı',
  'projectile speed': 'Mermi hızı',
  'projectile range': 'Mermi menzili',
  'deploy time': 'Yerleşme süresi',
  'ability cost': 'Yetenek bedeli',
  'ability duration': 'Yetenek süresi',
  'ability cooldown': 'Yetenek bekleme süresi',
  'ability range': 'Yetenek menzili',
  cooldown: 'Bekleme süresi',
  cycles: 'Döngü',
  lifetime: 'Ömür',
  'stun duration': 'Sersemletme süresi',
  'freeze duration': 'Dondurma süresi',
  'slowdown duration': 'Yavaşlatma süresi',
  slowdown: 'Yavaşlatma',
  'spawn damage': 'Çıkış hasarı',
  'first hit': 'İlk vuruş',
  'snowman freeze duration': 'Kardan Adam dondurma süresi',
  'snowman defeat slowdown': 'Kardan Adam yok olunca yavaşlatma',
  'charge damage after 1st bounce': 'İlk sekmeden sonra hücum hasarı',
  'barrage delay': 'Yaylım ateşi gecikmesi',
  'cooking time when attacking': 'Saldırırken pişirme süresi',
  'delay before 1st levelup': 'İlk seviye atlamadan önceki gecikme',
  '2 – 4 target damage': '2–4 hedefte hasar',
  '5+ target damage': '5+ hedefte hasar',
  'pancake trigger': 'Pankek tetiklenmesi',
  'sneaky archers dps boost removed': 'Gizli Okçuların saniyelik hasar artışı kaldırıldı',
  'naughty or nice': 'Yaramaz mı, Uslu mu',
};

// Oyuna özgü adlar: kısa parçalarda çeviriye hiç gönderilmez, yerlerine işaret konur.
const TR_TERMS = [
  ['Merge Tokens?', 'Merge Jetonu'],
  ['Merge Tactics', 'Merge Tactics'],
  ['Crown Series', 'Taç Serisi'],
  ['Starsteel Road', 'Starsteel Road'],
  ['Trophy Road', 'Kupa Yolu'],
  ['Tower Troops?', 'Kule Birliği'],
  ['Clashmas', 'Clashmas'],
  ['Pancakes?', 'Pankek'],
  ['Snowman', 'Kardan Adam'],
  ['Rulers?', 'Hükümdar'],
].map(([rx, tr]) => [new RegExp(`\\b${rx}\\b`, 'g'), tr]);

// Cümlelerde çeviri servisinin İngilizce bıraktığı ya da yanlış karşıladığı adlar.
// Üçüncü değer varsa düzeltme yalnızca İngilizce aslında o sözcük geçiyorsa yapılır.
const thickVowels = (suffix) => suffix.replace(/e/g, 'a').replace(/i/g, 'ı');
// Adın Türkçesi konunca eki de yeni ada uydurulur: Archer Queen'ı → Okçu Kraliçe'yi.
function withSuffix(name, suffix = '') {
  const ending = suffix.slice(1).toLocaleLowerCase('tr');
  if (!ending) return name + suffix;
  const letters = name.toLocaleLowerCase('tr').replace(/[^\p{L}]/gu, '');
  const vowel = (letters.match(/[aeıioöuü]/g) || ['e']).pop();
  const wide = 'aıou'.includes(vowel) ? 'a' : 'e';
  const narrow = { a: 'ı', ı: 'ı', o: 'u', u: 'u', e: 'i', i: 'i', ö: 'ü', ü: 'ü' }[vowel];
  const last = letters.slice(-1);
  const open = 'aeıioöuü'.includes(last);
  // "Buz Büyücüsü" gibi tamlamalar araya n alır: Buz Büyücüsü'ne.
  const owned = open && 'ıiuü'.includes(last) && name.includes(' ');
  const hard = !owned && 'fstkçşhp'.includes(last) ? 't' : 'd';
  const buffer = open ? (owned ? 'n' : 'y') : '';
  let fixed = ending;
  if (/^[yn]?[ıiuü]$/.test(ending)) fixed = buffer + narrow;
  else if (/^n?[ıiuü]n$/.test(ending)) fixed = `${open ? 'n' : ''}${narrow}n`;
  else if (/^[yn]?[ae]$/.test(ending)) fixed = buffer + wide;
  else if (/^n?[dt][ae]n?$/.test(ending)) fixed = `${owned ? 'n' : ''}${hard}${wide}${ending.endsWith('n') ? 'n' : ''}`;
  return `${name}${suffix[0]}${fixed}`;
}

// Çeviride İngilizce kalmış kart adları, uygulamadaki Türkçe adlarıyla değiştirilir.
function turkishCardNames(text, source, findCard) {
  const word = "[A-Z][\\w.]*(?:-[A-Z]\\w*)?";
  const rx = new RegExp(`(?<![\\p{L}.])${word}(?: ${word}){0,3}(['’]\\p{L}+)?`, 'gu');
  return text.replace(rx, (whole, suffix = '') => {
    const words = whole.slice(0, whole.length - suffix.length).split(' ');
    const out = [];
    for (let i = 0; i < words.length; ) {
      let step = 1;
      let piece = words[i];
      for (let size = Math.min(3, words.length - i); size > 0; size -= 1) {
        const nameEn = words.slice(i, i + size).join(' ');
        const card = source.includes(nameEn) ? findCard(nameEn) : null;
        if (!card?.name || card.name === nameEn) continue;
        const evolved = words[i + size] === 'Evolution';
        step = size + (evolved ? 1 : 0);
        piece = evolved ? `Evrimli ${card.name}` : card.name;
        if (i + step >= words.length && suffix) piece = withSuffix(piece, suffix);
        break;
      }
      if (step === 1 && piece === words[i] && i + 1 === words.length) piece += suffix;
      out.push(piece);
      i += step;
    }
    return out.join(' ');
  });
}

const TR_AFTER = [
  [/(Android|iOS)(?=\d)/g, '$1 '],
  [/Crown Series(?![a-z])/g, 'Taç Serisi'],
  [/Crown Towers(['’]\p{L}+)?/gu, (_, suffix) => withSuffix('Taç Kuleleri', suffix)],
  [/Crown Seri/g, 'Taç Seri'],
  [/Trophy Road/g, 'Kupa Yolu'],
  [/İsabet Noktaları/g, 'Can'],
  [/isabet noktaları/g, 'can'],
  [/İsabet Hızı/g, 'Vuruş Hızı'],
  [/isabet hızı/g, 'vuruş hızı'],
  [/Evrimleşmiş /g, 'Evrimli '],
  [/Birleştirme Taktikleri/g, 'Merge Tactics'],
  [/Birleştirme (Jeton|Token)/g, 'Merge Jeton'],
  [/Cetvel([a-zçğıöşü]*)/g, (_, suffix) => `Hükümdar${thickVowels(suffix)}`, /\brulers?\b/i],
  [/Yıldız ?[Çç]eliği(ne|nin|ni)?/g, (_, suffix) => `Starsteel${{ ne: '’e', nin: '’in', ni: '’i' }[suffix] || ''}`],
  [/\b(krep|gözleme)(?=ler|\b)/gi, 'pankek', /pancake/i],
  [/([Ss])ayaç/g, 'karşı kart', /counters?\b/i],
  [/\bEpik\b/g, 'Destansı', /\bepic\b/i],
  [/(?<!\p{L})(Ortak|Yaygın)(?!\p{L})/gu, 'Sıradan', /\bcommon\b/i],
  [/(?<!\p{L})Nadir/gu, 'Ender', /\brare\b/i],
];

const TR_VALUE_WORDS = { 'very slow': 'Çok yavaş', slow: 'Yavaş', medium: 'Orta', 'very fast': 'Çok hızlı', fast: 'Hızlı' };

// Kart kataloğunda henüz bulunmayan yeni kartlar ve kule birlikleri.
const TR_EXTRA_CARDS = {
  'barbarian king': 'Barbar Kral',
  goblin: 'Goblin',
  'royal chef': 'Kraliyet Aşçısı',
  'dagger duchess': 'Hançer Düşesi',
  'tower princess': 'Prenses Kulesi',
  cannoneer: 'Topçu',
  ace: 'As',
  'grand warden': 'Büyük Muhafız',
  'undead trait': 'Ölümsüz Özelliği',
};

// Arapça, Farsça, Hintçe, Tayca ve tam genişlikteki rakamlar da karşılaştırılabilsin.
const DIGIT_ZEROS = [0x0660, 0x06f0, 0x0966, 0x0e50, 0xff10];
const toAsciiDigits = (text) =>
  String(text).replace(/\p{Nd}/gu, (ch) => {
    const code = ch.codePointAt(0);
    const zero = DIGIT_ZEROS.find((z) => code >= z && code < z + 10);
    return zero === undefined ? ch : String(code - zero);
  });
const digitsOf = (text) =>
  (toAsciiDigits(text).match(/\d+(?:[.,٫٬]\d+)*/g) || []).map((n) => n.replace(/[^\d]/g, '')).sort().join(' ');
// Japonca gibi dillerde "December 1st" "12月1日" olur; ayın sayıya dönmesi hata değildir.
const withMonthDigits = (text) =>
  String(text).replace(new RegExp(MONTH_RX, 'gi'), (m) => ` ${MONTHS_EN.indexOf(m.toLowerCase()) + 1} `);

// Sayısı değişen, bozuk harf içeren ya da boyu tutmayan çeviri kabul edilmez; o parça İngilizce kalır.
function isSafeTranslation(source, output) {
  const out = String(output || '').trim();
  if (!out || /\uFFFD|MYMEMORY|<[a-z/]/i.test(out)) return false;
  const digits = digitsOf(out);
  if (digits !== digitsOf(source) && digits !== digitsOf(withMonthDigits(source))) return false;
  return out.length <= source.length * 3.5 + 12 && out.length >= source.length * 0.25;
}

function translateTitleTr(title) {
  let m = title.match(new RegExp(`^${MONTH_RX} Balance Changes$`, 'i'));
  if (m) return `${MONTHS_TR[MONTHS_EN.indexOf(m[1].toLowerCase())]} Denge Değişiklikleri`;
  m = title.match(/^Merge Tactics:? Season (\d+) Balance Changes$/i);
  if (m) return `Merge Tactics ${m[1]}. Sezon Denge Değişiklikleri`;
  m = title.match(/^Merge Tactics:? Season (\d+)$/i);
  if (m) return `Merge Tactics ${m[1]}. Sezon`;
  return '';
}

function lookupKnown(source, lang) {
  if (lang === 'en') return source;
  if (lang !== 'tr') return '';
  return TR_EXACT[source.toLowerCase()] || translateTitleTr(source);
}

// Oyun adlarını işarete çevirir; `restore` işaretlerden biri kaybolduysa boş döner (parça İngilizce kalır).
function shieldTerms(source, lang, findCard = () => null) {
  const names = [];
  let text = source;
  if (lang === 'tr' && source.length <= 60) {
    TR_TERMS.forEach(([rx, tr]) => {
      text = text.replace(rx, () => {
        names.push(tr);
        return `XQ${String.fromCharCode(64 + names.length)}`;
      });
    });
  }
  const restore = (output) => {
    let out = String(output || '').trim();
    for (let i = 0; i < names.length; i += 1) {
      const mark = `XQ${String.fromCharCode(65 + i)}`;
      if (!out.includes(mark)) return '';
      out = out.replace(mark, names[i]);
    }
    if (lang === 'tr') {
      TR_AFTER.forEach(([rx, tr, onlyIf]) => {
        if (!onlyIf || onlyIf.test(source)) out = out.replace(rx, tr);
      });
      out = turkishCardNames(out, source, (nameEn) => {
        const known = findCard(nameEn);
        return known || (TR_EXACT[nameEn.toLowerCase()] ? { name: TR_EXACT[nameEn.toLowerCase()] } : null);
      });
    }
    return out;
  };
  return { text, restore };
}

function formatValue(value, lang) {
  if (lang !== 'tr') return value;
  let out = value.replace(/([+-]?)(\d+(?:\.\d+)?)%/g, (_, sign, num) => `${sign}%${num}`);
  Object.keys(TR_VALUE_WORDS).forEach((word) => {
    out = out.replace(new RegExp(`\\b${word}\\b`, 'gi'), TR_VALUE_WORDS[word]);
  });
  return out
    .replace(/(\d)\s*s\b/g, '$1 sn')
    .replace(/\s*\btiles?\b/gi, ' kare')
    .replace(/\s*\bhits?\b/gi, ' vuruş')
    .replace(/(\d)\.(\d)/g, '$1,$2');
}

// Haberin çevrilmesi gereken bütün kısa parçaları.
function collectPhrases(title, facts) {
  const list = [title, ...(facts.topics || []), ...(facts.lead || []), ...(facts.points || []), ...(facts.marks || [])];
  (facts.events || []).forEach((event) => list.push(event.name));
  (facts.batches || []).forEach((batch) =>
    batch.cards.forEach((card) => card.stats.forEach((stat) => list.push(stat.label)))
  );
  // Yalnızca sayı ve işaretten oluşan parçaların çevrilecek bir şeyi yoktur.
  return [...new Set(list.filter((text) => /\p{L}/u.test(text || '')))];
}

// ---------------------------------------------------------------- görünüm

const JOIN_WORDS = {
  tr: {
    nerf: 'Zayıflayan', buff: 'Güçlenen', rework: 'Yeniden düzenlenen', fix: 'Hatası düzeltilen',
    more: (n) => ` ve ${n} kart daha`,
    role: {
      card: 'Yeni kart', champion: 'Yeni şampiyon', evolution: 'Yeni evrim', hero: 'Yeni kahraman',
      ruler: 'Yeni hükümdar', 'tower troop': 'Yeni kule birliği',
    },
    events: (n) => `Takvimde ${n} etkinlik var.`,
    rules: { mode: 'Oyun modu', maxLosses: 'Kayıp hakkı', maxWins: 'Hedef galibiyet', minLevel: 'En düşük kral seviyesi' },
    also: 'Haberde ayrıca',
  },
  en: {
    nerf: 'Weaker', buff: 'Stronger', rework: 'Reworked', fix: 'Fixed',
    more: (n) => ` and ${n} more`,
    role: {
      card: 'New card', champion: 'New champion', evolution: 'New evolution', hero: 'New hero',
      ruler: 'New ruler', 'tower troop': 'New tower troop',
    },
    events: (n) => `${n} event${n === 1 ? '' : 's'} on the calendar.`,
    rules: { mode: 'Game mode', maxLosses: 'Losses allowed', maxWins: 'Win goal', minLevel: 'Minimum king level' },
    also: 'Also in the news',
  },
};

function percentBadges(stats) {
  return [...new Set(stats.flatMap((s) => (s.value || '').match(/[+-]%?\d+(?:[.,]\d+)?%?(?=[)/])/g) || []))].slice(0, 3);
}

/**
 * Saklanan haberi istenen dilde gösterime hazırlar.
 * `facts` yeni Blog ekranı içindir; fullContent/editorialMeta, mağazadaki eski sürümlerin okuduğu biçimdir.
 */
// Etkinlik ve başlıkların simgesi, İngilizce aslından seçilir.
const SECTION_ICONS = [
  [/puzzle/i, '🧩'], [/bug|fix/i, '🐞'], [/album|snippet/i, '🖼️'], [/naughty|gift|reward/i, '🎁'], [/light/i, '💡'],
  [/c\.?h\.?a\.?o\.?s|modifier/i, '🌀'], [/token|currency|gold|gem/i, '🪙'], [/duel/i, '⚔️'], [/deck|card/i, '🃏'],
  [/skin|emote/i, '🎭'], [/ruler|king/i, '👑'], [/league|ranked|trophy|crown/i, '🏆'], [/week|season|calendar|date/i, '📅'],
  [/troop|trait/i, '🛡️'], [/road/i, '🛤️'], [/need to do|how to/i, '✅'], [/community/i, '🤝'], [/change|rework/i, '🔧'],
];
const iconFor = (title) => (SECTION_ICONS.find(([rx]) => rx.test(title)) || [null, '✨'])[1];

function renderItem(item, lang, findCard, phrases = {}) {
  const facts = item.facts;
  const say = (source) => (lang === 'en' ? source : phrases[source] || lookupKnown(source, lang) || source);
  const words = JOIN_WORDS[lang] || JOIN_WORDS.en;

  const nameCard = ({ nameEn, variant }) => {
    const card = findCard(nameEn);
    let name = nameEn;
    if (lang === 'tr') name = (card?.name && card.name !== card.nameEn && card.name) || TR_EXTRA_CARDS[nameEn.toLowerCase()] || nameEn;
    if (variant === 'evo') name = lang === 'tr' ? `Evrimli ${name}` : `${name} Evolution`;
    if (variant === 'hero') name = lang === 'tr' ? `Kahraman ${name}` : `Hero ${name}`;
    return { id: Number(card?.id) || 0, nameEn, variant, name };
  };

  const view = { kind: facts.kind, mode: facts.mode, counts: { nerf: 0, buff: 0, rework: 0, fix: 0 } };
  view.batches = (facts.batches || []).map((batch) => ({
    date: batch.date,
    cards: batch.cards.map((card) => {
      view.counts[card.tone] += 1;
      const stats = card.stats.map((stat) => ({ label: say(stat.label), value: formatValue(stat.value, lang) }));
      return { ...nameCard(card), tone: card.tone, stats };
    }),
  }));
  view.newCards = (facts.newCards || []).map((card) => ({
    ...nameCard(card),
    role: card.role,
    roleLabel: words.role[card.role] || words.role.card,
  }));
  view.events = (facts.events || []).map((event) => ({ ...event, name: say(event.name), icon: iconFor(event.name) }));
  view.topics = (facts.topics || []).map(say);
  view.topicCards = (facts.topicCards || []).map((cards) => cards.map((card) => nameCard(card)));
  view.topicIcons = (facts.topics || []).map(iconFor);
  view.lead = (facts.lead || []).map(say).join(' ');
  view.points = (facts.points || []).map(say);
  view.marks = (facts.marks || []).map(say);
  Object.keys(facts.rules || {}).forEach((key) => view.points.push(`${words.rules[key]}: ${facts.rules[key]}`));

  const allCards = view.batches.flatMap((b) => b.cards);
  const summary =
    facts.kind === 'balance'
      ? TONES.map((tone) => {
          const names = allCards.filter((c) => c.tone === tone).map((c) => c.name);
          if (names.length === 0) return '';
          const shown = names.slice(0, 3);
          return `${words[tone]}: ${shown.join(', ')}${names.length > 3 ? words.more(names.length - 3) : ''}.`;
        })
          .filter(Boolean)
          .join(' ')
      : [
          view.lead,
          ...view.newCards.map((c) => `${c.roleLabel}: ${nameCard({ ...c, variant: 'normal' }).name}.`),
          view.events.length > 0 ? words.events(view.events.length) : '',
        ]
          .filter(Boolean)
          .join(' ');

  const eventLine = (e) => `${e.name}: ${formatDay(e.start, lang)} – ${formatDay(e.end, lang)}`;
  const statText = (s) => (s.label ? `${s.label}: ${s.value}` : s.text);
  const legacyCards = (tone) =>
    allCards
      .filter((c) => c.tone === tone)
      .map((c) => ({ title: c.name, stats: c.stats.map(statText), pctBadges: percentBadges(c.stats) }));
  let editorialMeta;
  if (facts.kind === 'balance') {
    const [nerfs, buffs, reworks] = ['nerf', 'buff', 'rework'].map(legacyCards);
    editorialMeta = {
      kind: 'balance',
      counts: { buffs: buffs.length, nerfs: nerfs.length, reworks: reworks.length },
      buffs, nerfs, reworks,
      hasStructuredCards: allCards.length > 0,
      metaAdvice: '',
    };
  } else if (item.category === 'maintenance') {
    editorialMeta = { kind: 'maintenance', isResolved: false, scope: '', duration: '', playerNote: '' };
  } else {
    editorialMeta = {
      kind: 'season',
      badges: {
        newSeason: facts.kind === 'season',
        newEvoOrCard: view.newCards.length > 0,
        specialEvents: view.events.length > 0,
      },
      themeText: '',
      newCardOrEvoLines: view.newCards.map((c) => `${c.roleLabel}: ${c.name}`),
      scheduleLines: view.events.map(eventLine),
    };
  }

  const title = say(item.titleEn);
  const topicsBlock = view.topics.length > 0 ? [`${words.also}:`, ...view.topics.map((x) => `• ${x}`)].join('\n') : '';
  const pointsBlock = view.points.map((x) => `• ${x}`).join('\n');
  return {
    title,
    summary: summary || title,
    fullContent: [summary || title, pointsBlock, topicsBlock].filter(Boolean).join('\n\n'),
    highlights: [],
    editorialMeta,
    facts: view,
  };
}

// Supercell saatleri "20261224T070000.000Z" biçimindedir.
function parseApiTime(value) {
  const m = String(value || '').match(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/);
  const ms = m ? Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]) : Date.parse(value || '');
  return Number.isFinite(ms) ? ms : 0;
}

// Resmi oyun API'sindeki küresel turnuva ve mücadeleler. Arşive yazılmaz; bitiş saatinde listeden kendiliğinden çıkar.
function buildLiveItems({ tournaments = [], challenges = [] } = {}) {
  const make = (id, name, startTime, endTime, rules) => {
    const start = parseApiTime(startTime);
    const end = parseApiTime(endTime);
    if (!name || !start || !end || end <= start) return null;
    const day = (ms) => new Date(ms).toISOString().slice(0, 10);
    return {
      id,
      source: 'supercell_api',
      sourceLang: 'en',
      deskVersion: DESK_VERSION,
      category: 'season',
      pinned: false,
      publishedAt: new Date(start).toISOString(),
      endsAt: new Date(end).toISOString(),
      updatedAt: '',
      sourceUrl: `${SITE}${BLOG_PATH}`,
      titleEn: tidy(name),
      facts: {
        kind: 'live',
        mode: 'main',
        rules: Object.fromEntries(Object.entries(rules).filter(([, v]) => v)),
        events: [{ name: tidy(name), start: day(start), end: day(end) }],
      },
      phrases: {},
    };
  };
  const list = [
    ...tournaments.map((t) =>
      make(`live-gt-${String(t?.tag || '').replace('#', '')}`, t?.title, t?.startTime, t?.endTime, {
        mode: t?.gameMode?.name, maxLosses: t?.maxLosses, minLevel: t?.minExpLevel,
      })
    ),
    ...challenges.flatMap((group) =>
      (group?.challenges || []).map((c) =>
        make(`live-ch-${c?.id}`, c?.name, group?.startTime, group?.endTime, {
          mode: c?.gameMode?.name, maxWins: c?.maxWins, maxLosses: c?.maxLosses,
        })
      )
    ),
  ];
  return list.filter(Boolean).slice(0, 6);
}

// Kartın, uygulamanın kendi popüler deste listesinde kaç destede geçtiği.
function buildCardUsage(items, decks) {
  const wanted = new Map();
  items.forEach((item) =>
    (item.facts?.batches || []).forEach((batch) =>
      batch.cards.forEach((card) => card.id && wanted.set(`${card.id}|${card.variant}`, 0))
    )
  );
  const list = Array.isArray(decks) ? decks : [];
  if (wanted.size === 0 || list.length === 0) return null;
  list.forEach((deck) => {
    const keys = new Set();
    (deck.cards || []).forEach((card) => {
      const id = Number(card?.id);
      keys.add(`${id}|normal`);
      if (card?.evo) keys.add(`${id}|evo`);
      if (card?.hero) keys.add(`${id}|hero`);
    });
    keys.forEach((key) => wanted.has(key) && wanted.set(key, wanted.get(key) + 1));
  });
  return { total: list.length, cards: Object.fromEntries(wanted) };
}

function sortArchive(list) {
  const time = (item) => Date.parse(item?.publishedAt || '') || 0;
  return [...list].sort((a, b) => (b?.pinned ? 1 : 0) - (a?.pinned ? 1 : 0) || time(b) - time(a));
}

function trimArchive(list) {
  return sortArchive(list)
    .slice(0, MAX_ARCHIVE)
    .map((item) => (item?.facts ? { ...item, phrases: item.phrases?.tr ? { tr: item.phrases.tr } : {} } : item));
}

// ---------------------------------------------------------------- haber masası

/**
 * @param {object} deps fetchText(url), translate(text, lang), findCard(nameEn),
 *   loadArchive(), saveArchive(list), loadState(), saveState(state), log(tag, err), now()
 */
function createNewsDesk(deps) {
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  let inFlight = null;
  let lastTryAt = 0;
  const preparing = new Map();
  // Türkçe dışındaki diller: "haber|dil" → { map, tries, retryAt }
  const extraPhrases = new Map();
  const extraKey = (item, lang) => `${item.id}|${lang}`;
  const savedPhrases = (item, lang) => (lang === 'tr' ? item.phrases?.tr : extraPhrases.get(extraKey(item, lang)));

  const readArchive = () => {
    const list = deps.loadArchive();
    return Array.isArray(list) ? list : [];
  };
  const readState = () => {
    const state = deps.loadState();
    return { removed: [], lastOkAt: 0, failingSince: 0, lastError: '', ...(state && typeof state === 'object' ? state : {}) };
  };

  // Eksik parçaları çevirir. Türkçe haberin kendisine yazılır, diğer diller bellekte tutulur.
  async function translateMissing(item, lang) {
    if (!item?.facts || !lang || lang === 'en') return false;
    const saved = savedPhrases(item, lang) || { map: {}, tries: 0, retryAt: 0 };
    const phrases = collectPhrases(item.titleEn, item.facts);
    const missing = phrases.filter((p) => !saved.map[p] && !lookupKnown(p, lang));
    if (missing.length === 0 || now() < (saved.retryAt || 0)) return false;
    const map = Object.fromEntries(phrases.filter((p) => saved.map[p]).map((p) => [p, saved.map[p]]));
    const shields = new Map(missing.map((p) => [p, shieldTerms(p, lang, deps.findCard)]));
    const keep = (source, output) => {
      const text = shields.get(source).restore(output);
      if (isSafeTranslation(source, text)) map[source] = text;
    };
    const run = (text) => Promise.resolve(deps.translate(text, lang)).catch((err) => log('news-translate', err));
    // Satırlar birlikte çevrilir; satır sayısı tutmazsa o öbek tek tek denenir.
    const groups = [];
    missing.forEach((source) => {
      const last = groups[groups.length - 1];
      const size = last ? last.reduce((sum, p) => sum + p.length + 1, 0) : 0;
      if (last && last.length < TRANSLATE_GROUP_LINES && size + source.length <= TRANSLATE_GROUP_CHARS) last.push(source);
      else groups.push([source]);
    });
    for (const group of groups) {
      const answer = await run(group.map((p) => shields.get(p).text).join('\n'));
      const lines = String(answer || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length === group.length) group.forEach((source, idx) => keep(source, lines[idx]));
      // Hiç cevap gelmediyse servis kapalıdır; tek tek denemek yalnızca onu yorar.
      if (!answer) break;
      const failed = group.filter((source) => !map[source]);
      if (group.length > 1) for (const source of failed) keep(source, await run(shields.get(source).text));
    }
    // Çeviri servisi kapalıysa ara giderek açılır (en fazla günde bir), ama denemekten vazgeçilmez.
    const tries = (saved.tries || 0) + 1;
    const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(tries - 1, 10));
    const entry = { map, tries, retryAt: now() + wait };
    if (lang === 'tr') item.phrases = { tr: entry };
    else extraPhrases.set(extraKey(item, lang), entry);
    return true;
  }

  async function loadArticle(entry) {
    const linkUrl = String(entry?.linkUrl || '');
    const sourceUrl = linkUrl.startsWith('http') ? linkUrl : `${SITE}${linkUrl}`;
    const props = readPageProps(await deps.fetchText(sourceUrl));
    const article = extractArticle(props, entry, deps.findCard);
    return article ? { ...article, id: buildId(linkUrl), sourceUrl } : null;
  }

  function mergeArticle(article, existing) {
    const hash = fingerprint(article);
    if (existing?.deskVersion === DESK_VERSION && existing.hash === hash) {
      return existing;
    }
    const changedBySource = existing?.deskVersion === DESK_VERSION;
    const phrases = existing?.phrases?.tr ? { tr: { map: existing.phrases.tr.map || {}, tries: 0, retryAt: 0 } } : {};
    // Değişen haberin yeni parçaları diğer dillerde de beklemeden çevrilsin.
    extraPhrases.forEach((entry, key) => {
      if (key.startsWith(`${article.id}|`)) extraPhrases.set(key, { ...entry, tries: 0, retryAt: 0 });
    });
    const category = resolveCategory(article.facts.kind, article.title, article.sourceUrl);
    const latestBatch = article.facts.batches?.[0]?.date || '';
    return {
      id: article.id,
      source: 'supercell_blog',
      sourceLang: 'en',
      deskVersion: DESK_VERSION,
      hash,
      category,
      pinned: Boolean(existing?.pinned),
      publishedAt: article.publishedAt,
      // Supercell aynı haberi sonradan genişletirse ekranda "güncellendi" olarak öne çıkar.
      updatedAt: changedBySource
        ? new Date(now()).toISOString()
        : existing?.updatedAt || (latestBatch > article.publishedAt.slice(0, 10) ? `${latestBatch}T12:00:00.000Z` : ''),
      sourceUrl: article.sourceUrl,
      titleEn: article.title,
      facts: article.facts,
      phrases,
    };
  }

  async function runSync({ langs }) {
    const state = readState();
    try {
      const entries = readPageProps(await deps.fetchText(`${SITE}${BLOG_PATH}`)).articles;
      if (!Array.isArray(entries) || entries.length === 0) throw new Error('BLOG_PAGE_CHANGED');
      const articles = [];
      let failed = 0;
      for (let i = 0; i < Math.min(entries.length, MAX_ARTICLES); i += 3) {
        const results = await Promise.all(
          entries.slice(i, Math.min(i + 3, MAX_ARTICLES)).map((entry) =>
            loadArticle(entry).catch((err) => {
              failed += 1;
              log('news-article', err);
              return null;
            })
          )
        );
        articles.push(...results.filter(Boolean));
      }
      if (articles.length === 0) throw new Error('BLOG_PAGE_CHANGED');

      const removed = new Set(readState().removed);
      const before = readArchive();
      const existingById = new Map(before.map((item) => [String(item?.id), item]));
      // Listeden düşmüş ama eski biçimde saklanmış haberler de kaynağından yeniden okunur.
      const known = new Set(articles.map((a) => a.id));
      const outdated = before.filter(
        (item) => /^sc-blog-/.test(item?.id || '') && item.deskVersion !== DESK_VERSION && !known.has(item.id) && item.sourceUrl
      );
      for (const item of outdated.slice(0, MAX_ARTICLES)) {
        const article = await loadArticle({ linkUrl: item.sourceUrl }).catch(() => null);
        if (article) articles.push({ ...article, id: item.id });
      }
      const fresh = articles.filter((a) => !removed.has(a.id)).map((a) => mergeArticle(a, existingById.get(a.id)));
      for (const item of fresh) {
        for (const lang of langs) await translateMissing(item, lang);
      }

      // Çeviri sürerken yönetici silme/sabitleme yapmış olabilir: arşiv ve silinenler yeniden okunur.
      const latest = readArchive();
      const removedNow = new Set(readState().removed);
      const latestById = new Map(latest.map((item) => [String(item?.id), item]));
      const freshIds = new Set(fresh.map((item) => item.id));
      const merged = [
        ...fresh
          .filter((item) => !removedNow.has(item.id))
          .map((item) => ({ ...item, pinned: Boolean(latestById.get(item.id)?.pinned ?? item.pinned) })),
        ...latest.filter((item) => item?.id && !freshIds.has(String(item.id)) && !/^(news-[123]|official-.*|live-.*)$/.test(String(item.id))),
      ];
      const next = trimArchive(merged);
      if (JSON.stringify(next) !== JSON.stringify(latest)) await deps.saveArchive(next);
      await deps.saveState({
        ...readState(),
        lastOkAt: now(),
        failingSince: failed > 0 ? state.failingSince || now() : 0,
        lastError: failed > 0 ? 'ARTICLE_FAILED' : '',
      });
      return true;
    } catch (err) {
      log('news-sync', err);
      await deps.saveState({
        ...readState(),
        failingSince: state.failingSince || now(),
        lastError: err?.message === 'BLOG_PAGE_CHANGED' ? 'PAGE_CHANGED' : 'UNREACHABLE',
      });
      return false;
    }
  }

  function sync({ langs = ['tr'] } = {}) {
    if (!inFlight) {
      lastTryAt = now();
      inFlight = runSync({ langs }).finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  // Bir dil ilk kez istendiğinde eksik parçaları çevirip saklar; aynı anda gelen istekler tek işi bekler.
  function prepareLang(lang) {
    if (!lang || lang === 'en') return Promise.resolve();
    if (!preparing.has(lang)) {
      preparing.set(lang, prepareLangNow(lang).finally(() => preparing.delete(lang)));
    }
    return preparing.get(lang);
  }

  async function prepareLangNow(lang) {
    const list = readArchive().filter((item) => item?.facts);
    if (lang !== 'tr') {
      const alive = new Set(list.map((item) => String(item.id)));
      extraPhrases.forEach((_, key) => {
        if (!alive.has(key.slice(0, key.lastIndexOf('|')))) extraPhrases.delete(key);
      });
      for (const item of list.slice(0, MAX_EXTRA_LANG_ITEMS)) await translateMissing(item, lang);
      return;
    }
    const touched = new Map();
    for (const item of list) {
      const copy = { ...item };
      if (await translateMissing(copy, lang)) touched.set(String(item.id), copy.phrases);
    }
    if (touched.size === 0) return;
    await deps.saveArchive(
      readArchive().map((item) => (touched.has(String(item?.id)) ? { ...item, phrases: touched.get(String(item.id)) } : item))
    );
  }

  // Silinen Supercell haberi bir daha eklenmez.
  async function remove(id) {
    const key = String(id || '');
    if (/^(sc-blog|live)-/.test(key)) {
      const state = readState();
      await deps.saveState({ ...state, removed: [key, ...state.removed.filter((x) => x !== key)].slice(0, MAX_REMOVED) });
    }
    await deps.saveArchive(readArchive().filter((item) => String(item?.id) !== key));
  }

  function getHealth() {
    const { lastOkAt, failingSince, lastError } = readState();
    return {
      ok: !lastError,
      lastOkAt: lastOkAt ? new Date(lastOkAt).toISOString() : null,
      failingSince: failingSince ? new Date(failingSince).toISOString() : null,
      problem: lastError || null,
    };
  }

  return {
    sync,
    prepareLang,
    remove,
    getHealth,
    lastOkAt: () => readState().lastOkAt,
    lastTryAt: () => lastTryAt,
    isRemoved: (id) => readState().removed.includes(String(id)),
    render: (item, lang) => renderItem(item, lang, deps.findCard, savedPhrases(item, lang)?.map || {}),
  };
}

module.exports = {
  turkishCardNames,
  BLOG_PATH,
  createNewsDesk,
  extractArticle,
  buildCardUsage,
  buildLiveItems,
  isSafeTranslation,
  parseDateRange,
  sortArchive,
};
