const FONT_BASES = Object.freeze({
  bold: { upper: 0x1d400, lower: 0x1d41a, digits: 0x1d7ce },
  italic: { upper: 0x1d434, lower: 0x1d44e },
  boldItalic: { upper: 0x1d468, lower: 0x1d482 },
  sans: { upper: 0x1d5a0, lower: 0x1d5ba, digits: 0x1d7e2 },
  sansBold: { upper: 0x1d5d4, lower: 0x1d5ee, digits: 0x1d7ec },
  monospace: { upper: 0x1d670, lower: 0x1d68a, digits: 0x1d7f6 },
  script: {
    upper: 0x1d49c,
    lower: 0x1d4b6,
    upperSpecial: { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ' },
    lowerSpecial: { e: 'ℯ', g: 'ℊ', o: 'ℴ' }
  },
  fraktur: {
    upper: 0x1d504,
    lower: 0x1d51e,
    upperSpecial: { C: 'ℭ', H: 'ℌ', I: 'ℑ', R: 'ℜ', Z: 'ℨ' }
  },
  doubleStruck: {
    upper: 0x1d538,
    lower: 0x1d552,
    digits: 0x1d7d8,
    upperSpecial: { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' }
  }
});

const SMALL_CAPS = Object.freeze({
  a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ꜰ', g: 'ɢ', h: 'ʜ', i: 'ɪ',
  j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', r: 'ʀ', s: 'ꜱ',
  t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', y: 'ʏ', z: 'ᴢ'
});

const FONT_KEYS = Object.freeze(['normal', ...Object.keys(FONT_BASES), 'smallCaps', 'fullwidth']);
const PREVIEW_FONT_KEYS = Object.freeze([
  'default', 'bangers', 'biorhyme', 'cherryBomb', 'chicle', 'compagnon',
  'museoModerno', 'neoCastel', 'pixelify', 'ribes', 'sinistre', 'zillaSlab'
]);
const DISCORD_PROFILE_FONT_IDS = Object.freeze({
  bangers: 1,
  biorhyme: 2,
  cherryBomb: 3,
  chicle: 4,
  compagnon: 5,
  museoModerno: 6,
  neoCastel: 7,
  pixelify: 8,
  ribes: 9,
  sinistre: 10,
  default: 11,
  zillaSlab: 12
});
const BOT_PROFILE_EFFECTS = Object.freeze(['none', 'glow', 'gradient', 'neon', 'chromatic', 'sparkle']);
const DISCORD_PROFILE_EFFECT_IDS = Object.freeze({
  none: 0,
  glow: 1,
  gradient: 2,
  neon: 3,
  chromatic: 4,
  sparkle: 5
});
const LEGACY_PROFILE_EFFECTS = Object.freeze({
  uni: 'none',
  degrade: 'gradient',
  shadow: 'chromatic',
  cartoon: 'chromatic',
  pop: 'sparkle',
  gelatine: 'glow',
  prisme: 'chromatic',
  gold: 'sparkle',
  pastel: 'chromatic'
});
const DEFAULT_PROFILE_COLOR = '#ffffff';

function normalizeBotProfileEffect(effect) {
  if (BOT_PROFILE_EFFECTS.includes(effect)) return effect;
  return Object.prototype.hasOwnProperty.call(LEGACY_PROFILE_EFFECTS, effect)
    ? LEGACY_PROFILE_EFFECTS[effect]
    : 'none';
}

function isKnownBotProfileEffect(effect) {
  return BOT_PROFILE_EFFECTS.includes(effect)
    || Object.prototype.hasOwnProperty.call(LEGACY_PROFILE_EFFECTS, effect);
}

function styleNickname(name, font = 'normal') {
  const bases = FONT_BASES[font];
  if (!bases && font !== 'smallCaps' && font !== 'fullwidth') return String(name);

  return Array.from(String(name), char => {
    const code = char.codePointAt(0);
    if (font === 'italic' && code === 0x68) return '\u210e';
    if (font === 'smallCaps' && code >= 0x41 && code <= 0x5a) return SMALL_CAPS[String.fromCharCode(code + 0x20)] || char;
    if (font === 'smallCaps' && code >= 0x61 && code <= 0x7a) return SMALL_CAPS[char] || char;
    if (font === 'fullwidth' && code >= 0x21 && code <= 0x7e) return String.fromCodePoint(code + 0xfee0);
    if (bases?.upperSpecial && bases.upperSpecial[char]) return bases.upperSpecial[char];
    if (bases?.lowerSpecial && bases.lowerSpecial[char]) return bases.lowerSpecial[char];
    if (bases && code >= 0x41 && code <= 0x5a && bases.upper) return String.fromCodePoint(bases.upper + code - 0x41);
    if (bases && code >= 0x61 && code <= 0x7a && bases.lower) return String.fromCodePoint(bases.lower + code - 0x61);
    if (bases && code >= 0x30 && code <= 0x39 && bases.digits) return String.fromCodePoint(bases.digits + code - 0x30);
    return char;
  }).join('');
}

module.exports = {
  BOT_PROFILE_EFFECTS,
  DEFAULT_PROFILE_COLOR,
  DISCORD_PROFILE_EFFECT_IDS,
  DISCORD_PROFILE_FONT_IDS,
  FONT_KEYS,
  PREVIEW_FONT_KEYS,
  isKnownBotProfileEffect,
  normalizeBotProfileEffect,
  styleNickname
};
