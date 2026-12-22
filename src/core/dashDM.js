'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Page « Messages privés » du dashboard :
//   GET  /api/guilds/:id/dm   historique des derniers envois (+ progression de l'envoi en cours)
//   POST /api/guilds/:id/dm   lancer un envoi de MP
//        { userIds: [id], roleIds: [id], content, embed: { title, description, footer, color: "#rrggbb" },
//          image?: dataURL, imageUrl?: https://…, buttons: [{ label, url }] }
// Variables dans le texte : {user} (mention), {user.name}, {server}.
// Les MP partent en arrière-plan, un par un (anti rate-limit Discord), un seul envoi à la fois par serveur.
// Chaque MP indique de quel serveur il vient (pied d'embed ou petite ligne sous le texte).
// Tout est re-validé ici : on ne fait pas confiance au client.
// ─────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');
const { getGuildBucket, setGuildBucket } = require('./config');

const LOG_KEY = 'dash_dm_log';
const MAX_USERS = 25;          // membres choisis un par un
const MAX_ROLES = 5;
const MAX_TARGETS = 250;       // destinataires par envoi
const DAILY_LIMIT = 500;       // MP par serveur et par 24 h
const DELAY_MS = 1200;         // pause entre deux MP
const MAX_LOG = 15;
const DAY = 24 * 60 * 60 * 1000;

const running = new Map();     // guildId -> job en cours (progression en mémoire)

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isHttps = v => typeof v === 'string' && /^https:\/\/\S{1,2000}$/i.test(v.trim());
const sleep = ms => new Promise(r => setTimeout(r, ms));
const snowflakes = (arr, max) => [...new Set((Array.isArray(arr) ? arr : []).map(String).filter(x => /^\d{17,20}$/.test(x)))].slice(0, max);

function sniffImage(b) {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** Valide la requête. Renvoie { error } ou le message prêt à personnaliser. */
function cleanRequest(body) {
  const content = str(body.content, 1800);
  const e = body.embed && typeof body.embed === 'object' ? body.embed : {};
  const title = str(e.title, 256), description = str(e.description, 4000), footer = str(e.footer, 2048);
  const color = /^#[0-9a-f]{6}$/i.test(String(e.color || '')) ? parseInt(e.color.slice(1), 16) : undefined;
  // Ancien orange par défaut = aucune couleur choisie (même règle que defaultColor.js).

  let file = null, imageUrl = '';
  if (typeof body.image === 'string' && body.image) {
    const head = /^data:image\/(?:png|jpeg|gif|webp);base64,/i.exec(body.image.slice(0, 60));
    if (!head) return { error: 'Image invalide.' };
    const buf = Buffer.from(body.image.slice(head[0].length), 'base64');
    if (buf.length > 8 * 1024 * 1024) return { error: 'Image trop lourde (8 Mo maximum).' };
    const ext = sniffImage(buf);
    if (!ext) return { error: 'Image PNG, JPG, GIF ou WebP uniquement.' };
    file = { buf, name: `image.${ext}` };
  } else if (body.imageUrl) {
    if (!isHttps(body.imageUrl) || body.imageUrl.trim().length > 500) return { error: 'Le lien de l’image doit commencer par https://' };
    imageUrl = body.imageUrl.trim();
  }

  const rawBtns = Array.isArray(body.buttons) ? body.buttons : [];
  if (rawBtns.length > 5) return { error: '5 boutons maximum.' };
  const buttons = [];
  for (const b of rawBtns) {
    const label = str(b && b.label, 80);
    if (!label || !isHttps(b && b.url) || b.url.trim().length > 512) return { error: 'Chaque bouton doit avoir un texte et un lien https://' };
    buttons.push({ type: 2, style: 5, label, url: b.url.trim() });
  }

  const hasEmbed = !!(title || description || footer || file || imageUrl);
  if (!content && !hasEmbed) return { error: 'Le message est vide.' };
  if (title.length + description.length + footer.length > 5500) return { error: 'L’embed est trop long.' };
  return { content, title, description, footer, color: color === 0xE8510D ? undefined : color, file, imageUrl, buttons, hasEmbed };
}

/** Message Discord pour un destinataire (variables remplacées). */
function buildFor(m, guild, user) {
  const vars = s => s
    .replace(/\{user\.name\}/g, user.globalName || user.username)
    .replace(/\{user\}/g, `<@${user.id}>`)
    .replace(/\{server\}/g, guild.name);
  const origin = `📨 Envoyé depuis le serveur ${guild.name}`;
  const out = { allowedMentions: { parse: [] } };
  let content = vars(m.content);

  if (m.hasEmbed) {
    const embed = { color: m.color };
    if (m.title) embed.title = vars(m.title);
    if (m.description) embed.description = vars(m.description);
    embed.footer = { text: (m.footer ? vars(m.footer) + ' • ' : '') + origin };
    if (m.file) embed.image = { url: `attachment://${m.file.name}` };
    else if (m.imageUrl) embed.image = { url: m.imageUrl };
    out.embeds = [embed];
  } else {
    content = `${content}\n-# ${origin}`;
  }
  if (content) out.content = content.slice(0, 2000);
  if (m.file) out.files = [{ attachment: m.file.buf, name: m.file.name }];
  if (m.buttons.length) out.components = [{ type: 1, components: m.buttons }];
  return out;
}

/** Résout les destinataires : membres choisis + membres des rôles (sans les bots). */
async function resolveTargets(guild, userIds, roleIds) {
  const targets = new Map();
  for (const id of userIds) {
    const mem = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
    if (mem && !mem.user.bot) targets.set(mem.id, mem.user);
  }
  if (roleIds.length) {
    if (guild.members.cache.size < guild.memberCount) await guild.members.fetch().catch(() => null);
    for (const rid of roleIds) {
      const role = guild.roles.cache.get(rid);
      if (!role) continue;
      for (const mem of role.members.values()) if (!mem.user.bot) targets.set(mem.id, mem.user);
    }
  }
  return [...targets.values()];
}

function sentLast24h(guildId) {
  const since = Date.now() - DAY;
  return getGuildBucket(guildId, LOG_KEY, []).filter(j => j.ts >= since).reduce((n, j) => n + (j.total || 0), 0);
}

function saveJob(guildId, job) {
  let log = getGuildBucket(guildId, LOG_KEY, []);
  const rec = { id: job.id, ts: job.ts, by: job.by, total: job.total, sent: job.sent, failed: job.failed, done: job.done, preview: job.preview };
  const at = log.findIndex(j => j.id === job.id);
  if (at >= 0) log[at] = rec; else log.push(rec);
  if (log.length > MAX_LOG) log = log.slice(-MAX_LOG);
  setGuildBucket(guildId, LOG_KEY, log);
}

async function runJob(guild, job, msg, users) {
  for (const user of users) {
    try {
      await user.send(buildFor(msg, guild, user));
      job.sent++;
    } catch {
      job.failed++; // MP fermés, bot bloqué, etc.
    }
    if ((job.sent + job.failed) % 10 === 0) saveJob(guild.id, job);
    await sleep(DELAY_MS);
  }
  job.done = true;
  saveJob(guild.id, job);
  running.delete(guild.id);
  console.log(`[WebDashboard] MP terminés sur ${guild.name} : ${job.sent} envoyés, ${job.failed} échecs (par ${job.by}).`);
}

async function handle(ctx) {
  const { req, p, J, sess, client, readBody } = ctx;
  const m = p.match(/^\/api\/guilds\/(\d+)\/dm$/);
  if (!m) return false;

  const guildId = m[1];
  const guild = client.guilds.cache.get(guildId);
  if (!guild) { J(404, { error: 'bot_absent' }); return true; }

  if (req.method === 'GET') {
    const log = getGuildBucket(guildId, LOG_KEY, []).slice().reverse();
    const cur = running.get(guildId);
    const jobs = log.map(j => (cur && j.id === cur.id ? { ...j, sent: cur.sent, failed: cur.failed, done: false } : j));
    J(200, { jobs, running: !!cur, limits: { users: MAX_USERS, roles: MAX_ROLES, perSend: MAX_TARGETS, daily: DAILY_LIMIT, usedToday: sentLast24h(guildId) } });
    return true;
  }
  if (req.method !== 'POST') { J(405, { error: 'method' }); return true; }

  const bad = reason => { J(400, { error: 'invalid', reason }); return true; };
  if (running.has(guildId)) { J(409, { error: 'busy', reason: 'Un envoi de MP est déjà en cours sur ce serveur. Attends qu’il se termine.' }); return true; }

  let body;
  try { body = await readBody(req, 12 * 1024 * 1024); } catch (e) {
    const big = e && e.message === 'trop gros';
    J(big ? 413 : 400, { error: big ? 'too_big' : 'invalid' });
    return true;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('Données invalides.');

  const msg = cleanRequest(body);
  if (msg.error) return bad(msg.error);

  const userIds = snowflakes(body.userIds, MAX_USERS);
  const roleIds = snowflakes(body.roleIds, MAX_ROLES).filter(id => id !== guild.id);
  if (!userIds.length && !roleIds.length) return bad('Ajoute au moins un membre ou un rôle.');

  // Un membre sans droits d'admin ne doit pas pouvoir viser un rôle au-dessus du sien
  const actor = guild.members.cache.get(sess.user.id) || await guild.members.fetch(sess.user.id).catch(() => null);
  const isManager = actor && (guild.ownerId === actor.id || actor.permissions.has('Administrator') || actor.permissions.has('ManageGuild'));
  if (!isManager && !actor) { J(403, { error: 'forbidden' }); return true; }
  if (!isManager && roleIds.some(id => { const r = guild.roles.cache.get(id); return !r || r.position >= actor.roles.highest.position; })) {
    return bad('Tu ne peux viser que des rôles situés sous ton rôle le plus haut.');
  }

  const users = await resolveTargets(guild, userIds, roleIds);
  if (!users.length) return bad('Aucun destinataire trouvé (les bots sont ignorés).');
  if (users.length > MAX_TARGETS) return bad(`Trop de destinataires (${users.length}). Maximum ${MAX_TARGETS} par envoi.`);
  const used = sentLast24h(guildId);
  if (used + users.length > DAILY_LIMIT) {
    return bad(`Limite de ${DAILY_LIMIT} MP par 24 h atteinte (${used} déjà envoyés). Il en reste ${Math.max(0, DAILY_LIMIT - used)}.`);
  }

  const job = {
    id: crypto.randomBytes(6).toString('hex'), ts: Date.now(), by: sess.user.username,
    total: users.length, sent: 0, failed: 0, done: false,
    preview: (msg.title || msg.content || msg.description || '(image)').slice(0, 80)
  };
  running.set(guildId, job);
  saveJob(guildId, job);
  console.log(`[WebDashboard] ${sess.user.username} lance l'envoi de ${users.length} MP sur ${guild.name}.`);
  runJob(guild, job, msg, users).catch(e => {
    console.error('[WebDashboard] Envoi de MP interrompu :', e.message);
    job.done = true; saveJob(guildId, job); running.delete(guildId);
  });

  J(200, { ok: true, jobId: job.id, total: users.length, etaSeconds: Math.ceil(users.length * DELAY_MS / 1000) });
  return true;
}

module.exports = { handle };
