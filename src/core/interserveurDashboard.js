'use strict';
// src/core/interserveurDashboard.js : page « Interserveur » du dashboard web.
// Mêmes données que /interserveur setup (interserveur.json via commands/interserveur.js).
//   GET  /api/guilds/:id/interserveur                     → état du serveur + liste du réseau
//   POST /api/guilds/:id/interserveur { action:'link', channelId }   → relier un salon
//   POST /api/guilds/:id/interserveur { action:'unlink' }            → quitter le réseau
//   POST /api/guilds/:id/interserveur { action:'toggle', enabled }   → activer / couper la liaison
const { PermissionFlagsBits: P } = require('discord.js');

const RESEAU = 'CoreLab';
const api = () => require('../commands/interserveur').dashboard;

function serveurs(client, exceptId) {
  const out = [];
  let changed = false;
  for (const guild of client.guilds.cache.values()) {
    const cfg = api().cfgOf(guild.id, false);
    if (!cfg || !cfg.enabled || !cfg.channelId) continue;
    if (!cfg.since) { cfg.since = Date.now(); changed = true; }
    if (guild.id === exceptId) continue;
    out.push({
      id: guild.id,
      name: guild.name,
      icon: guild.icon || null,
      channelName: guild.channels.cache.get(String(cfg.channelId))?.name || null,
      since: cfg.since
    });
  }
  if (changed) api().save();
  return out.sort((a, b) => a.since - b.since);
}

function etat(client, guild) {
  const others = serveurs(client, guild.id);
  const cfg = api().cfgOf(guild.id, false);
  const linked = !!(cfg && cfg.channelId && guild.channels.cache.has(String(cfg.channelId)));
  const me = guild.members.me;
  const channels = guild.channels.cache
    .filter(c => c.type === 0 || c.type === 5)
    .map(c => {
      const perms = me ? c.permissionsFor(me) : null;
      return {
        id: c.id, name: c.name,
        ok: !!(perms && perms.has([P.ViewChannel, P.SendMessages, P.ManageWebhooks]))
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    network: RESEAU,
    total: others.length + (linked && cfg.enabled ? 1 : 0),
    linked,
    enabled: !!(cfg ? cfg.enabled !== false : false),
    channelId: linked ? String(cfg.channelId) : '',
    channelName: linked ? guild.channels.cache.get(String(cfg.channelId))?.name || null : null,
    since: linked ? cfg.since || null : null,
    blocked: cfg && Array.isArray(cfg.blocked) ? cfg.blocked.length : 0,
    channels,
    servers: others
  };
}

async function handle({ client, guild, method, body, user }) {
  if (method === 'GET') return { code: 200, body: etat(client, guild) };
  if (method !== 'POST') return { code: 405, body: { error: 'method' } };
  const action = String(body?.action || '');

  if (action === 'link') {
    const channelId = String(body.channelId || '');
    const channel = guild.channels.cache.get(channelId);
    if (!channel || ![0, 5].includes(channel.type)) return { code: 400, body: { error: 'invalid', reason: 'Choisis un salon textuel de ce serveur.' } };
    const perms = guild.members.me ? channel.permissionsFor(guild.members.me) : null;
    if (!perms || !perms.has([P.ViewChannel, P.SendMessages])) return { code: 403, body: { error: 'invalid', reason: 'CoreLab ne peut pas écrire dans ce salon.' } };
    if (!perms.has(P.ManageWebhooks)) return { code: 403, body: { error: 'invalid', reason: 'CoreLab a besoin de la permission « Gérer les webhooks » dans ce salon.' } };
    const cfg = api().cfgOf(guild.id, true);
    const changed = String(cfg.channelId || '') !== channelId;
    cfg.channelId = channelId;
    cfg.enabled = true;
    if (changed || !cfg.since) cfg.since = Date.now();
    await api().save();
    if (changed) {
      channel.send({
        content: `🌐 Ce salon est maintenant relié au réseau **${RESEAU}**. Les messages envoyés ici seront vus par d'autres communautés, et inversement.\n-# Pas de pub ni d'invitation • aucune mention transmise • respecte les règles de ton serveur et de Discord.`,
        allowedMentions: { parse: [] }
      }).catch(() => {});
    }
    console.log(`[WebDashboard] ${user.username} a relié #${channel.name} au réseau ${RESEAU} (${guild.name})`);
    return { code: 200, body: etat(client, guild) };
  }

  if (action === 'unlink') {
    const cfg = api().cfgOf(guild.id, false);
    if (cfg) { cfg.channelId = null; delete cfg.since; await api().save(); }
    console.log(`[WebDashboard] ${user.username} a quitté le réseau ${RESEAU} (${guild.name})`);
    return { code: 200, body: etat(client, guild) };
  }

  if (action === 'toggle') {
    const cfg = api().cfgOf(guild.id, true);
    cfg.enabled = body.enabled === true;
    await api().save();
    return { code: 200, body: etat(client, guild) };
  }

  return { code: 400, body: { error: 'invalid' } };
}

module.exports = { handle };
