'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Page « Hall of Fame & votes » du dashboard.
//   GET    /api/guilds/:id/community
//   POST   /api/guilds/:id/community/hall          { member, reason }
//   DELETE /api/guilds/:id/community/hall/:userId
//   PUT    /api/guilds/:id/community/emojis        { like, pass }
//   DELETE /api/guilds/:id/community/votes/:messageId
// Les droits (lecture / écriture) sont déjà vérifiés par webDashboard.js.
// ─────────────────────────────────────────────────────────────────────────
const store = require('./communityStore');
const voteProfil = require('../handlers/profileVote');

const MAX_HALL = 25;
const INTERDIT = /@everyone|@here|<@|discord(\.gg|(app)?\.com\/invite)|https?:\/\//i;

function nomDe(guild, userId) {
  const m = guild.members.cache.get(userId);
  return m ? m.displayName : userId;
}
function avatarDe(guild, userId) {
  return guild.members.cache.get(userId)?.displayAvatarURL({ size: 64 }) || null;
}

function etat(guild) {
  const g = voteProfil.donnees(guild.id);
  return {
    emojis: g.emojisVote,
    max: MAX_HALL,
    hall: (g.hall || []).map(h => ({
      userId: h.userId, name: nomDe(guild, h.userId), avatar: avatarDe(guild, h.userId),
      reason: h.raison, date: h.date,
    })),
    votes: Object.entries(g.votesProfil).reverse().slice(0, 50).map(([id, v]) => ({
      id, userId: v.auteur, name: nomDe(guild, v.auteur), avatar: avatarDe(guild, v.auteur),
      like: v.like.length, pass: v.pass.length,
      url: v.channelId ? `https://discord.com/channels/${guild.id}/${v.channelId}/${id}` : null,
    })),
  };
}

/** @returns {Promise<boolean>} true si la route a été traitée */
async function handle({ req, p, J, sess, client, readBody }) {
  const match = p.match(/^\/api\/guilds\/(\d+)\/community(?:\/(hall|emojis|votes)(?:\/(\d+))?)?$/);
  if (!match) return false;
  const [, guildId, section, cible] = match;
  const repondre = (code, corps) => { J(code, corps); return true; };

  if (!sess.guilds.some(g => g.id === guildId)) return repondre(403, { error: 'forbidden' });
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return repondre(404, { error: 'bot_absent' });
  const g = voteProfil.donnees(guildId);
  if (!g.hall) g.hall = [];

  if (req.method === 'GET' && !section) return repondre(200, etat(guild));

  let body = {};
  if (req.method === 'POST' || req.method === 'PUT') {
    try { body = await readBody(req, 4000); } catch { return repondre(400, { error: 'invalid' }); }
  }

  if (section === 'hall' && req.method === 'POST') {
    const userId = String(body?.member || '');
    const raison = String(body?.reason || '').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!/^\d{17,20}$/.test(userId) || !raison || INTERDIT.test(raison)) return repondre(400, { error: 'invalid' });
    const membre = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
    if (!membre || membre.user.bot) return repondre(400, { error: 'member_not_found' });
    const existant = g.hall.find(h => h.userId === userId);
    if (!existant && g.hall.length >= MAX_HALL) return repondre(400, { error: 'full' });
    if (existant) Object.assign(existant, { raison, par: sess.user.id });
    else g.hall.push({ userId, raison, par: sess.user.id, date: Date.now() });
  } else if (section === 'hall' && req.method === 'DELETE' && cible) {
    g.hall = g.hall.filter(h => h.userId !== cible);
  } else if (section === 'emojis' && req.method === 'PUT') {
    const like = String(body?.like || '').trim();
    const pass = String(body?.pass || '').trim();
    if (!voteProfil.emojiValide(like) || !voteProfil.emojiValide(pass)) return repondre(400, { error: 'emoji' });
    g.emojisVote = { like, pass };
  } else if (section === 'votes' && req.method === 'DELETE' && cible) {
    const vote = g.votesProfil[cible];
    if (!vote) return repondre(404, { error: 'not_found' });
    if (vote.channelId) {
      const salon = guild.channels.cache.get(vote.channelId);
      const message = await salon?.messages.fetch(cible).catch(() => null);
      if (message) await message.delete().catch(e => console.error('[Dashboard] vote de profil :', e.message));
    }
    delete g.votesProfil[cible];
  } else {
    return repondre(405, { error: 'method' });
  }

  store.sauverSocial();
  return repondre(200, etat(guild));
}

module.exports = { handle };
