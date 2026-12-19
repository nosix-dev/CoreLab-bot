'use strict';
/* ══════════════════════════════════════════════════════════════════════
   CoreLab — welcomeCard.js
   Rend côté bot l'image personnalisée créée dans l'éditeur à calques du
   dashboard (site : welcome.js). Même modèle JSON, même rendu : 1024 × 384,
   fond dégradé à 135°, calques texte / avatar / image / forme, de haut en bas
   (le calque n°0 de la liste est au-dessus de tout).

   Dépendances :
     npm i @napi-rs/canvas @fontsource/montserrat @fontsource/inter \
           @fontsource/poppins @fontsource/oswald @fontsource/playfair-display \
           @fontsource/roboto-mono @fontsource/lobster

   Utilisation :
     const { getModel, renderWelcomeCard } = require('./layerCard');
     const model = getModel(cfg.welcome_appearance.cardLayers);   // null => ancienne carte
     if (model) {
       const png = await renderWelcomeCard(model, {
         server: guild.name, user: member.displayName,
         memberCount: guild.memberCount,
         avatar: member.user.displayAvatarURL({ extension: 'png', size: 512 })
       });
       // new AttachmentBuilder(png, { name: 'welcome.png' })  +  embed.setImage('attachment://welcome.png')
     }
   ══════════════════════════════════════════════════════════════════════ */

const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

const CW = 1024, CH = 384, MAXL = 20;
const DEFAULT_BG = ['#1b1d22', '#2f343d'];
const ACCENT = '#e8510d';

/* ─────────── polices (mêmes que l'éditeur du site) ─────────── */
const FONT_DEFS = {
  'Montserrat':       ['montserrat',        [400, 600, 700, 900]],
  'Inter':            ['inter',             [400, 600, 700, 900]],
  'Poppins':          ['poppins',           [400, 600, 700, 900]],
  'Oswald':           ['oswald',            [400, 600, 700]],
  'Playfair Display': ['playfair-display',  [400, 700, 900]],
  'Roboto Mono':      ['roboto-mono',       [400, 700]],
  'Lobster':          ['lobster',           [400]]
};
// latin = français / anglais / espagnol…, latin-ext = polonais, turc…, cyrillic = russe…
const SUBSETS = [['latin', ''], ['latin-ext', ' Ext'], ['cyrillic', ' Cyr']];

// Alias propres à CoreLab (évite tout conflit avec une police du même nom installée sur la machine).
// IMPORTANT : une graisse = un alias. Avec un seul alias pour plusieurs graisses, le moteur canvas
// utilise toujours la même police, quelle que soit la graisse demandée.
const FAMILY_PREFIX = 'CL ';
let fontsReady = false;
function registerFonts() {
  if (fontsReady) return;
  fontsReady = true;
  Object.keys(FONT_DEFS).forEach(function (family) {
    const pkg = FONT_DEFS[family][0], weights = FONT_DEFS[family][1];
    let dir;
    try { dir = path.join(path.dirname(require.resolve('@fontsource/' + pkg + '/package.json')), 'files'); }
    catch (e) { console.warn('[welcomeCard] police absente : npm i @fontsource/' + pkg); return; }
    SUBSETS.forEach(function (s) {
      weights.forEach(function (w) {
        const f = path.join(dir, pkg + '-' + s[0] + '-' + w + '-normal.woff');
        if (fs.existsSync(f)) { try { GlobalFonts.registerFromPath(f, FAMILY_PREFIX + family + ' ' + w + s[1]); } catch (e) { } }
      });
    });
  });
}

// Graisse réellement disponible, avec la même règle que le navigateur quand elle n'existe pas
// (ex. Oswald en 900 => 700, Lobster => 400).
function resolveWeight(family, want) {
  const have = FONT_DEFS[family][1];
  if (have.indexOf(want) > -1) return want;
  const up = have.filter(function (w) { return w > want; }), down = have.filter(function (w) { return w < want; });
  if (want > 500) return up.length ? Math.min.apply(null, up) : Math.max.apply(null, down);
  return down.length ? Math.max.apply(null, down) : Math.min.apply(null, up);
}

function fontString(family, weight, size) {
  const f = FAMILY_PREFIX + family + ' ' + resolveWeight(family, weight);
  return size + 'px "' + f + '", "' + f + ' Ext", "' + f + ' Cyr", sans-serif';
}

/* ─────────── utilitaires ─────────── */
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
function col(v, d) { return (typeof v === 'string' && HEX.test(v.trim())) ? v.trim() : d; }
function num(v, d, min, max) { v = Number(v); if (!isFinite(v)) v = d; return Math.max(min, Math.min(max, v)); }

/* Convertit la valeur enregistrée (chaîne JSON ou objet) en modèle propre, ou null. */
function normalize(raw) {
  if (typeof raw === 'string' && raw) { try { raw = JSON.parse(raw); } catch (e) { return null; } }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.layers)) return null;
  const SIZES = ['1024x384', '1200x400', '1000x500', '800x800'];
  const sz = Array.isArray(raw.size) ? raw.size.join('x') : '';
  const size = SIZES.indexOf(sz) > -1 ? sz.split('x').map(Number) : [CW, CH];
  return {
    enabled: raw.enabled !== false,
    size,
    bgMode: raw.bgMode === 'color' || raw.bgMode === 'image' ? raw.bgMode : 'gradient',
    angle: num(raw.angle == null ? 135 : raw.angle, 135, 0, 360),
    bgImage: typeof raw.bgImage === 'string' ? raw.bgImage : '',
    bgDim: num(raw.bgDim, 0, 0, 100),
    bgBlur: num(raw.bgBlur, 0, 0, 20),
    bg: (Array.isArray(raw.bg) && raw.bg.length === 2) ? raw.bg : DEFAULT_BG,
    layers: raw.layers.slice(0, MAXL).filter(function (L) { return L && typeof L === 'object'; })
  };
}
/* Modèle prêt à rendre, ou null si l'image personnalisée est absente/désactivée
   (dans ce cas, le bot garde son ancienne carte). */
function getModel(raw) {
  const m = normalize(raw);
  return (m && m.enabled && m.layers.length) ? m : null;
}

/* {server} {user} {memberCount} {memberCount.ordinal} — identique à l'aperçu du site */
function ordinalFr(n) { return n === 1 ? '1er' : n + 'e'; }
function subst(t, v) {
  return String(t == null ? '' : t)
    .replace(/\{server\}/g, v.server || 'Mon serveur')
    .replace(/\{user\}/g, v.user || 'Nouveau membre')
    .replace(/\{memberCount\.ordinal\}/g, ordinalFr(Number(v.memberCount) || 0))
    .replace(/\{memberCount\}/g, String(Number(v.memberCount) || 0));
}

/* ─────────── chemins (rectangle arrondi / ellipse) ─────────── */
function pathRR(ctx, x, y, w, h, rx, ry) {
  rx = Math.max(0, Math.min(rx, w / 2)); ry = Math.max(0, Math.min(ry, h / 2));
  ctx.beginPath();
  if (rx <= 0 || ry <= 0) { ctx.rect(x, y, w, h); return; }
  const k = 0.5522847498;
  ctx.moveTo(x + rx, y);
  ctx.lineTo(x + w - rx, y);
  ctx.bezierCurveTo(x + w - rx + rx * k, y, x + w, y + ry - ry * k, x + w, y + ry);
  ctx.lineTo(x + w, y + h - ry);
  ctx.bezierCurveTo(x + w, y + h - ry + ry * k, x + w - rx + rx * k, y + h, x + w - rx, y + h);
  ctx.lineTo(x + rx, y + h);
  ctx.bezierCurveTo(x + rx - rx * k, y + h, x, y + h - ry + ry * k, x, y + h - ry);
  ctx.lineTo(x, y + ry);
  ctx.bezierCurveTo(x, y + ry - ry * k, x + rx - rx * k, y, x + rx, y);
  ctx.closePath();
}
function pathEllipse(ctx, x, y, w, h) {
  ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); ctx.closePath();
}
// Ajoute le sous-chemin d'un rectangle arrondi au chemin courant (pour le remplissage even-odd)
function rrSub(ctx, x, y, w, h, rx, ry) {
  rx = Math.max(0, Math.min(rx, w / 2)); ry = Math.max(0, Math.min(ry, h / 2));
  if (rx <= 0 || ry <= 0) { ctx.rect(x, y, w, h); return; }
  const k = 0.5522847498;
  ctx.moveTo(x + rx, y);
  ctx.lineTo(x + w - rx, y);
  ctx.bezierCurveTo(x + w - rx + rx * k, y, x + w, y + ry - ry * k, x + w, y + ry);
  ctx.lineTo(x + w, y + h - ry);
  ctx.bezierCurveTo(x + w, y + h - ry + ry * k, x + w - rx + rx * k, y + h, x + w - rx, y + h);
  ctx.lineTo(x + rx, y + h);
  ctx.bezierCurveTo(x + rx - rx * k, y + h, x, y + h - ry + ry * k, x, y + h - ry);
  ctx.lineTo(x, y + ry);
  ctx.bezierCurveTo(x, y + ry - ry * k, x + rx - rx * k, y, x + rx, y);
  ctx.closePath();
}

/* ─────────── images (avatar, calques image, emojis) ─────────── */
function drawFit(ctx, img, x, y, w, h, fit) {
  const iw = img.width, ih = img.height;
  if (!iw || !ih) return;
  if (fit === 'fill') { ctx.drawImage(img, x, y, w, h); return; }
  const s = fit === 'contain' ? Math.min(w / iw, h / ih) : Math.max(w / iw, h / ih);
  const dw = iw * s, dh = ih * s;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

async function toImage(src) {
  if (!src) return null;
  try {
    if (typeof src === 'string') {
      const m = /^data:[^;,]+;base64,(.*)$/s.exec(src);
      if (m) return await loadImage(Buffer.from(m[1], 'base64'));
      if (/^https?:\/\//i.test(src)) return await loadImage(src);
      return null; // jamais de chemin local venant de la configuration
    }
    return await loadImage(src); // Buffer
  } catch (e) { return null; }
}

/* Emojis : les serveurs Linux n'ont pas de police emoji, on dessine les Twemoji. */
const EMOJI_CDN = 'https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/72x72/';
const emojiCache = new Map();
function isEmoji(g) {
  return /\p{Emoji_Presentation}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\uFE0F\u200D\u20E3]/u.test(g);
}
function emojiImage(g) {
  const cps = Array.from(g).map(function (c) { return c.codePointAt(0); });
  let code = cps.map(function (n) { return n.toString(16); });
  if (cps.indexOf(0x200d) < 0) code = code.filter(function (c) { return c !== 'fe0f'; });
  const key = code.join('-');
  if (!emojiCache.has(key)) {
    if (emojiCache.size > 300) emojiCache.clear();
    emojiCache.set(key, (async function () {
      try {
        const r = await fetch(EMOJI_CDN + key + '.png', { signal: AbortSignal.timeout(4000) });
        if (!r.ok) return null;
        return await loadImage(Buffer.from(await r.arrayBuffer()));
      } catch (e) { return null; }
    })());
  }
  return emojiCache.get(key);
}
const segmenter = (typeof Intl !== 'undefined' && Intl.Segmenter) ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
function tokenize(text) {
  const out = [];
  const parts = segmenter ? Array.from(segmenter.segment(text), function (s) { return s.segment; }) : Array.from(text);
  parts.forEach(function (g) {
    const e = isEmoji(g);
    const last = out[out.length - 1];
    if (!e && last && !last.emoji) last.s += g; else out.push({ s: g, emoji: e });
  });
  return out;
}
const EMOJI_ADV = 1.25, EMOJI_SIZE = 1.0; // en « em » (proche de ce que fait le navigateur)

/* ─────────── dessin d'un calque (sur un canvas transparent) ─────────── */
async function drawBackground(ctx, model) {
  const W = model.size[0], H = model.size[1], bg = model.bg;
  const c0 = col(bg[0], DEFAULT_BG[0]), c1 = col(bg[1], DEFAULT_BG[1]);
  if (model.bgMode === 'color') { ctx.fillStyle = c0; ctx.fillRect(0, 0, W, H); return; }
  if (model.bgMode === 'image') {
    ctx.fillStyle = c0; ctx.fillRect(0, 0, W, H);
    const img = await toImage(model.bgImage);
    if (img) {
      const blur = model.bgBlur;
      if (blur > 0) { // même effet que l'aperçu : flou + léger zoom pour masquer les bords
        const tmp = createCanvas(W, H), t = tmp.getContext('2d');
        drawFit(t, img, 0, 0, W, H, 'cover');
        ctx.save(); ctx.filter = 'blur(' + blur + 'px)';
        ctx.drawImage(tmp, -W * 0.06, -H * 0.06, W * 1.12, H * 1.12);
        ctx.restore();
      } else drawFit(ctx, img, 0, 0, W, H, 'cover');
      if (model.bgDim > 0) { ctx.fillStyle = 'rgba(0,0,0,' + (model.bgDim / 100) + ')'; ctx.fillRect(0, 0, W, H); }
    }
    return;
  }
  // CSS linear-gradient(<angle>deg, c1, c2) sur W×H
  const a = model.angle * Math.PI / 180;
  const dx = Math.sin(a), dy = -Math.cos(a);
  const len = Math.abs(W * Math.sin(a)) + Math.abs(H * Math.cos(a));
  const cx = W / 2, cy = H / 2;
  const g = ctx.createLinearGradient(cx - dx * len / 2, cy - dy * len / 2, cx + dx * len / 2, cy + dy * len / 2);
  g.addColorStop(0, c0);
  g.addColorStop(1, c1);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

async function drawText(ctx, L, vars) {
  let text = subst(L.text, vars);
  if (L.upper) text = text.toUpperCase();
  if (!text) return;
  const family = FONT_DEFS[L.font] ? L.font : 'Montserrat';
  const weight = [400, 600, 700, 900].indexOf(Number(L.weight)) > -1 ? Number(L.weight) : 700;
  const x = num(L.x, 0, -CW * 2, CW * 3), y = num(L.y, 0, -CH * 2, CH * 3);
  const w = num(L.w, 300, 8, CW * 2), h = num(L.h, 40, 8, CH * 2);
  const tokens = tokenize(text);

  function width(size) {
    ctx.font = fontString(family, weight, size);
    let t = 0;
    tokens.forEach(function (k) { t += k.emoji ? size * EMOJI_ADV : ctx.measureText(k.s).width; });
    return t;
  }
  // « Le texte rapetisse tout seul s'il dépasse du cadre » : même boucle que l'éditeur
  let size = num(L.size, 24, 6, 200), tries = 0;
  while ((width(size) > w + 1 || Math.round(size * 1.1) > h + 1) && tries < 40) {
    if (size <= 6) break;
    size -= 1; tries++;
  }
  const tw = width(size);
  const align = L.align === 'center' || L.align === 'right' ? L.align : 'left';
  const tx = align === 'center' ? x + (w - tw) / 2 : align === 'right' ? x + w - tw : x;

  // ligne de 1.1 × la taille, centrée verticalement dans le cadre (flex + line-height:1.1)
  ctx.font = fontString(family, weight, size);
  const m = ctx.measureText('Hg');
  const asc = Math.round(m.fontBoundingBoxAscent || size * 0.95), desc = Math.round(m.fontBoundingBoxDescent || size * 0.25);
  const lh = size * 1.1;
  const top = y + (h - lh) / 2;
  const base = top + (lh - (asc + desc)) / 2 + asc;

  const color = col(L.color, '#ffffff');
  const stroke = num(L.stroke, 0, 0, 12);
  const strokeColor = col(L.strokeColor, '#000000');
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'miter'; ctx.miterLimit = 4;

  let cx = tx;
  for (const k of tokens) {
    if (k.emoji) {
      const img = await emojiImage(k.s);
      if (img) {
        const s = size * EMOJI_SIZE;
        ctx.drawImage(img, cx + (size * EMOJI_ADV - s) / 2, base - size * 0.88, s, s);
      }
      cx += size * EMOJI_ADV;
    } else {
      // contour dessiné DESSOUS le texte (paint-order: stroke fill), centré sur le tracé
      if (stroke > 0) { ctx.lineWidth = stroke; ctx.strokeStyle = strokeColor; ctx.strokeText(k.s, cx, base); }
      ctx.fillStyle = color;
      ctx.fillText(k.s, cx, base);
      cx += ctx.measureText(k.s).width;
    }
  }
}

async function drawAvatar(ctx, L, vars) {
  const x = num(L.x, 0, -CW * 2, CW * 3), y = num(L.y, 0, -CH * 2, CH * 3);
  const w = num(L.w, 160, 8, CW * 2), h = num(L.h, 160, 8, CH * 2);
  const shape = L.shape === 'square' ? 'square' : L.shape === 'round' ? 'round' : 'circle';
  const b = num(L.border, 0, 0, 20);
  const rx = shape === 'square' ? 0 : shape === 'round' ? w * 0.18 : w / 2;
  const ry = shape === 'square' ? 0 : shape === 'round' ? h * 0.18 : h / 2;

  // bordure = box-shadow 0 0 0 Npx : un anneau À L'EXTÉRIEUR de l'avatar
  if (b > 0) {
    ctx.beginPath();
    rrSub(ctx, x - b, y - b, w + 2 * b, h + 2 * b, rx ? rx + b : 0, ry ? ry + b : 0);
    rrSub(ctx, x, y, w, h, rx, ry);
    ctx.fillStyle = col(L.borderColor, ACCENT);
    ctx.fill('evenodd');
  }
  ctx.save();
  ctx.beginPath(); rrSub(ctx, x, y, w, h, rx, ry); ctx.clip();
  const img = await toImage(vars.avatar);
  if (img) drawFit(ctx, img, x, y, w, h, 'cover');
  else { // même dégradé par défaut que l'aperçu
    const g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, '#5865f2'); g.addColorStop(1, '#a78bfa');
    ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
  }
  ctx.restore();
}

async function drawImageLayer(ctx, L) {
  const x = num(L.x, 0, -CW * 2, CW * 3), y = num(L.y, 0, -CH * 2, CH * 3);
  const w = num(L.w, 100, 8, CW * 2), h = num(L.h, 100, 8, CH * 2);
  const r = num(L.radius, 0, 0, 200);
  const img = await toImage(L.src);
  if (!img) return;
  ctx.save();
  ctx.beginPath(); rrSub(ctx, x, y, w, h, r, r); ctx.clip();
  drawFit(ctx, img, x, y, w, h, L.fit === 'contain' || L.fit === 'fill' ? L.fit : 'cover');
  ctx.restore();
}

function drawShape(ctx, L) {
  const x = num(L.x, 0, -CW * 2, CW * 3), y = num(L.y, 0, -CH * 2, CH * 3);
  const w = num(L.w, 100, 8, CW * 2), h = num(L.h, 100, 8, CH * 2);
  ctx.fillStyle = col(L.fill, ACCENT);
  if (L.kind === 'circle') pathEllipse(ctx, x, y, w, h);
  else {
    const r = L.kind === 'round' ? Math.max(num(L.radius, 0, 0, 200), 8) : num(L.radius, 0, 0, 200);
    pathRR(ctx, x, y, w, h, r, r);
  }
  ctx.fill();
}

/* ─────────── point d'entrée ─────────── */
/**
 * @param {object|string} rawModel  valeur de <welcome|goodbye>_appearance.cardLayers
 * @param {object} vars  { server, user, memberCount, avatar (URL ou Buffer) }
 * @returns {Promise<Buffer>} PNG 1024×384
 */
async function renderWelcomeCard(rawModel, vars) {
  registerFonts();
  const model = normalize(rawModel);
  if (!model) throw new Error('modèle de carte invalide');
  vars = vars || {};

  const W = model.size[0], H = model.size[1];
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  await drawBackground(ctx, model);

  const scratch = createCanvas(W, H);
  const sctx = scratch.getContext('2d');
  sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = 'high';

  // le calque n°0 de la liste est au-dessus : on dessine donc de la fin vers le début
  for (let i = model.layers.length - 1; i >= 0; i--) {
    const L = model.layers[i];
    if (L.vis === false) continue;
    sctx.clearRect(0, 0, W, H);
    sctx.shadowColor = 'rgba(0,0,0,0)'; sctx.shadowBlur = 0; sctx.shadowOffsetY = 0;
    if (L.t === 'text') await drawText(sctx, L, vars);
    else if (L.t === 'avatar') await drawAvatar(sctx, L, vars);
    else if (L.t === 'image') await drawImageLayer(sctx, L);
    else if (L.t === 'shape') drawShape(sctx, L);
    else continue;

    ctx.save();
    ctx.globalAlpha = num(L.o == null ? 100 : L.o, 100, 0, 100) / 100;
    if (L.t === 'text' && L.shadow) { // text-shadow: 0 3px 12px rgba(0,0,0,.55)
      ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 12; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 3;
    }
    ctx.drawImage(scratch, 0, 0);
    ctx.restore();
  }
  return canvas.toBuffer('image/png');
}

/* ─────────── helper bot : rend l'image à calques d'un membre (ou null) ─────────── */
// kind = 'welcome' | 'goodbye' ; cfg = getGuildConfig(guildId)
// Renvoie un Buffer PNG si l'image personnalisée du dashboard est activée, sinon null
// (le bot garde alors sa carte habituelle).
async function renderLayersForMember(cfg, kind, member) {
  const model = getModel(cfg && cfg[kind + '_appearance'] && cfg[kind + '_appearance'].cardLayers);
  if (!model) return null;
  try {
    const u = kind === 'goodbye' ? member.user : member;
    return await renderWelcomeCard(model, {
      server: member.guild.name,
      user: member.displayName || member.user.username,
      memberCount: member.guild.memberCount,
      avatar: u.displayAvatarURL({ extension: 'png', size: 512 })
    });
  } catch (e) {
    console.error('Image personnalisée (calques) impossible :', e.message);
    return null;
  }
}

module.exports = { renderWelcomeCard, renderLayersForMember, getModel, normalize, registerFonts, CW, CH };
