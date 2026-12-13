'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Carte « tableau de bord » de /user-stats et /server-stats (vue d'ensemble).
// Même thème que les logs « Message envoyé » : fond anthracite, bandeau d'en-tête
// avec tuile (avatar / icône du serveur), titre, sous-titre, pastille à droite,
// tuiles de stats, graphique messages + vocal, panneau latéral et pied de carte.
//
// await generateStatsCard({
//   avatarUrl, title, sub, pill,
//   tiles:  [{ label, value, dot, delta, deltaTone: 'up'|'down'|'dim' }]  (4 max)
//   labels, messages, voice,                       // séries jour par jour
//   panels: [{ title, rows: [{ label, value }], empty, text }]
//   footerLeft, footerRight
// }) -> Buffer PNG
// ─────────────────────────────────────────────────────────────────────────

const path = require('path');
const fs = require('fs');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
const { preloadEmojis, drawRich, fitSize, truncateRich } = require('../core/cardEmoji');

const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
let FONT = 'sans-serif';
let FONT_BOLD = 'sans-serif';
try {
  const b = path.join(FONT_DIR, 'Poppins-Bold.ttf');
  const r = path.join(FONT_DIR, 'Poppins-Regular.ttf');
  if (fs.existsSync(b) && fs.existsSync(r)) {
    GlobalFonts.registerFromPath(b, 'StatsCardBold');
    GlobalFonts.registerFromPath(r, 'StatsCardRegular');
    FONT = 'StatsCardRegular';
    FONT_BOLD = 'StatsCardBold';
  }
} catch { /* police système */ }

const W = 1076;
const PX = 48;
const BAND_H = 112;
const TILE_S = 72;

// Palette plate sombre commune à TOUTES les cartes du bot (fond #0e0f12, carte #16171b, accent bleu)
const P = {
  bg: '#0e0f12',
  card: '#16171b',
  band: '#16171b',
  line: '#2a2c32',
  border: '#0e0f12',
  box: '#0e0f12',
  text: '#f4f5f7',
  muted: '#80848e',
  dim: '#646872',
  accent: '#246eff',
  accentLight: '#bed2ff',
  violet: '#a78bfa',
  green: '#2ecc71',
  red: '#ff6b7a',
  gold: '#f5c542',
  silver: '#cbd5e1',
  bronze: '#e8a15a'
};

const hexRgb = h => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const rgba = (h, a) => { const [r, g, b] = hexRgb(h); return `rgba(${r},${g},${b},${a})`; };

function roundRect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const clean = t => String(t ?? '').replace(/\s+/g, ' ').trim();
const fmtN = n => Math.round(n).toLocaleString('fr-FR');

function niceMax(v) {
  if (v <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(v));
  const f = v / pow;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nf * pow;
}

async function chargerImage(url) {
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await loadImage(Buffer.from(await res.arrayBuffer()));
  } catch { return null; }
}

// ── Morceaux ────────────────────────────────────────────────────────────
function drawBand(ctx, s, img) {
  ctx.fillStyle = P.line;
  ctx.fillRect(PX, BAND_H - 2, W - 2 * PX, 1);

  // Tuile : avatar / icône (ou initiale)
  const ty = (BAND_H - TILE_S) / 2;
  roundRect(ctx, PX, ty, TILE_S, TILE_S, 18);
  ctx.fillStyle = rgba(P.accent, 0.16);
  ctx.fill();
  if (img) {
    ctx.save();
    roundRect(ctx, PX, ty, TILE_S, TILE_S, 18);
    ctx.clip();
    ctx.drawImage(img, PX, ty, TILE_S, TILE_S);
    ctx.restore();
  } else {
    const ini = (clean(s.title).replace(/[^\p{L}\p{N}]/gu, '')[0] || '?').toUpperCase();
    drawRich(ctx, ini, PX + TILE_S / 2, ty + TILE_S / 2 + 13, FONT_BOLD, 36, { color: P.accentLight, align: 'center' });
  }
  roundRect(ctx, PX, ty, TILE_S, TILE_S, 18);
  ctx.lineWidth = 2;
  ctx.strokeStyle = rgba(P.accent, 0.45);
  ctx.stroke();

  // Pastille à droite
  let pillW = 0;
  if (s.pill) {
    const pill = clean(s.pill);
    ctx.font = `16px ${FONT}`;
    pillW = Math.min(360, ctx.measureText(pill).width + 40);
    const pxr = W - PX - pillW, py = BAND_H / 2 - 20;
    roundRect(ctx, pxr, py, pillW, 40, 20);
    ctx.fillStyle = rgba(P.accent, 0.12);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = rgba(P.accent, 0.55);
    ctx.stroke();
    drawRich(ctx, truncateRich(pill, 40), pxr + pillW / 2, py + 26, FONT, 16, { color: P.text, align: 'center' });
  }

  // Titre + sous-titre
  const tx = PX + TILE_S + 22;
  const maxW = W - PX - tx - (pillW ? pillW + 20 : 0);
  const title = truncateRich(clean(s.title), 40);
  drawRich(ctx, title, tx, s.sub ? 54 : 66, FONT_BOLD, fitSize(ctx, title, FONT_BOLD, 26, maxW, 16), { color: P.text });
  if (s.sub) {
    const sub = truncateRich(clean(s.sub), 70);
    drawRich(ctx, sub, tx, 86, FONT, fitSize(ctx, sub, FONT, 19, maxW, 14), { color: P.muted });
  }
}

function drawTiles(ctx, tiles, y) {
  const n = Math.max(1, tiles.length);
  const gap = 16, h = 118;
  const w = (W - 2 * PX - gap * (n - 1)) / n;
  tiles.forEach((t, i) => {
    const x = PX + i * (w + gap);
    roundRect(ctx, x, y, w, h, 16);
    ctx.fillStyle = P.box;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = P.line;
    ctx.stroke();

    ctx.fillStyle = t.dot || P.accent;
    ctx.beginPath();
    ctx.arc(x + 26, y + 30, 6, 0, Math.PI * 2);
    ctx.fill();
    drawRich(ctx, clean(t.label), x + 40, y + 36, FONT, 16, { color: P.muted });

    const val = clean(t.value);
    drawRich(ctx, val, x + 20, y + 80, FONT_BOLD, fitSize(ctx, val, FONT_BOLD, 36, w - 40, 18), { color: P.text });

    if (t.delta) {
      const col = t.deltaTone === 'up' ? P.green : t.deltaTone === 'down' ? P.red : P.dim;
      const d = clean(t.delta);
      drawRich(ctx, d, x + 20, y + 104, FONT, fitSize(ctx, d, FONT, 14, w - 40, 11), { color: col });
    }
  });
  return y + h;
}

function drawChart(ctx, s, x, y, w, h) {
  roundRect(ctx, x, y, w, h, 16);
  ctx.fillStyle = P.box;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = P.line;
  ctx.stroke();

  drawRich(ctx, s.chartTitle || 'Activité par jour', x + 22, y + 38, FONT_BOLD, 19, { color: P.text });

  // Légende
  const lx = x + w - 22;
  ctx.font = `14px ${FONT}`;
  const wVoc = ctx.measureText('Vocal').width;
  const wMsg = ctx.measureText('Messages').width;
  drawRich(ctx, 'Vocal', lx, y + 34, FONT, 14, { color: P.muted, align: 'right' });
  ctx.strokeStyle = P.violet;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(lx - wVoc - 26, y + 29);
  ctx.lineTo(lx - wVoc - 8, y + 29);
  ctx.stroke();
  const mx = lx - wVoc - 44;
  drawRich(ctx, 'Messages', mx, y + 34, FONT, 14, { color: P.muted, align: 'right' });
  roundRect(ctx, mx - wMsg - 22, y + 22, 13, 13, 3);
  ctx.fillStyle = P.accent;
  ctx.fill();

  const msgs = s.messages || [];
  const voc = s.voice || [];
  const n = Math.max(1, msgs.length);
  const vMax = Math.max(0, ...voc);
  if (vMax > 0) drawRich(ctx, `Vocal max : ${dureeCourte(vMax)}`, lx, y + 56, FONT, 13, { color: P.violet, align: 'right' });

  const plot = { l: x + 58, r: x + w - 26, t: y + 76, b: y + h - 46 };
  const mMax = niceMax(Math.max(0, ...msgs));

  // Grille + axe Y (messages)
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const gy = plot.b - ((plot.b - plot.t) * i) / 4;
    ctx.strokeStyle = P.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plot.l, gy);
    ctx.lineTo(plot.r, gy);
    ctx.stroke();
    ctx.font = `13px ${FONT}`;
    ctx.fillStyle = P.dim;
    ctx.textAlign = 'right';
    const v = (mMax * i) / 4;
    ctx.fillText(Number.isInteger(v) ? fmtN(v) : v.toLocaleString('fr-FR', { maximumFractionDigits: 1 }), plot.l - 12, gy);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  const step = (plot.r - plot.l) / n;
  const bw = Math.max(4, Math.min(44, step * 0.55));
  const cx = i => plot.l + step * (i + 0.5);

  // Barres (messages)
  msgs.forEach((v, i) => {
    if (!(v > 0)) return;
    const bh = Math.max(4, ((plot.b - plot.t) * v) / mMax);
    const bx = cx(i) - bw / 2, by = plot.b - bh;
    roundRect(ctx, bx, by, bw, bh, Math.min(5, bw / 2));
    ctx.fillStyle = P.accent;
    ctx.fill();
  });

  // Courbe (vocal, échelle propre)
  if (voc.length) {
    const vy = v => plot.b - (vMax > 0 ? ((plot.b - plot.t) * v) / vMax : 0);
    const area = ctx.createLinearGradient(0, plot.t, 0, plot.b);
    area.addColorStop(0, rgba(P.violet, 0.22));
    area.addColorStop(1, rgba(P.violet, 0));
    ctx.beginPath();
    voc.forEach((v, i) => (i ? ctx.lineTo(cx(i), vy(v)) : ctx.moveTo(cx(i), vy(v))));
    ctx.lineTo(cx(voc.length - 1), plot.b);
    ctx.lineTo(cx(0), plot.b);
    ctx.closePath();
    ctx.fillStyle = area;
    ctx.fill();

    ctx.beginPath();
    voc.forEach((v, i) => (i ? ctx.lineTo(cx(i), vy(v)) : ctx.moveTo(cx(i), vy(v))));
    ctx.strokeStyle = P.violet;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.stroke();
    if (n <= 16) {
      voc.forEach((v, i) => {
        ctx.beginPath();
        ctx.arc(cx(i), vy(v), 4, 0, Math.PI * 2);
        ctx.fillStyle = P.violet;
        ctx.fill();
      });
    }
  }

  // Axe X
  const labels = s.labels || [];
  const every = Math.max(1, Math.ceil(n / 10));
  ctx.font = `13px ${FONT}`;
  ctx.fillStyle = P.dim;
  ctx.textAlign = 'center';
  labels.forEach((l, i) => {
    if (i % every === 0 || (i === n - 1 && (n - 1) % every > every / 2)) ctx.fillText(l, cx(i), plot.b + 26);
  });
  ctx.textAlign = 'left';

  if (!msgs.some(v => v > 0) && !(vMax > 0)) {
    drawRich(ctx, 'Aucune donnée pour le moment', (plot.l + plot.r) / 2, (plot.t + plot.b) / 2, FONT, 18, { color: P.muted, align: 'center' });
  }
}

function drawPanels(ctx, panels, x, y, w, h) {
  roundRect(ctx, x, y, w, h, 16);
  ctx.fillStyle = P.box;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = P.line;
  ctx.stroke();

  const rankCol = [P.gold, P.silver, P.bronze];
  let cy = y + 38;
  panels.forEach((p, pi) => {
    if (pi > 0) {
      ctx.fillStyle = P.line;
      ctx.fillRect(x + 22, cy - 12, w - 44, 2);
      cy += 24;
    }
    drawRich(ctx, clean(p.title), x + 22, cy, FONT_BOLD, 18, { color: P.text });
    cy += 18;
    if (p.text !== undefined) {
      drawRich(ctx, truncateRich(clean(p.text), 40), x + 22, cy + 18, FONT, 15, { color: P.muted });
      cy += 40;
      return;
    }
    const rows = p.rows || [];
    if (!rows.length) {
      drawRich(ctx, p.empty || 'Aucune donnée', x + 22, cy + 18, FONT, 15, { color: P.dim });
      cy += 40;
      return;
    }
    rows.slice(0, 3).forEach((r, i) => {
      const ry = cy + 8 + i * 36;
      const mid = ry + 15;
      ctx.beginPath();
      ctx.arc(x + 36, mid, 13, 0, Math.PI * 2);
      ctx.fillStyle = P.line;
      ctx.fill();
      drawRich(ctx, String(i + 1), x + 36, mid + 5, FONT_BOLD, 14, { color: rankCol[i] || P.text, align: 'center' });

      const val = clean(r.value);
      const vw = drawRich(ctx, val, x + w - 22, mid + 5, FONT, 14, { color: P.muted, align: 'right' });
      const lab = truncateRich(clean(r.label), 28);
      const maxL = (x + w - 22 - vw - 16) - (x + 58);
      drawRich(ctx, lab, x + 58, mid + 6, FONT, fitSize(ctx, lab, FONT, 16, maxL, 11), { color: P.text });
    });
    cy += 8 + rows.slice(0, 3).length * 36 + 10;
  });
}

function dureeCourte(min) {
  if (!(min >= 1)) return '0 min';
  if (min < 60) return `${Math.round(min)} min`;
  return `${Math.floor(min / 60)} h ${String(Math.round(min % 60)).padStart(2, '0')}`;
}

// ── Point d'entrée ──────────────────────────────────────────────────────
async function generateStatsCard(spec) {
  const panels = spec.panels || [];
  const strings = [
    spec.title, spec.sub, spec.pill, spec.footerLeft, spec.footerRight,
    ...(spec.tiles || []).flatMap(t => [t.label, t.value, t.delta]),
    ...panels.flatMap(p => [p.title, p.text, ...(p.rows || []).flatMap(r => [r.label, r.value])])
  ].map(v => (v === undefined || v === null ? v : String(v)));
  const [img] = await Promise.all([
    chargerImage(spec.avatarUrl),
    preloadEmojis(strings).catch(() => { })
  ]);

  // Hauteur du panneau latéral selon son contenu
  const panelH = panels.reduce((acc, p, i) => {
    const rows = p.text !== undefined ? 0 : Math.max(1, Math.min(3, (p.rows || []).length));
    const body = p.text !== undefined || !(p.rows || []).length ? 40 : 8 + rows * 36 + 10;
    return acc + (i ? 24 : 0) + 18 + body;
  }, 38) + 10;
  const rowH = Math.max(330, panelH);

  const yTiles = BAND_H + 24;
  const yRow = yTiles + 118 + 18;
  const H = yRow + rowH + 78;

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const radius = 22;

  ctx.save();
  roundRect(ctx, 1, 1, W - 2, H - 2, radius);
  ctx.clip();
  ctx.fillStyle = P.bg;
  ctx.fillRect(0, 0, W, H);
  roundRect(ctx, 12, 12, W - 24, H - 24, 24);
  ctx.fillStyle = P.card;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = P.line;
  ctx.stroke();

  drawBand(ctx, spec, img);
  drawTiles(ctx, spec.tiles || [], yTiles);

  const gap = 18;
  const sideW = 330;
  const chartW = W - 2 * PX - sideW - gap;
  drawChart(ctx, spec, PX, yRow, chartW, rowH);
  drawPanels(ctx, panels, PX + chartW + gap, yRow, sideW, rowH);

  // Pied de carte (comme les logs)
  ctx.fillStyle = P.line;
  ctx.fillRect(PX, H - 64, W - 2 * PX, 2);
  if (spec.footerLeft) drawRich(ctx, truncateRich(clean(spec.footerLeft), 60), PX, H - 28, FONT, 15, { color: P.dim });
  if (spec.footerRight) drawRich(ctx, truncateRich(clean(spec.footerRight), 50), W - PX, H - 28, FONT, 15, { color: P.dim, align: 'right' });
  ctx.restore();

  roundRect(ctx, 1, 1, W - 2, H - 2, radius);
  ctx.lineWidth = 2;
  ctx.strokeStyle = P.border;
  ctx.stroke();
  return canvas.toBuffer('image/png');
}

module.exports = { generateStatsCard, dureeCourte };