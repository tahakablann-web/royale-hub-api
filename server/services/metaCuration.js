// Royale HUB — Meta deste kürasyonu (saf fonksiyonlar; ağ/dosya erişimi yok)
// - Birebir 8/8 tekrarlar birleştirilir.
// - Benzer desteler (1-2 kart farkı; ana saldırı kartı aynıysa 3 kart farkı) tek "aile" altında toplanır.
// - Popüler, Kazanma Oranı ve Bana En Uygun aynı havuzu kullanır; yalnızca sıralama değişir.
//   Zayıf veya az oynanmış desteler elenmez, arka sayfalara düşer.

const META_PAGE_SIZE = 12;
const MAX_VARIANTS_PER_DECK = 5;
const MAX_SAME_WIN_CONDITION_PER_PAGE = 2;
const BAYES_PRIOR_MATCHES = 200;
const BAYES_PRIOR_WINRATE = 0.5;
const POPULAR_HALF_LIFE_DAYS = 14;
const PROVEN_MIN_WINRATE = 45;

// Havuza giriş için en az maç; liste çok kısa kalırsa gevşer. Sınır sabit tutulur ki yeni maçlar geldikçe
// sayfa sayısı artsın (yüksek bir basamağa geçince liste birden kısalmasın).
const POOL_TIERS = [15, 10];
const MIN_FAMILIES = 120;
// Kazanma Oranı ve Bana En Uygun'da öne alınan "denenmiş" destelerin en az maçı.
const PROVEN_TIERS = { winrate: [500, 250, 100], bestforme: [100, 50] };
const MIN_PROVEN_DECKS = 48;

// Öncelik sırası: destede birden fazlası varsa ilk eşleşen "ana saldırı kartı" sayılır.
const WIN_CONDITIONS = [
  'golem', 'lava hound', 'electro giant', 'goblin giant', 'royal giant', 'giant', 'elixir golem',
  'x-bow', 'mortar', 'balloon', 'graveyard', 'three musketeers', 'royal hogs', 'hog rider',
  'ram rider', 'battle ram', 'goblin drill', 'goblin barrel', 'skeleton barrel', 'miner', 'wall breakers',
];

function getCardId(card) {
  return Number(card?.id || card?.gameId || 0);
}

function getSortedCardIds(deck) {
  return (Array.isArray(deck?.cards) ? deck.cards : []).map(getCardId).filter(Boolean).sort((a, b) => a - b);
}

function getCardSig(deck) {
  const ids = getSortedCardIds(deck);
  return ids.length === 8 && new Set(ids).size === 8 ? ids.join(':') : '';
}

function getMatches(deck) {
  return Math.max(0, Number(deck?.uses ?? deck?.matches) || 0);
}

function getWins(deck) {
  const matches = getMatches(deck);
  const direct = Number(deck?.wins);
  const wins =
    deck?.wins !== null && deck?.wins !== undefined && Number.isFinite(direct)
      ? direct
      : matches * ((Number(deck?.winRate) || 0) / 100);
  return Math.max(0, Math.min(matches, wins));
}

function getRawWinRate(deck) {
  const matches = getMatches(deck);
  if (matches <= 0) return Number(deck?.winRate) || 0;
  return Number(((getWins(deck) / matches) * 100).toFixed(1));
}

function getBayesianWinRate(deck, m = BAYES_PRIOR_MATCHES) {
  return (getWins(deck) + m * BAYES_PRIOR_WINRATE) / (getMatches(deck) + m);
}

// Oynanma hacmi belirleyicidir, kazanma oranı hafif düzeltir. Hacim logaritmik alınır ve
// uzun süredir oynanmayan destelerde 14 günde yarılanır.
function getPopularScore(deck, nowMs = Date.now()) {
  const lastMs = Date.parse(deck?.lastSeenAt || '') || 0;
  const ageDays = lastMs ? Math.max(0, (nowMs - lastMs) / 86400000) : 0;
  const freshMatches = getMatches(deck) * Math.pow(0.5, ageDays / POPULAR_HALF_LIFE_DAYS);
  return Math.log10(freshMatches + 1) * Math.sqrt(getBayesianWinRate(deck) / BAYES_PRIOR_WINRATE);
}

function getPrimaryWinCondition(deck) {
  const names = new Set(
    (Array.isArray(deck?.cards) ? deck.cards : []).map((c) =>
      String(c?.nameEn || c?.name || '').trim().toLowerCase()
    )
  );
  return WIN_CONDITIONS.find((name) => names.has(name)) || '';
}

function mergeExactDuplicates(decks) {
  const groups = new Map();
  const order = [];
  let mergedCount = 0;
  (Array.isArray(decks) ? decks : []).forEach((deck) => {
    const cardSig = getCardSig(deck);
    if (!cardSig) {
      order.push({ single: deck });
      return;
    }
    const group = groups.get(cardSig);
    if (!group) {
      const created = { cardSig, main: deck, members: [deck] };
      groups.set(cardSig, created);
      order.push(created);
      return;
    }
    mergedCount += 1;
    group.members.push(deck);
    // En çok oynanan varyantın evrim/kahraman dizilimi ana kayıt olur.
    if (getMatches(deck) > getMatches(group.main)) group.main = deck;
  });
  const merged = order.map((group) => {
    if (group.single) return group.single;
    if (group.members.length === 1) return { ...group.main, cardSig: group.cardSig };
    const uses = group.members.reduce((sum, d) => sum + getMatches(d), 0);
    const wins = Math.round(group.members.reduce((sum, d) => sum + getWins(d), 0));
    const seen = group.members.map((d) => d.lastSeenAt).filter(Boolean).sort();
    return {
      ...group.main,
      cardSig: group.cardSig,
      uses,
      wins,
      losses: group.members.reduce((sum, d) => sum + (Number(d.losses) || 0), 0),
      matchesCount: uses > 0 ? String(uses) : group.main.matchesCount,
      winRate: uses > 0 ? Number(((wins / uses) * 100).toFixed(1)) : group.main.winRate,
      lastSeenAt: seen[seen.length - 1] || group.main.lastSeenAt,
    };
  });
  return { decks: merged, mergedCount };
}

// Gösterilen oran ham orandır; önceki yumuşatılmış değer eşitlik bozmak için saklanır.
function withRawWinRate(deck) {
  if (getMatches(deck) <= 0 || deck?.wins === null || deck?.wins === undefined) return deck;
  return {
    ...deck,
    smoothedWinRate: deck.smoothedWinRate ?? deck.winRate,
    winRate: getRawWinRate(deck),
  };
}

function toVariantCard(card) {
  return {
    id: card.id,
    key: card.key,
    name: card.name,
    nameEn: card.nameEn,
    elixir: card.elixir,
    rarity: card.rarity,
    evo: Boolean(card.evo),
    hero: Boolean(card.hero),
  };
}

function toVariant(deck, main) {
  const mainIds = new Set(getSortedCardIds(main));
  const ownIds = new Set(getSortedCardIds(deck));
  return {
    id: deck.id,
    cardSig: deck.cardSig || getCardSig(deck),
    title: deck.title,
    titleEn: deck.titleEn,
    winRate: deck.winRate,
    uses: getMatches(deck),
    matchesCount: String(getMatches(deck)),
    avgElixir: deck.avgElixir,
    removedCards: main.cards.filter((c) => !ownIds.has(getCardId(c))).map(toVariantCard),
    addedCards: deck.cards.filter((c) => !mainIds.has(getCardId(c))).map(toVariantCard),
    cards: deck.cards.map(toVariantCard),
  };
}

// Girdi öncelik sırasında olmalı: her ailede ilk gelen deste ana deste olur. Karşılaştırma
// yalnızca ana destelerle, kart -> ana deste indeksi üzerinden yapılır; böylece A-B-C
// zincirleri tek ailede toplanmaz ve listede kalan ana desteler birbirinin kopyası olmaz.
function foldDeckFamilies(rankedDecks) {
  const mainsByCard = new Map();
  const mains = [];
  let foldedCount = 0;
  rankedDecks.forEach((deck) => {
    if (!getCardSig(deck)) {
      mains.push({ deck, win: '', variants: [] });
      return;
    }
    const ids = getSortedCardIds(deck);
    const win = getPrimaryWinCondition(deck);
    const sharedByMain = new Map();
    ids.forEach((id) => {
      (mainsByCard.get(id) || []).forEach((idx) => sharedByMain.set(idx, (sharedByMain.get(idx) || 0) + 1));
    });
    let parentIdx = -1;
    let parentShared = 0;
    sharedByMain.forEach((shared, idx) => {
      const isFamily = shared >= 6 || (shared === 5 && win && win === mains[idx].win);
      if (isFamily && (shared > parentShared || (shared === parentShared && idx < parentIdx))) {
        parentIdx = idx;
        parentShared = shared;
      }
    });
    if (parentIdx >= 0) {
      foldedCount += 1;
      mains[parentIdx].variants.push(deck);
      return;
    }
    const mainIdx = mains.push({ deck, win, variants: [] }) - 1;
    ids.forEach((id) => {
      if (!mainsByCard.has(id)) mainsByCard.set(id, []);
      mainsByCard.get(id).push(mainIdx);
    });
  });
  return {
    foldedCount,
    decks: mains.map(({ deck, variants }) =>
      variants.length === 0
        ? deck
        : {
            ...deck,
            variants: variants.slice(0, MAX_VARIANTS_PER_DECK).map((v) => toVariant(v, deck)),
          }
    ),
  };
}

function applyDiversityCap(decks, pageSize = META_PAGE_SIZE, cap = MAX_SAME_WIN_CONDITION_PER_PAGE) {
  let remaining = decks.map((deck) => ({ deck, win: getPrimaryWinCondition(deck) }));
  const out = [];
  while (remaining.length > 0) {
    const counts = new Map();
    const page = [];
    const deferred = [];
    remaining.forEach((entry) => {
      const used = entry.win ? counts.get(entry.win) || 0 : 0;
      if (page.length < pageSize && used < cap) {
        page.push(entry.deck);
        if (entry.win) counts.set(entry.win, used + 1);
      } else {
        deferred.push(entry);
      }
    });
    out.push(...page);
    if (page.length < pageSize) {
      // Yeterli çeşitlilik kalmadı: kalanlar kaybolmadan sona eklenir.
      out.push(...deferred.map((entry) => entry.deck));
      break;
    }
    remaining = deferred;
  }
  return out;
}

function rankByPopularity(decks, nowMs) {
  // Gerçek maç sayısı olmayan yedek desteler her zaman en sondadır.
  return decks
    .map((deck) => ({ deck, matches: getMatches(deck), score: getPopularScore(deck, nowMs) }))
    .sort((a, b) => Number(b.matches > 0) - Number(a.matches > 0) || b.score - a.score || b.matches - a.matches)
    .map((entry) => entry.deck);
}

// Üç sekmenin ortak havuzu (popülerlik sırasında).
function buildMetaPool(decks, { filterCardIds = [], pageSize = META_PAGE_SIZE, nowMs = Date.now() } = {}) {
  const wanted = (filterCardIds || []).map(Number).filter(Boolean);
  const { decks: uniqueDecks, mergedCount } = mergeExactDuplicates(decks);
  const matching = uniqueDecks.filter((deck) => {
    if (wanted.length === 0) return true;
    const ids = new Set(getSortedCardIds(deck));
    return wanted.every((id) => ids.has(id));
  });
  const ranked = rankByPopularity(matching.map(withRawWinRate), nowMs);
  const minFamilies = wanted.length > 0 ? pageSize * 2 : MIN_FAMILIES;
  for (const tier of POOL_TIERS) {
    const eligible = ranked.filter((deck) => getMatches(deck) >= tier);
    if (foldDeckFamilies(eligible).decks.length >= minFamilies) {
      return { decks: eligible, threshold: tier, mergedCount, filtered: wanted.length > 0 };
    }
  }
  return { decks: ranked, threshold: 0, mergedCount, filtered: wanted.length > 0 };
}

// Denenmiş desteler (yeterli maç + en az %45) öne alınır, kalanlar aynı sırayla arkadan gelir.
function putProvenFirst(rankedDecks, tiers) {
  const isProven = (deck, min) => getMatches(deck) >= min && getRawWinRate(deck) >= PROVEN_MIN_WINRATE;
  const min = tiers.find((tier) => rankedDecks.filter((d) => isProven(d, tier)).length >= MIN_PROVEN_DECKS);
  if (!min) return rankedDecks;
  return [...rankedDecks.filter((d) => isProven(d, min)), ...rankedDecks.filter((d) => !isProven(d, min))];
}

// rankForPlayer: Bana En Uygun için desteleri oyuncunun kartlarına göre sıralayan fonksiyon.
function curateMetaPool(pool, { sort = 'popular', pageSize = META_PAGE_SIZE, rankForPlayer = null } = {}) {
  let ranked = pool.decks;
  if (sort === 'winrate') {
    ranked = putProvenFirst(
      [...pool.decks].sort((a, b) => 
        Number(getMatches(b) > 0) - Number(getMatches(a) > 0) ||
        getBayesianWinRate(b) - getBayesianWinRate(a) ||
        getMatches(b) - getMatches(a)
      ),
      PROVEN_TIERS.winrate
    );
  } else if (sort === 'bestforme' && rankForPlayer) {
    ranked = putProvenFirst(rankForPlayer(pool.decks), PROVEN_TIERS.bestforme);
  }
  const { decks, foldedCount } = foldDeckFamilies(ranked);
  const isPopular = ranked === pool.decks;
  return {
    decks: isPopular && !pool.filtered ? applyDiversityCap(decks, pageSize) : decks,
    threshold: pool.threshold,
    mergedCount: pool.mergedCount,
    foldedCount,
  };
}

module.exports = {
  META_PAGE_SIZE,
  getCardSig,
  getPrimaryWinCondition,
  mergeExactDuplicates,
  foldDeckFamilies,
  applyDiversityCap,
  buildMetaPool,
  curateMetaPool,
};
