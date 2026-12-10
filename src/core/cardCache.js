'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Cache des cartes image (canvas) — CoreLab 5.5.54
//
// 1) Cartes générées : chaque générateur listé dans GENERATEURS est enveloppé.
//    La clé = empreinte (SHA-1) de TOUS les arguments + langue du serveur.
//    Si les données changent (classement, stats, avatar…), la clé change :
//    le cache ne renvoie donc jamais une image périmée. Les mêmes données
//    redemandées (clics de boutons, panneaux réaffichés, /classement relancé)
//    renvoient le PNG déjà dessiné, sans redessiner.
//
// 2) Images distantes : fetch() est enveloppé pour les CDN d'images
//    (avatars Discord, cartes Pokémon, AniList…). Un même avatar n'est
//    téléchargé qu'une fois toutes les 30 min, au lieu d'une fois par carte.
//
// Chargé tôt dans index.js (avant les commandes), pour que les modules qui
// importent ces fonctions récupèrent la version mise en cache.
// ─────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');

// ── Réglages ─────────────────────────────────────────────────────────────
const CARTES_TTL_MS = 10 * 60 * 1000;      // durée de vie d'une carte en cache
const CARTES_MAX = 200;                    // nombre max de cartes gardées
const CARTES_MAX_OCTETS = 64 * 1024 * 1024; // 64 Mo max pour les cartes

const IMAGES_TTL_MS = 30 * 60 * 1000;      // durée de vie d'une image distante
const IMAGES_MAX = 400;
const IMAGES_MAX_OCTETS = 48 * 1024 * 1024;
const IMAGE_MAX_TAILLE = 8 * 1024 * 1024;  // au-delà, l'image n'est pas gardée
const HOTES_IMAGES = new Set([
  'cdn.discordapp.com',
  'media.discordapp.net',
  'images.pokemontcg.io',
  's4.anilist.co',
]);

// Générateurs mis en cache : [module, export, options]
// seauMs : la carte affiche l'heure / la date → la clé change à chaque intervalle.
const GENERATEURS = [
  ['../handlers/statsCardImage', 'generateStatsCard'],
  ['../handlers/activityCharts', 'lineChart'],
  ['../handlers/activityCharts', 'barChart'],
  ['../handlers/activityCharts', 'hbarChart'],
  ['../handlers/xpLeaderboardImage', 'generateXpLeaderboardImage', { seauMs: 60 * 1000 }],
  ['../handlers/leaderboardImage', 'generateLeaderboardImage'],
  ['../handlers/walletCardImage', 'generateWalletCardImage', { seauMs: 60 * 1000 }],
  ['./rankingCard', 'renderRankingCard'],
  ['./settingsCard', 'renderSettingsCard'],
  ['./protectCard', 'renderConfigCard'],
  ['./protectCard', 'renderCaptchaCard'],
];

// ── Petit cache LRU (Map = ordre d'insertion) ────────────────────────────
class Lru {
  constructor(max, maxOctets, ttl) {
    this.max = max; this.maxOctets = maxOctets; this.ttl = ttl;
    this.map = new Map(); this.octets = 0;
    this.hits = 0; this.misses = 0;
  }
  get(cle) {
    const e = this.map.get(cle);
    if (!e) { this.misses++; return null; }
    if (e.exp < Date.now()) { this.supprimer(cle); this.misses++; return null; }
    this.map.delete(cle); this.map.set(cle, e); // remonte en tête
    this.hits++;
    return e;
  }
  set(cle, valeur, taille, extra = {}) {
    if (taille > this.maxOctets) return;
    this.supprimer(cle);
    this.map.set(cle, { valeur, taille, exp: Date.now() + this.ttl, ...extra });
    this.octets += taille;
    while (this.map.size > this.max || this.octets > this.maxOctets) {
      const plusVieille = this.map.keys().next().value;
      if (plusVieille === undefined) break;
      this.supprimer(plusVieille);
    }
  }
  supprimer(cle) {
    const e = this.map.get(cle);
    if (!e) return;
    this.octets -= e.taille;
    this.map.delete(cle);
  }
  purgerExpirees() {
    const now = Date.now();
    for (const [cle, e] of this.map) if (e.exp < now) this.supprimer(cle);
  }
  stats() {
    return { entrees: this.map.size, octets: this.octets, hits: this.hits, misses: this.misses };
  }
}

const cartes = new Lru(CARTES_MAX, CARTES_MAX_OCTETS, CARTES_TTL_MS);
const images = new Lru(IMAGES_MAX, IMAGES_MAX_OCTETS, IMAGES_TTL_MS);
const cartesEnCours = new Map(); // clé → Promise (évite 2 rendus identiques en parallèle)
const imagesEnCours = new Map();

// ── Empreinte des arguments ──────────────────────────────────────────────
// Seules les données « simples » sont acceptées (objets, tableaux, texte,
// nombres, Buffer, Date). Un objet Discord (Guild, Member…) ou une fonction
// rend la carte non cacheable : elle est alors dessinée normalement.
class NonCacheable extends Error {}

function empreinte(valeurs) {
  const h = crypto.createHash('sha1');
  let noeuds = 0;
  const vus = new Set();
  const parcourir = (v, prof) => {
    if (++noeuds > 50000 || prof > 12) throw new NonCacheable();
    if (v === null) return h.update('n;');
    switch (typeof v) {
      case 'undefined': return h.update('u;');
      case 'boolean': return h.update(v ? 't;' : 'f;');
      case 'number': return h.update(`#${v};`);
      case 'bigint': return h.update(`b${v};`);
      case 'string': return h.update(`s${v.length}:`).update(v);
      case 'object': break;
      default: throw new NonCacheable();
    }
    if (Buffer.isBuffer(v)) return h.update(`B${v.length}:`).update(v);
    if (v instanceof Date) return h.update(`D${v.getTime()};`);
    if (vus.has(v)) throw new NonCacheable();
    vus.add(v);
    if (Array.isArray(v)) {
      h.update(`[${v.length}`);
      for (const x of v) parcourir(x, prof + 1);
      h.update(']');
    } else {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new NonCacheable();
      const cles = Object.keys(v).sort();
      h.update(`{${cles.length}`);
      for (const k of cles) { h.update(`k${k.length}:`).update(k); parcourir(v[k], prof + 1); }
      h.update('}');
    }
    vus.delete(v);
  };
  parcourir(valeurs, 0);
  return h.digest('hex');
}

// Langue : les textes des cartes sont traduits à la volée (autoLocale) selon le serveur.
function langueCourante(args) {
  try {
    const loc = require('./autoLocale');
    const ambiante = loc.ambientLanguage ? loc.ambientLanguage() : 'fr';
    const premier = args[0];
    const gid = premier && typeof premier === 'object' && !Array.isArray(premier) ? premier.guildId : null;
    const deLaCarte = gid && loc.languageOfGuild ? loc.languageOfGuild(gid) : '';
    return `${ambiante}|${deLaCarte}`;
  } catch {
    return 'fr|';
  }
}

function tailleDe(b) {
  return Buffer.isBuffer(b) ? b.length : 0;
}

// ── Enveloppe d'un générateur (synchrone ou asynchrone) ──────────────────
function memoriser(nom, fn, opts = {}) {
  if (typeof fn !== 'function' || fn.__corelabCache) return fn;
  let estAsync = fn.constructor?.name === 'AsyncFunction' ? true : null;

  const enveloppe = function (...args) {
    let cle;
    try {
      const seau = opts.seauMs ? Math.floor(Date.now() / opts.seauMs) : 0;
      cle = `${nom}|${langueCourante(args)}|${seau}|${empreinte(args)}`;
    } catch {
      return fn.apply(this, args); // arguments non cacheables → rendu normal
    }

    const trouve = cartes.get(cle);
    if (trouve) return estAsync ? Promise.resolve(trouve.valeur) : trouve.valeur;
    if (cartesEnCours.has(cle)) return cartesEnCours.get(cle);

    const res = fn.apply(this, args);
    if (res && typeof res.then === 'function') {
      estAsync = true;
      const p = res.then(buf => {
        if (Buffer.isBuffer(buf)) cartes.set(cle, buf, tailleDe(buf));
        return buf;
      }).finally(() => cartesEnCours.delete(cle));
      cartesEnCours.set(cle, p);
      return p;
    }
    if (estAsync === null) estAsync = false;
    if (Buffer.isBuffer(res)) cartes.set(cle, res, tailleDe(res));
    return res;
  };
  enveloppe.__corelabCache = true;
  enveloppe.original = fn;
  Object.defineProperty(enveloppe, 'name', { value: fn.name || nom });
  return enveloppe;
}

// ── Cache des images distantes (fetch) ───────────────────────────────────
function urlDe(entree) {
  try {
    if (typeof entree === 'string') return new URL(entree);
    if (entree instanceof URL) return entree;
    if (entree && typeof entree.url === 'string') return new URL(entree.url);
  } catch { /* URL invalide */ }
  return null;
}

function reponseDepuis(e) {
  return new Response(e.valeur, {
    status: 200,
    headers: { 'content-type': e.type || 'application/octet-stream', 'x-corelab-cache': 'HIT' },
  });
}

function installerFetch() {
  const original = globalThis.fetch;
  if (typeof original !== 'function' || original.__corelabCache) return;

  const fetchCache = async function (entree, init) {
    const methode = String(init?.method || entree?.method || 'GET').toUpperCase();
    const url = urlDe(entree);
    if (methode !== 'GET' || init?.body || !url || !HOTES_IMAGES.has(url.hostname)) {
      return original(entree, init);
    }
    const cle = url.href;
    const trouve = images.get(cle);
    if (trouve) return reponseDepuis(trouve);

    if (imagesEnCours.has(cle)) {
      const e = await imagesEnCours.get(cle).catch(() => null);
      if (e) return reponseDepuis(e);
      return original(entree, init);
    }

    const res = await original(entree, init);
    if (!res.ok) return res;
    const longueur = Number(res.headers.get('content-length') || 0);
    if (longueur > IMAGE_MAX_TAILLE) return res;

    const p = (async () => {
      const buf = Buffer.from(await res.arrayBuffer());
      const e = { valeur: buf, type: res.headers.get('content-type') || '' };
      if (buf.length <= IMAGE_MAX_TAILLE) images.set(cle, buf, buf.length, { type: e.type });
      return e;
    })();
    imagesEnCours.set(cle, p);
    try {
      const e = await p;
      return reponseDepuis(e);
    } finally {
      imagesEnCours.delete(cle);
    }
  };
  fetchCache.__corelabCache = true;
  globalThis.fetch = fetchCache;
}

// ── Installation ─────────────────────────────────────────────────────────
let installe = false;
function installer() {
  if (installe) return;
  installe = true;

  installerFetch();

  let ok = 0;
  for (const [chemin, exportNom, opts] of GENERATEURS) {
    try {
      const mod = require(chemin);
      if (mod && typeof mod[exportNom] === 'function') {
        mod[exportNom] = memoriser(`${chemin.split('/').pop()}.${exportNom}`, mod[exportNom], opts);
        ok++;
      }
    } catch (e) {
      console.error(`[CardCache] ${chemin}.${exportNom} non mis en cache :`, e.message);
    }
  }

  // Nettoyage régulier des entrées expirées (libère la RAM même sans nouvelles cartes)
  const t = setInterval(() => { cartes.purgerExpirees(); images.purgerExpirees(); }, 5 * 60 * 1000);
  if (t.unref) t.unref();

  console.log(`[CardCache] ${ok} générateurs de cartes en cache + images CDN`);
}

function stats() {
  return { cartes: cartes.stats(), images: images.stats() };
}

function vider() {
  cartes.map.clear(); cartes.octets = 0;
  images.map.clear(); images.octets = 0;
}

installer();

module.exports = { installer, memoriser, stats, vider };
