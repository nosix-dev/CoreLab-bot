'use strict';
/**
 * Historique des mises à jour affiché sur le site (page Changelogs).
 * Il n'est modifié que depuis l'éditeur du site : update.json ne l'alimente plus.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO_ROOT = path.join(__dirname, '..', '..');
const DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : REPO_ROOT;
const kv = require('./db');
const NOM = 'changelog.json';
const MAX_ENTRIES = 100;

function load() {
  const d = kv.lireJson(NOM, null);
  return Array.isArray(d?.entries) ? d.entries : [];
}

/** Versions supprimées depuis le blog (elles ne sont plus jamais ré-ajoutées depuis update.json). */
function loadDeleted() {
  const d = kv.lireJson(NOM, null);
  return Array.isArray(d?.deleted) ? d.deleted.map(String) : [];
}

/* Chaque image est rangée à part : la sauvegarde Discord ignore les fichiers de plus de 4 Mo. */
function changerImages(entry, fn) {
  if (!entry.images) return entry;
  return { ...entry, images: Object.fromEntries(Object.entries(entry.images).map(([k, l]) => [k, [].concat(l).map(fn).filter(Boolean)])) };
}
function ranger(src) {
  if (!String(src).startsWith('data:image/')) return src;
  const nom = `changelog_img_${crypto.createHash('sha256').update(src).digest('hex').slice(0, 20)}.json`;
  kv.ecrireJson(nom, { src });
  return `kv:${nom}`;
}
const reprendre = src => (String(src).startsWith('kv:') ? kv.lireJson(src.slice(3), null)?.src : src);

function save(entries, deleted) {
  kv.ecrireJson(NOM, { entries, deleted });
}

/** Supprime un article (version) du blog. @returns {boolean} true si l'article existait ou vient d'être masqué */
function supprimer(version) {
  const v = String(version ?? '').trim();
  if (!v || v.length > 40) return false;
  const entries = load();
  const deleted = loadDeleted();
  const reste = entries.filter(e => e.version !== v);
  if (!deleted.includes(v)) deleted.push(v);
  save(reste, deleted.slice(-500));
  console.log(`[Changelog] version ${v} supprimée du blog.`);
  return true;
}

/** Enregistre un article envoyé par l'éditeur du site. @returns {string|null} code d'erreur, ou null si réussi */
function enregistrer(data) {
  const version = String(data?.version ?? '').trim();
  const titre = String(data?.titre ?? '').trim();
  const m = data?.modifications;
  if (!version || version.length > 40 || !titre || !m || typeof m !== 'object') return 'invalid';
  if (loadDeleted().includes(version)) return 'deleted';
  const entry = changerImages({ ...data, version, titre, edite: true }, ranger);
  const entries = load();
  const i = entries.findIndex(e => e.version === version);
  if (i >= 0) entries[i] = entry; else entries.unshift(entry);
  save(entries.slice(0, MAX_ENTRIES), loadDeleted());
  console.log(`[Changelog] version ${version} sauvegardée depuis l'éditeur.`);
  return null;
}

/** Réponse JSON de GET /changelog */
function getChangelog() {
  const entries = load();
  return { updatedAt: new Date().toISOString(), entries: entries.map(({ hash, ...e }) => changerImages(e, reprendre)), deleted: loadDeleted() };
}

module.exports = { getChangelog, supprimer, enregistrer };