'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Page « Messages » du dashboard (éditeur façon Keeper) :
//   GET    /api/guilds/:id/messages                        modèles + messages publiés
//   POST   /api/guilds/:id/embeds/publish                  publier (embed ou Components V2)
//   PUT    /api/guilds/:id/messages/published/:messageId   modifier un message déjà publié
//   DELETE /api/guilds/:id/messages/published/:messageId   l'oublier (?message=1 : supprime aussi le message Discord)
//   POST   /api/guilds/:id/messages/templates              enregistrer / mettre à jour un modèle (10 max, embeds + containers)
//   DELETE /api/guilds/:id/messages/templates/:tid         supprimer un modèle
// Menus déroulants : chaque option peut répondre un texte (éphémère) et/ou donner / retirer un rôle.
// Tout est re-validé ici : on ne fait pas confiance au client.
// ─────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');
const { PermissionFlagsBits, MessageFlags } = require('discord.js');
const { getGuildBucket, setGuildBucket } = require('./config');

const TPL_KEY = 'dash_msg_templates';
const PUB_KEY = 'dash_msg_published';
const MAX_TEMPLATES = 10;   // embeds + containers ensemble
const MAX_PUBLISHED = 25;
const MAX_MENUS = 3;
const MAX_STATE = 40000;    // taille max (JSON) de l'état de l'éditeur gardé pour rééditer

// Rôles qu'un menu n'a pas le droit d'attribuer (permissions sensibles)
const DANGEROUS = [
  PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.MentionEveryone
];

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isUrl = v => typeof v === 'string' && /^https?:\/\/\S{1,2000}$/i.test(v.trim());
const newId = () => crypto.randomBytes(6).toString('hex');

function cleanEmoji(em) {
  if (!em || typeof em !== 'object') return null;
  const nm = typeof em.name === 'string' ? em.name.trim() : '';
  if (typeof em.id === 'string' && /^\d{17,20}$/.test(em.id) && /^\w{2,32}$/.test(nm)) {
    return { id: em.id, name: nm, animated: !!em.animated };
  }
  if (nm && nm.length <= 32 && /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3)/u.test(nm)) {
    return { name: nm };
  }
  return null;
}

function cleanState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  try { return JSON.stringify(state).length <= MAX_STATE ? JSON.parse(JSON.stringify(state)) : null; } catch { return null; }
}

/** Valide le contenu envoyé par le dashboard. Renvoie { error } ou { content, embeds, buttons, menus, chars }. */
function cleanMessage(msgIn, guild) {
  let chars = 0;
  const cleanEmbed = e => {
    if (!e || typeof e !== 'object') return null;
    const out = {};
    const author = str(e.author && e.author.name, 256);
    const title = str(e.title, 256);
    const description = str(e.description, 4096);
    const footer = str(e.footer && e.footer.text, 2048);
    if (author) out.author = { name: author };
    if (title) out.title = title;
    if (description) out.description = description;
    if (footer) out.footer = { text: footer };
    if (e.image && isUrl(e.image.url)) out.image = { url: e.image.url.trim() };
    if (e.thumbnail && isUrl(e.thumbnail.url)) out.thumbnail = { url: e.thumbnail.url.trim() };
    const fields = (Array.isArray(e.fields) ? e.fields : []).slice(0, 25).map(f => ({
      name: str(f && f.name, 256), value: str(f && f.value, 1024), inline: !!(f && f.inline)
    })).filter(f => f.name && f.value);
    if (fields.length) out.fields = fields;
    chars += author.length + title.length + description.length + footer.length
      + fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
    if (!Object.keys(out).length) return null;
    if (Number.isInteger(e.color) && e.color >= 0 && e.color <= 0xFFFFFF && e.color !== 0xE8510D) out.color = e.color;
    if (e.timestamp) out.timestamp = new Date().toISOString();
    return out;
  };
  const embeds = (Array.isArray(msgIn.embeds) ? msgIn.embeds : []).slice(0, 10).map(cleanEmbed).filter(Boolean);
  if (chars > 6000) return { error: 'Le message dépasse 6 000 caractères au total.' };

  // Boutons : uniquement des boutons-liens (max 5, une seule rangée)
  const rawButtons = Array.isArray(msgIn.components) && msgIn.components[0] && Array.isArray(msgIn.components[0].components)
    ? msgIn.components[0].components : [];
  const buttons = rawButtons.slice(0, 5).map(b => {
    const label = str(b && b.label, 80);
    if (!label || !isUrl(b && b.url) || b.url.trim().length > 512) return null;
    const btn = { type: 2, style: 5, label, url: b.url.trim() };
    const em = cleanEmoji(b.emoji);
    if (em) btn.emoji = em;
    return btn;
  }).filter(Boolean);

  // Menus déroulants (max 3) : 1 à 25 options, réponse texte et / ou rôle
  const menus = [];
  for (const m of (Array.isArray(msgIn.menus) ? msgIn.menus : []).slice(0, MAX_MENUS)) {
    const options = [];
    for (const o of (Array.isArray(m && m.options) ? m.options : []).slice(0, 25)) {
      const label = str(o && o.label, 100);
      if (!label) continue;
      const opt = { label, reply: str(o.reply, 1500), roleId: '' };
      const desc = str(o.description, 100);
      if (desc) opt.description = desc;
      const em = cleanEmoji(o.emoji);
      if (em) opt.emoji = em;
      const rid = typeof o.roleId === 'string' ? o.roleId.trim() : '';
      if (rid) {
        const role = guild.roles.cache.get(rid);
        if (!role || role.id === guild.id || role.managed) return { error: `Un rôle choisi dans un menu n'existe plus ou n'est pas attribuable.` };
        if (role.permissions.has(DANGEROUS)) return { error: `Le rôle « ${role.name} » a des permissions sensibles : un menu ne peut pas l'attribuer.` };
        opt.roleId = rid;
      }
      options.push(opt);
    }
    if (options.length) menus.push({ placeholder: str(m.placeholder, 150), options });
  }

  const content = str(msgIn.content, 2000);
  if (!content && !embeds.length && !menus.length && !buttons.length) return { error: 'Ajoute du texte ou un embed avant de publier.' };
  if (!content && !embeds.length) return { error: 'Ajoute du texte ou un embed avant de publier.' };
  return { content, embeds, buttons, menus, chars };
}

/** Construit le message Discord. recId sert aux customId des menus. */
function buildOutgoing(c, { v2, silent, recId, allowedMentions }) {
  const rows = [];
  if (c.buttons.length) rows.push({ type: 1, components: c.buttons });
  c.menus.forEach((m, i) => rows.push({
    type: 1,
    components: [{
      type: 3, custom_id: `dmsg:${recId}:${i}`, min_values: 1, max_values: 1,
      ...(m.placeholder ? { placeholder: m.placeholder } : {}),
      options: m.options.map((o, j) => ({
        label: o.label, value: String(j),
        ...(o.description ? { description: o.description } : {}),
        ...(o.emoji ? { emoji: o.emoji } : {})
      }))
    }]
  }));
  if (v2) {
    const { TextDisplayBuilder } = require('discord.js');
    const { containerFromEmbed } = require('./componentsV2');
    const top = [];
    if (c.content) top.push(new TextDisplayBuilder().setContent(c.content));
    for (const e of c.embeds) top.push(containerFromEmbed(e, { inlineFields: true }));
    top.push(...rows);
    return { components: top, flags: MessageFlags.IsComponentsV2 | (silent ? MessageFlags.SuppressNotifications : 0), allowedMentions };
  }
  return {
    content: c.content || undefined, embeds: c.embeds, components: rows, allowedMentions,
    ...(silent ? { flags: MessageFlags.SuppressNotifications } : {})
  };
}

function mentionsOf(content, guild, perms) {
  const roleIds = [...new Set([...content.matchAll(/<@&(\d{17,20})>/g)].map(m => m[1]))].filter(id => guild.roles.cache.has(id));
  const wantsEveryone = /(^|\s)@(everyone|here)(?=\s|$|[.,!?;:])/.test(content);
  const canPingAll = perms.has(PermissionFlagsBits.MentionEveryone);
  const warnings = [];
  if (wantsEveryone && !canPingAll) warnings.push('everyone');
  if (roleIds.some(id => !guild.roles.cache.get(id).mentionable) && !canPingAll) warnings.push('roles');
  return { allowedMentions: { parse: wantsEveryone ? ['users', 'everyone'] : ['users'], roles: roleIds }, warnings };
}

const recMenus = c => c.menus.map(m => ({ options: m.options.map(o => ({ reply: o.reply, roleId: o.roleId })) }));

async function handle(ctx) {
  const { req, p, J, sess, client, readBody, ANN_SEND_LAST, TEXT_CHANNEL_TYPES } = ctx;
  let m;
  const url = new URL(req.url, 'http://x');

  const pub = p.match(/^\/api\/guilds\/(\d+)\/embeds\/publish$/);
  const list = p.match(/^\/api\/guilds\/(\d+)\/messages$/);
  const tpl = p.match(/^\/api\/guilds\/(\d+)\/messages\/templates(?:\/([\w-]{1,40}))?$/);
  const rec = p.match(/^\/api\/guilds\/(\d+)\/messages\/published\/(\d{17,20})$/);
  const hit = pub || list || tpl || rec;
  if (!hit) return false;

  const guildId = hit[1];
  if (!sess.guilds.some(g => g.id === guildId)) { J(403, { error: 'forbidden' }); return true; }
  const guild = client.guilds.cache.get(guildId);
  if (!guild) { J(404, { error: 'bot_absent' }); return true; }

  const readJson = async () => {
    try { return await readBody(req, 140000); } catch (e) {
      J(e && e.message === 'trop gros' ? 413 : 400, { error: e && e.message === 'trop gros' ? 'too_big' : 'invalid' });
      return null;
    }
  };
  const bad = reason => { J(400, { error: 'invalid', reason }); return true; };

  // ── Liste : modèles + messages publiés ──
  if (list) {
    if (req.method !== 'GET') { J(405, { error: 'method' }); return true; }
    const templates = getGuildBucket(guildId, TPL_KEY, []);
    const published = getGuildBucket(guildId, PUB_KEY, []).map(r => ({
      id: r.id, channelId: r.channelId, messageId: r.messageId, name: r.name, format: r.format, ts: r.ts, state: r.state || null,
      channelName: (guild.channels.cache.get(r.channelId) || {}).name || null
    }));
    J(200, { templates, published, max: MAX_TEMPLATES });
    return true;
  }

  // ── Modèles ──
  if (tpl) {
    const tid = tpl[2];
    let all = getGuildBucket(guildId, TPL_KEY, []);
    if (req.method === 'DELETE' && tid) {
      all = all.filter(t => t.id !== tid);
      setGuildBucket(guildId, TPL_KEY, all);
      J(200, { ok: true, templates: all });
      return true;
    }
    if (req.method === 'POST' && !tid) {
      const body = await readJson(); if (!body) return true;
      const state = cleanState(body.state);
      if (!state) return bad('Modèle invalide ou trop gros.');
      const format = body.format === 'v2' ? 'v2' : 'embed';
      const name = str(body.name, 60) || 'Sans titre';
      const id = typeof body.id === 'string' && /^[\w-]{1,40}$/.test(body.id) ? body.id : '';
      const at = id ? all.findIndex(t => t.id === id) : -1;
      if (at >= 0) all[at] = { ...all[at], name, format, state, ts: Date.now() };
      else {
        if (all.length >= MAX_TEMPLATES) return bad(`Limite atteinte : ${MAX_TEMPLATES} modèles (embeds et containers ensemble).`);
        all.push({ id: newId(), name, format, state, ts: Date.now() });
      }
      setGuildBucket(guildId, TPL_KEY, all);
      J(200, { ok: true, templates: all });
      return true;
    }
    J(405, { error: 'method' });
    return true;
  }

  // ── Oublier / supprimer un message publié ──
  if (rec && req.method === 'DELETE') {
    const all = getGuildBucket(guildId, PUB_KEY, []);
    const r = all.find(x => x.messageId === rec[2]);
    if (!r) { J(404, { error: 'not_found' }); return true; }
    if (url.searchParams.get('message') === '1') {
      try {
        const ch = guild.channels.cache.get(r.channelId);
        const msg = ch && await ch.messages.fetch(r.messageId).catch(() => null);
        if (msg && msg.author.id === client.user.id) await msg.delete().catch(() => {});
      } catch { /* message déjà supprimé */ }
    }
    setGuildBucket(guildId, PUB_KEY, all.filter(x => x !== r));
    J(200, { ok: true });
    return true;
  }

  // ── Publier / modifier ──
  const editing = !!rec;
  if (req.method !== (editing ? 'PUT' : 'POST')) { J(405, { error: 'method' }); return true; }
  const lastKey = `emb:${sess.user.id}:${guildId}`;
  if (Date.now() - (ANN_SEND_LAST.get(lastKey) || 0) < 3000) { J(429, { error: 'too_fast' }); return true; }

  const body = await readJson(); if (!body) return true;
  const msgIn = body.message && typeof body.message === 'object' ? body.message : null;
  if (!msgIn) return bad('Données invalides.');
  const v2 = body.format === 'v2';
  const silent = !!body.silent;

  const c = cleanMessage({ ...msgIn, menus: body.menus }, guild);
  if (c.error) return bad(c.error);
  if (v2 && c.content.length + c.chars > 4000) return bad('En Components V2, le texte total est limité à 4 000 caractères.');

  let record = null;
  let all = getGuildBucket(guildId, PUB_KEY, []);
  if (editing) {
    record = all.find(x => x.messageId === rec[2]);
    if (!record) { J(404, { error: 'not_found' }); return true; }
    if (record.format !== (v2 ? 'v2' : 'embed')) return bad('Le format (Embed / Components V2) d’un message publié ne peut pas changer : publie un nouveau message.');
  }
  const channelId = editing ? record.channelId : String(body.channelId || '');
  const channel = guild.channels.cache.get(channelId);
  if (!channel || !TEXT_CHANNEL_TYPES.includes(channel.type)) return bad('Choisis un salon textuel de ce serveur.');
  const perms = guild.members.me ? channel.permissionsFor(guild.members.me) : null;
  const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
  if (c.embeds.length && !v2) need.push(PermissionFlagsBits.EmbedLinks);
  if (!perms || !perms.has(need)) { J(403, { error: 'missing_permissions' }); return true; }

  const { allowedMentions, warnings } = mentionsOf(c.content, guild, perms);
  const recId = editing ? record.id : newId();
  const out = buildOutgoing(c, { v2, silent, recId, allowedMentions });
  const state = cleanState(body.state);
  const name = str(body.name, 60) || 'Sans titre';

  ANN_SEND_LAST.set(lastKey, Date.now());
  try {
    if (editing) {
      const msg = await channel.messages.fetch(record.messageId).catch(() => null);
      if (!msg || msg.author.id !== client.user.id) return bad('Message introuvable sur Discord (supprimé ?). Publie-le à nouveau.');
      const { flags, ...rest } = out;
      await msg.edit(v2 ? { ...rest, flags: MessageFlags.IsComponentsV2 } : { ...rest, content: c.content || '' });
      Object.assign(record, { name, state, menus: recMenus(c), ts: Date.now() });
      setGuildBucket(guildId, PUB_KEY, all);
      console.log(`[WebDashboard] ${sess.user.username} a modifié un message sur ${guild.name} (#${channel.name})`);
      J(200, { ok: true, messageId: record.messageId, warnings });
      return true;
    }
    const sent = await channel.send(out);
    all.push({ id: recId, channelId: channel.id, messageId: sent.id, name, format: v2 ? 'v2' : 'embed', ts: Date.now(), state, menus: recMenus(c) });
    if (all.length > MAX_PUBLISHED) all = all.slice(-MAX_PUBLISHED);
    setGuildBucket(guildId, PUB_KEY, all);
    console.log(`[WebDashboard] ${sess.user.username} a publié un message ${v2 ? 'Components V2' : 'embed'} sur ${guild.name} (#${channel.name})`);
    J(200, { ok: true, messageId: sent.id, channelId: channel.id, warnings });
  } catch (e) {
    console.error('[WebDashboard] Publication de message impossible:', e.message);
    J(502, { error: 'send_failed', reason: 'Discord a refusé le message.' });
  }
  return true;
}

/** Choix dans un menu déroulant publié depuis le dashboard (customId « dmsg:<id>:<n° du menu> »). */
async function routeMenuInteraction(interaction) {
  const [, recId, mi] = String(interaction.customId).split(':');
  const r = interaction.guildId ? getGuildBucket(interaction.guildId, PUB_KEY, []).find(x => x.id === recId) : null;
  const menu = r && r.menus && r.menus[Number(mi)];
  const opt = menu && menu.options[Number(interaction.values && interaction.values[0])];
  const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
  if (!opt) return reply('❌ Ce menu n’est plus actif.');

  const lines = [];
  if (opt.roleId) {
    const role = interaction.guild.roles.cache.get(opt.roleId);
    if (!role || !role.editable || role.permissions.has(DANGEROUS)) {
      lines.push('⚠️ Je ne peux pas gérer ce rôle (supprimé ou au-dessus du mien).');
    } else {
      try {
        const member = interaction.member && interaction.member.roles && interaction.member.roles.cache
          ? interaction.member : await interaction.guild.members.fetch(interaction.user.id);
        if (member.roles.cache.has(role.id)) { await member.roles.remove(role, 'Menu déroulant (dashboard)'); lines.push(`➖ Rôle retiré : <@&${role.id}>`); }
        else { await member.roles.add(role, 'Menu déroulant (dashboard)'); lines.push(`➕ Rôle ajouté : <@&${role.id}>`); }
      } catch { lines.push('⚠️ Impossible de modifier tes rôles pour le moment.'); }
    }
  }
  if (opt.reply) lines.unshift(opt.reply);
  return interaction.reply({ content: lines.join('\n') || '✅', flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }).catch(() => {});
}

module.exports = { handle, routeMenuInteraction };
