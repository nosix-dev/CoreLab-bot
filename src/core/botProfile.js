// src/core/botProfile.js — Profil du bot par serveur (pseudo, bio, avatar, bannière, style du nom)
// Route dashboard : GET / POST /api/guilds/:id/bot-profile
const fs = require('fs');
const path = require('path');
const { Routes } = require('discord.js');

const FILE = path.join(process.cwd(), 'data', 'bot_profiles.json');
const MAX_IMG = 8 * 1024 * 1024;
const FONTS = ['default', 'tempo', 'sakura', 'jellybean', 'modern', 'medieval', '8bit', 'vampyre'];
const EFFECTS = ['solid', 'gradient', 'neon', 'toon', 'pop'];
// IDs natifs Discord des styles de nom : à renseigner quand Discord les accepte pour les bots.
// Tant qu'un ID vaut null, le style est enregistré (aperçu dashboard) mais pas envoyé à Discord.
const FONT_IDS = { default: null, tempo: null, sakura: null, jellybean: null, modern: null, medieval: null, '8bit': null, vampyre: null };
const EFFECT_IDS = { solid: null, gradient: null, neon: null, toon: null, pop: null };

let cache = null;
function load() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch { cache = {}; }
  return cache;
}
function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(cache || {}, null, 2));
  } catch (e) { console.error('[botProfile] sauvegarde impossible :', e.message); }
}

const hex = (v, d) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : d);
const toInt = (h) => parseInt(h.slice(1), 16);

function checkImage(v) {
  if (v === null || v === '') return null; // retrait
  const m = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(v));
  if (!m) throw { status: 400, error: 'invalid_image' };
  if (Math.floor(m[2].length * 3 / 4) > MAX_IMG) throw { status: 413, error: 'too_big' };
  return v;
}

function view(client, guild) {
  const me = guild.members.me;
  const st = load()[guild.id] || {};
  const u = client.user;
  return {
    nick: me?.nickname || '',
    bio: st.bio || '',
    avatarUrl: me?.avatar ? me.displayAvatarURL({ size: 256 }) : u.displayAvatarURL({ size: 256 }),
    bannerUrl: me?.banner ? `https://cdn.discordapp.com/guilds/${guild.id}/users/${u.id}/banners/${me.banner}.png?size=600` : '',
    styles: st.styles || { font: 'default', effect: 'solid', c1: '#ffffff', c2: '#e8510d' },
    bot: { id: u.id, username: u.username, discriminator: u.discriminator, avatarUrl: u.displayAvatarURL({ size: 256 }) },
  };
}

async function applyStyles(client, guildId, styles) {
  if (styles.font === 'default' && styles.effect === 'solid' && styles.c1 === '#ffffff') {
    try { await client.rest.patch(Routes.guildMember(guildId, '@me'), { body: { display_name_styles: null } }); } catch {}
    return true;
  }
  const font = FONT_IDS[styles.font], effect = EFFECT_IDS[styles.effect];
  if (font == null || effect == null) return false;
  try {
    const colors = [toInt(styles.c1)];
    if (styles.effect === 'gradient' || styles.effect === 'pop') colors.push(toInt(styles.c2));
    await client.rest.patch(Routes.guildMember(guildId, '@me'), {
      body: { display_name_styles: { font_id: font, effect_id: effect, colors } },
    });
    return true;
  } catch { return false; }
}

/**
 * @param {import('discord.js').Client} client
 * @param {string} method 'GET' | 'POST'
 * @param {string} guildId
 * @param {object} body  corps JSON (POST)
 * @param {{ premium: boolean }} ctx  premium = abonnement Personnalisation ou Total sur ce serveur
 * @returns {Promise<{status:number, json:object}>}
 */
async function handle(client, method, guildId, body, ctx = {}) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return { status: 404, json: { error: 'bot_absent' } };
  if (!guild.members.me) await guild.members.fetchMe().catch(() => null);

  if (method === 'GET') return { status: 200, json: { ...view(client, guild), premium: !!ctx.premium } };
  if (method !== 'POST') return { status: 405, json: { error: 'method' } };
  if (!ctx.premium) return { status: 403, json: { error: 'premium' } };

  const b = body || {};
  const data = load();
  const patch = {};
  let styles;

  try {
    if (b.reset) {
      Object.assign(patch, { nick: null, avatar: null, banner: null, bio: null });
      styles = { font: 'default', effect: 'solid', c1: '#ffffff', c2: '#e8510d' };
      delete data[guild.id];
    } else {
      const nick = String(b.nick || '').trim().slice(0, 32);
      const bio = String(b.bio || '').trim().slice(0, 190);
      patch.nick = nick || null;
      patch.bio = bio || null;
      if ('avatar' in b) patch.avatar = checkImage(b.avatar);
      if ('banner' in b) patch.banner = checkImage(b.banner);
      const s = b.styles || {};
      styles = {
        font: FONTS.includes(s.font) ? s.font : 'default',
        effect: EFFECTS.includes(s.effect) ? s.effect : 'solid',
        c1: hex(s.c1, '#ffffff'),
        c2: hex(s.c2, '#e8510d'),
      };
      data[guild.id] = { bio, styles, updatedAt: Date.now() };
    }
  } catch (e) {
    return { status: e.status || 400, json: { error: e.error || 'invalid' } };
  }

  try {
    await client.rest.patch(Routes.guildMember(guild.id, '@me'), { body: patch });
  } catch (e) {
    if (e?.status === 429) return { status: 429, json: { error: 'rate_limited' } };
    if (e?.code === 50035) return { status: 400, json: { error: 'invalid', reason: 'Discord a refusé une valeur (image ou pseudo).' } };
    return { status: 500, json: { error: 'discord', reason: e?.message || 'Erreur Discord' } };
  }

  cache = data; save();
  await guild.members.fetchMe({ force: true }).catch(() => null);

  const warnings = [];
  if (!(await applyStyles(client, guild.id, styles))) warnings.push('styles');

  return { status: 200, json: { ok: true, warnings, profile: { ...view(client, guild), premium: true } } };
}

module.exports = { handle };