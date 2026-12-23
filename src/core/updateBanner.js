'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Bannière automatique des annonces `update.json` (PNG 1920×800).
// Même rendu que les annonces du site (site : scripts/update-banner.js), avec les
// ajouts du bot écrits dans les cartes. Tout est déduit de update.json ; facultatif :
//   banniere: { titre, sousTitre, commandes: [], ajouts: [], avant: "", apres: "" }
// ─────────────────────────────────────────────────────────────────────────

const path = require('path');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');

const ASSETS = path.join(__dirname, '..', 'assets');
for (const fichier of ['Inter-Black.otf', 'Inter-Bold.otf', 'Inter-BoldItalic.otf', 'Inter-Medium.otf']) {
  try { GlobalFonts.registerFromPath(path.join(ASSETS, fichier), 'BanniereInter'); } catch (e) { console.warn(`[Update] Police ${fichier} : ${e.message}`); }
}

const FAMILLE = '"BanniereInter","Inter","DejaVu Sans",Arial,sans-serif';
const police = (poids, taille, italique = false) => `${italique ? 'italic ' : ''}${poids} ${taille}px ${FAMILLE}`;

const W = 1920;
const H = 800;
const ORANGE = '#e8510d';
const ORANGE_CLAIR = '#ff8a45';
const ORANGE_FONCE = '#c9420a';
const GRIS = '#9a8d85';
const BLANC = '#ffffff';
const MOIS = ['JAN.', 'FÉV.', 'MARS', 'AVR.', 'MAI', 'JUIN', 'JUIL.', 'AOÛT', 'SEPT.', 'OCT.', 'NOV.', 'DÉC.'];

// ── Utilitaires texte ────────────────────────────────────────────────────

function nettoyer(s) {
  return String(s ?? '')
    .replace(/\[([^\]]+)\]\((?:https?:\/\/)[^)\s]+\)/g, '$1')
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

function commandes(data, cfg) {
  if (Array.isArray(cfg.commandes) && cfg.commandes.length) return cfg.commandes.map(String).slice(0, 3);
  const texte = JSON.stringify(data.modifications ?? data.changes ?? '') + ' ' + String(data.intro || '');
  const sans = texte.replace(/https?:\/\/\S+/g, ' ').replace(/\\n/g, ' ');
  const trouvees = [...new Set((sans.match(/(?<![\w/:.])\/[a-z][\w-]{1,30}(?![\w/-])/gi) || []).map(c => c.toLowerCase()))];
  return trouvees.slice(0, 3);
}

function dateFr(d) {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  return `${parseInt(m[3], 10)} ${MOIS[parseInt(m[2], 10) - 1] || ''} ${m[1]}`.trim();
}

// Plus grande taille ≤ max pour que le texte tienne dans maxW
function ajuster(ctx, texte, poids, max, maxW, min, italique = false) {
  let s = max;
  ctx.font = police(poids, s, italique);
  while (s > min && ctx.measureText(texte).width > maxW) { s -= 2; ctx.font = police(poids, s, italique); }
  return s;
}

function couper(ctx, texte, maxW) {
  if (ctx.measureText(texte).width <= maxW) return texte;
  let t = texte;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  const i = t.lastIndexOf(' ');
  if (i > t.length * 0.5) t = t.slice(0, i);
  return t.replace(/[\s,;:.-]+$/, '') + '…';
}

function lignesMax(ctx, texte, maxW, max) {
  const lignes = [];
  let cur = '';
  const mots = texte.split(' ');
  for (let i = 0; i < mots.length; i++) {
    const essai = cur ? `${cur} ${mots[i]}` : mots[i];
    if (cur && ctx.measureText(essai).width > maxW) {
      lignes.push(cur);
      cur = mots[i];
      if (lignes.length === max - 1) { cur = mots.slice(i).join(' '); break; }
    } else cur = essai;
  }
  if (cur) lignes.push(couper(ctx, cur, maxW));
  return lignes.slice(0, max);
}

function espace(ctx, texte, x, y, ecart) {
  let cx = x;
  for (const c of texte) {
    ctx.fillText(c, cx, y);
    cx += ctx.measureText(c).width + ecart;
  }
  return cx - ecart;
}
function largeurEspacee(ctx, texte, ecart) {
  let w = 0;
  for (const c of texte) w += ctx.measureText(c).width + ecart;
  return w - ecart;
}

// ── Formes ───────────────────────────────────────────────────────────────

function arrondi(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function etincelle(ctx, x, y, r, couleur) {
  ctx.fillStyle = couleur;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.quadraticCurveTo(x, y, x, y + r);
  ctx.quadraticCurveTo(x, y, x - r, y);
  ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.fill();
}

function point(ctx, x, y, r) {
  ctx.save();
  ctx.shadowColor = 'rgba(255,150,80,0.9)';
  ctx.shadowBlur = 24;
  ctx.fillStyle = '#ffd7bd';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// Logo CoreLab : trois barres diagonales arrondies et deux points (coordonnées relevées sur le logo, 1254×1254)
function logo(ctx, cx, cy) {
  const barres = [[332, 315, 932, 894], [754, 432, 932, 605], [325, 588, 508, 763]];
  const points = [[933, 316], [329, 878]];
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(0.47, 0.47);
  ctx.translate(-628, -603); // centre du motif
  ctx.lineCap = 'round';
  ctx.strokeStyle = ORANGE;
  ctx.fillStyle = ORANGE;
  ctx.shadowColor = 'rgba(255,90,10,0.85)';
  ctx.shadowBlur = 50;
  ctx.lineWidth = 119;
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of barres) { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); }
  ctx.stroke();
  for (const [x, y] of points) { ctx.beginPath(); ctx.arc(x, y, 64, 0, Math.PI * 2); ctx.fill(); }
  ctx.restore();
}

function tuile(ctx, x, y, taille, rot, dessin, { orange = false } = {}) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  const r = taille * 0.27;
  if (orange) {
    ctx.shadowColor = 'rgba(255,100,20,0.75)';
    ctx.shadowBlur = 60;
    const g = ctx.createLinearGradient(-taille / 2, -taille / 2, taille / 2, taille / 2);
    g.addColorStop(0, '#ff8a45');
    g.addColorStop(1, '#c9420a');
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
  }
  arrondi(ctx, -taille / 2, -taille / 2, taille, taille, r);
  ctx.fill();
  ctx.shadowBlur = 0;
  if (!orange) {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.stroke();
  }
  ctx.strokeStyle = orange ? '#2a0f05' : 'rgba(255,225,205,0.78)';
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = orange ? 9 : 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  dessin(ctx, taille * (orange ? 0.5 : 0.42));
  ctx.restore();
}

const ICONES = {
  bouclier(ctx, s) {
    ctx.beginPath();
    ctx.moveTo(0, -s / 2);
    ctx.lineTo(s * 0.42, -s * 0.32);
    ctx.lineTo(s * 0.42, s * 0.08);
    ctx.quadraticCurveTo(s * 0.4, s * 0.34, 0, s / 2);
    ctx.quadraticCurveTo(-s * 0.4, s * 0.34, -s * 0.42, s * 0.08);
    ctx.lineTo(-s * 0.42, -s * 0.32);
    ctx.closePath();
    ctx.stroke();
  },
  coeur(ctx, s) {
    ctx.beginPath();
    ctx.moveTo(0, s * 0.42);
    ctx.bezierCurveTo(-s * 0.7, -s * 0.05, -s * 0.38, -s * 0.5, 0, -s * 0.2);
    ctx.bezierCurveTo(s * 0.38, -s * 0.5, s * 0.7, -s * 0.05, 0, s * 0.42);
    ctx.stroke();
  },
  eclair(ctx, s) {
    ctx.beginPath();
    ctx.moveTo(s * 0.12, -s / 2);
    ctx.lineTo(-s * 0.3, s * 0.08);
    ctx.lineTo(0, s * 0.08);
    ctx.lineTo(-s * 0.12, s / 2);
    ctx.lineTo(s * 0.3, -s * 0.1);
    ctx.lineTo(0, -s * 0.1);
    ctx.closePath();
    ctx.stroke();
  },
  cloche(ctx, s) {
    ctx.beginPath();
    ctx.moveTo(-s * 0.4, s * 0.25);
    ctx.quadraticCurveTo(-s * 0.3, s * 0.1, -s * 0.3, -s * 0.1);
    ctx.arc(0, -s * 0.1, s * 0.3, Math.PI, 0);
    ctx.quadraticCurveTo(s * 0.3, s * 0.1, s * 0.4, s * 0.25);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, s * 0.38, s * 0.07, 0, Math.PI * 2);
    ctx.stroke();
  },
  // Tuile orange : flèche vers le haut (mise à jour) dans une page
  maj(ctx, s) {
    ctx.beginPath();
    ctx.moveTo(-s * 0.32, -s * 0.5);
    ctx.lineTo(s * 0.1, -s * 0.5);
    ctx.lineTo(s * 0.34, -s * 0.26);
    ctx.lineTo(s * 0.34, s * 0.5);
    ctx.lineTo(-s * 0.32, s * 0.5);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, s * 0.3);
    ctx.lineTo(0, -s * 0.08);
    ctx.moveTo(-s * 0.15, s * 0.07);
    ctx.lineTo(0, -s * 0.08);
    ctx.lineTo(s * 0.15, s * 0.07);
    ctx.stroke();
  }
};

// ── Style « Journal » (par défaut) : grand titre + cartes d'interface en bas, comme les annonces des gros bots ──
function slug(t) {
  return String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 14);
}

function carte(ctx, cx, cy, w, h, rot, dessin) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.shadowColor = 'rgba(0,0,0,0.65)';
  ctx.shadowBlur = 50;
  ctx.shadowOffsetY = 16;
  arrondi(ctx, -w / 2, -h / 2, w, h, 30);
  ctx.fillStyle = '#17100f';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,170,110,0.16)';
  ctx.stroke();
  dessin(ctx, w, h);
  ctx.restore();
}

function puce(ctx, x, y, texte, fond, couleur) {
  ctx.font = police(700, 25);
  const w = Math.ceil(ctx.measureText(texte).width) + 32;
  arrondi(ctx, x, y - 20, w, 40, 10);
  ctx.fillStyle = fond;
  ctx.fill();
  ctx.fillStyle = couleur;
  ctx.textBaseline = 'middle';
  ctx.fillText(texte, x + 16, y + 1);
  ctx.textBaseline = 'alphabetic';
  return w;
}

function barre(ctx, x, y, w, h, couleur) {
  arrondi(ctx, x, y - h / 2, w, h, h / 2);
  ctx.fillStyle = couleur;
  ctx.fill();
}

// Texte sur le bloc gris : la police rétrécit avant d'être coupée
function ligne(ctx, x, y, largeur, texte, couleur, barree = false) {
  ajuster(ctx, texte, 700, 25, largeur, 18);
  const t = couper(ctx, texte, largeur);
  ctx.fillStyle = couleur;
  ctx.textBaseline = 'middle';
  ctx.fillText(t, x, y + 1);
  ctx.textBaseline = 'alphabetic';
  if (barree) ctx.fillRect(x, y, ctx.measureText(t).width, 2);
}

function etiquette(ctx, x, y, w, texte) {
  barre(ctx, x, y, w, 40, 'rgba(255,255,255,0.20)');
  ligne(ctx, x + 16, y, w - 32, texte, '#ffffff');
}

function generateUpdateBanner(data) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  const cfg = (data.banniere && typeof data.banniere === 'object' ? data.banniere : null)
    || (data.banner && typeof data.banner === 'object' ? data.banner : {});

  let l1 = nettoyer(cfg.titre || cfg.ligne1 || ''), l2 = nettoyer(cfg.sousTitre || cfg.ligne2 || '');
  if (!l1) [l1, l2] = deuxLignes(titreNettoye(data));
  l1 = l1.toUpperCase();
  l2 = l2.toUpperCase();

  // Éléments des cartes : commandes / sections
  let items = commandes(data, cfg);
  if (!items.length) items = sections(data).map(x => x.nom).filter(Boolean).slice(0, 3);
  if (!items.length) items = ['général', 'dashboard', 'mises-a-jour'];
  for (const extra of ['dashboard', 'général', 'menu']) { if (items.length >= 3) break; if (!items.includes(extra)) items.push(extra); }
  while (items.length < 3) items.push(items[items.length - 1] || 'général');
  const cible = t => (String(t).startsWith('/') ? String(t) : '#' + (slug(t) || 'general'));

  // Textes écrits dans les cartes
  const secs = sections(data);
  const lignes = secs.flatMap(x => x.items).map(String);
  const premier = marque => nettoyer(lignes.find(t => t.startsWith(marque)) || '');
  const noms = (Array.isArray(cfg.ajouts) && cfg.ajouts.length ? cfg.ajouts : secs.map(x => x.nom)).map(nettoyer).filter(Boolean);
  if (!noms.length) noms.push('Nouveautés');
  const ajout = i => noms[i % noms.length];
  const avant = nettoyer(cfg.avant) || premier('[-]') || 'Ancienne version';
  const apres = nettoyer(cfg.apres) || premier('[+]') || ajout(0);

  // Fond transparent autour : l'image est directement la carte arrondie (pas de marge)
  ctx.save();
  arrondi(ctx, 0, 0, W, H, 60);
  ctx.clip();

  // Fond + grille + halos
  ctx.fillStyle = '#0b0707';
  ctx.fillRect(0, 0, W, H);
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,140,70,0.055)';
  for (let x = 22; x < W; x += 52) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 22; y < H; y += 52) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  let g = ctx.createRadialGradient(W / 2, 250, 30, W / 2, 250, 780);
  g.addColorStop(0, 'rgba(232,81,13,0.34)');
  g.addColorStop(0.55, 'rgba(140,45,8,0.12)');
  g.addColorStop(1, 'rgba(11,7,7,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // Icônes décoratives (contours orange discrets)
  const deco = [['bouclier', 150, 150, 70, -0.3], ['cloche', 300, 300, 56, 0.25], ['eclair', 1760, 130, 64, 0.3], ['coeur', 1620, 300, 50, -0.2], ['maj', 520, 90, 44, 0.2]];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [nom, x, y, t, rot] of deco) {
    if (!ICONES[nom]) continue;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.strokeStyle = 'rgba(232,81,13,0.38)';
    ctx.fillStyle = 'rgba(232,81,13,0.38)';
    ctx.lineWidth = 7;
    ICONES[nom](ctx, t);
    ctx.restore();
  }
  etincelle(ctx, 1500, 110, 14, 'rgba(255,170,110,0.7)');
  etincelle(ctx, 420, 360, 11, 'rgba(255,170,110,0.6)');

  // Pastille version + date
  const dt = dateFr(data.date);
  const pastille = `MISE À JOUR ${String(data.version || '').trim()}${dt ? '  ·  ' + dt : ''}`.trim();
  ctx.font = police(700, 22);
  const wp = largeurEspacee(ctx, pastille, 3) + 64;
  arrondi(ctx, (W - wp) / 2, 48, wp, 46, 23);
  ctx.fillStyle = 'rgba(232,81,13,0.14)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,125,55,0.6)';
  ctx.stroke();
  ctx.fillStyle = ORANGE_CLAIR;
  espace(ctx, pastille, (W - wp) / 2 + 32, 79, 3);

  // Titre : ligne 1 (orange, énorme) + ligne 2 (blanc, italique)
  ctx.textAlign = 'center';
  const s1 = ajuster(ctx, l1, 900, 190, 1500, 80);
  ctx.font = police(900, s1);
  ctx.save();
  ctx.shadowColor = 'rgba(255,90,10,0.55)';
  ctx.shadowBlur = 50;
  const gt = ctx.createLinearGradient(0, 130, 0, 130 + s1);
  gt.addColorStop(0, '#ff9a5a');
  gt.addColorStop(1, ORANGE);
  ctx.fillStyle = gt;
  ctx.fillText(l1, W / 2, 130 + s1 * 0.82);
  ctx.restore();
  if (l2) {
    const s2 = ajuster(ctx, l2, 900, 118, 1500, 50, true);
    ctx.font = police(900, s2, true);
    ctx.fillStyle = BLANC;
    ctx.fillText(l2, W / 2, 130 + s1 * 0.82 + 22 + s2 * 0.82);
  }
  ctx.textAlign = 'left';

  // Grand logo CoreLab (à gauche, qui dépasse) et tuile orange (à droite)
  ctx.save();
  ctx.translate(120, 690);
  ctx.scale(1.15, 1.15);
  logo(ctx, 0, 0);
  ctx.restore();
  tuile(ctx, 1800, 660, 250, 0.16, ICONES.bouclier || ICONES.maj, { orange: true });

  // Carte de gauche : trois lignes de journal
  const T = ['12:04', '12:06', '12:09'];
  const COUL = ['#e8510d', '#d23c46', '#2fb36a'];
  const ICO = ['bouclier', 'cloche', 'eclair'];
  carte(ctx, 660, 655, 860, 330, -0.028, (c, w, h) => {
    const x0 = -w / 2;
    for (let i = 0; i < 3; i++) {
      const y = -h / 2 + 60 + i * 88;
      if (i) { c.fillStyle = 'rgba(255,255,255,0.05)'; c.fillRect(x0 + 28, y - 44, w - 56, 2); }
      c.font = police(500, 24);
      c.fillStyle = '#8c7f78';
      c.fillText(T[i], x0 + 34, y + 8);
      c.save();
      c.translate(x0 + 170, y);
      arrondi(c, -30, -30, 60, 60, 15);
      c.fillStyle = COUL[i];
      c.fill();
      c.strokeStyle = '#fff';
      c.fillStyle = '#fff';
      c.lineWidth = 4;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      if (ICONES[ICO[i]]) ICONES[ICO[i]](c, 32);
      c.restore();
      const a = puce(c, x0 + 224, y, '@CoreLab', 'rgba(232,81,13,0.24)', '#ffb48a');
      const bx = x0 + 224 + a + 14;
      etiquette(c, bx, y, 218, ajout(i));
      puce(c, bx + 228, y, couper(c, cible(items[i]), 215), 'rgba(255,170,110,0.15)', '#ffd2b3');
    }
  });

  // Carte de droite : une ligne + un avant / après
  carte(ctx, 1435, 662, 640, 300, 0.035, (c, w, h) => {
    const x0 = -w / 2, y0 = -h / 2;
    c.font = police(500, 24);
    c.fillStyle = '#8c7f78';
    c.fillText('12:11', x0 + 34, y0 + 66);
    const a = puce(c, x0 + 122, y0 + 58, '@CoreLab', 'rgba(232,81,13,0.24)', '#ffb48a');
    etiquette(c, x0 + 122 + a + 14, y0 + 58, w - a - 180, ajout(3));
    arrondi(c, x0 + 28, y0 + 104, w - 56, 70, 16);
    c.fillStyle = 'rgba(210,60,70,0.20)';
    c.fill();
    c.fillStyle = '#e06a72';
    c.font = police(900, 40);
    c.fillText('−', x0 + 50, y0 + 153);
    ligne(c, x0 + 100, y0 + 139, w - 150, avant, '#ffc9cd', true);
    arrondi(c, x0 + 28, y0 + 190, w - 56, 70, 16);
    c.fillStyle = 'rgba(47,179,106,0.22)';
    c.fill();
    c.fillStyle = '#3ddc84';
    c.font = police(900, 40);
    c.fillText('+', x0 + 50, y0 + 239);
    ligne(c, x0 + 100, y0 + 225, w - 150, apres, '#c6f7d9');
  });

  ctx.restore();

  // Cadre
  arrondi(ctx, 2, 2, W - 4, H - 4, 58);
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,140,60,0.28)';
  ctx.stroke();

  return canvas.toBuffer('image/png');
}

// Conservé pour updateNotifier.js : cette bannière n'utilise aucun emoji à précharger
function prechargerEmojis() {
  return Promise.resolve();
}

module.exports = { generateUpdateBanner, prechargerEmojis, titreNettoye, deuxLignes };
