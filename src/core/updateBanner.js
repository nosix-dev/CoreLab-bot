'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Bannière automatique des annonces `update.json` (image en bas du message).
//  generateUpdateBanner(data) → Buffer PNG (2152×892)
//
// Style « Diagonale » : fond sombre, halo et bandes obliques orange CoreLab.
//
// Tout est déduit de update.json :
//  • gros titre : `banniere.titre` (blanc) + `banniere.sousTitre` (orange),
//    sinon `titre` nettoyé et coupé sur deux lignes
//  • texte : `banniere.accroche`, sinon 1re phrase de `intro`, sinon le nom des sections
//  • pastille : version ; à côté : date et nombre de changements
// (l'ancienne clé "banner": { ligne1, ligne2 } fonctionne toujours)
// ─────────────────────────────────────────────────────────────────────────

const path = require('path');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');

const ASSETS = path.join(__dirname, '..', 'assets');
for (const [fichier, nom] of [['Inter-Black.otf', 'BanniereTitre'], ['Inter-Bold.otf', 'BanniereGras'], ['Inter-Medium.otf', 'BanniereTexte']]) {
  try { GlobalFonts.registerFromPath(path.join(ASSETS, fichier), nom); } catch (e) { console.warn(`[Update] Police ${fichier} : ${e.message}`); }
}

const ORANGE = '#e8510d';
const L = 1076, H = 446, ECHELLE = 2;

const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

// ── Utilitaires texte ────────────────────────────────────────────────────

function nettoyer(s) {
  return String(s ?? '')
    .replace(/:[a-z0-9_+-]+:/gi, ' ')
    .replace(/<a?:\w+:\d+>/g, ' ')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
    .replace(/^\s*\[(?:\+|-|~|i|!)\]\s*/, '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\*\*|__|`|~~/g, '')
    .replace(/\\n|\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// « 📌 Mise a jour 5.5.42 — Interserveur : comment ça marche (5.5.42) » → « Interserveur : comment ça marche »
function titreNettoye(data) {
  let t = nettoyer(data.titre)
    .replace(/^\s*mise\s+[àa]\s+jour\s+v?[\d.]+\s*[—–:-]*\s*/i, '')
    .replace(/\s*\(\s*v?[\d.]+\s*\)\s*$/, '')
    .trim();
  if (!t) t = 'Mise à jour';
  return t;
}

// Deux lignes : coupe sur « : » / « — », sinon équilibre les mots
function deuxLignes(titre) {
  const m = titre.match(/^(.+?)\s*[:—–]\s*(.+)$/);
  if (m) return [m[1].trim(), m[2].trim()];
  const mots = titre.split(' ');
  if (mots.length < 2) return [titre, ''];
  let meilleur = 1, ecart = Infinity;
  for (let i = 1; i < mots.length; i++) {
    const e = Math.abs(mots.slice(0, i).join(' ').length - mots.slice(i).join(' ').length);
    if (e < ecart) { ecart = e; meilleur = i; }
  }
  return [mots.slice(0, meilleur).join(' '), mots.slice(meilleur).join(' ')];
}

function sections(data) {
  const m = data.modifications ?? data.changes;
  if (Array.isArray(m)) return [{ nom: '', items: m }];
  if (m && typeof m === 'object') {
    return Object.entries(m).map(([nom, items]) => ({ nom: nettoyer(nom), items: Array.isArray(items) ? items : [items] }));
  }
  return [];
}

function dateFr(d) {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  return `${parseInt(m[3], 10)} ${MOIS[parseInt(m[2], 10) - 1] || ''} ${m[1]}`.trim();
}

// Conservé pour updateNotifier.js : cette bannière n'utilise aucun emoji à précharger
function prechargerEmojis() {
  return Promise.resolve();
}

// ── Dessin ───────────────────────────────────────────────────────────────

/** Réduit la police jusqu'à ce que le texte tienne ; coupe avec « … » en dernier recours. */
function ecrireAjuste(ctx, texte, x, y, taille, police, largeur) {
  let t = taille;
  ctx.font = `${t}px ${police}`;
  while (t > 28 && ctx.measureText(texte).width > largeur) ctx.font = `${--t}px ${police}`;
  let s = texte;
  while (s.length > 1 && ctx.measureText(s === texte ? s : `${s}…`).width > largeur) s = s.slice(0, -1);
  ctx.fillText(s === texte ? s : `${s.trim()}…`, x, y);
}

/** Découpe le texte en lignes (max `maxLignes`, la dernière finit par « … » si tronquée). */
function decouper(ctx, texte, largeur, maxLignes) {
  const lignes = [];
  let ligne = '';
  for (const mot of texte.split(' ')) {
    const essai = ligne ? `${ligne} ${mot}` : mot;
    if (ligne && ctx.measureText(essai).width > largeur) { lignes.push(ligne); ligne = mot; }
    else ligne = essai;
  }
  if (ligne) lignes.push(ligne);
  if (lignes.length > maxLignes) {
    lignes.length = maxLignes;
    let fin = lignes[maxLignes - 1];
    while (fin.includes(' ') && ctx.measureText(`${fin}…`).width > largeur) fin = fin.slice(0, fin.lastIndexOf(' '));
    lignes[maxLignes - 1] = `${fin.replace(/[\s,;:.]+$/, '')}…`;
  }
  return lignes;
}

function dessinerFond(ctx) {
  ctx.fillStyle = '#17181c';
  ctx.fillRect(0, 0, L, H);

  const halo = ctx.createRadialGradient(960, 220, 0, 960, 220, 420);
  halo.addColorStop(0, 'rgba(232,81,13,0.34)');
  halo.addColorStop(1, 'rgba(232,81,13,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, L, H);

  for (const [x, l, couleur] of [[760, 90, ORANGE], [880, 34, '#a33a0b'], [944, 12, ORANGE]]) {
    ctx.fillStyle = couleur;
    ctx.beginPath();
    ctx.moveTo(x + 170, 0);
    ctx.lineTo(x + 170 + l, 0);
    ctx.lineTo(x + l, H);
    ctx.lineTo(x, H);
    ctx.closePath();
    ctx.fill();
  }
}

function generateUpdateBanner(data) {
  const cfg = (data.banniere && typeof data.banniere === 'object' ? data.banniere : null)
    || (data.banner && typeof data.banner === 'object' ? data.banner : {});

  let ligne1 = nettoyer(cfg.titre || cfg.ligne1);
  let ligne2 = nettoyer(cfg.sousTitre || cfg.ligne2);
  if (!ligne1 && !ligne2) [ligne1, ligne2] = deuxLignes(titreNettoye(data));

  const secs = sections(data);
  const intro = nettoyer(data.intro);
  let accroche = '';
  if (cfg.accroche) accroche = Array.isArray(cfg.accroche) ? cfg.accroche.map(nettoyer).join(' ') : nettoyer(cfg.accroche);
  else if (intro) accroche = intro.split(/(?<=[.!?])\s+/)[0];
  else accroche = secs.map(s => s.nom).filter(Boolean).join(' · ');

  const total = secs.reduce((n, s) => n + s.items.length, 0);
  const infos = [dateFr(data.date), total ? `${total} changement${total > 1 ? 's' : ''}` : ''].filter(Boolean).join('  ·  ');
  const version = String(data.version ?? '').trim();

  const canvas = createCanvas(L * ECHELLE, H * ECHELLE);
  const ctx = canvas.getContext('2d');
  ctx.scale(ECHELLE, ECHELLE);
  ctx.beginPath();
  ctx.roundRect(0, 0, L, H, 24);
  ctx.clip();
  dessinerFond(ctx);
  ctx.textBaseline = 'top';

  ctx.fillStyle = ORANGE;
  ctx.font = '17px BanniereGras';
  ctx.fillText('CORELAB  //  MISE À JOUR', 56, 46);

  ctx.fillStyle = '#f4f4f5';
  ecrireAjuste(ctx, ligne1.toUpperCase(), 54, 94, 70, 'BanniereTitre', 750);
  ctx.fillStyle = ORANGE;
  ecrireAjuste(ctx, ligne2.toUpperCase(), 54, 180, 70, 'BanniereTitre', 730);

  ctx.fillStyle = '#c4c6cc';
  ctx.font = '20px BanniereTexte';
  decouper(ctx, accroche, 690, 2).forEach((ligne, i) => ctx.fillText(ligne, 56, 278 + i * 30));

  let x = 56;
  if (version) {
    ctx.font = '21px BanniereGras';
    const libelle = `v${version}`;
    const largeur = Math.max(150, ctx.measureText(libelle).width + 56);
    ctx.fillStyle = ORANGE;
    ctx.beginPath();
    ctx.roundRect(x, 358, largeur, 50, 8);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(libelle, x + largeur / 2, 384);
    x += largeur + 24;
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#8b8d94';
  ctx.font = '17px BanniereTexte';
  ctx.fillText(infos, x, 384);

  return canvas.toBuffer('image/png');
}

module.exports = { generateUpdateBanner, prechargerEmojis, titreNettoye, deuxLignes };