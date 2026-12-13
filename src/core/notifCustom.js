'use strict';
/**
 * Personnalisation des notifications (YouTube, Twitch, TikTok, Instagram, Medal, Blog).
 * Chaque entrée suivie peut avoir :
 *   enabled : false  → la notification est en pause (absent = actif)
 *   custom  : { content, title, description, color, footer, showImage, showThumb,
 *               button, buttonLabel, mention, mentions[], embed }
 *   embed    : false → message texte seul (sans embed ni bouton) ; absent/true → embed complet
 *   mentions : liste de rôles (ids, 'everyone', 'here') à mentionner ; {ping.roles} place les mentions dans le message
 * Variables utilisables dans les textes : {auteur} {titre} {url} {plateforme} (+ {viewers} {abonnes} sur Twitch)
 * Alias « pointés » : {video.author} {video.title} {video.url} · {stream.*} · {post.*} · {article.*} · {channel.*}
 */
const { EmbedBuilder } = require('discord.js');

const LIMITES = { content: 2000, title: 256, description: 1500, footer: 200, buttonLabel: 80 };
const HEX = /^#[0-9a-f]{6}$/i;

const actif = entry => !entry || entry.enabled !== false;

function remplir(modele, vars) {
  return String(modele).replace(/\{([\w.]+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
}

const PREFIXES = ['video', 'stream', 'post', 'article', 'channel'];

/** Ajoute les alias {video.author}, {stream.title}, {post.url}… aux variables de base. */
function avecAlias(vars = {}) {
  const v = { ...vars };
  for (const p of PREFIXES) {
    if (vars.auteur !== undefined) v[`${p}.author`] = vars.auteur;
    if (vars.titre !== undefined) v[`${p}.title`] = vars.titre;
    if (vars.url !== undefined) v[`${p}.url`] = vars.url;
  }
  if (vars.viewers !== undefined) v['stream.viewers'] = vars.viewers;
  if (vars.abonnes !== undefined) v['stream.followers'] = vars.abonnes;
  return v;
}

const estId = x => typeof x === 'string' && (x === 'everyone' || x === 'here' || /^\d{15,25}$/.test(x));
const pingDe = x => (x === 'everyone' ? '@everyone' : x === 'here' ? '@here' : `<@&${x}>`);

/** Liste des mentions d'une entrée (ancien champ `mention` + nouveau `mentions[]`), sans doublon. */
function mentionsDe(c) {
  const l = [];
  if (c && estId(c.mention)) l.push(c.mention);
  if (c && Array.isArray(c.mentions)) for (const x of c.mentions) if (estId(x) && !l.includes(x)) l.push(x);
  return l;
}

/** Nettoie un objet "custom" reçu du dashboard (valeurs inconnues ou trop longues ignorées). */
function nettoyerCustom(brut) {
  const c = {};
  if (!brut || typeof brut !== 'object') return c;
  for (const k of ['content', 'title', 'description', 'footer', 'buttonLabel']) {
    if (typeof brut[k] === 'string' && brut[k].trim()) c[k] = brut[k].trim().slice(0, LIMITES[k]);
  }
  if (typeof brut.color === 'string' && HEX.test(brut.color)) c.color = brut.color.toLowerCase();
  for (const k of ['showImage', 'showThumb', 'button']) {
    if (brut[k] === false) c[k] = false;
  }
  if (estId(brut.mention)) c.mention = brut.mention;
  if (Array.isArray(brut.mentions)) {
    const l = [...new Set(brut.mentions.filter(estId))].slice(0, 10);
    if (l.length) c.mentions = l;
  }
  if (typeof brut.embed === 'boolean') c.embed = brut.embed;
  return c;
}

/**
 * Applique la personnalisation d'une entrée à un payload { content, embeds, components }.
 * À appeler juste avant toCV2Payload() / channel.send().
 */
function personnaliser(entry, payload, vars = {}) {
  const c = entry && entry.custom;
  if (!c || typeof c !== 'object' || !Object.keys(c).length) return payload;
  const out = { ...payload };
  const v = avecAlias(vars);

  const pings = mentionsDe(c).map(pingDe).join(' ');
  v['ping.roles'] = pings;
  const modele = typeof c.content === 'string' && c.content ? c.content : null;
  let content = modele ? remplir(modele, v) : payload.content;
  // {ping.roles} placé par l'utilisateur : pas de mention ajoutée devant le message
  if (pings && !(modele && /\{ping\.roles\}/.test(modele))) content = content ? `${pings} ${content}` : pings;
  // Embed désactivé : message texte seul, on s'assure que le lien reste présent
  if (c.embed === false && vars.url && !String(content || '').includes(vars.url)) content = `${content || ''}\n${vars.url}`.trim();
  if (content !== undefined) out.content = String(content).slice(0, 2000);

  if (c.embed === false) {
    out.embeds = [];
    out.components = [];
    return out;
  }

  if (Array.isArray(payload.embeds) && payload.embeds[0]) {
    const base = payload.embeds[0];
    const e = new EmbedBuilder(typeof base.toJSON === 'function' ? base.toJSON() : base);
    if (c.title) e.setTitle(remplir(c.title, v).slice(0, 256));
    if (c.description) e.setDescription(remplir(c.description, v).slice(0, 4000));
    if (c.color && HEX.test(c.color)) e.setCustomColor(parseInt(c.color.slice(1), 16));
    if (c.footer) {
      const ancien = e.data.footer || {};
      e.setFooter({ text: remplir(c.footer, v).slice(0, 2048), iconURL: ancien.icon_url });
    }
    if (c.showImage === false) delete e.data.image;
    if (c.showThumb === false) delete e.data.thumbnail;
    out.embeds = [e, ...payload.embeds.slice(1)];
  }

  if (c.button === false) out.components = [];
  else if (c.buttonLabel && Array.isArray(payload.components)) {
    const premier = payload.components[0] && payload.components[0].components && payload.components[0].components[0];
    if (premier && typeof premier.setLabel === 'function') premier.setLabel(remplir(c.buttonLabel, v).slice(0, 80));
  }
  return out;
}

module.exports = { actif, personnaliser, nettoyerCustom, remplir, mentionsDe, LIMITES };
