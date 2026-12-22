'use strict';
/**
 * API « Notifications » du dashboard web : lister, ajouter, mettre en pause, personnaliser, retirer
 * les notifications suivies (YouTube Live/Vidéos, Twitch, TikTok, Instagram, Medal, Blog, Kick, Bluesky, Reddit, GitHub, RSS).
 * Mêmes données que la commande /notification (store.*Notifs) : les deux restent synchronisés.
 */
const crypto = require('crypto');
const { store, persist } = require('./data');
const { nettoyerCustom } = require('./notifCustom');
const social = require('../tasks/socialFeeds');

const PLATEFORMES = {
  // « youtube » = une chaîne avec catégories Vidéos / Shorts / Directs (crée 1 ou 2 entrées liées par `group`)
  youtube:         { key: 'ytNotifs',        label: 'YouTube', groupe: true },
  'youtube-live':  { key: 'ytNotifs',        label: 'YouTube · Live',     type: 'live' },
  'youtube-video': { key: 'ytNotifs',        label: 'YouTube · Vidéos',   type: 'video' },
  twitch:          { key: 'twitchNotifs',    label: 'Twitch' },
  blog:            { key: 'blogNotifs',      label: 'Blog' },
  tiktok:          { key: 'tiktokNotifs',    label: 'TikTok' },
  instagram:       { key: 'instagramNotifs', label: 'Instagram' },
  medal:           { key: 'medalNotifs',     label: 'Medal' },
  kick:            { key: 'socialNotifs',    label: 'Kick',    type: 'kick' },
  bluesky:         { key: 'socialNotifs',    label: 'Bluesky', type: 'bluesky' },
  reddit:          { key: 'socialNotifs',    label: 'Reddit',  type: 'reddit' },
  github:          { key: 'socialNotifs',    label: 'GitHub (releases)', type: 'github' },
  rss:             { key: 'socialNotifs',    label: 'Flux RSS', type: 'rss' }
};
const CLES = [...new Set(Object.values(PLATEFORMES).map(p => p.key))];

function bucket(guildId, key) {
  if (!store[key]) store[key] = {};
  if (!Array.isArray(store[key][guildId])) store[key][guildId] = [];
  return store[key][guildId];
}

function plateformeDe(key, entry) {
  if (key === 'ytNotifs') return entry.type === 'live' ? 'youtube-live' : 'youtube-video';
  if (key === 'socialNotifs') return social.estSocial(entry.type) ? entry.type : null;
  return Object.keys(PLATEFORMES).find(k => PLATEFORMES[k].key === key);
}

function nomDe(key, e) {
  switch (key) {
    case 'ytNotifs': return e.channelName || e.url || e.ytChannelId || '?';
    case 'twitchNotifs': return e.displayName || e.twitchName || '?';
    case 'tiktokNotifs': case 'instagramNotifs': return e.username ? '@' + e.username : (e.url || '?');
    case 'medalNotifs': return e.url || e.medalUserId || '?';
    case 'socialNotifs': return social.nomDe(e);
    default: return e.name || e.url || '?';
  }
}

/** Liste à plat de toutes les notifications du serveur (assigne un id stable aux anciennes entrées). */
function lister(guildId) {
  const items = [];
  const dirty = new Set();
  for (const key of CLES) {
    for (const e of bucket(guildId, key)) {
      if (!e.id) { e.id = crypto.randomBytes(5).toString('hex'); dirty.add(key); }
      const platform = plateformeDe(key, e);
      if (!platform) continue;
      items.push({
        id: e.id, group: e.group || e.id, platform, label: PLATEFORMES[platform].label, name: nomDe(key, e), url: e.url || '',
        channelId: e.channelId || '', enabled: e.enabled !== false, custom: e.custom || {},
        categories: key === 'ytNotifs' ? categoriesDe(guildId, e) : undefined
      });
    }
  }
  for (const k of dirty) persist(k);
  return items;
}

/** Catégories suivies pour une chaîne YouTube : vidéos/shorts (entrée « video ») et directs (entrée « live »). */
function categoriesDe(guildId, e) {
  const arr = bucket(guildId, 'ytNotifs');
  const g = e.group || e.id;
  const liens = arr.filter(n => (n.group || n.id) === g);
  const video = liens.find(n => n.type !== 'live');
  const live = liens.find(n => n.type === 'live');
  const c = (video && video.categories) || {};
  return { videos: !!video && c.videos !== false, shorts: !!video && c.shorts !== false, directs: !!live };
}

/** Toutes les entrées liées à la même carte (même `group`), dans le même salon-bucket. */
function membres(f) {
  const g = f.entry.group || f.entry.id;
  return f.arr.filter(n => (n.group || n.id) === g);
}

function trouver(guildId, id) {
  for (const key of CLES) {
    const arr = bucket(guildId, key);
    const idx = arr.findIndex(e => e && e.id === id);
    if (idx >= 0) return { key, arr, idx, entry: arr[idx] };
  }
  return null;
}

const salonValide = (guild, id) => {
  const c = guild.channels.cache.get(String(id));
  return !!c && [0, 5].includes(c.type);
};
const roleValide = (guild, id) => {
  const r = guild.roles.cache.get(String(id));
  return !!r && r.id !== guild.id;
};

async function ajouter(guild, body) {
  const avant = (bucket(guild.id, (PLATEFORMES[body.platform] || {}).key || 'ytNotifs')).length;
  const r = await ajouterBrut(guild, body);
  if (r.code !== 200) return r;
  // Réglages de la modale : message, embed enrichi, rôles à mentionner (appliqués aux entrées créées)
  const pf = PLATEFORMES[body.platform];
  const arr = bucket(guild.id, pf.key);
  const nouvelles = arr.slice(avant);
  const brut = {};
  if (typeof body.message === 'string') brut.content = body.message.slice(0, 2000);
  if (typeof body.embed === 'boolean') brut.embed = body.embed;
  if (Array.isArray(body.roles)) {
    const ok = body.roles.filter(x => x === 'everyone' || x === 'here' || roleValide(guild, x));
    brut.mentions = ok;
  }
  const custom = nettoyerCustom(brut);
  const g = nouvelles[0] && nouvelles[0].id;
  for (const n of nouvelles) {
    n.group = g;
    if (Object.keys(custom).length) n.custom = { ...custom };
  }
  persist(pf.key);
  return { code: 200, body: { ok: true, items: lister(guild.id) } };
}

async function ajouterBrut(guild, body) {
  let pf = PLATEFORMES[body.platform];
  if (!pf) return { code: 400, body: { error: 'invalid', reason: 'Plateforme inconnue.' } };
  const url = String(body.url || '').trim().slice(0, 300);
  if (!url) return { code: 400, body: { error: 'invalid', reason: 'Indiquez l’URL ou le pseudo.' } };
  if (!salonValide(guild, body.channelId)) return { code: 400, body: { error: 'invalid', reason: 'Choisissez un salon textuel du serveur.' } };
  const channelId = String(body.channelId);
  const arr = bucket(guild.id, pf.key);
  const base = { id: crypto.randomBytes(5).toString('hex'), channelId };
  const dejaMsg = { code: 409, body: { error: 'invalid', reason: 'Déjà suivie dans ce salon.' } };
  const introuvable = reason => ({ code: 400, body: { error: 'invalid', reason } });

  if (body.platform === 'youtube') {
    if (!/youtube\.com|youtu\.be/i.test(url) && !/^@[\w.-]{2,}$/.test(url)) return introuvable('URL YouTube invalide.');
    const cat = body.categories || {};
    const voulu = { videos: cat.videos !== false, shorts: cat.shorts !== false, directs: cat.directs !== false };
    if (!voulu.videos && !voulu.shorts && !voulu.directs) return introuvable('Choisissez au moins une catégorie.');
    const { resolveYtChannelId, fetchLatestVideo } = require('../tasks/youtube');
    const ytChannelId = await resolveYtChannelId(/^@/.test(url) ? `https://www.youtube.com/${url}` : url);
    if (!ytChannelId) return introuvable('Chaîne YouTube introuvable. Collez l’URL de la chaîne (youtube.com/@nom).');
    if (arr.some(n => n.ytChannelId === ytChannelId && n.channelId === channelId)) return dejaMsg;
    const latest = await fetchLatestVideo(ytChannelId).catch(() => null);
    const nom = latest ? latest.author : url;
    if (voulu.videos || voulu.shorts) {
      arr.push({ ...base, url, ytChannelId, channelName: nom, type: 'video', lastVideoId: latest ? latest.id : '', lastLiveId: '', categories: { videos: voulu.videos, shorts: voulu.shorts } });
    }
    if (voulu.directs) {
      arr.push({ ...base, id: crypto.randomBytes(5).toString('hex'), url, ytChannelId, channelName: nom, type: 'live', lastVideoId: latest ? latest.id : '', lastLiveId: '' });
    }
  } else if (body.platform === 'youtube-live' || body.platform === 'youtube-video') {
    if (!/youtube\.com|youtu\.be/i.test(url)) return introuvable('URL YouTube invalide.');
    const { resolveYtChannelId, fetchLatestVideo } = require('../tasks/youtube');
    const ytChannelId = await resolveYtChannelId(url);
    if (!ytChannelId) return introuvable('Chaîne YouTube introuvable. Collez l’URL de la chaîne (youtube.com/@nom).');
    if (arr.some(n => n.ytChannelId === ytChannelId && n.channelId === channelId && n.type === pf.type)) return dejaMsg;
    const latest = await fetchLatestVideo(ytChannelId).catch(() => null);
    arr.push({ ...base, url, ytChannelId, channelName: latest ? latest.author : url, type: pf.type, lastVideoId: latest ? latest.id : '', lastLiveId: '' });
  } else if (body.platform === 'twitch') {
    const { resolveTwitchUser } = require('../tasks/twitch');
    const m = url.match(/twitch\.tv\/([a-zA-Z0-9_]+)/i);
    const nom = (m ? m[1] : url.replace(/^@/, '')).trim();
    if (!/^[a-zA-Z0-9_]{2,40}$/.test(nom)) return introuvable('Pseudo Twitch invalide.');
    const user = await resolveTwitchUser(nom);
    if (!user) return introuvable('Chaîne Twitch introuvable.');
    if (arr.some(n => (n.twitchName || '').toLowerCase() === user.login.toLowerCase() && n.channelId === channelId)) return dejaMsg;
    arr.push({ ...base, twitchName: user.login, displayName: user.display_name, wasLive: false });
  } else if (body.platform === 'blog') {
    if (arr.some(n => String(n.url || '').toLowerCase() === url.toLowerCase() && n.channelId === channelId)) return dejaMsg;
    const f = await social.trouverFlux(url);
    if (!f) return introuvable('Aucun article détectable à cette adresse.');
    arr.push({ ...base, url, type: 'rss', target: f.url, name: (f.title || new URL(f.url).hostname).slice(0, 80), seeded: true, seen: f.items.map(i => i.id).slice(0, 60) });
  } else if (body.platform === 'tiktok') {
    const { resolveTiktokUsername, fetchLatestVideo } = require('../tasks/tiktok');
    const username = await resolveTiktokUsername(url);
    if (!username) return introuvable('Compte TikTok introuvable (https://www.tiktok.com/@pseudo ou @pseudo).');
    if (arr.some(n => n.username === username && n.channelId === channelId)) return dejaMsg;
    const latest = await fetchLatestVideo(username).catch(() => null);
    arr.push({ ...base, url, username, lastVideoId: latest ? latest.id : '' });
  } else if (body.platform === 'instagram') {
    const { resolveInstagramUsername, fetchLatestPost } = require('../tasks/instagram');
    const username = resolveInstagramUsername(url);
    if (!username) return introuvable('Compte Instagram introuvable (instagram.com/pseudo ou @pseudo).');
    if (arr.some(n => n.username === username && n.channelId === channelId)) return dejaMsg;
    const latest = await fetchLatestPost(username).catch(() => null);
    arr.push({ ...base, url, username, userId: latest ? latest.userId : '', lastPostId: latest ? latest.id : '' });
  } else if (social.estSocial(body.platform)) {
    const r = await social.resoudre(body.platform, url);
    if (r.error) return introuvable(r.error.replace(/`/g, ''));
    if (arr.some(n => n.type === body.platform && String(n.target).toLowerCase() === String(r.entry.target).toLowerCase() && n.channelId === channelId)) return dejaMsg;
    arr.push({ ...base, url, ...r.entry });
  } else if (body.platform === 'medal') {
    const { resolveMedalUserId, fetchLatestClip } = require('../tasks/medal');
    const medalUserId = resolveMedalUserId(url);
    if (!medalUserId) return introuvable('URL Medal invalide (format https://medal.tv/users/ID).');
    if (arr.some(n => n.medalUserId === medalUserId && n.channelId === channelId)) return dejaMsg;
    const latest = await fetchLatestClip(medalUserId).catch(() => null);
    arr.push({ ...base, url, medalUserId, lastClipId: latest ? latest.id : '' });
  }
  persist(pf.key);
  return { code: 200, body: { ok: true, items: lister(guild.id) } };
}

/** Quand une notification reprend, on se cale sur le dernier contenu pour ne pas poster ce qui est sorti pendant la pause. */
async function resynchroniser(key, e) {
  try {
    if (key === 'ytNotifs' && e.type !== 'live' && e.ytChannelId) {
      const l = await require('../tasks/youtube').fetchLatestVideo(e.ytChannelId); if (l && l.id) e.lastVideoId = l.id;
    } else if (key === 'tiktokNotifs' && e.username) {
      const l = await require('../tasks/tiktok').fetchLatestVideo(e.username); if (l && l.id) e.lastVideoId = l.id;
    } else if (key === 'instagramNotifs' && e.username) {
      const l = await require('../tasks/instagram').fetchLatestPost(e.username, e.userId); if (l && l.id) e.lastPostId = l.id;
    } else if (key === 'medalNotifs' && e.medalUserId) {
      const l = await require('../tasks/medal').fetchLatestClip(e.medalUserId); if (l && l.id) e.lastClipId = l.id;
    } else if (key === 'twitchNotifs') {
      e.wasLive = false;
    } else if (key === 'socialNotifs' || (key === 'blogNotifs' && e.target)) {
      await social.resynchroniser(e);
    }
  } catch { /* on garde l'état précédent */ }
}

async function modifier(guild, body) {
  const f = trouver(guild.id, String(body.id || ''));
  if (!f) return { code: 404, body: { error: 'not_found' } };
  const e = f.entry;
  const lies = membres(f);
  if (body.channelId !== undefined) {
    if (!salonValide(guild, body.channelId)) return { code: 400, body: { error: 'invalid', reason: 'Salon introuvable.' } };
    for (const n of lies) n.channelId = String(body.channelId);
  }
  if (body.custom !== undefined || body.message !== undefined || body.embed !== undefined || body.roles !== undefined) {
    const ancien = e.custom || {};
    let c;
    if (body.custom !== undefined) {
      const brut = body.custom && typeof body.custom === 'object' ? body.custom : {};
      c = nettoyerCustom(brut);
      // L'éditeur d'embed ne connaît pas `embed` / `mentions` : on les conserve (sauf réinitialisation complète)
      if (Object.keys(brut).length) {
        if (!('embed' in brut) && 'embed' in ancien) c.embed = ancien.embed;
        if (!('mentions' in brut) && ancien.mentions) c.mentions = ancien.mentions;
      }
    } else {
      c = { ...ancien };
    }
    if (body.message !== undefined) {
      const m = String(body.message || '').trim().slice(0, 2000);
      if (m) c.content = m; else delete c.content;
    }
    if (typeof body.embed === 'boolean') c.embed = body.embed;
    if (body.roles !== undefined) {
      const l = (Array.isArray(body.roles) ? body.roles : []).filter(x => x === 'everyone' || x === 'here' || roleValide(guild, x));
      if (l.length) c.mentions = [...new Set(l)].slice(0, 10); else delete c.mentions;
      delete c.mention; // l'ancien champ unique est remplacé par la liste
    }
    c = nettoyerCustom(c);
    if (c.mention && /^\d+$/.test(c.mention) && !roleValide(guild, c.mention)) return { code: 400, body: { error: 'invalid', reason: 'Rôle à mentionner introuvable.' } };
    for (const n of lies) { if (Object.keys(c).length) n.custom = { ...c }; else delete n.custom; }
  }
  if (body.categories && f.key === 'ytNotifs') {
    const cat = body.categories;
    const voulu = { videos: cat.videos !== false, shorts: cat.shorts !== false, directs: !!cat.directs };
    if (!voulu.videos && !voulu.shorts && !voulu.directs) return { code: 400, body: { error: 'invalid', reason: 'Choisissez au moins une catégorie.' } };
    let video = lies.find(n => n.type !== 'live');
    let live = lies.find(n => n.type === 'live');
    const ref = video || live;
    const g = ref.group || ref.id;
    ref.group = g;
    if (voulu.videos || voulu.shorts) {
      if (!video) {
        video = { id: crypto.randomBytes(5).toString('hex'), group: g, channelId: ref.channelId, url: ref.url, ytChannelId: ref.ytChannelId, channelName: ref.channelName, type: 'video', lastVideoId: '', lastLiveId: '' };
        if (ref.custom) video.custom = { ...ref.custom };
        if (ref.enabled === false) video.enabled = false;
        await resynchroniser('ytNotifs', video);
        f.arr.push(video);
      }
      video.group = g;
      video.categories = { videos: voulu.videos, shorts: voulu.shorts };
    } else if (video) {
      f.arr.splice(f.arr.indexOf(video), 1);
    }
    if (voulu.directs) {
      if (!live) {
        live = { id: crypto.randomBytes(5).toString('hex'), group: g, channelId: ref.channelId, url: ref.url, ytChannelId: ref.ytChannelId, channelName: ref.channelName, type: 'live', lastVideoId: '', lastLiveId: '' };
        if (ref.custom) live.custom = { ...ref.custom };
        if (ref.enabled === false) live.enabled = false;
        f.arr.push(live);
      }
      live.group = g;
    } else if (live) {
      f.arr.splice(f.arr.indexOf(live), 1);
    }
  }
  if (body.enabled !== undefined) {
    const on = !!body.enabled;
    for (const n of membres(f)) {
      if (on && n.enabled === false) await resynchroniser(f.key, n);
      if (on) delete n.enabled; else n.enabled = false;
    }
  }
  persist(f.key);
  return { code: 200, body: { ok: true, items: lister(guild.id) } };
}

function retirer(guild, body) {
  const f = trouver(guild.id, String(body.id || ''));
  if (!f) return { code: 404, body: { error: 'not_found' } };
  for (const n of membres(f)) f.arr.splice(f.arr.indexOf(n), 1);
  persist(f.key);
  return { code: 200, body: { ok: true, items: lister(guild.id) } };
}

async function handle({ guild, method, body, premium }) {
  if (method === 'GET') {
    let max = null;
    try {
      const c = require('./constants');
      const m = premium ? c.MAX_NOTIFICATIONS_PREMIUM : c.MAX_NOTIFICATIONS_GRATUIT;
      if (Number.isFinite(m)) max = m;
    } catch { /* pas de quota défini */ }
    return { code: 200, body: { items: lister(guild.id), max, premium: !!premium } };
  }
  if (method !== 'POST') return { code: 405, body: { error: 'method' } };
  if (body.action === 'add') {
    let max = null;
    try {
      const c = require('./constants');
      const m = premium ? c.MAX_NOTIFICATIONS_PREMIUM : c.MAX_NOTIFICATIONS_GRATUIT;
      if (Number.isFinite(m)) max = m;
    } catch { /* pas de quota défini */ }
    if (max !== null && new Set(lister(guild.id).map(i => i.group)).size >= max) {
      return { code: 403, body: { error: 'invalid', reason: `Limite de ${max} notification(s) atteinte${premium ? '' : ' (le Premium en offre davantage)'}.` } };
    }
    return ajouter(guild, body);
  }
  if (body.action === 'update') return modifier(guild, body);
  if (body.action === 'remove') return retirer(guild, body);
  return { code: 400, body: { error: 'invalid', reason: 'Action inconnue.' } };
}

module.exports = { handle, lister, PLATEFORMES };