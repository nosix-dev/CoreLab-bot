'use strict';
/**
 * Notifications « réseaux » de CoreLab : Kick (live), Bluesky, Reddit, GitHub (releases) et flux RSS libre.
 *
 * Données : store.socialNotifs[guildId] = [ entrée, ... ] (fichier social_notifs.json).
 * Chaque entrée : { id, type, url, channelId, target, name, ...état, enabled?, custom? }
 *   type = 'kick' | 'bluesky' | 'reddit' | 'github' | 'rss'
 *
 * Variables d'environnement (toutes facultatives) :
 *   KICK_CLIENT_ID / KICK_CLIENT_SECRET   API officielle Kick (https://dev.kick.com), sinon repli sur l'API publique
 *   GITHUB_TOKEN                          relève la limite de requêtes GitHub (60/h -> 5000/h)
 *   REDDIT_USER_AGENT                     User-Agent envoyé à Reddit
 *   KICK_INTERVAL_MS (60 s) · BLUESKY_INTERVAL_MS (2 min) · REDDIT_INTERVAL_MS (5 min)
 *   RSS_INTERVAL_MS (10 min) · GITHUB_INTERVAL_MS (15 min)
 */
const dns = require('dns').promises;
const net = require('net');
const Parser = require('rss-parser');
const {
  EmbedBuilder,
  ButtonBuilder,
  ActionRowBuilder,
  ButtonStyle
} = require('discord.js');
const { actif, personnaliser } = require('../core/notifCustom');
const { store, persist } = require('../core/data');
const { toCV2Payload } = require('../core/componentsV2');
const { alreadyPosted } = require('../core/alreadyPosted');

const KEY = 'socialNotifs';
const UA = process.env.REDDIT_USER_AGENT || 'web:CoreLab-Bot:1.0 (notifications Discord)';
const MAX_ANCIEN_MS = 3 * 24 * 60 * 60 * 1000; // on ne poste jamais un contenu vieux de plus de 3 jours
const MAX_PAR_PASSAGE = 3; // au plus 3 nouveaux contenus par source et par passage (anti-flood)

const PLATEFORMES = {
  kick:    { label: 'Kick',            emoji: '🟢', color: 0x53FC18, interval: Number(process.env.KICK_INTERVAL_MS) || 60000 },
  bluesky: { label: 'Bluesky',         emoji: '🦋', color: 0x1185FE, interval: Number(process.env.BLUESKY_INTERVAL_MS) || 120000 },
  reddit:  { label: 'Reddit',          emoji: '👽', color: 0xFF4500, interval: Number(process.env.REDDIT_INTERVAL_MS) || 300000 },
  github:  { label: 'GitHub',          emoji: '🚀', color: 0x2DA44E, interval: Number(process.env.GITHUB_INTERVAL_MS) || 900000 },
  rss:     { label: 'RSS',             emoji: '📰', color: 0xF26522, interval: Number(process.env.RSS_INTERVAL_MS) || 600000 }
};
const TYPES = Object.keys(PLATEFORMES);
const estSocial = p => TYPES.includes(p);

// ────────────────────────────────────────────────
// Utilitaires
// ────────────────────────────────────────────────
const clip = (s, n) => {
  const t = String(s ?? '').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

/** Adresses non publiques refusées (le flux RSS est une URL saisie par un membre : protection SSRF). */
function ipPrivee(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    if (l.startsWith('fe80') || l.startsWith('fc') || l.startsWith('fd')) return true;
    const m = l.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return m ? ipPrivee(m[1]) : false;
  }
  return true;
}

async function verifierUrlPublique(raw) {
  const url = new URL(raw);
  if (!/^https?:$/.test(url.protocol)) throw new Error('Protocole non autorisé');
  if (url.port && !['80', '443'].includes(url.port)) throw new Error('Port non autorisé');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (ipPrivee(host)) throw new Error('Adresse non autorisée');
    return;
  }
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('Adresse non autorisée');
  const adresses = await dns.lookup(host, { all: true });
  if (!adresses.length || adresses.some(a => ipPrivee(a.address))) throw new Error('Adresse non autorisée');
}

async function lireLimite(res, max) {
  if (!res.body || typeof res.body.getReader !== 'function') return await res.text();
  const reader = res.body.getReader();
  const morceaux = [];
  let taille = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    taille += value.length;
    if (taille > max) {
      try { await reader.cancel(); } catch { /* ignoré */ }
      throw new Error('Réponse trop volumineuse');
    }
    morceaux.push(value);
  }
  return Buffer.concat(morceaux).toString('utf8');
}

/** GET/POST avec délai, taille maximale et (option safe) vérification de chaque redirection. Ne lève jamais d'erreur réseau. */
async function http(url, { headers = {}, method = 'GET', body, timeout = 15000, maxBytes = 2_000_000, safe = false } = {}) {
  try {
    let courante = url;
    for (let saut = 0; saut <= 3; saut++) {
      if (safe) await verifierUrlPublique(courante);
      const res = await fetch(courante, {
        method,
        body,
        headers: { 'User-Agent': UA, ...headers },
        redirect: safe ? 'manual' : 'follow',
        signal: AbortSignal.timeout(timeout)
      });
      if (safe && [301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location');
        if (!loc) return { ok: false, status: res.status, text: '' };
        courante = new URL(loc, courante).toString();
        continue;
      }
      const text = await lireLimite(res, maxBytes);
      return { ok: res.ok, status: res.status, text, headers: res.headers };
    }
    return { ok: false, status: 310, text: '' };
  } catch (e) {
    return { ok: false, status: 0, text: '', error: e.message };
  }
}

function json(r) {
  try { return JSON.parse(r.text); } catch { return null; }
}

// ────────────────────────────────────────────────
// KICK (live)
// ────────────────────────────────────────────────
let kickToken = { value: null, exp: 0 };
async function kickAppToken() {
  const id = process.env.KICK_CLIENT_ID;
  const secret = process.env.KICK_CLIENT_SECRET;
  if (!id || !secret) return null;
  if (kickToken.value && Date.now() < kickToken.exp - 60000) return kickToken.value;
  const r = await http('https://id.kick.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }).toString()
  });
  const j = r.ok ? json(r) : null;
  if (!j?.access_token) {
    console.error(`[Kick] Impossible d'obtenir un jeton (HTTP ${r.status}) : vérifie KICK_CLIENT_ID / KICK_CLIENT_SECRET.`);
    return null;
  }
  kickToken = { value: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return kickToken.value;
}

/** Renvoie { slug, name, live, liveId, title, game, viewers, thumb, avatar } · { notFound: true } · null (erreur temporaire). */
async function fetchKickChannel(slug) {
  const token = await kickAppToken().catch(() => null);
  if (token) {
    const r = await http(`https://api.kick.com/public/v1/channels?slug=${encodeURIComponent(slug)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
    });
    if (r.ok) {
      const j = json(r);
      const c = Array.isArray(j?.data) ? j.data[0] : j?.data;
      if (c) {
        return {
          slug: c.slug || slug,
          name: c.slug || slug,
          live: !!c.stream?.is_live,
          liveId: String(c.stream?.start_time || ''),
          title: c.stream_title || '',
          game: c.category?.name || '',
          viewers: Number(c.stream?.viewer_count) || 0,
          thumb: c.stream?.thumbnail || null,
          avatar: null
        };
      }
      if (Array.isArray(j?.data)) return { notFound: true };
    } else if (r.status === 401) {
      kickToken = { value: null, exp: 0 };
    }
  }
  // Repli : API publique (peut être bloquée par Cloudflare selon l'hébergeur)
  const r = await http(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, { headers: { Accept: 'application/json' } });
  if (r.status === 404) return { notFound: true };
  if (!r.ok) return null;
  const j = json(r);
  if (!j) return null;
  const ls = j.livestream;
  return {
    slug: j.slug || slug,
    name: j.user?.username || slug,
    live: !!ls,
    liveId: ls ? String(ls.id ?? ls.created_at ?? '') : '',
    title: ls?.session_title || '',
    game: ls?.categories?.[0]?.name || '',
    viewers: Number(ls?.viewer_count) || 0,
    thumb: ls?.thumbnail?.url || ls?.thumbnail?.src || null,
    avatar: j.user?.profile_pic || null
  };
}

function resoudreKickSlug(input) {
  const m = String(input || '').trim().match(/^(?:https?:\/\/)?(?:www\.)?(?:kick\.com\/)?@?([a-zA-Z0-9_-]{2,25})(?:[\/?#].*)?$/i);
  return m ? m[1].toLowerCase() : null;
}

// ────────────────────────────────────────────────
// BLUESKY
// ────────────────────────────────────────────────
const BSKY = 'https://public.api.bsky.app/xrpc';

function resoudreBlueskyActor(input) {
  let s = String(input || '').trim();
  const m = s.match(/bsky\.app\/profile\/([^/?#\s]+)/i);
  if (m) s = m[1];
  s = s.replace(/^@/, '');
  if (/^did:[a-z]+:[A-Za-z0-9._:%-]+$/.test(s)) return s;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s)) return s.toLowerCase();
  return null;
}

async function fetchBlueskyProfile(actor) {
  const r = await http(`${BSKY}/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`, { headers: { Accept: 'application/json' } });
  if (!r.ok) return null;
  return json(r);
}

async function fetchBluesky(entry) {
  const actor = entry.did || entry.target;
  const r = await http(`${BSKY}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&limit=15&filter=posts_no_replies`, { headers: { Accept: 'application/json' } });
  if (!r.ok) return null;
  const j = json(r);
  if (!j || !Array.isArray(j.feed)) return null;
  const items = [];
  for (const it of j.feed) {
    if (it.reason) continue; // reposts et post épinglé : ignorés
    const p = it.post;
    if (!p?.uri || !p.record) continue;
    const media = p.embed?.media || p.embed;
    const rkey = p.uri.split('/').pop();
    const handle = p.author?.handle || entry.target;
    items.push({
      id: p.uri,
      title: '',
      text: String(p.record.text || ''),
      url: `https://bsky.app/profile/${handle}/post/${rkey}`,
      author: p.author?.displayName || handle,
      handle,
      avatar: p.author?.avatar || null,
      image: media?.images?.[0]?.fullsize || media?.thumbnail || media?.external?.thumb || null,
      publishedAt: Date.parse(p.record.createdAt || p.indexedAt) || null
    });
  }
  return items.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
}

// ────────────────────────────────────────────────
// REDDIT
// ────────────────────────────────────────────────
function resoudreReddit(input) {
  const s = String(input || '').trim();
  let m = s.match(/reddit\.com\/(r|u|user)\/([A-Za-z0-9_-]{2,30})/i) || s.match(/^\/?(r|u|user)\/([A-Za-z0-9_-]{2,30})\/?$/i);
  if (m) return `${m[1].toLowerCase() === 'r' ? 'r' : 'u'}/${m[2]}`;
  if (/^[A-Za-z0-9_]{2,21}$/.test(s)) return `r/${s}`;
  return null;
}

function cheminReddit(target, ext) {
  const [kind, name] = target.split('/');
  return kind === 'r' ? `/r/${name}/new.${ext}` : `/user/${name}/submitted.${ext}`;
}

async function fetchReddit(entry) {
  const r = await http(`https://www.reddit.com${cheminReddit(entry.target, 'json')}?limit=15&raw_json=1`, { headers: { Accept: 'application/json' } });
  if (r.ok) {
    const j = json(r);
    const enfants = j?.data?.children;
    if (Array.isArray(enfants)) {
      const items = [];
      for (const c of enfants) {
        const d = c?.data;
        if (!d?.name || d.stickied) continue;
        const direct = /\.(png|jpe?g|gif|webp)(\?|$)/i.test(d.url || '') ? d.url : null;
        items.push({
          id: d.name,
          title: d.title || '',
          text: d.selftext || '',
          url: `https://www.reddit.com${d.permalink}`,
          author: d.author || '',
          sub: d.subreddit_name_prefixed || entry.target,
          flair: d.link_flair_text || '',
          nsfw: !!d.over_18,
          image: direct || d.preview?.images?.[0]?.source?.url || null,
          publishedAt: d.created_utc ? Number(d.created_utc) * 1000 : null
        });
      }
      return items.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
    }
  }
  // Repli : flux Atom (Reddit bloque parfois le JSON depuis les hébergeurs)
  const rss = await http(`https://www.reddit.com${cheminReddit(entry.target, 'rss')}?limit=15`, { headers: { Accept: 'application/atom+xml, application/xml' } });
  if (!rss.ok) return r.status === 404 ? [] : null;
  try {
    const feed = await new Parser().parseString(rss.text);
    return (feed.items || []).map(i => ({
      id: String(i.id || i.guid || i.link || ''),
      title: i.title || '',
      text: '',
      url: i.link || '',
      author: String(i.author || '').replace(/^\/?u\//, ''),
      sub: entry.target,
      flair: '',
      nsfw: false,
      image: null,
      publishedAt: Date.parse(i.isoDate || i.pubDate) || null
    })).filter(i => i.id && i.url).sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
  } catch {
    return null;
  }
}

// ────────────────────────────────────────────────
// GITHUB (releases)
// ────────────────────────────────────────────────
function resoudreGithub(input) {
  const s = String(input || '').trim();
  let m;
  if (/:\/\//.test(s) || /^(www\.)?github\.com\//i.test(s)) {
    m = s.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[\/?#].*)?$/i);
  } else {
    m = s.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  }
  return m ? `${m[1]}/${m[2]}` : null;
}

function enteteGithub() {
  const h = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.GITHUB_TOKEN) h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return h;
}

async function fetchGithub(entry) {
  const r = await http(`https://api.github.com/repos/${entry.target}/releases?per_page=8`, { headers: enteteGithub() });
  if (!r.ok) {
    if (r.status === 403 || r.status === 429) console.warn('[GitHub] Limite de requêtes atteinte (ajoute GITHUB_TOKEN pour l\'augmenter).');
    return null;
  }
  const j = json(r);
  if (!Array.isArray(j)) return null;
  return j.filter(x => x && !x.draft).map(x => ({
    id: String(x.id),
    title: x.name || x.tag_name || '',
    tag: x.tag_name || '',
    text: String(x.body || ''),
    url: x.html_url,
    author: x.author?.login || '',
    avatar: x.author?.avatar_url || null,
    prerelease: !!x.prerelease,
    publishedAt: Date.parse(x.published_at || x.created_at) || null
  })).sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
}

// ────────────────────────────────────────────────
// RSS libre
// ────────────────────────────────────────────────
const rssParser = new Parser({
  customFields: { item: [['media:thumbnail', 'mediaThumb'], ['media:content', 'mediaContent']] }
});

function normaliserUrlRss(input) {
  let s = String(input || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) {
    if (!/^[^\s/]+\.[^\s/]+/.test(s)) return null;
    s = 'https://' + s;
  }
  try { return new URL(s).toString(); } catch { return null; }
}

function imageRss(i) {
  if (i.enclosure?.url && /^image\//i.test(i.enclosure.type || 'image/')) return i.enclosure.url;
  const media = i.mediaThumb?.$?.url || i.mediaContent?.$?.url;
  if (media) return media;
  const html = i['content:encoded'] || i.content || '';
  const m = String(html).match(/<img[^>]+src=["']([^"']+)["']/i);
  return m && /^https?:\/\//i.test(m[1]) ? m[1] : null;
}

async function lireFluxRss(url) {
  const r = await http(url, { safe: true, timeout: 20000, headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' } });
  if (!r.ok) return { error: r.status ? `HTTP ${r.status}` : (r.error || 'inaccessible') };
  try {
    const feed = await rssParser.parseString(r.text);
    const items = (feed.items || []).map(i => ({
      id: String(i.guid || i.id || i.link || i.title || ''),
      title: i.title || '',
      text: i.contentSnippet || String(i.content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '),
      url: i.link || '',
      image: imageRss(i),
      publishedAt: Date.parse(i.isoDate || i.pubDate) || null
    })).filter(i => i.id && i.url);
    items.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
    return { title: feed.title || '', items };
  } catch {
    return { error: 'ce lien n\'est pas un flux RSS/Atom valide' };
  }
}

async function fetchRss(entry) {
  const f = await lireFluxRss(entry.target);
  return f.error ? null : f.items;
}

const FETCHERS = { bluesky: fetchBluesky, reddit: fetchReddit, github: fetchGithub, rss: fetchRss };

// ────────────────────────────────────────────────
// Ajout d'un suivi (partagé entre /notification et le dashboard)
//   -> { error } ou { entry: { type, target, name, ... } }
// ────────────────────────────────────────────────
async function resoudre(platform, input) {
  const saisie = String(input || '').trim();
  const graine = items => ({ seeded: !!items, seen: (items || []).map(i => i.id).slice(0, 60) });

  if (platform === 'kick') {
    const slug = resoudreKickSlug(saisie);
    if (!slug) return { error: 'Chaîne Kick invalide. Formats acceptés : `https://kick.com/pseudo` ou `pseudo`.' };
    const c = await fetchKickChannel(slug);
    if (c?.notFound) return { error: 'Chaîne Kick introuvable.' };
    if (!c) return { error: 'Impossible de joindre Kick pour le moment. Réessaie dans quelques minutes (ou configure `KICK_CLIENT_ID` / `KICK_CLIENT_SECRET`).' };
    return { entry: { type: 'kick', target: c.slug, name: c.name, wasLive: c.live, lastLiveId: c.live ? c.liveId : '', offline: 0 } };
  }

  if (platform === 'bluesky') {
    const actor = resoudreBlueskyActor(saisie);
    if (!actor) return { error: 'Compte Bluesky invalide. Formats acceptés : `pseudo.bsky.social`, `@pseudo.bsky.social` ou `https://bsky.app/profile/pseudo.bsky.social`.' };
    const p = await fetchBlueskyProfile(actor);
    if (!p?.did) return { error: 'Compte Bluesky introuvable.' };
    const entry = { type: 'bluesky', target: p.handle || actor, did: p.did, name: p.displayName || p.handle || actor };
    Object.assign(entry, graine(await fetchBluesky(entry)));
    return { entry };
  }

  if (platform === 'reddit') {
    const target = resoudreReddit(saisie);
    if (!target) return { error: 'Source Reddit invalide. Formats acceptés : `r/subreddit`, `u/utilisateur` ou une URL reddit.com.' };
    const entry = { type: 'reddit', target, name: target };
    const items = await fetchReddit(entry);
    if (items === null) return { error: 'Impossible de lire Reddit pour le moment (subreddit privé, banni ou inexistant ?).' };
    Object.assign(entry, graine(items));
    return { entry };
  }

  if (platform === 'github') {
    const target = resoudreGithub(saisie);
    if (!target) return { error: 'Dépôt GitHub invalide. Formats acceptés : `proprietaire/depot` ou `https://github.com/proprietaire/depot`.' };
    const repo = await http(`https://api.github.com/repos/${target}`, { headers: enteteGithub() });
    if (repo.status === 404) return { error: 'Dépôt GitHub introuvable (ou privé).' };
    if (!repo.ok) return { error: 'Impossible de joindre GitHub pour le moment (limite de requêtes ?). Réessaie plus tard.' };
    const nom = json(repo)?.full_name || target;
    const entry = { type: 'github', target: nom, name: nom };
    Object.assign(entry, graine(await fetchGithub(entry)));
    return { entry };
  }

  if (platform === 'rss') {
    const url = normaliserUrlRss(saisie);
    if (!url) return { error: 'URL de flux invalide. Exemple : `https://exemple.com/feed.xml`.' };
    const f = await lireFluxRss(url);
    if (f.error) return { error: `Flux illisible (${f.error}). Colle l'URL directe du flux RSS/Atom.` };
    let hote = url;
    try { hote = new URL(url).hostname; } catch { /* garde l'URL */ }
    const entry = { type: 'rss', target: url, name: clip(f.title || hote, 80), ...graine(f.items) };
    return { entry };
  }

  return { error: 'Plateforme inconnue.' };
}

/** Nom affiché dans les listes (/notification liste, dashboard). */
const nomDe = e => e.name || e.target || e.url || '?';

// ────────────────────────────────────────────────
// Messages
// ────────────────────────────────────────────────
function bouton(label, url) {
  return new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel(label).setURL(url).setStyle(ButtonStyle.Link));
}

function construireItem(entry, item) {
  const pf = PLATEFORMES[entry.type];
  const embed = new EmbedBuilder().setColor(pf.color).setTimestamp(item.publishedAt || Date.now());
  let content;
  let row;
  let vars;

  if (entry.type === 'bluesky') {
    embed.setAuthor({ name: clip(`${item.author} (@${item.handle})`, 256), iconURL: item.avatar || undefined, url: `https://bsky.app/profile/${item.handle}` })
      .setDescription(clip(item.text, 3500) || '*(post sans texte)*')
      .setFooter({ text: 'Bluesky • Nouveau post' });
    if (item.image) embed.setImage(item.image);
    content = `🦋 **Nouveau post de ${item.author} sur Bluesky !**`;
    row = bouton('🦋 Voir le post', item.url);
    vars = { auteur: item.author, titre: clip(item.text, 200), url: item.url, plateforme: 'Bluesky' };
  } else if (entry.type === 'reddit') {
    const bas = [`**${item.sub}**`, item.author ? `par u/${item.author}` : '', item.flair ? `🏷️ ${item.flair}` : ''].filter(Boolean).join(' • ');
    embed.setTitle(clip(item.title, 256) || 'Nouveau post Reddit').setURL(item.url)
      .setDescription(clip(`${bas}${item.text ? `\n\n${clip(item.text, 400)}` : ''}`, 3500))
      .setFooter({ text: `Reddit • ${item.sub}` });
    if (item.image && !item.nsfw) embed.setImage(item.image);
    content = `👽 **Nouveau post sur ${item.sub} !**`;
    row = bouton('👽 Voir le post', item.url);
    vars = { auteur: item.author ? `u/${item.author}` : item.sub, titre: item.title, url: item.url, plateforme: 'Reddit' };
  } else if (entry.type === 'github') {
    const nouveau = item.prerelease ? 'Nouvelle pré-release' : 'Nouvelle release';
    embed.setTitle(clip(`${entry.target} — ${item.title || item.tag}`, 256)).setURL(item.url)
      .setDescription(clip(item.text.replace(/\r\n/g, '\n'), 1500) || '*Pas de notes de version.*')
      .setFooter({ text: item.prerelease ? 'GitHub • Pré-release' : 'GitHub • Release' });
    if (item.avatar) embed.setThumbnail(item.avatar);
    content = `🚀 **${nouveau} de ${entry.target} : ${item.tag || item.title} !**`;
    row = bouton('🚀 Voir la release', item.url);
    vars = { auteur: item.author || entry.target, titre: item.title || item.tag, url: item.url, plateforme: 'GitHub' };
  } else {
    embed.setTitle(clip(item.title, 256) || 'Nouvel article').setURL(item.url)
      .setDescription(clip(item.text, 400) || null)
      .setFooter({ text: `RSS • ${clip(entry.name, 100)}` });
    if (item.image) embed.setImage(item.image);
    content = `📰 **Nouvel article sur ${entry.name} !**`;
    row = bouton('📰 Lire l\'article', item.url);
    vars = { auteur: entry.name, titre: item.title, url: item.url, plateforme: 'RSS' };
  }
  return personnaliser(entry, { content, embeds: [embed], components: [row] }, vars);
}

function construireKick(entry, c) {
  const url = `https://kick.com/${c.slug}`;
  const embed = new EmbedBuilder()
    .setColor(PLATEFORMES.kick.color)
    .setTitle(clip(c.title, 256) || 'En live sur Kick')
    .setURL(url)
    .setDescription(`**${c.name}** est en live sur Kick !`)
    .setFooter({ text: 'Kick • En direct' })
    .setTimestamp();
  const champs = [];
  if (c.game) champs.push({ name: 'Catégorie', value: clip(c.game, 100), inline: true });
  if (c.viewers) champs.push({ name: 'Spectateurs', value: String(c.viewers), inline: true });
  if (champs.length) embed.addFields(champs);
  if (c.thumb) embed.setImage(`${c.thumb}${c.thumb.includes('?') ? '&' : '?'}t=${Date.now()}`);
  if (c.avatar) embed.setThumbnail(c.avatar);
  return personnaliser(entry, {
    content: `🟢 **${c.name} est en live sur Kick !**`,
    embeds: [embed],
    components: [bouton('🟢 Regarder le live', url)]
  }, { auteur: c.name, titre: c.title || '', url, plateforme: 'Kick', viewers: c.viewers });
}

// ────────────────────────────────────────────────
// Boucles de vérification
// ────────────────────────────────────────────────
const enCours = new Set();
const demarres = new Set();

async function traiterKick(entry, guild, cache) {
  if (!cache.has(entry.target)) cache.set(entry.target, fetchKickChannel(entry.target).catch(() => null));
  const c = await cache.get(entry.target);
  if (!c || c.notFound) return false;
  let change = false;
  if (c.name && entry.name !== c.name) { entry.name = c.name; change = true; }
  if (c.live) {
    entry.offline = 0;
    const dejaNotifie = entry.wasLive && (!c.liveId || !entry.lastLiveId || entry.lastLiveId === c.liveId);
    if (dejaNotifie) {
      if (!entry.lastLiveId && c.liveId) { entry.lastLiveId = c.liveId; return true; }
      return change;
    }
    const salon = guild.channels.cache.get(entry.channelId);
    if (!salon?.isTextBased?.()) return change;
    entry.wasLive = true;
    entry.lastLiveId = c.liveId;
    persist(KEY);
    await salon.send(toCV2Payload(construireKick(entry, c)));
    return true;
  }
  // Hors ligne : 2 passages consécutifs avant de réarmer (l'API peut clignoter)
  if (entry.wasLive) {
    entry.offline = (entry.offline || 0) + 1;
    if (entry.offline >= 2) { entry.wasLive = false; entry.offline = 0; }
    return true;
  }
  return change;
}

async function traiterItems(entry, guild, cache) {
  const type = entry.type;
  const cle = `${type}:${entry.target}`;
  if (!cache.has(cle)) cache.set(cle, FETCHERS[type](entry).catch(() => null));
  const items = await cache.get(cle);
  require('../core/health').reportSocial(items !== null);
  if (!items || !items.length) return false;

  const vus = new Set(entry.seen || []);
  const ids = items.map(i => i.id);
  const recap = [...new Set([...ids, ...(entry.seen || [])])].slice(0, 60);

  // Premier passage (ou suivi sans état) : on mémorise l'existant sans rien poster
  if (!entry.seeded) {
    entry.seeded = true;
    entry.seen = recap;
    return true;
  }
  const nouveaux = items.filter(i => !vus.has(i.id));
  if (!nouveaux.length) return false;

  entry.seen = recap;
  persist(KEY);

  const salon = guild.channels.cache.get(entry.channelId);
  if (!salon?.isTextBased?.()) return true;
  const aPoster = nouveaux
    .filter(i => !i.publishedAt || Date.now() - i.publishedAt < MAX_ANCIEN_MS)
    .slice(0, MAX_PAR_PASSAGE)
    .reverse(); // du plus ancien au plus récent
  for (const item of aPoster) {
    if (item.nsfw && !salon.nsfw) continue;
    if (await alreadyPosted(salon, [item.url]).catch(() => false)) continue;
    await salon.send(toCV2Payload(construireItem(entry, item)));
  }
  return true;
}

async function runCheck(client, type) {
  const cache = new Map();
  for (const [guildId, bucket] of Object.entries(store[KEY] || {})) {
    if (!Array.isArray(bucket) || !bucket.length) continue;
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    let change = false;
    for (const entry of bucket) {
      if (!entry || entry.type !== type || !entry.channelId || !actif(entry)) continue;
      try {
        const modifie = type === 'kick' ? await traiterKick(entry, guild, cache) : await traiterItems(entry, guild, cache);
        change = modifie || change;
      } catch (e) {
        console.error(`[${PLATEFORMES[type].label}] Erreur check pour ${entry.target}:`, e.message);
      }
    }
    if (change) persist(KEY);
  }
}

async function checkSocial(client, type) {
  if (enCours.has(type)) return;
  enCours.add(type);
  try {
    await runCheck(client, type);
  } finally {
    enCours.delete(type);
  }
}

// ────────────────────────────────────────────────
// Blogs (blogNotifs) : on part de l'adresse du site et on trouve son flux tout seul
// ────────────────────────────────────────────────
const BLOG_KEY = 'blogNotifs';
const CHEMINS_FLUX = ['feed', 'feed.xml', 'rss.xml', 'atom.xml', 'rss', 'index.xml'];

async function trouverFlux(adresse) {
  const depart = normaliserUrlRss(adresse);
  if (!depart) return null;
  const direct = await lireFluxRss(depart);
  if (!direct.error) return { url: depart, ...direct };
  const page = await http(depart, { safe: true, timeout: 20000 });
  if (!page.ok) return null;
  const annonces = (page.text.match(/<link\b[^>]*>/gi) || [])
    .filter(t => /type\s*=\s*["']?application\/(rss|atom)\+xml/i.test(t))
    .map(t => { const m = t.match(/href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i); return m && (m[1] || m[2] || m[3]); })
    .filter(Boolean)
    .map(h => h.replace(/&amp;/g, '&'));
  const dossier = depart.replace(/[?#].*$/, '').replace(/\/?$/, '/');
  const essais = [...annonces.slice(0, 3).map(h => [h, depart]), ...CHEMINS_FLUX.map(c => [c, dossier])];
  for (const [chemin, base] of essais) {
    let url;
    try { url = new URL(chemin, base).toString(); } catch { continue; }
    const f = await lireFluxRss(url);
    if (!f.error) return { url, ...f };
  }
  return null;
}

async function checkBlogs(client) {
  if (enCours.has('blog')) return;
  enCours.add('blog');
  try {
    const cache = new Map();
    for (const [guildId, bucket] of Object.entries(store[BLOG_KEY] || {})) {
      if (!Array.isArray(bucket)) continue;
      const guild = client.guilds.cache.get(guildId);
      if (!guild) continue;
      for (const entry of bucket) {
        if (!entry || !entry.url || !entry.channelId || !actif(entry)) continue;
        try {
          let change = false;
          if (!entry.target) {
            const f = await trouverFlux(entry.feedUrl || entry.url);
            if (!f) continue;
            Object.assign(entry, { type: 'rss', target: f.url, name: entry.name || clip(f.title || new URL(f.url).hostname, 80) });
            change = true;
          }
          change = (await traiterItems(entry, guild, cache)) || change;
          if (change) persist(BLOG_KEY);
        } catch (e) {
          console.error(`[Blog] Erreur check pour ${entry.url}:`, e.message);
        }
      }
    }
  } finally {
    enCours.delete('blog');
  }
}

function startSocialCheckers(client) {
  if (!demarres.has('blog')) {
    demarres.add('blog');
    const tickBlog = () => {
      if (client.isReady()) checkBlogs(client).catch(e => console.error('[Blog] Erreur boucle:', e.message));
    };
    setInterval(tickBlog, PLATEFORMES.rss.interval);
    setTimeout(tickBlog, 20000);
  }
  TYPES.forEach((type, i) => {
    if (demarres.has(type)) return;
    demarres.add(type);
    const tick = () => {
      if (!client.isReady()) return;
      checkSocial(client, type).catch(e => console.error(`[${PLATEFORMES[type].label}] Erreur boucle:`, e.message));
    };
    setInterval(tick, PLATEFORMES[type].interval);
    setTimeout(tick, 30000 + i * 7000); // départs décalés
  });
}

/** Quand une notification reprend après une pause : on se cale sur l'existant pour ne rien poster d'ancien. */
async function resynchroniser(entry) {
  try {
    if (entry.type === 'kick') {
      const c = await fetchKickChannel(entry.target);
      if (c && !c.notFound) { entry.wasLive = c.live; entry.lastLiveId = c.live ? c.liveId : ''; entry.offline = 0; }
    } else if (FETCHERS[entry.type]) {
      const items = await FETCHERS[entry.type](entry);
      if (items) { entry.seeded = true; entry.seen = items.map(i => i.id).slice(0, 60); }
    }
  } catch { /* on garde l'état précédent */ }
}

module.exports = {
  PLATEFORMES,
  TYPES,
  estSocial,
  resoudre,
  nomDe,
  resynchroniser,
  startSocialCheckers,
  checkSocial,
  checkBlogs,
  trouverFlux
};