'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Page « Rôles » du dashboard :
//   GET    /api/guilds/:id/roles             liste des rôles + liste des permissions
//   POST   /api/guilds/:id/roles             créer un rôle  { name, color, hoist, mentionable, permissions }
//   PATCH  /api/guilds/:id/roles/:roleId     modifier       { name?, color?, hoist?, mentionable?, permissions? }
//   DELETE /api/guilds/:id/roles/:roleId     supprimer
// « color » : "#rrggbb" ou "" (aucune). « permissions » : entier (BigInt) sous forme de texte.
// Sécurité (re-vérifiée ici, on ne fait pas confiance au client) :
//   - la personne connectée doit avoir « Gérer les rôles » sur le serveur ;
//   - elle ne touche qu'aux rôles situés sous son rôle le plus haut (sauf propriétaire) ;
//   - elle ne peut accorder que des permissions qu'elle possède elle-même ;
//   - rôles gérés par une bot/intégration et rôles au-dessus du bot : intouchables.
// ─────────────────────────────────────────────────────────────────────────

const { PermissionsBitField } = require('discord.js');
const rp = require('./rolePerms');

const MAX_ROLES = 250;
const WRITE_DELAY_MS = 1500;
const lastWrite = new Map();   // guildId:userId -> timestamp (anti-rafale)

const ALL_BITS = PermissionsBitField.All;

function serializeRole(guild, role, actor) {
  const err = role.managed ? 'managed' : rp.roleEditError(guild, actor, role);
  return {
    id: role.id,
    name: role.name,
    color: rp.hexOf(role.color),
    position: role.position,
    managed: role.managed,
    everyone: role.id === guild.id,
    hoist: role.hoist,
    mentionable: role.mentionable,
    emoji: role.unicodeEmoji || '',
    members: role.members.size,
    permissions: String(role.permissions.bitfield),
    editable: !err,
    reason: err === 'managed' ? 'Rôle géré par une intégration ou un bot.' : (err || '')
  };
}

function permissionList() {
  return rp.PERMS.map(p => ({ key: p.key, label: p.label, group: p.group, danger: p.danger, bit: String(p.bit) }));
}

function parseBits(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  if (!/^\d{1,20}$/.test(String(v))) return null;
  try { return BigInt(v) & ALL_BITS; } catch { return null; }
}

function cleanBody(body, { create = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Données invalides.' };
  const out = {};
  if (body.name !== undefined || create) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 100) return { error: 'Le nom du rôle doit faire entre 1 et 100 caractères.' };
    out.name = name;
  }
  if (body.color !== undefined) {
    const c = rp.parseColor(body.color);
    if (c === null) return { error: 'Couleur invalide (ex : #E8510D).' };
    out.color = c;
  }
  if (body.hoist !== undefined) out.hoist = !!body.hoist;
  if (body.mentionable !== undefined) out.mentionable = !!body.mentionable;
  if (body.emoji !== undefined) {
    const emoji = typeof body.emoji === 'string' ? body.emoji.trim() : '';
    if (emoji && (emoji.length > 16 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(emoji))) return { error: 'Icône invalide : mets un seul emoji.' };
    if (emoji) out.unicodeEmoji = emoji;
    else if (!create) out.unicodeEmoji = null;
  }
  if (body.permissions !== undefined) {
    const bits = parseBits(body.permissions);
    if (bits === null) return { error: 'Permissions invalides.' };
    out.permissions = bits;
  }
  return { data: out };
}

async function handle(ctx) {
  const { req, p, J, sess, client, readBody } = ctx;
  const m = p.match(/^\/api\/guilds\/(\d+)\/roles(?:\/(\d{17,20}))?$/);
  if (!m) return false;

  const guildId = m[1];
  const roleId = m[2] || null;
  const guild = client.guilds.cache.get(guildId);
  if (!guild) { J(404, { error: 'bot_absent' }); return true; }

  const actor = guild.members.cache.get(sess.user.id) || await guild.members.fetch(sess.user.id).catch(() => null);
  const bad = (reason, status = 400) => { J(status, { error: 'invalid', reason }); return true; };

  if (req.method === 'GET' && !roleId) {
    await guild.roles.fetch().catch(() => { });
    const roles = [...guild.roles.cache.values()]
      .sort((a, b) => b.position - a.position)
      .map(r => serializeRole(guild, r, actor));
    const canManage = !!actor && actor.permissions.has('ManageRoles');
    J(200, {
      roles,
      permissions: permissionList(),
      groups: rp.GROUPS.map(g => ({ id: g.id, label: g.label, emoji: g.emoji })),
      canManage,
      botCanManage: !!guild.members.me?.permissions.has('ManageRoles'),
      icons: guild.features.includes('ROLE_ICONS'),
      limit: MAX_ROLES
    });
    return true;
  }

  if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) { J(405, { error: 'method' }); return true; }
  if (!actor) { J(403, { error: 'forbidden' }); return true; }

  // Anti-rafale (une écriture toutes les 1,5 s par personne et par serveur)
  const key = `${guildId}:${sess.user.id}`;
  const now = Date.now();
  if (now - (lastWrite.get(key) || 0) < WRITE_DELAY_MS) { J(429, { error: 'rate_limited', reason: 'Doucement : réessaie dans un instant.' }); return true; }
  lastWrite.set(key, now);

  const me = guild.members.me;
  if (!me?.permissions.has('ManageRoles')) return bad('CoreLab n’a pas la permission « Gérer les rôles » sur ce serveur.', 403);
  if (!actor.permissions.has('ManageRoles')) return bad('Il te faut la permission « Gérer les rôles » sur Discord pour modifier les rôles depuis le dashboard.', 403);

  const reason = `Dashboard CoreLab — ${sess.user.username}`;

  // ── Création ──
  if (req.method === 'POST' && !roleId) {
    let body;
    try { body = await readBody(req, 64 * 1024); } catch { J(400, { error: 'invalid' }); return true; }
    const { data, error } = cleanBody(body, { create: true });
    if (error) return bad(error);
    if (guild.roles.cache.size >= MAX_ROLES) return bad(`Le serveur a atteint la limite de ${MAX_ROLES} rôles.`);
    const bits = data.permissions ?? 0n;
    const gErr = rp.grantError(guild, actor, 0n, bits);
    if (gErr) return bad(gErr, 403);
    try {
      const role = await guild.roles.create({ ...data, permissions: bits, reason });
      console.log(`[WebDashboard] ${sess.user.username} a créé le rôle « ${role.name} » sur ${guild.name}.`);
      J(200, { ok: true, role: serializeRole(guild, role, actor) });
    } catch (e) {
      console.error('[WebDashboard] Création de rôle impossible :', e.message);
      J(502, { error: 'discord', reason: 'Discord a refusé la création du rôle.' });
    }
    return true;
  }

  if (!roleId) { J(405, { error: 'method' }); return true; }
  await guild.roles.fetch().catch(() => { });
  const role = guild.roles.cache.get(roleId);
  if (!role) { J(404, { error: 'not_found', reason: 'Ce rôle n’existe plus.' }); return true; }

  // ── Suppression ──
  if (req.method === 'DELETE') {
    const err = rp.roleEditError(guild, actor, role, { remove: true });
    if (err) return bad(err, 403);
    if (role.id === guild.id) return bad('@everyone ne peut pas être supprimé.');
    const name = role.name;
    try {
      await role.delete(reason);
      console.log(`[WebDashboard] ${sess.user.username} a supprimé le rôle « ${name} » sur ${guild.name}.`);
      J(200, { ok: true });
    } catch (e) {
      console.error('[WebDashboard] Suppression de rôle impossible :', e.message);
      J(502, { error: 'discord', reason: 'Discord a refusé la suppression du rôle.' });
    }
    return true;
  }

  // ── Modification ──
  let body;
  try { body = await readBody(req, 64 * 1024); } catch { J(400, { error: 'invalid' }); return true; }
  // ── Déplacement d'un cran dans la hiérarchie ──
  if (body && (body.move === 'up' || body.move === 'down')) {
    const moveErr = rp.roleEditError(guild, actor, role);
    if (moveErr || role.managed || role.id === guild.id) return bad(moveErr || 'Ce rôle ne peut pas être déplacé.', 403);
    const sorted = [...guild.roles.cache.values()].sort((a, b) => a.comparePositionTo(b));
    const target = sorted[sorted.indexOf(role) + (body.move === 'up' ? 1 : -1)];
    if (!target || target.id === guild.id) return bad('Ce rôle est déjà au bout de la liste.');
    const tooHigh = target.comparePositionTo(me.roles.highest) >= 0
      || (guild.ownerId !== actor.id && target.comparePositionTo(actor.roles.highest) >= 0);
    if (tooHigh) return bad('Impossible de monter au-dessus de ton rôle ou de celui de CoreLab.', 403);
    try {
      await role.setPosition(target.position, { reason });
      J(200, { ok: true });
    } catch (e) {
      console.error('[WebDashboard] Déplacement de rôle impossible :', e.message);
      J(502, { error: 'discord', reason: 'Discord a refusé le déplacement du rôle.' });
    }
    return true;
  }

  const { data, error } = cleanBody(body);
  if (error) return bad(error);
  if (!Object.keys(data).length) return bad('Aucun changement.');

  const err = rp.roleEditError(guild, actor, role);
  if (err) return bad(err, 403);

  if (role.id === guild.id) {
    // @everyone : seules les permissions se modifient
    delete data.name; delete data.color; delete data.hoist; delete data.mentionable; delete data.unicodeEmoji;
    if (data.permissions === undefined) return bad('Seules les permissions de @everyone peuvent être modifiées.');
  }
  if (data.permissions !== undefined) {
    const gErr = rp.grantError(guild, actor, BigInt(role.permissions.bitfield), data.permissions);
    if (gErr) return bad(gErr, 403);
  }

  try {
    const updated = await role.edit({ ...data, reason });
    const changed = Object.keys(data).join(', ');
    console.log(`[WebDashboard] ${sess.user.username} a modifié le rôle « ${updated.name} » (${changed}) sur ${guild.name}.`);
    J(200, { ok: true, role: serializeRole(guild, updated, actor) });
  } catch (e) {
    console.error('[WebDashboard] Modification de rôle impossible :', e.message);
    J(502, { error: 'discord', reason: 'Discord a refusé la modification (permissions ou hiérarchie des rôles).' });
  }
  return true;
}

module.exports = { handle };
