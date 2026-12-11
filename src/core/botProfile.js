// src/core/botProfile.js — Profil du bot par serveur (utilisé par webDashboard.js, route /api/guilds/:id/bot-profile)
// - font        : police Unicode appliquée au pseudo (styleNickname) → visible partout, sans Nitro
// - previewFont : police native Discord du nom  → display_name_font_id
// - effect      : effet natif Discord du nom    → display_name_effect_id
// - integrationColor : couleur du nom           → display_name_colors
// Envoi : PATCH /guilds/{guild.id}/members/@me { nick, display_name_font_id, display_name_effect_id, display_name_colors: [int] }

const DEFAULT_PROFILE_COLOR = '#e8510d';

/* ---------- Polices natives Discord (display_name_font_id) ---------- */
const DISCORD_PROFILE_FONT_IDS = {
  default: 11,
  bangers: 1,
  biorhyme: 2,
  cherrybomb: 3,
  chicle: 4,
  compagnon: 5,
  museomoderno: 6,
  neocastel: 7,
  pixelify: 8,
  ribes: 9,
  sinistre: 10,
  zillaslab: 12
};
const PREVIEW_FONT_KEYS = Object.keys(DISCORD_PROFILE_FONT_IDS);

/* ---------- Effets natifs Discord (display_name_effect_id) ---------- */
const DISCORD_PROFILE_EFFECT_IDS = { solid: 1, gradient: 2, neon: 3, toon: 4, pop: 5, glow: 6 };
const BOT_PROFILE_EFFECTS = Object.keys(DISCORD_PROFILE_EFFECT_IDS);
const EFFECT_ALIASES = { uni: 'solid', normal: 'solid', none: 'solid', degrade: 'gradient', 'dégradé': 'gradient', neons: 'neon', lueur: 'glow' };

function normalizeBotProfileEffect(v) {
  const k = String(v || '').trim().toLowerCase();
  if (BOT_PROFILE_EFFECTS.includes(k)) return k;
  return EFFECT_ALIASES[k] || 'solid';
}
function isKnownBotProfileEffect(v) {
  const k = String(v || '').trim().toLowerCase();
  return BOT_PROFILE_EFFECTS.includes(k) || k in EFFECT_ALIASES;
}

/* ---------- Polices Unicode du pseudo (styleNickname) ---------- */
const MATH = {
  bold: { A: 0x1D400, a: 0x1D41A, d: 0x1D7CE },
  italic: { A: 0x1D434, a: 0x1D44E, x: { h: 0x210E } },
  bolditalic: { A: 0x1D468, a: 0x1D482 },
  script: { A: 0x1D49C, a: 0x1D4B6, x: { B: 0x212C, E: 0x2130, F: 0x2131, H: 0x210B, I: 0x2110, L: 0x2112, M: 0x2133, R: 0x211B, e: 0x212F, g: 0x210A, o: 0x2134 } },
  boldscript: { A: 0x1D4D0, a: 0x1D4EA },
  fraktur: { A: 0x1D504, a: 0x1D51E, x: { C: 0x212D, H: 0x210C, I: 0x2111, R: 0x211C, Z: 0x2128 } },
  doublestruck: { A: 0x1D538, a: 0x1D552, d: 0x1D7D8, x: { C: 0x2102, H: 0x210D, N: 0x2115, P: 0x2119, Q: 0x211A, R: 0x211D, Z: 0x2124 } },
  sans: { A: 0x1D5A0, a: 0x1D5BA, d: 0x1D7E2 },
  sansbold: { A: 0x1D5D4, a: 0x1D5EE, d: 0x1D7EC },
  monospace: { A: 0x1D670, a: 0x1D68A, d: 0x1D7F6 }
};
const SMALL_CAPS = { a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ꜰ', g: 'ɢ', h: 'ʜ', i: 'ɪ', j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ', s: 'ꜱ', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ' };
const FONT_KEYS = ['normal', ...Object.keys(MATH), 'smallcaps', 'circled', 'fullwidth'];

function mapChar(ch, font) {
  const c = ch.codePointAt(0);
  const up = c >= 65 && c <= 90, low = c >= 97 && c <= 122, dig = c >= 48 && c <= 57;
  const m = MATH[font];
  if (m) {
    if (m.x && m.x[ch]) return String.fromCodePoint(m.x[ch]);
    if (up) return String.fromCodePoint(m.A + c - 65);
    if (low) return String.fromCodePoint(m.a + c - 97);
    if (dig && m.d) return String.fromCodePoint(m.d + c - 48);
    return ch;
  }
  if (font === 'smallcaps') return SMALL_CAPS[ch.toLowerCase()] && !dig ? SMALL_CAPS[ch.toLowerCase()] : ch;
  if (font === 'circled') {
    if (up) return String.fromCodePoint(0x24B6 + c - 65);
    if (low) return String.fromCodePoint(0x24D0 + c - 97);
    if (c === 48) return '⓪';
    if (dig) return String.fromCodePoint(0x2460 + c - 49);
    return ch;
  }
  if (font === 'fullwidth') {
    if (c === 32) return '\u3000';
    if (c >= 0x21 && c <= 0x7E) return String.fromCodePoint(c + 0xFEE0);
    return ch;
  }
  return ch;
}
function styleNickname(text, font) {
  const s = String(text || '');
  if (!FONT_KEYS.includes(font) || font === 'normal') return s;
  return Array.from(s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')).map(ch => mapChar(ch, font)).join('');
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