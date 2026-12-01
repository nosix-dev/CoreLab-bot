'use strict';

// ────────────────────────────────────────────────────────────────────────────
// Traduction AMBIANTE du bot (français → anglais)
//
// Quand la langue d'un serveur est « en » (/settings → langue, /langue, dashboard),
// TOUT ce que CoreLab envoie dans ce serveur est traduit à la volée :
//   • messages, embeds, boutons, menus, panneaux Components V2  (MessagePayload.resolveBody)
//   • modals (formulaires pop-up)                                 (showModal)
//   • textes dessinés sur les cartes-images (canvas fillText…)    (contexte asynchrone)
//   • descriptions des commandes slash                            (commandLocalizations.js)
// Aucun fichier du bot n'a besoin d'être modifié : le français reste la langue
// source dans le code, l'anglais est résolu ici.
//
// Dictionnaire : src/locales/en.json         (généré : node scripts/build-locale.js)
//                src/locales/en.manual.json  (traductions écrites à la main, prioritaires)
//   • clé sans variable   : "Annuler"                      → "Cancel"
//   • clé avec variables  : "Bienvenue {0} sur {1} !"      → "Welcome {0} to {1}!"
//     ({0}, {1}… = les ${…} du code ; ils peuvent être réordonnés dans la traduction)
//
// Un texte sans traduction reste en français (jamais d'erreur) ; avec
// LOCALE_LOG_MISSING=1 ils sont listés dans src/locales/missing.json.
// ────────────────────────────────────────────────────────────────────────────
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');

const LOCALES_DIR = path.join(__dirname, '..', 'locales');
const SOURCE_LANG = 'fr';
const als = new AsyncLocalStorage();

// ── Dictionnaire ────────────────────────────────────────────────────────────
const exact = new Map();      // texte fr → texte en
const patterns = [];          // { re, groups:[index…], en, weight, anchor }
const substrings = [];        // [fr, en] triés par longueur décroissante (remplacement partiel)
let loaded = false;

function norm(s) { return s.replace(/[’‘]/g, "'"); }
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, file), 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') console.error(`[Locale] ${file} illisible :`, e.message); return {}; }
}

function addEntry(fr, en) {
  if (typeof fr !== 'string' || typeof en !== 'string' || !fr || !en) return;
  if (/\{\d+\}/.test(fr)) {
    const pieces = fr.split(/\{\d+\}/);
    const groups = [...fr.matchAll(/\{(\d+)\}/g)].map(m => Number(m[1]));
    const weight = pieces.reduce((a, p) => a + p.length, 0);
    if (weight < 4) return; // trop générique (« {0} {1} »)
    const source = '^' + pieces.map(p => escapeRe(norm(p))).join('([\\s\\S]*?)') + '$';
    patterns.push({
      re: new RegExp(source), groups, en, weight,
      anchor: pieces.map(norm).sort((a, b) => b.length - a.length)[0],
    });
  } else {
    exact.set(norm(fr), en);
  }
}

function load() {
  if (loaded) return;
  loaded = true;
  exact.clear(); patterns.length = 0; substrings.length = 0; cache.clear();
  const sources = [readJson('en.json'), readJson('en.manual.json')]; // le manuel écrase le généré
  const merged = new Map();
  for (const src of sources) {
    const flat = src.literals || src.patterns ? { ...(src.literals || {}), ...(src.patterns || {}) } : src;
    for (const [k, v] of Object.entries(flat)) merged.set(k, v);
  }
  for (const [fr, en] of merged) addEntry(fr, en);
  patterns.sort((a, b) => b.weight - a.weight);
  for (const [fr, en] of exact) {
    if (fr.length >= 10 && /\s/.test(fr)) substrings.push([fr, en]);
  }
  substrings.sort((a, b) => b[0].length - a[0].length);
}

// ── Détection d'un texte français (pour le journal des textes manquants) ────
const FR_HINT = /[éèêàâùûçôîœ]|\b(le|la|les|une?|des|du|pour|avec|dans|est|pas|vous|ton|ta|tes|votre|serveur|salon|membre|aucun|impossible)\b/i;

const missing = new Set();
let missingTimer = null;
function logMissing(text) {
  if (process.env.LOCALE_LOG_MISSING !== '1') return;
  if (!FR_HINT.test(text) || missing.has(text)) return;
  missing.add(text);
  if (missingTimer) return;
  missingTimer = setTimeout(() => {
    missingTimer = null;
    try { fs.writeFileSync(path.join(LOCALES_DIR, 'missing.json'), JSON.stringify([...missing].sort(), null, 1)); } catch { /* disque en lecture seule */ }
  }, 10000);
  missingTimer.unref?.();
}

// ── Cœur : traduire un texte ────────────────────────────────────────────────
const cache = new Map();
const CACHE_MAX = 4000;

function fill(template, values) {
  return template.replace(/\{(\d+)\}/g, (m, i) => (values[Number(i)] !== undefined ? values[Number(i)] : m));
}

function translateCore(text, depth) {
  // 1) correspondance exacte (en conservant les espaces autour)
  const direct = exact.get(norm(text));
  if (direct !== undefined) return direct;
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (m && m[2] && (m[1] || m[3])) {
    const core = exact.get(norm(m[2]));
    if (core !== undefined) return m[1] + core + m[3];
  }

  // 2) patterns avec variables sur tout le texte
  const normalized = norm(text);
  for (const p of patterns) {
    if (!normalized.includes(p.anchor)) continue;
    const r = p.re.exec(normalized);
    if (!r) continue;
    const values = [];
    p.groups.forEach((g, i) => { values[g] = depth < 3 ? translateText(r[i + 1], depth + 1) : r[i + 1]; });
    return fill(p.en, values);
  }

  // 3) texte multi-lignes : ligne par ligne
  if (depth < 2 && text.includes('\n')) {
    const lines = text.split('\n');
    let changed = false;
    const out = lines.map(line => {
      if (!line.trim()) return line;
      const t = translateText(line, depth + 1);
      if (t !== line) changed = true;
      return t;
    });
    if (changed) return out.join('\n');
  }

  // 4) remplacement partiel (textes assemblés avec join / += / remplacements)
  if (depth === 0) {
    let result = text;
    let changed = false;
    for (const [fr, en] of substrings) {
      if (result.includes(fr)) { result = result.split(fr).join(en); changed = true; }
    }
    if (changed) return result;
  }
  return text;
}

function translateText(text, depth = 0) {
  if (typeof text !== 'string' || text.length < 2) return text;
  load();
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  let out;
  try { out = translateCore(text, depth); } catch (e) { out = text; }
  if (out === text) logMissing(text);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(text, out);
  return out;
}

// Traduction exacte seulement (descriptions de commandes, noms de choix…)
function translateExact(text) {
  if (typeof text !== 'string') return text;
  load();
  const v = exact.get(norm(text));
  if (v !== undefined) return v;
  return translateText(text);
}

// Correspondance exacte uniquement (undefined si absente)
function lookupExact(text) {
  if (typeof text !== 'string') return undefined;
  load();
  return exact.get(norm(text));
}

// ── Langue d'un serveur ─────────────────────────────────────────────────────
function languageOfGuild(guildId) {
  if (!guildId) return SOURCE_LANG;
  try {
    const { stockage } = require('./data');
    const lang = stockage?.configuration?.[String(guildId)]?.language;
    return lang || SOURCE_LANG;
  } catch { return SOURCE_LANG; }
}

function guildIdOf(x) {
  if (!x || typeof x !== 'object') return null;
  if (x.constructor?.name === 'Guild') return x.id; // évènements guildCreate / guildUpdate…
  return x.guildId || x.guild?.id || x.channel?.guildId || x.message?.guildId
    || x.channel?.guild?.id || x.member?.guild?.id || x.interaction?.guildId || null;
}

function ambientGuildId() { return als.getStore()?.guildId || null; }
function ambientLanguage() { return languageOfGuild(ambientGuildId()); }

// Texte traduit pour un serveur donné (utilisable aussi directement dans le code)
function tr(guildId, text) {
  return languageOfGuild(guildId || ambientGuildId()) === 'en' ? translateText(text) : text;
}

// ── Traduction d'un payload Discord (JSON API) ──────────────────────────────
const TEXT_KEYS = ['content', 'label', 'placeholder', 'description', 'title', 'text'];

function tComp(c, t) {
  if (!c || typeof c !== 'object') return;
  for (const k of TEXT_KEYS) if (typeof c[k] === 'string') c[k] = t(c[k]);
  if (Array.isArray(c.options)) {
    for (const o of c.options) {
      if (!o || typeof o !== 'object') continue;
      if (typeof o.label === 'string') o.label = t(o.label);
      if (typeof o.description === 'string') o.description = t(o.description);
    }
  }
  if (Array.isArray(c.components)) c.components.forEach(x => tComp(x, t));
  if (Array.isArray(c.items)) c.items.forEach(x => tComp(x, t));        // galerie de médias
  if (c.accessory && typeof c.accessory === 'object') tComp(c.accessory, t);
  if (c.component && typeof c.component === 'object') tComp(c.component, t); // composant « label » des modals
}

function translateBody(body, t) {
  if (!body || typeof body !== 'object') return;
  if (typeof body.content === 'string') body.content = t(body.content);
  if (Array.isArray(body.embeds)) {
    for (const e of body.embeds) {
      if (!e || typeof e !== 'object') continue;
      if (e.title) e.title = t(e.title);
      if (e.description) e.description = t(e.description);
      if (e.author?.name) e.author.name = t(e.author.name);
      if (e.footer?.text) e.footer.text = t(e.footer.text);
      if (Array.isArray(e.fields)) for (const f of e.fields) {
        if (f?.name) f.name = t(f.name);
        if (f?.value) f.value = t(f.value);
      }
    }
  }
  if (Array.isArray(body.components)) body.components.forEach(c => tComp(c, t));
  if (body.poll?.question?.text) body.poll.question.text = t(body.poll.question.text);
  if (Array.isArray(body.poll?.answers)) for (const a of body.poll.answers) {
    if (a?.poll_media?.text) a.poll_media.text = t(a.poll_media.text);
  }
}

function translateModalData(data, t) {
  if (!data || typeof data !== 'object') return;
  if (typeof data.title === 'string') data.title = t(data.title);
  if (Array.isArray(data.components)) data.components.forEach(c => tComp(c, t));
}

// ── Installation (discord.js + canvas) ──────────────────────────────────────
let installed = false;

function install() {
  if (installed) return;
  installed = true;
  load();

  let djs;
  try { djs = require('discord.js'); } catch (e) { console.error('[Locale] discord.js introuvable :', e.message); return; }
  const { MessagePayload, Client } = djs;

  // 1) Tout message sortant. Doit être installé AVANT emojiResolver (qui remplace :nom: et les emojis
  //    Unicode) pour que les textes soient encore identiques à ceux du code au moment de la traduction.
  const originalResolve = MessagePayload.prototype.resolveBody;
  MessagePayload.prototype.resolveBody = function localizedResolveBody(...args) {
    const result = originalResolve.apply(this, args);
    try {
      const gid = guildIdOf(this.target) || ambientGuildId();
      if (languageOfGuild(gid) === 'en') translateBody(this.body, translateText);
    } catch (e) { console.error('[Locale] message :', e.message); }
    return result;
  };

  // 2) Modals
  for (const name of ['CommandInteraction', 'MessageComponentInteraction', 'ModalSubmitInteraction']) {
    const proto = djs[name]?.prototype;
    if (!proto || typeof proto.showModal !== 'function' || proto.showModal.__localized) continue;
    const original = proto.showModal;
    proto.showModal = function localizedShowModal(modal, ...rest) {
      try {
        if (languageOfGuild(this.guildId || ambientGuildId()) === 'en') {
          const data = typeof modal?.toJSON === 'function' ? modal.toJSON() : modal;
          translateModalData(data, translateText);
          modal = data;
        }
      } catch (e) { console.error('[Locale] modal :', e.message); }
      return original.call(this, modal, ...rest);
    };
    proto.showModal.__localized = true;
  }

  // 3) Contexte asynchrone : chaque évènement discord.js s'exécute avec le serveur concerné,
  //    ce qui permet aux cartes-images et aux webhooks de connaître la langue sans paramètre.
  const originalEmit = Client.prototype.emit;
  Client.prototype.emit = function localizedEmit(event, ...args) {
    let gid = null;
    for (const a of args) { gid = guildIdOf(a) || guildIdOf(a?.message) || guildIdOf(a?.reaction?.message); if (gid) break; }
    if (!gid) return originalEmit.call(this, event, ...args);
    return als.run({ guildId: gid }, () => originalEmit.call(this, event, ...args));
  };

  // 4) Cartes-images dessinées avec @napi-rs/canvas
  try {
    const { createCanvas } = require('@napi-rs/canvas');
    const proto = Object.getPrototypeOf(createCanvas(1, 1).getContext('2d'));
    for (const fn of ['fillText', 'strokeText', 'measureText']) {
      const original = proto[fn];
      if (typeof original !== 'function' || original.__localized) continue;
      proto[fn] = function localizedCanvasText(text, ...rest) {
        if (typeof text === 'string' && ambientLanguage() === 'en') text = translateText(text);
        return original.call(this, text, ...rest);
      };
      proto[fn].__localized = true;
    }
  } catch (e) { console.error('[Locale] canvas non patché :', e.message); }

  console.log(`[Locale] Traduction ambiante active — ${exact.size} textes, ${patterns.length} modèles`);
}

function reload() { loaded = false; load(); }

module.exports = {
  install, reload, translateText, translateExact, lookupExact, translateBody, tr,
  languageOfGuild, ambientLanguage, ambientGuildId, runInGuild: (guildId, fn) => als.run({ guildId }, fn),
};
