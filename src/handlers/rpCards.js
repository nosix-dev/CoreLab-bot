// src/handlers/rpCards.js
'use strict';

const path = require('path');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

// ────────────────────────────────────────────────
// Polices (Inter, déjà fournies dans src/assets)
// ────────────────────────────────────────────────

const ASSETS = path.join(__dirname, '..', 'assets');
let _fontsReady = false;

function ensureFonts() {
  if (_fontsReady) return;
  _fontsReady = true;
  const reg = (file, family) => {
    try { GlobalFonts.registerFromPath(path.join(ASSETS, file), family); }
    catch (e) { console.error('[RP] Police introuvable :', file, e.message); }
  };
  reg('Inter-Regular.otf', 'RPReg');
  reg('Inter-Medium.otf', 'RPMed');
  reg('Inter-SemiBold.otf', 'RPSemi');
  reg('Inter-Bold.otf', 'RPBold');
  reg('Inter-ExtraBold.otf', 'RPXBold');
  reg('Inter-Italic.otf', 'RPItal');
  reg('Inter-MediumItalic.otf', 'RPMedItal');
}
const F = (family, px) => `${px}px ${family}, Sans`;

// true  : les cartes RP gardent leur rendu réaliste (photo Discord à gauche), même quand le style
//         unifié « tuile » de core/compactCard.js (UNIFIED_LOOK) est actif pour le reste du bot.
// false : retour au style compact commun (tuile d'icône à gauche).
const RP_REALISTIC = true;

// ────────────────────────────────────────────────
// Utilitaires communs
// ────────────────────────────────────────────────

async function loadPhoto(url) {
  try {
    let u = String(url || '');
    if (!u) return null;
    if (u.includes('cdn.discordapp.com') && !u.includes('size=')) u += (u.includes('?') ? '&' : '?') + 'size=512';
    const res = await fetch(u);
    if (!res.ok) throw new Error(`Avatar fetch failed: ${res.status}`);
    return await loadImage(Buffer.from(await res.arrayBuffer()));
  } catch (e) {
    console.error('[RP] Erreur chargement avatar :', e.message);
    return null;
  }
}

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fmt(v, fallback = '—') {
  return v !== undefined && v !== null && v !== '' ? String(v) : fallback;
}

// Générateur pseudo-aléatoire déterministe : un même document a toujours le même rendu
function rng(seed) {
  let a = 2166136261 >>> 0;
  for (const c of String(seed)) a = Math.imul(a ^ c.charCodeAt(0), 16777619) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawStar(ctx, cx, cy, r, points = 5) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const radius = i % 2 === 0 ? r : r / 2.2;
    const angle = (Math.PI / points) * i - Math.PI / 2;
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
}

function drawEuroStars(ctx, cx, cy, radius, count = 12, starSize = 4, color = '#FFCC00') {
  ctx.fillStyle = color;
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 / count) * i - Math.PI / 2;
    drawStar(ctx, cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, starSize);
  }
}

// MRZ helpers — norme OACI
function padMRZ(str, len, char = '<') {
  const s = String(str)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]/g, '<');
  return (s + char.repeat(len)).slice(0, len);
}
function yymmddFromFr(dateFr, fallback = '900101') {
  if (!dateFr || !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(dateFr)) return fallback;
  const [d, m, y] = dateFr.split('/');
  return `${y.slice(-2)}${m.padStart(2, '0')}${d.padStart(2, '0')}`;
}

// ────────────────────────────────────────────────
// Éléments de sécurité "à l'impression"
// ────────────────────────────────────────────────

// Lignes ondulées entrelacées (guilloché) — dégradé de couleurs sur la largeur
function guilloche(ctx, x, y, w, h, o = {}) {
  const { lines = 40, amp = 10, freq = 0.02, alpha = 0.25, colors = ['#2b5fc4', '#c43b7a'], lw = 0.8, phase = 0.35 } = o;
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  const g = ctx.createLinearGradient(x, 0, x + w, 0);
  colors.forEach((c, i) => g.addColorStop(colors.length === 1 ? 0 : i / (colors.length - 1), c));
  ctx.strokeStyle = g; ctx.lineWidth = lw; ctx.globalAlpha = alpha;
  for (let i = 0; i < lines; i++) {
    ctx.beginPath();
    for (let xx = 0; xx <= w; xx += 3) {
      const yy = y + h * (i / Math.max(1, lines - 1))
        + Math.sin(xx * freq + i * phase) * amp
        + Math.sin(xx * freq * 2.7 - i * phase * 1.7) * amp * 0.45;
      if (xx === 0) ctx.moveTo(x + xx, yy); else ctx.lineTo(x + xx, yy);
    }
    ctx.stroke();
  }
  ctx.restore();
}

// Rosace (courbes de Lissajous/épitrochoïdes superposées)
function rosette(ctx, cx, cy, R, o = {}) {
  const { n = 46, k = 7, alpha = 0.18, color = '#4a6fc7', lw = 0.7 } = o;
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.globalAlpha = alpha;
  for (let i = 0; i < n; i++) {
    ctx.beginPath();
    for (let t = 0; t <= Math.PI * 2 + 0.05; t += 0.025) {
      const r = R * (0.62 + 0.38 * Math.sin(k * t + i * 0.2)) * (0.55 + 0.45 * (i / n));
      const px = cx + Math.cos(t) * r, py = cy + Math.sin(t) * r;
      if (t === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath(); ctx.stroke();
  }
  ctx.restore();
}

// Micro-texte (lignes de texte minuscules, typiques des titres sécurisés)
function microText(ctx, text, x, y, w, size = 5, color = '#000', alpha = 0.35) {
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y - size - 1, w, size + 3); ctx.clip();
  ctx.fillStyle = color; ctx.globalAlpha = alpha; ctx.font = F('RPSemi', size);
  let s = '';
  while (ctx.measureText(s).width < w + 40) s += text + '  ';
  ctx.fillText(s, x, y);
  ctx.restore();
}

// Hologramme (feuille irisée + anneaux fins + étoiles + reflet)
function hologram(ctx, cx, cy, r, label = 'RF') {
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
  const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  ['#8be9ff', '#b79bff', '#ff9ad5', '#ffe38f', '#9dffc9', '#86b8ff'].forEach((c, i, a) => g.addColorStop(i / (a.length - 1), c));
  ctx.globalAlpha = 0.62; ctx.fillStyle = g; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  ctx.globalAlpha = 0.32; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 0.7;
  for (let i = 1; i <= 16; i++) { ctx.beginPath(); ctx.arc(cx, cy, (i * r) / 16, 0, Math.PI * 2); ctx.stroke(); }
  ctx.globalAlpha = 0.22; ctx.lineWidth = 1;
  for (let i = -r * 2; i < r * 2; i += 7) { ctx.beginPath(); ctx.moveTo(cx + i - r, cy + r); ctx.lineTo(cx + i + r, cy - r); ctx.stroke(); }
  ctx.globalAlpha = 0.85;
  drawEuroStars(ctx, cx, cy, r * 0.7, 12, r * 0.07, '#ffffff');
  ctx.fillStyle = 'rgba(255,255,255,0.95)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = F('RPXBold', Math.round(r * 0.5)); ctx.fillText(label, cx, cy + 1);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  const rg = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, 1, cx - r * 0.35, cy - r * 0.4, r * 0.9);
  rg.addColorStop(0, 'rgba(255,255,255,0.75)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.globalAlpha = 1; ctx.fillStyle = rg; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

function drawFlag(ctx, x, y, w, h) {
  ctx.save();
  roundedRect(ctx, x, y, w, h, 3); ctx.clip();
  ctx.fillStyle = '#0a3a9e'; ctx.fillRect(x, y, w / 3, h);
  ctx.fillStyle = '#ffffff'; ctx.fillRect(x + w / 3, y, w / 3, h);
  ctx.fillStyle = '#e1262d'; ctx.fillRect(x + (w * 2) / 3, y, w / 3, h);
  const gl = ctx.createLinearGradient(x, y, x + w, y + h);
  gl.addColorStop(0, 'rgba(255,255,255,0.25)'); gl.addColorStop(0.5, 'rgba(255,255,255,0)'); gl.addColorStop(1, 'rgba(0,0,0,0.12)');
  ctx.fillStyle = gl; ctx.fillRect(x, y, w, h);
  ctx.restore();
}

// Cartouche européen (cercle d'étoiles + lettre distinctive du pays)
function euBlock(ctx, x, y, w, h, letter = 'F') {
  ctx.save();
  ctx.fillStyle = '#0a3a9e'; roundedRect(ctx, x, y, w, h, 5); ctx.fill();
  drawEuroStars(ctx, x + w / 2, y + h / 2, h * 0.33, 12, h * 0.065);
  ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = F('RPXBold', Math.round(h * 0.36)); ctx.fillText(letter, x + w / 2, y + h / 2 + 1);
  ctx.restore();
}

// ────────────────────────────────────────────────
// Photo d'identité
// ────────────────────────────────────────────────

function drawCover(ctx, img, x, y, w, h, biasY = 0.22) {
  const s = Math.max(w / img.width, h / img.height);
  const sw = w / s, sh = h / s;
  const sx = (img.width - sw) / 2;
  const sy = (img.height - sh) * biasY;
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function drawSilhouette(ctx, x, y, w, h) {
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, '#d7dde8'); g.addColorStop(1, '#bcc5d6');
  ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#8f9bb3';
  ctx.beginPath(); ctx.arc(x + w / 2, y + h * 0.38, w * 0.2, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(x + w / 2, y + h * 0.95, w * 0.42, h * 0.3, 0, 0, Math.PI * 2); ctx.fill();
}

function drawPhoto(ctx, img, x, y, w, h) {
  ctx.save();
  roundedRect(ctx, x, y, w, h, 3); ctx.clip();
  if (img) drawCover(ctx, img, x, y, w, h); else drawSilhouette(ctx, x, y, w, h);
  // léger voile + vignettage : donne l'aspect d'une photo imprimée
  const v = ctx.createRadialGradient(x + w / 2, y + h / 2, w * 0.35, x + w / 2, y + h / 2, h * 0.8);
  v.addColorStop(0, 'rgba(255,255,255,0.04)'); v.addColorStop(1, 'rgba(0,0,0,0.18)');
  ctx.fillStyle = v; ctx.fillRect(x, y, w, h);
  // lignes de sécurité qui traversent le bas de la photo
  guilloche(ctx, x, y + h * 0.62, w, h * 0.38, { lines: 14, amp: 5, freq: 0.05, alpha: 0.22, colors: ['#ffffff', '#cfe0ff', '#ffd3e8'], lw: 0.9 });
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = 'rgba(40,50,70,0.55)'; ctx.lineWidth = 1.5;
  roundedRect(ctx, x, y, w, h, 3); ctx.stroke();
  ctx.restore();
}

// Image fantôme : portrait en niveaux de gris, très pâle, fondu sur les bords
function ghostPhoto(ctx, img, x, y, w, h, alpha = 0.24) {
  const c = createCanvas(w, h);
  const g = c.getContext('2d');
  if (img) drawCover(g, img, 0, 0, w, h); else drawSilhouette(g, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h);
  for (let i = 0; i < d.data.length; i += 4) {
    const v = d.data[i] * 0.3 + d.data[i + 1] * 0.59 + d.data[i + 2] * 0.11;
    const l = 95 + v * 0.5;
    d.data[i] = d.data[i + 1] = d.data[i + 2] = l;
  }
  g.putImageData(d, 0, 0);
  g.globalCompositeOperation = 'destination-in';
  const rg = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.66);
  rg.addColorStop(0, 'rgba(0,0,0,1)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = rg; g.fillRect(0, 0, w, h);
  ctx.save(); ctx.globalAlpha = alpha; ctx.drawImage(c, x, y); ctx.restore();
}

// Signature manuscrite stylisée à partir du nom du titulaire
function drawSignature(ctx, profile, x, y, w) {
  const p = String(profile.prenom || '').trim();
  const n = String(profile.nom || '').trim();
  const text = `${p ? p[0].toUpperCase() + '. ' : ''}${n.charAt(0).toUpperCase()}${n.slice(1).toLowerCase()}`.trim() || '—';
  ctx.save();
  ctx.translate(x, y); ctx.rotate(-0.05);
  ctx.fillStyle = '#1b2a6b';
  ctx.font = F('RPMedItal', 32);
  ctx.fillText(text, 0, 0, w);
  const tw = Math.min(w, ctx.measureText(text).width);
  ctx.strokeStyle = '#1b2a6b'; ctx.lineWidth = 1.7; ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-6, 9);
  ctx.bezierCurveTo(tw * 0.25, 18, tw * 0.55, -4, tw + 8, 7);
  ctx.stroke();
  ctx.restore();
}

// Texte vertical (numéro de série imprimé sur la tranche du document)
function verticalText(ctx, text, x, y, font, color, alpha = 1) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(-Math.PI / 2);
  ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.font = font;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

// Zone MRZ : chaque caractère centré dans une case de largeur fixe (aspect machine-readable)
function mrzLines(ctx, lines, x, y, cellW, lineH, size, color = '#111') {
  ctx.save();
  ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.font = F('RPSemi', size);
  lines.forEach((ln, row) => {
    for (let i = 0; i < ln.length; i++) ctx.fillText(ln[i], x + i * cellW + cellW / 2, y + row * lineH);
  });
  ctx.restore();
}

// Filigrane diagonal : le document reste clairement identifiable comme fictif (RP)
function fictifMark(ctx, W, H, color = '#000', alpha = 0.055) {
  ctx.save();
  ctx.translate(W / 2, H / 2); ctx.rotate(-0.38);
  ctx.fillStyle = color; ctx.globalAlpha = alpha; ctx.font = F('RPXBold', 22);
  const t = 'DOCUMENT FICTIF  •  ROLEPLAY  •  ';
  const tw = ctx.measureText(t).width;
  for (let row = -14; row <= 14; row++) {
    for (let col = -3; col <= 3; col++) ctx.fillText(t, col * tw + (row % 2 ? tw / 2 : 0) - W, row * 46);
  }
  ctx.restore();
}

// ────────────────────────────────────────────────
// Support "carte plastique" : ombre portée, coins arrondis, grain, reflet
// ────────────────────────────────────────────────

function newCard(W, H, radius = 46, pad = 42) {
  const canvas = createCanvas(W + pad * 2, H + pad * 2);
  const ctx = canvas.getContext('2d');
  const bg = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, 80, canvas.width / 2, canvas.height / 2, canvas.width * 0.75);
  bg.addColorStop(0, '#2a2f3a'); bg.addColorStop(1, '#0e1014');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.65)'; ctx.shadowBlur = 38; ctx.shadowOffsetY = 16;
  ctx.fillStyle = '#000'; roundedRect(ctx, pad, pad, W, H, radius); ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.translate(pad, pad);
  roundedRect(ctx, 0, 0, W, H, radius); ctx.clip();
  return { canvas, ctx, pad, W, H, radius };
}

function finishCard(card, seed) {
  const { canvas, ctx, pad, W, H, radius } = card;
  const r = rng(seed);
  // grain de la surface plastique
  for (let i = 0; i < 3200; i++) {
    ctx.globalAlpha = 0.025 + r() * 0.05;
    ctx.fillStyle = r() > 0.5 ? '#000' : '#fff';
    ctx.fillRect(r() * W, r() * H, 1.3, 1.3);
  }
  // fines rayures de laminage
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 0.6;
  for (let i = 0; i < 9; i++) {
    ctx.globalAlpha = 0.04 + r() * 0.05;
    const x0 = r() * W, y0 = r() * H, l = 40 + r() * 140, a = -0.5 + r() * 1.0;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + Math.cos(a) * l, y0 + Math.sin(a) * l); ctx.stroke();
  }
  // reflet diagonal du film plastique
  ctx.globalAlpha = 1;
  const gl = ctx.createLinearGradient(0, 0, W, H);
  gl.addColorStop(0, 'rgba(255,255,255,0.07)');
  gl.addColorStop(0.36, 'rgba(255,255,255,0)');
  gl.addColorStop(0.50, 'rgba(255,255,255,0.15)');
  gl.addColorStop(0.62, 'rgba(255,255,255,0)');
  gl.addColorStop(1, 'rgba(0,0,0,0.10)');
  ctx.fillStyle = gl; ctx.fillRect(0, 0, W, H);
  ctx.restore();
  // liseré du bord
  ctx.save();
  ctx.translate(pad, pad);
  ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 2;
  roundedRect(ctx, 1, 1, W - 2, H - 2, radius); ctx.stroke();
  ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 1;
  roundedRect(ctx, 3, 3, W - 6, H - 6, radius - 2); ctx.stroke();
  ctx.restore();
  return canvas.toBuffer('image/png');
}

// Fond "papier sécurisé" : dégradé + guilloché multicouche + rosace + micro-texte
function securityBackground(ctx, W, H, pal, seed) {
  const g = ctx.createLinearGradient(0, 0, W, H);
  pal.base.forEach((c, i) => g.addColorStop(i / (pal.base.length - 1), c));
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  guilloche(ctx, 0, 90, W, H - 180, { lines: 62, amp: 16, freq: 0.0105, alpha: 0.22, colors: pal.lines, lw: 0.8 });
  guilloche(ctx, 0, 70, W, H - 140, { lines: 46, amp: 12, freq: 0.017, alpha: 0.14, colors: pal.lines.slice().reverse(), lw: 0.7, phase: 0.52 });
  rosette(ctx, W * 0.78, H * 0.52, H * 0.40, { color: pal.rosette, alpha: 0.16 });
  rosette(ctx, W * 0.18, H * 0.55, H * 0.26, { color: pal.rosette, alpha: 0.10, k: 5 });
  // pavé d'iris print (dégradé arc-en-ciel très léger)
  const iris = ctx.createLinearGradient(0, 0, W, 0);
  ['rgba(120,170,255,0.0)', 'rgba(120,170,255,0.10)', 'rgba(255,150,200,0.10)', 'rgba(255,210,120,0.08)', 'rgba(120,230,190,0.10)', 'rgba(120,170,255,0.0)']
    .forEach((c, i, a) => iris.addColorStop(i / (a.length - 1), c));
  ctx.fillStyle = iris; ctx.fillRect(0, 0, W, H);
}

// ────────────────────────────────────────────────
// CARTE NATIONALE D'IDENTITÉ — format carte bancaire (ID-1)
// ────────────────────────────────────────────────

async function generateCarteIdentite(profile, avatarUrl) {
  { const cc = require('../core/compactCard');
    if (!RP_REALISTIC && cc.isCompact(profile.guildId || null)) {
      return cc.renderCompact({
        guildId: profile.guildId || null, theme: 'violet', title: "🪪 Carte d'identité",
        sub: `${fmt(profile.prenom, '')} ${fmt(profile.nom, '')}`.trim().toUpperCase(),
        blocks: [
          { label: 'Né(e) le', value: fmt(profile.dateNaissance) },
          { label: 'Lieu de naissance', value: fmt(profile.lieuNaissance) },
          { label: 'Sexe', value: fmt(profile.sexe) },
          { label: 'Nationalité', value: fmt(profile.nationalite) },
          { label: 'Délivrée le', value: fmt(profile.dateDelivrance) },
          { label: 'Expire le', value: fmt(profile.dateExpiration) }
        ],
        footerLeft: `N° ${fmt(profile.numeroCi)}`, footerRight: 'Carte fictive · RP'
      });
    } }

  ensureFonts();
  const W = 1011, H = 638;
  const card = newCard(W, H, 46);
  const { ctx } = card;
  const photo = await loadPhoto(avatarUrl);
  const seed = `ci-${profile.numeroCi || profile.nom || 'x'}`;

  // ── Fond sécurisé bleu / rose
  securityBackground(ctx, W, H, {
    base: ['#dde8f8', '#eceffa', '#f6e6ee', '#e3f0f4'],
    lines: ['#2f63c9', '#6a58c8', '#d0407f', '#1f9aa8'],
    rosette: '#4a6fc7'
  }, seed);

  // micro-texte sous l'en-tête et au-dessus de la MRZ
  microText(ctx, 'RÉPUBLIQUE FRANÇAISE · CARTE NATIONALE D\'IDENTITÉ · IDENTITY CARD', 0, 104, W, 5, '#10265c', 0.45);
  microText(ctx, 'RÉPUBLIQUE FRANÇAISE · CARTE NATIONALE D\'IDENTITÉ · IDENTITY CARD', 0, 110, W, 5, '#10265c', 0.25);

  // ── En-tête
  drawFlag(ctx, 36, 28, 54, 36);
  ctx.fillStyle = '#10265c';
  ctx.font = F('RPXBold', 30);
  ctx.fillText('RÉPUBLIQUE FRANÇAISE', 108, 52);
  ctx.fillStyle = '#2a3f7a';
  ctx.font = F('RPSemi', 15);
  ctx.fillText("CARTE NATIONALE D'IDENTITÉ  ·  IDENTITY CARD", 108, 78);
  euBlock(ctx, W - 118, 22, 82, 58, 'F');

  // ── Photo + image fantôme
  const px = 36, py = 128, pw = 232, ph = 300;
  drawPhoto(ctx, photo, px, py, pw, ph);
  ghostPhoto(ctx, photo, W - 150, 128, 112, 146, 0.24);

  // ── Champs
  const colA = 300, colB = 640;
  const label = (t, x, y) => { ctx.fillStyle = '#3b4f86'; ctx.font = F('RPSemi', 11); ctx.fillText(t.toUpperCase(), x, y); };
  const value = (t, x, y, size = 21, maxW = 330) => { ctx.fillStyle = '#0c1226'; ctx.font = F('RPBold', size); ctx.fillText(fmt(t), x, y, maxW); };
  const row = (y, l1, v1, l2, v2, size) => {
    label(l1, colA, y); value(v1, colA, y + 24, size, l2 ? 320 : 560);
    if (l2) { label(l2, colB, y); value(v2, colB, y + 24, size, 220); }
  };

  row(140, 'Nom / Surname', String(profile.nom || '—').toUpperCase(), null, null, 28);
  row(204, 'Prénom(s) / Given name(s)', profile.prenom || '—', null, null, 24);
  row(268, 'Sexe / Sex', profile.sexe || '—', 'Nationalité / Nationality', profile.nationalite || 'Française');
  row(330, 'Date de naissance / Date of birth', profile.dateNaissance || '—', 'Lieu de naissance / Place of birth', profile.lieuNaissance || '—');
  row(392, profile.taille ? 'Taille / Height' : 'Date de délivrance / Issue date',
    profile.taille ? `${profile.taille} cm` : (profile.dateDelivrance || '—'),
    'N° du document / Document No.', profile.numeroCi || '—');

  // Date d'expiration + signature
  label("Date d'expiration / Expiry date", colA, 454);
  value(profile.dateExpiration || '—', colA, 478, 21, 300);
  label('Signature du titulaire / Holder’s signature', colB, 454);
  drawSignature(ctx, profile, colB + 6, 482, 210);

  // ── Hologramme à cheval sur la photo
  hologram(ctx, px + pw - 30, py + ph - 8, 46, 'RF');

  // ── Numéro de série vertical (encre rouge)
  verticalText(ctx, fmt(profile.numeroCi, '').toUpperCase(), W - 22, 440, F('RPBold', 20), '#c4202f', 0.85);

  // ── Zone MRZ (TD1 — 3 lignes de 30)
  const mrzTop = H - 118;
  const band = ctx.createLinearGradient(0, mrzTop, 0, H);
  band.addColorStop(0, 'rgba(255,255,255,0.88)'); band.addColorStop(1, 'rgba(244,246,252,0.95)');
  ctx.fillStyle = band; ctx.fillRect(0, mrzTop, W, 118);
  ctx.strokeStyle = 'rgba(16,38,92,0.35)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, mrzTop); ctx.lineTo(W, mrzTop); ctx.stroke();

  const numCard = padMRZ(profile.numeroCi || '000000000', 9, '0');
  const ddn = yymmddFromFr(profile.dateNaissance, '900101');
  const exp = yymmddFromFr(profile.dateExpiration || '01/01/2035', '350101');
  const sx = (profile.sexe || 'X').toUpperCase()[0] || 'X';
  const l1 = `IDFRA${numCard}0`.padEnd(30, '<');
  const l2 = `${ddn}0${sx}${exp}0FRA`.padEnd(29, '<') + '0';
  const nomPrenom = `${padMRZ(profile.nom || 'UNKNOWN', 40).replace(/<+$/, '')}<<${padMRZ(profile.prenom || 'UNKNOWN', 40).replace(/<+$/, '')}`.padEnd(30, '<').slice(0, 30);
  const cw = (W - 72) / 30;
  mrzLines(ctx, [l1, l2, nomPrenom], 36, mrzTop + 36, cw, 32, 29);

  fictifMark(ctx, W, H, '#10265c', 0.05);
  return finishCard(card, seed);
}

// ────────────────────────────────────────────────
// PERMIS DE CONDUIRE — format carte bancaire (modèle européen rose)
// ────────────────────────────────────────────────

const CATEGORIES_PERMIS = ['AM', 'A1', 'A2', 'A', 'B1', 'B', 'BE', 'C1', 'C', 'D1', 'D'];

async function generatePermis(profile, avatarUrl) {
  { const cc = require('../core/compactCard');
    if (!RP_REALISTIC && cc.isCompact(profile.guildId || null)) {
      const cats = (profile.permisCategories || '').split(',').filter(Boolean);
      return cc.renderCompact({
        guildId: profile.guildId || null, theme: 'amber', title: '🚗 Permis de conduire',
        sub: `${fmt(profile.prenom, '')} ${fmt(profile.nom, '')}`.trim().toUpperCase(),
        blocks: [
          { label: 'Né(e) le', value: fmt(profile.dateNaissance) },
          { label: 'Lieu de naissance', value: fmt(profile.lieuNaissance) },
          { label: 'Délivré le', value: fmt(profile.dateDelivrance) },
          { label: 'Expire le', value: fmt(profile.dateExpiration) }
        ],
        pills: cats.length ? cats.map(c => ({ text: c, tone: 'accent' })) : [{ text: 'Aucune catégorie', tone: 'bad' }],
        footerLeft: `N° ${fmt(profile.numeroPermis)}`, footerRight: 'Permis fictif · RP'
      });
    } }

  ensureFonts();
  const W = 1011, H = 638;
  const card = newCard(W, H, 46);
  const { ctx } = card;
  const photo = await loadPhoto(avatarUrl);
  const seed = `pc-${profile.numeroPermis || profile.nom || 'x'}`;

  // ── Fond sécurisé rose / violet / orangé
  securityBackground(ctx, W, H, {
    base: ['#f9e3ee', '#fbeee6', '#efe6f7', '#f8e6ea'],
    lines: ['#c23a6c', '#7a52b8', '#e0883c', '#c23a6c'],
    rosette: '#b0457c'
  }, seed);
  microText(ctx, 'PERMIS DE CONDUIRE · DRIVING LICENCE · RÉPUBLIQUE FRANÇAISE', 0, 100, W, 5, '#6b1c42', 0.45);
  microText(ctx, 'PERMIS DE CONDUIRE · DRIVING LICENCE · RÉPUBLIQUE FRANÇAISE', 0, 106, W, 5, '#6b1c42', 0.25);

  // ── En-tête
  drawFlag(ctx, 36, 26, 48, 32);
  ctx.fillStyle = '#5a1535';
  ctx.font = F('RPBold', 15);
  ctx.fillText('RÉPUBLIQUE FRANÇAISE', 96, 48);
  ctx.fillStyle = '#7a1d45';
  ctx.font = F('RPXBold', 34);
  ctx.fillText('PERMIS DE CONDUIRE', 330, 50);
  ctx.fillStyle = '#8a3b5f';
  ctx.font = F('RPSemi', 14);
  ctx.fillText('DRIVING LICENCE', 332, 76);
  euBlock(ctx, W - 118, 20, 82, 58, 'F');

  // ── Photo (champ gauche) + fantôme
  const px = 36, py = 122, pw = 200, ph = 250;
  drawPhoto(ctx, photo, px, py, pw, ph);
  ghostPhoto(ctx, photo, W - 156, 122, 118, 154, 0.3);

  // Signature sous la photo (champ 7)
  ctx.fillStyle = '#7a1d45'; ctx.font = F('RPBold', 13);
  ctx.fillText('7.', 40, 412);
  ctx.strokeStyle = 'rgba(90,21,53,0.45)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(60, 418); ctx.lineTo(238, 418); ctx.stroke();
  drawSignature(ctx, profile, 70, 410, 160);

  // ── Champs numérotés
  const colA = 268, colB = 580;
  const field = (n, text, x, y, v, size = 20, maxW = 300) => {
    ctx.fillStyle = '#c2305f'; ctx.font = F('RPXBold', 15);
    ctx.fillText(n, x, y);
    const nw = ctx.measureText(n).width;
    ctx.fillStyle = '#7d4560'; ctx.font = F('RPSemi', 11);
    ctx.fillText(text.toUpperCase(), x + nw + 6, y);
    ctx.fillStyle = '#1d0c16'; ctx.font = F('RPBold', size);
    ctx.fillText(fmt(v), x, y + 26, maxW);
  };

  field('1.', 'Nom / Surname', colA, 138, String(profile.nom || '—').toUpperCase(), 26, 560);
  field('2.', 'Prénom(s) / Given name(s)', colA, 200, profile.prenom || '—', 24, 560);
  const lieu = [profile.dateNaissance, profile.lieuNaissance].filter(Boolean).join('  à  ') || '—';
  field('3.', 'Date et lieu de naissance / Date and place of birth', colA, 262, lieu, 20, 560);
  field('4a.', 'Délivrance / Issue', colA, 324, profile.dateDelivrance || '—');
  field('4b.', 'Expiration / Expiry', colB, 324, profile.dateExpiration || '—');
  field('4c.', 'Autorité / Authority', colA, 386, 'Préfecture de Paris', 19);
  field('5.', 'N° du permis / Licence No.', colB, 386, profile.numeroPermis || '—', 22, 260);

  // ── Hologramme (zone centrale droite)
  hologram(ctx, W - 96, 340, 50, 'RF');

  // ── Tableau des catégories (verso rendu sur la même carte)
  const tx = 36, ty = 446, labelW = 66;
  const cw = (W - 72 - labelW) / CATEGORIES_PERMIS.length;
  const rowH = [40, 36, 36];
  const selected = new Set((profile.permisCategories || '').split(',').filter(Boolean));
  const short = d => {
    if (!d) return '';
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(d);
    return m ? `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3].slice(2)}` : d;
  };
  const exp = profile.dateExpirationPermis || profile.dateExpiration;

  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  roundedRect(ctx, tx, ty, W - 72, rowH[0] + rowH[1] + rowH[2], 6); ctx.fill();
  ctx.strokeStyle = 'rgba(122,29,69,0.55)'; ctx.lineWidth = 1.2;
  roundedRect(ctx, tx, ty, W - 72, rowH[0] + rowH[1] + rowH[2], 6); ctx.stroke();
  ctx.lineWidth = 0.8; ctx.strokeStyle = 'rgba(122,29,69,0.35)';
  let yy = ty;
  for (let r = 0; r < 2; r++) { yy += rowH[r]; ctx.beginPath(); ctx.moveTo(tx, yy); ctx.lineTo(tx + W - 72, yy); ctx.stroke(); }
  ctx.beginPath(); ctx.moveTo(tx + labelW, ty); ctx.lineTo(tx + labelW, ty + rowH[0] + rowH[1] + rowH[2]); ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#c2305f'; ctx.font = F('RPXBold', 13);
  ctx.fillText('9.', tx + 20, ty + 25);
  ctx.fillText('10.', tx + 22, ty + rowH[0] + 23);
  ctx.fillText('11.', tx + 22, ty + rowH[0] + rowH[1] + 23);

  CATEGORIES_PERMIS.forEach((cat, i) => {
    const cx = tx + labelW + i * cw;
    const on = selected.has(cat);
    if (i > 0) { ctx.beginPath(); ctx.moveTo(cx, ty); ctx.lineTo(cx, ty + rowH[0] + rowH[1] + rowH[2]); ctx.stroke(); }
    if (on) {
      ctx.fillStyle = 'rgba(194,48,95,0.14)';
      ctx.fillRect(cx + 1, ty + 1, cw - 1, rowH[0] + rowH[1] + rowH[2] - 2);
    }
    ctx.fillStyle = on ? '#7a1d45' : 'rgba(122,29,69,0.38)';
    ctx.font = F(on ? 'RPXBold' : 'RPBold', 18);
    ctx.fillText(cat, cx + cw / 2, ty + 27);
    if (on) {
      ctx.fillStyle = '#1d0c16'; ctx.font = F('RPSemi', 13);
      ctx.fillText(short(profile.dateDelivrance), cx + cw / 2, ty + rowH[0] + 23);
      ctx.fillText(short(exp), cx + cw / 2, ty + rowH[0] + rowH[1] + 23);
    }
  });
  ctx.restore();

  // ── Pied de carte : mention RP, micro-texte + numéro vertical
  ctx.textAlign = 'left';
  ctx.fillStyle = '#7d4560'; ctx.font = F('RPSemi', 12);
  ctx.fillText('12.  Permis fictif · RP — sans valeur en dehors du serveur', 40, 592);
  microText(ctx, 'PERMIS DE CONDUIRE · DRIVING LICENCE · RÉPUBLIQUE FRANÇAISE', 0, H - 18, W, 5, '#6b1c42', 0.4);
  verticalText(ctx, fmt(profile.numeroPermis, '').toUpperCase(), W - 20, 420, F('RPBold', 20), '#c4202f', 0.85);

  fictifMark(ctx, W, H, '#6b1c42', 0.05);
  return finishCard(card, seed);
}

// ────────────────────────────────────────────────
// PASSEPORT — double page (page d'identité + page de visas)
// ────────────────────────────────────────────────

async function generatePasseport(profile, avatarUrl) {
  { const cc = require('../core/compactCard');
    if (!RP_REALISTIC && cc.isCompact(profile.guildId || null)) {
      return cc.renderCompact({
        guildId: profile.guildId || null, theme: 'cyan', title: '🛂 Passeport',
        sub: `${fmt(profile.prenom, '')} ${fmt(profile.nom, '')}`.trim().toUpperCase(),
        blocks: [
          { label: 'Né(e) le', value: fmt(profile.dateNaissance) },
          { label: 'Lieu de naissance', value: fmt(profile.lieuNaissance) },
          { label: 'Sexe', value: fmt(profile.sexe) },
          { label: 'Nationalité', value: fmt(profile.nationalite) },
          { label: 'Délivré le', value: fmt(profile.dateDelivrance) },
          { label: 'Expire le', value: fmt(profile.dateExpiration) }
        ],
        footerLeft: `N° ${fmt(profile.numeroCi)}`, footerRight: 'Passeport fictif · RP'
      });
    } }

  ensureFonts();
  const W = 1400, H = 900;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const photo = await loadPhoto(avatarUrl);
  const seed = `pa-${profile.numeroCi || profile.nom || 'x'}`;
  const r = rng(seed);

  // ── Support : couverture bleu nuit visible autour des pages
  const desk = ctx.createLinearGradient(0, 0, W, H);
  desk.addColorStop(0, '#0f1c3a'); desk.addColorStop(1, '#17284e');
  ctx.fillStyle = desk; ctx.fillRect(0, 0, W, H);

  const PW = 640, PH = 800, PY = 50, LX = 50, RX = 710;

  // ombre portée des deux pages
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 30; ctx.shadowOffsetY = 10;
  ctx.fillStyle = '#000';
  roundedRect(ctx, LX, PY, PW, PH, 14); ctx.fill();
  roundedRect(ctx, RX, PY, PW, PH, 14); ctx.fill();
  ctx.restore();

  const pal = {
    base: ['#e6eef3', '#f3efe3', '#f1e8ee', '#e5f0ee'],
    lines: ['#2d6fb0', '#2a9d8f', '#b8498a', '#2d6fb0'],
    rosette: '#2d6fb0'
  };
  const ink = '#10265c', lab = '#3b4f86';

  // ═══════════════ PAGE DE GAUCHE — IDENTITÉ ═══════════════
  ctx.save();
  ctx.translate(LX, PY);
  roundedRect(ctx, 0, 0, PW, PH, 14); ctx.clip();
  securityBackground(ctx, PW, PH, pal, seed);

  // En-tête
  drawFlag(ctx, 34, 28, 52, 35);
  ctx.fillStyle = ink; ctx.font = F('RPXBold', 24);
  ctx.fillText('PASSEPORT', 100, 48);
  ctx.fillStyle = '#2a3f7a'; ctx.font = F('RPSemi', 13);
  ctx.fillText('RÉPUBLIQUE FRANÇAISE  ·  PASSPORT', 101, 68);
  euBlock(ctx, PW - 104, 24, 70, 48, 'F');
  microText(ctx, 'PASSEPORT · PASSPORT · RÉPUBLIQUE FRANÇAISE', 0, 96, PW, 5, ink, 0.45);
  microText(ctx, 'PASSEPORT · PASSPORT · RÉPUBLIQUE FRANÇAISE', 0, 102, PW, 5, ink, 0.25);

  const lbl = (t, x, y) => { ctx.fillStyle = lab; ctx.font = F('RPSemi', 11); ctx.fillText(t.toUpperCase(), x, y); };
  const val = (t, x, y, size = 20, maxW = 300) => { ctx.fillStyle = '#0c1226'; ctx.font = F('RPBold', size); ctx.fillText(fmt(t), x, y, maxW); };

  // Type / Code / N°
  lbl('Type / Type', 34, 134);          val('P', 34, 160, 26);
  lbl('Code / Code', 120, 134);         val('FRA', 120, 160, 26);
  lbl('N° du passeport / Passport No.', 240, 134); val(profile.numeroCi || '—', 240, 160, 26, 330);

  // Photo + hologramme + fantôme
  const px = 34, py = 196, pw = 230, ph = 300;
  drawPhoto(ctx, photo, px, py, pw, ph);
  verticalText(ctx, fmt(profile.numeroCi, '').toUpperCase(), px + pw - 8, py + ph - 14, F('RPBold', 15), '#ffffff', 0.5);
  hologram(ctx, px + pw - 22, py + ph + 2, 44, 'RF');
  ghostPhoto(ctx, photo, 506, 572, 104, 124, 0.42);

  // Champs d'identité
  const cx1 = 292, cx2 = 512;
  lbl('Nom / Surname', cx1, 212);                    val(String(profile.nom || '—').toUpperCase(), cx1, 240, 26, 320);
  lbl('Prénom(s) / Given name(s)', cx1, 272);        val(profile.prenom || '—', cx1, 300, 24, 320);
  lbl('Nationalité / Nationality', cx1, 332);        val(profile.nationalite || 'Française', cx1, 358, 20, 170);
  lbl('Sexe / Sex', cx2, 332);                       val(profile.sexe || '—', cx2, 358, 20, 120);
  lbl('Date de naissance / Date of birth', cx1, 392); val(profile.dateNaissance || '—', cx1, 418, 20, 170);
  lbl('Taille / Height', cx2, 392);                  val(profile.taille ? `${profile.taille} cm` : '—', cx2, 418, 20, 130);
  lbl('Lieu de naissance / Place of birth', cx1, 452); val(profile.lieuNaissance || '—', cx1, 478, 20, 320);

  // Dates + autorité
  lbl('Date de délivrance / Date of issue', 34, 548);   val(profile.dateDelivrance || '—', 34, 574, 19, 200);
  lbl("Date d'expiration / Date of expiry", 306, 548);  val(profile.dateExpiration || '—', 306, 574, 19, 200);
  lbl('Autorité / Authority', 34, 608);                 val('PRÉFECTURE DE PARIS', 34, 634, 17, 260);

  // Signature
  lbl('Signature du titulaire / Holder’s signature', 306, 608);
  ctx.strokeStyle = 'rgba(16,38,92,0.4)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(306, 660); ctx.lineTo(500, 660); ctx.stroke();
  drawSignature(ctx, profile, 314, 652, 180);

  // Zone MRZ (TD3 — 2 lignes de 44)
  const mrzTop = PH - 96;
  const band = ctx.createLinearGradient(0, mrzTop, 0, PH);
  band.addColorStop(0, 'rgba(255,255,255,0.9)'); band.addColorStop(1, 'rgba(244,246,250,0.96)');
  ctx.fillStyle = band; ctx.fillRect(0, mrzTop, PW, 96);
  ctx.strokeStyle = 'rgba(16,38,92,0.35)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, mrzTop); ctx.lineTo(PW, mrzTop); ctx.stroke();

  const num = padMRZ(profile.numeroCi || '000000000', 9, '0');
  const ddn = yymmddFromFr(profile.dateNaissance, '900101');
  const exp = yymmddFromFr(profile.dateExpiration || '01/01/2035', '350101');
  const sx = (profile.sexe || 'X').toUpperCase()[0] || 'X';
  const nomClean = padMRZ(profile.nom || 'UNKNOWN', 39).replace(/<+$/, '');
  const preClean = padMRZ(profile.prenom || 'UNKNOWN', 39).replace(/<+$/, '');
  const m1 = `P<FRA${nomClean}<<${preClean}`.padEnd(44, '<').slice(0, 44);
  const m2 = `${num}0FRA${ddn}0${sx}${exp}0`.padEnd(42, '<') + '00';
  mrzLines(ctx, [m1, m2], 30, mrzTop + 38, (PW - 60) / 44, 34, 19);

  fictifMark(ctx, PW, PH, ink, 0.05);
  // ombre de reliure
  const sp = ctx.createLinearGradient(PW - 90, 0, PW, 0);
  sp.addColorStop(0, 'rgba(0,0,0,0)'); sp.addColorStop(1, 'rgba(0,0,0,0.30)');
  ctx.fillStyle = sp; ctx.fillRect(PW - 90, 0, 90, PH);
  ctx.restore();

  // ═══════════════ PAGE DE DROITE — VISAS ═══════════════
  ctx.save();
  ctx.translate(RX, PY);
  roundedRect(ctx, 0, 0, PW, PH, 14); ctx.clip();
  securityBackground(ctx, PW, PH, {
    base: ['#f1eee2', '#e8f0ef', '#f1e8ee', '#f3efe3'],
    lines: ['#2a9d8f', '#2d6fb0', '#b8498a', '#2a9d8f'],
    rosette: '#2a9d8f'
  }, seed + 'v');

  ctx.fillStyle = ink; ctx.font = F('RPXBold', 26);
  ctx.fillText('VISAS', 36, 60);
  ctx.fillStyle = '#2a3f7a'; ctx.font = F('RPSemi', 12);
  ctx.fillText('RÉPUBLIQUE FRANÇAISE  ·  PASSEPORT', 36, 80);
  microText(ctx, 'VISAS · VISAS · RÉPUBLIQUE FRANÇAISE · PASSEPORT', 0, 96, PW, 5, ink, 0.45);

  // cadres de visa (2 × 4), pointillés façon encadrement imprimé
  const gx = 36, gy = 118, cols = 2, rows = 4, gw = (PW - 72) / cols, gh = 150;
  ctx.setLineDash([5, 4]);
  for (let rr = 0; rr < rows; rr++) {
    for (let cc = 0; cc < cols; cc++) {
      const x = gx + cc * gw, y = gy + rr * gh;
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      roundedRect(ctx, x + 4, y + 4, gw - 14, gh - 14, 6); ctx.fill();
      ctx.strokeStyle = 'rgba(16,38,92,0.38)'; ctx.lineWidth = 1;
      roundedRect(ctx, x + 4, y + 4, gw - 14, gh - 14, 6); ctx.stroke();
    }
  }
  ctx.setLineDash([]);
  for (let rr = 0; rr < rows; rr++) {
    for (let cc = 0; cc < cols; cc++) {
      const x = gx + cc * gw, y = gy + rr * gh;
      ctx.fillStyle = lab; ctx.font = F('RPSemi', 10);
      ctx.fillText('VISA', x + 14, y + 22);
      ctx.strokeStyle = 'rgba(16,38,92,0.18)'; ctx.lineWidth = 0.8;
      for (let i = 1; i <= 3; i++) { ctx.beginPath(); ctx.moveTo(x + 14, y + 38 + i * 26); ctx.lineTo(x + gw - 24, y + 38 + i * 26); ctx.stroke(); }
    }
  }

  // tampons d'encre légers (aléatoires mais stables pour un même titulaire)
  const stamp = (x, y, rad, text, col, rot) => {
    ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.globalAlpha = 0.45;
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(0, 0, rad, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(0, 0, rad - 7, 0, Math.PI * 2); ctx.stroke();
    ctx.textAlign = 'center'; ctx.font = F('RPXBold', 13); ctx.fillText(text, 0, 5);
    ctx.restore();
  };
  stamp(gx + gw * 0.72, gy + gh * 0.55, 42, 'ENTRÉE · RP', '#1f4fa8', -0.2 + r() * 0.3);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#6b7aa6'; ctx.font = F('RPMed', 11);
  ctx.fillText('Page 3', PW / 2 - 18, PH - 20);

  fictifMark(ctx, PW, PH, ink, 0.05);
  const sp2 = ctx.createLinearGradient(0, 0, 90, 0);
  sp2.addColorStop(0, 'rgba(0,0,0,0.30)'); sp2.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sp2; ctx.fillRect(0, 0, 90, PH);
  ctx.restore();

  // Couture de reliure
  ctx.strokeStyle = 'rgba(210,220,245,0.55)'; ctx.lineWidth = 2; ctx.setLineDash([10, 9]);
  ctx.beginPath(); ctx.moveTo(W / 2, 70); ctx.lineTo(W / 2, H - 70); ctx.stroke();
  ctx.setLineDash([]);

  // Tranche des pages (effet épaisseur) + reflet global + grain
  for (let i = 0; i < 6; i++) {
    ctx.strokeStyle = `rgba(255,255,255,${0.16 - i * 0.02})`; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(RX + PW + 3 + i * 2, PY + 14); ctx.lineTo(RX + PW + 3 + i * 2, PY + PH - 14); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(LX - 3 - i * 2, PY + 14); ctx.lineTo(LX - 3 - i * 2, PY + PH - 14); ctx.stroke();
  }
  const gl = ctx.createLinearGradient(0, 0, W, H);
  gl.addColorStop(0, 'rgba(255,255,255,0.05)'); gl.addColorStop(0.5, 'rgba(255,255,255,0.10)'); gl.addColorStop(1, 'rgba(0,0,0,0.08)');
  ctx.fillStyle = gl; ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 5000; i++) {
    ctx.globalAlpha = 0.02 + r() * 0.04;
    ctx.fillStyle = r() > 0.5 ? '#000' : '#fff';
    ctx.fillRect(r() * W, r() * H, 1.3, 1.3);
  }
  ctx.globalAlpha = 1;

  return canvas.toBuffer('image/png');
}

module.exports = {
  CATEGORIES_PERMIS,
  generateCarteIdentite,
  generatePermis,
  generatePasseport,
};