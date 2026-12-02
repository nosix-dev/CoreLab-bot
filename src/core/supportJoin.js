// ────────────────────────────────────────────────
// supportJoin.js — Fait rejoindre automatiquement le serveur support
// à la personne qui invite le bot.
//
// Principe : le lien « Inviter le bot » demande, en plus du scope « bot »,
// les scopes « identify guilds.join ». Après l'autorisation, Discord renvoie
// la personne vers DISCORD_REDIRECT_URI (/panel/auth/callback) avec un code ;
// le dashboard l'échange contre un jeton et ajoute la personne au serveur support
// (le bot doit être présent sur le serveur support, avec « Créer une invitation »).
//
// Variables d'environnement :
//   DISCORD_REDIRECT_URI  (déjà utilisée par le dashboard — doit être enregistrée dans le portail développeur)
//   SUPPORT_GUILD_ID      (facultatif : sinon déduit du lien d'invitation)
//   SUPPORT_INVITE_URL    (facultatif : lien du serveur support)
// ────────────────────────────────────────────────

const { Routes } = require('discord.js');

const DISCORD = 'https://discord.com/api/v10';
const SUPPORT_INVITE_URL = process.env.SUPPORT_INVITE_URL || 'https://discord.gg/GfbkAqHaFn';
const STATE_SUPPORT = 'support_join';
const CLIENT_ID_DEFAUT = '1403513450273177772';

// Lien « Inviter le bot » : avec ajout automatique au serveur support si DISCORD_REDIRECT_URI est configurée
function lienInvitationBot(clientId) {
  const id = String(clientId || process.env.DISCORD_CLIENT_ID || CLIENT_ID_DEFAUT).trim();
  const redirect = (process.env.DISCORD_REDIRECT_URI || '').trim();
  const q = new URLSearchParams({
    client_id: id,
    permissions: '8',
    integration_type: '0'
  });
  if (!redirect) {
    q.set('scope', 'bot applications.commands');
    return `https://discord.com/oauth2/authorize?${q}`;
  }
  q.set('scope', 'bot applications.commands identify guilds.join');
  q.set('response_type', 'code');
  q.set('redirect_uri', redirect);
  q.set('state', STATE_SUPPORT);
  return `https://discord.com/oauth2/authorize?${q}`;
}

let _guildIdCache = null;
async function idServeurSupport() {
  const env = (process.env.SUPPORT_GUILD_ID || '').trim();
  if (/^\d{17,20}$/.test(env)) return env;
  if (_guildIdCache) return _guildIdCache;
  const code = SUPPORT_INVITE_URL.split('/').pop();
  const r = await fetch(`${DISCORD}/invites/${encodeURIComponent(code)}`);
  const j = await r.json().catch(() => ({}));
  if (!j?.guild?.id) throw new Error(`ID du serveur support introuvable (invitation ${code})`);
  _guildIdCache = j.guild.id;
  return _guildIdCache;
}

// Échange le code OAuth2 puis ajoute la personne au serveur support.
// Retourne { guildId, deja } ; lève une erreur en cas d'échec.
async function rejoindreSupport(client, { code, clientId, secret, redirect }) {
  const r = await fetch(`${DISCORD}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: secret, grant_type: 'authorization_code', code, redirect_uri: redirect })
  });
  const tk = await r.json().catch(() => ({}));
  if (!tk.access_token) throw new Error('jeton refusé par Discord');
  if (!String(tk.scope || '').split(' ').includes('guilds.join')) throw new Error('scope guilds.join non accordé');

  const user = await fetch(`${DISCORD}/users/@me`, { headers: { Authorization: `Bearer ${tk.access_token}` } }).then(x => x.json());
  if (!user?.id) throw new Error('profil illisible');

  const guildId = await idServeurSupport();
  const res = await client.rest.put(Routes.guildMember(guildId, user.id), { body: { access_token: tk.access_token } });
  // Discord renvoie 201 + membre à l'ajout, 204 (corps vide) si la personne est déjà membre
  return { guildId, userId: user.id, deja: !res };
}

module.exports = { SUPPORT_INVITE_URL, STATE_SUPPORT, lienInvitationBot, idServeurSupport, rejoindreSupport };
