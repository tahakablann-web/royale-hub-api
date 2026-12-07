'use strict';

// Tek kaynak gerçek Clash Royale Kupa Yolu (Trophy Road) kilit ve nadirlik kuralları.
// Hem CommonJS (server.js) hem ES Module (App.js, clashRoyaleData.js, scripts/verify.js) tarafından ortak kullanılır.

const CARD_UNLOCK_ARENA = {
  // Arena 0: Eğitim Kampı (8 başlangıç kartı)
  arrows: 0, minions: 0, archers: 0, knight: 0, fireball: 0, mini_pekka: 0, musketeer: 0, giant: 0,
  // Arena 1: Goblin Stadyumu
  spear_goblins: 1, goblins: 1, goblin_cage: 1, goblin_hut: 1,
  // Arena 2: Kemik Çukuru
  bomber: 2, skeletons: 2, tombstone: 2, valkyrie: 2,
  // Arena 3: Barbar Çanağı
  cannon: 3, barbarians: 3, mega_minion: 3, battle_ram: 3,
  // Arena 4: Büyü Vadisi
  electro_spirit: 4, skeleton_dragons: 4, fire_spirit: 4, bomb_tower: 4, inferno_tower: 4, wizard: 4,
  // Arena 5: İnşaatçının Atölyesi
  zap: 5, mortar: 5, bats: 5, rocket: 5, flying_machine: 5, hog_rider: 5, minion_giant: 5,
  // Arena 6: P.E.K.K.A'nın Oyun Evi (Destansı Açılır)
  goblin_barrel: 6, guards: 6, baby_dragon: 6, skeleton_army: 6, witch: 6, pekka: 6,
  // Arena 7: Kraliyet Arenası
  royal_recruits: 7, royal_giant: 7, royal_hogs: 7, three_musketeers: 7, dark_prince: 7, prince: 7, balloon: 7,
  // Arena 8: Donmuş Zirve
  giant_snowball: 8, ice_spirit: 8, battle_healer: 8, ice_golem: 8, vines: 8, lightning: 8, freeze: 8, giant_skeleton: 8,
  // Arena 9: Orman Arenası
  berserker: 9, skeleton_barrel: 9, goblin_gang: 9, barbarian_hut: 9, dart_goblin: 9, barbarian_barrel: 9, poison: 9, rune_giant: 9, goblin_giant: 9,
  // Arena 10: Domuz Dağı
  tesla: 10, elite_barbarians: 10, minion_horde: 10, furnace: 10, zappies: 10, x_bow: 10, hunter: 10, golem: 10,
  // Arena 11: Elektrik Vadisi (Efsanevi Açılır)
  the_log: 11, mega_knight: 11, ram_rider: 11, electro_wizard: 11, inferno_dragon: 11, sparky: 11, miner: 11, princess: 11,
  // Arena 12: Ürkütücü Kasaba
  firecracker: 12, earthquake: 12, goblin_demolisher: 12, electro_dragon: 12, wall_breakers: 12, graveyard: 12, phoenix: 12, royal_ghost: 12, ice_wizard: 12,
  // Arena 13: Haylazların Sığınağı
  rascals: 13, heal_spirit: 13, suspicious_bush: 13, electro_giant: 13, bowler: 13, magic_archer: 13, bandit: 13, lava_hound: 13,
  // Arena 14: Huzur Zirvesi
  royal_delivery: 14, elixir_golem: 14, goblin_curse: 14, rage: 14, goblin_drill: 14, executioner: 14, night_witch: 14, lumberjack: 14, ronin: 14,
  // Arena 15: Madencinin Madeni
  elixir_collector: 15, void: 15, clone: 15, tornado: 15, mirror: 15, cannon_cart: 15, spirit_empress: 15, goblin_machine: 15, mother_witch: 15, fisherman: 15,
  // Arena 16: Celladın Mutfağı (Şampiyon Açılır)
  golden_knight: 16, skeleton_king: 16,
  // Arena 17: Kraliyet Mahzeni
  boss_bandit: 17, archer_queen: 17, mighty_miner: 17,
  // Arena 18+: Sessiz Tapınak ve üstü
  monk: 18, little_prince: 18, goblinstein: 18,
};

const CARD_RARITY_BY_KEY = {
  electro_spirit: 'common', fire_spirit: 'common', ice_spirit: 'common', skeletons: 'common',
  bats: 'common', berserker: 'common', bomber: 'common', giant_snowball: 'common',
  goblins: 'common', spear_goblins: 'common', zap: 'common', archers: 'common',
  arrows: 'common', cannon: 'common', firecracker: 'common', goblin_gang: 'common',
  knight: 'common', minions: 'common', royal_delivery: 'common', skeleton_barrel: 'common',
  mortar: 'common', skeleton_dragons: 'common', tesla: 'common', barbarians: 'common',
  minion_horde: 'common', rascals: 'common', elite_barbarians: 'common', royal_giant: 'common',
  royal_recruits: 'common',
  heal_spirit: 'rare', ice_golem: 'rare', suspicious_bush: 'rare', dart_goblin: 'rare',
  earthquake: 'rare', elixir_golem: 'rare', mega_minion: 'rare', tombstone: 'rare',
  battle_healer: 'rare', battle_ram: 'rare', bomb_tower: 'rare', fireball: 'rare',
  flying_machine: 'rare', furnace: 'rare', goblin_cage: 'rare', goblin_demolisher: 'rare',
  goblin_hut: 'rare', hog_rider: 'rare', mini_pekka: 'rare', minion_giant: 'rare',
  musketeer: 'rare', valkyrie: 'rare', zappies: 'rare', giant: 'rare',
  inferno_tower: 'rare', royal_hogs: 'rare', wizard: 'rare', barbarian_hut: 'rare',
  elixir_collector: 'rare', rocket: 'rare', three_musketeers: 'rare',
  mirror: 'epic', barbarian_barrel: 'epic', goblin_curse: 'epic', rage: 'epic',
  wall_breakers: 'epic', clone: 'epic', goblin_barrel: 'epic', guards: 'epic',
  skeleton_army: 'epic', tornado: 'epic', vines: 'epic', baby_dragon: 'epic',
  dark_prince: 'epic', freeze: 'epic', goblin_drill: 'epic', hunter: 'epic',
  poison: 'epic', rune_giant: 'epic', balloon: 'epic', bowler: 'epic',
  cannon_cart: 'epic', electro_dragon: 'epic', executioner: 'epic', prince: 'epic',
  void: 'epic', witch: 'epic', giant_skeleton: 'epic', goblin_giant: 'epic',
  lightning: 'epic', x_bow: 'epic', electro_giant: 'epic', pekka: 'epic', golem: 'epic',
  the_log: 'legendary', bandit: 'legendary', fisherman: 'legendary', ice_wizard: 'legendary',
  miner: 'legendary', princess: 'legendary', royal_ghost: 'legendary', electro_wizard: 'legendary',
  inferno_dragon: 'legendary', lumberjack: 'legendary', magic_archer: 'legendary', mother_witch: 'legendary',
  night_witch: 'legendary', phoenix: 'legendary', goblin_machine: 'legendary', graveyard: 'legendary',
  ram_rider: 'legendary', ronin: 'legendary', sparky: 'legendary', spirit_empress: 'legendary',
  lava_hound: 'legendary', mega_knight: 'legendary',
  little_prince: 'champion', golden_knight: 'champion', mighty_miner: 'champion', skeleton_king: 'champion',
  archer_queen: 'champion', goblinstein: 'champion', monk: 'champion', boss_bandit: 'champion',
};

function normalizeCardKey(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normalizeCardRarity(rarity, key = '') {
  const r = String(rarity || '').trim().toLowerCase();
  if (r === 'common' || r === 'sıradan' || r === 'siradan') return 'common';
  if (r === 'rare' || r === 'ender') return 'rare';
  if (r === 'epic' || r === 'destansı' || r === 'destansi') return 'epic';
  if (r === 'legendary' || r === 'efsanevi') return 'legendary';
  if (r === 'champion' || r === 'şampiyon' || r === 'sampiyon') return 'champion';
  if (key && key in CARD_RARITY_BY_KEY) return CARD_RARITY_BY_KEY[key];
  return 'common';
}

function getCardKey(card) {
  if (!card) return '';
  if (typeof card === 'string') return normalizeCardKey(card);
  return normalizeCardKey(card.nameEn || card.key || card.slug || card.name);
}

function getCardUnlockArena(card) {
  const key = getCardKey(card);
  if (!key) return 0;
  if (key in CARD_UNLOCK_ARENA) return CARD_UNLOCK_ARENA[key];
  return 18;
}

function getArenaRuleSet(arenaNum) {
  const n = Math.max(0, Math.min(32, Number(arenaNum) || 0));
  let allowedRarities = ['common', 'rare'];
  if (n >= 16) {
    allowedRarities = ['common', 'rare', 'epic', 'legendary', 'champion'];
  } else if (n >= 11) {
    allowedRarities = ['common', 'rare', 'epic', 'legendary'];
  } else if (n >= 6) {
    allowedRarities = ['common', 'rare', 'epic'];
  }
  const maxEvo = n <= 2 ? 0 : n <= 9 ? 1 : 2;
  const maxHero = n <= 4 ? 0 : 1;
  return {
    arenaNum: n,
    allowedRarities,
    allowedSet: new Set(allowedRarities),
    maxEvo,
    maxHero,
  };
}

function isDeckLegalForArena(cards, arenaNum) {
  if (!Array.isArray(cards) || cards.length !== 8) return false;
  const rules = getArenaRuleSet(arenaNum);
  const seenKeys = new Set();
  let championCount = 0;
  for (let i = 0; i < cards.length; i += 1) {
    const card = cards[i];
    if (!card) return false;
    const key = getCardKey(card);
    if (!key || seenKeys.has(key)) return false;
    if (
      card.isTowerTroop ||
      card.cardType === 'tower_troop' ||
      ['tower_princess', 'cannoneer', 'dagger_duchess', 'royal_chef'].includes(key)
    ) {
      return false;
    }
    seenKeys.add(key);
    const unlockArena = getCardUnlockArena(card);
    if (unlockArena > rules.arenaNum) return false;
    const rarity = normalizeCardRarity(card.rarity, key);
    if (!rules.allowedSet.has(rarity)) return false;
    if (rarity === 'Şampiyon') {
      championCount += 1;
      if (championCount > 2) return false;
    }
  }
  return true;
}

function enforceArenaDeckSlots(cards, arenaNum) {
  if (!Array.isArray(cards)) return [];
  const rules = getArenaRuleSet(arenaNum);
  let evoCount = 0;
  let heroCount = 0;
  const normalized = cards.map((c) => {
    if (!c) return c;
    let evo = false;
    let hero = false;
    if (c.evo && evoCount < rules.maxEvo) {
      evo = true;
      evoCount += 1;
    } else if (c.hero && heroCount < rules.maxHero) {
      hero = true;
      heroCount += 1;
    }
    return { ...c, evo, hero };
  });
  return [
    ...normalized.filter((c) => c && c.evo),
    ...normalized.filter((c) => c && !c.evo && c.hero),
    ...normalized.filter((c) => c && !c.evo && !c.hero),
  ];
}

module.exports = {
  CARD_UNLOCK_ARENA,
  CARD_RARITY_BY_KEY,
  normalizeCardKey,
  normalizeCardRarity,
  getCardKey,
  getCardUnlockArena,
  getArenaRuleSet,
  isDeckLegalForArena,
  enforceArenaDeckSlots,
};
