// Google Play UGC Politikası için TR + EN Küfür / Spam / Link Filtresi & Yapılandırılmış Hata Loglama

const BLOCKED_WORDS_RAW = [
  // TR yaygın ağır hakaret & küfür kökleri (tam kelime / normalize eşleşme)
  'amk', 'aq', 'amq', 'orospu', 'orspu', 'oç', 'oc', 'piç', 'pic',
  'siktir', 'sikim', 'sikik', 'sikerim', 'yarrak', 'yarak', 'göt', 'gotveren',
  'götveren', 'gavat', 'pezevenk', 'kahpe', 'kaltak', 'ibne', 'puşt', 'pust',
  'fahişe', 'fahise', 'şerefsiz', 'serefsiz', 'ananı', 'anani', 'amına', 'amina',
  // EN yaygın ağır hakaret & küfürler
  'fuck', 'fucking', 'fucker', 'motherfucker', 'shit', 'bullshit',
  'bitch', 'asshole', 'bastard', 'dickhead', 'cunt', 'whore', 'slut',
  'nigger', 'faggot', 'retard',
];

function normalizeModerationToken(str) {
  return String(str || '')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's');
}

const BLOCKED_WORDS_SET = new Set(
  BLOCKED_WORDS_RAW.map((w) => normalizeModerationToken(w)).filter(Boolean)
);

function sanitizeChatText(text, maxLen = 240) {
  let clean = String(text || '').trim().slice(0, maxLen);
  clean = clean.replace(
    /(https?:\/\/\S+|www\.\S+|discord\.gg\/\S+|t\.me\/\S+|bit\.ly\/\S+|wa\.me\/\S+|tinyurl\.com\/\S+)/gi,
    '[link]'
  );
  // Kelime sınırlarını koruyarak yalnızca tam kelime eşleşmelerini maskele (ör. "resim", "piknik" etkilenmez)
  clean = clean.replace(/[\p{L}\p{N}_@$]+/gu, (token) => {
    const norm = normalizeModerationToken(token);
    const collapsed1 = norm.replace(/(.)\1{2,}/g, '$1');
    const collapsed2 = norm.replace(/(.)\1{2,}/g, '$1$1');
    if (
      BLOCKED_WORDS_SET.has(norm) ||
      BLOCKED_WORDS_SET.has(collapsed1) ||
      BLOCKED_WORDS_SET.has(collapsed2)
    ) {
      return '*'.repeat(Math.max(3, Math.min(token.length, 6)));
    }
    return token;
  });
  return clean;
}

function logServerNonFatal(context, err) {
  const msg = err?.message || (typeof err === 'string' ? err : 'unknown error');
  console.warn(`[Server:${context}]`, msg);
}

module.exports = {
  BLOCKED_WORDS_RAW,
  BLOCKED_WORDS_SET,
  normalizeModerationToken,
  sanitizeChatText,
  logServerNonFatal,
};
