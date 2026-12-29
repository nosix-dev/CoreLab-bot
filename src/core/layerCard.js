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
const TFX = require('./textEffects');
const { decodeGif } = require('./gifDecode');

const CW = 1024, CH = 384, MAXL = 20;
const DEFAULT_BG = ['#dee0e6', '#cfd2da'];
const ANCIEN_BG = ['#1b1d22', '#2f343d']; // ancien fond sombre par défaut de l'éditeur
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
  // Modèle resté sur l'ancien fond par défaut : fond clair, et le texte blanc devient foncé
  const ancien = raw.bgMode !== 'image' && (!Array.isArray(raw.bg) || String(raw.bg).toLowerCase() === String(ANCIEN_BG));
  if (ancien) raw = { ...raw, bg: DEFAULT_BG, layers: raw.layers.map(L => (L && L.type === 'text' && (!L.color || /^#f{3}(f{3})?$/i.test(L.color)) ? { ...L, color: '#16181d' } : L)) };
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

  const fx = L.effect && L.effect !== 'none'
    ? TFX.css(String(L.effect), col(L.effectColor, ACCENT), num(L.effectSize, 100, 20, 250), L.effectColor2 ? col(L.effectColor2, '#ffffff') : undefined)
    : null;

  // contour (celui de l'effet remplace le réglage « Contour »)
  let sw = stroke, sc = strokeColor;
  if (fx && fx.webkitTextStroke) {
    const m2 = /^([\d.]+)em (.+)$/.exec(fx.webkitTextStroke);
    if (m2) { sw = Number(m2[1]) * size; sc = m2[2]; }
  }
  ctx.lineJoin = fx ? 'round' : 'miter'; ctx.miterLimit = 4;

  let fill = color;
  if (fx && fx.color) fill = fx.color === 'transparent' ? null : fx.color;
  if (fx && fx.backgroundImage) fill = cssGradient(ctx, fx.backgroundImage, tx, top, tw, lh);

  // dessine tout le texte (hors emojis), décalé de (ox, oy)
  function paint(ox, oy, fillStyle, strokeStyle) {
    let cx = tx;
    for (const k of tokens) {
      if (k.emoji) { cx += size * EMOJI_ADV; continue; }
      // contour dessiné DESSOUS le texte (paint-order: stroke fill), centré sur le tracé
      if (sw > 0 && strokeStyle) { ctx.lineWidth = sw; ctx.strokeStyle = strokeStyle; ctx.strokeText(k.s, cx + ox, base + oy); }
      if (fillStyle) { ctx.fillStyle = fillStyle; ctx.fillText(k.s, cx + ox, base + oy); }
      cx += ctx.measureText(k.s).width;
    }
  }

  // ombres CSS : la dernière de la liste est la plus basse. Le texte est tracé hors champ,
  // seule son ombre retombe à l'endroit voulu.
  if (fx && fx.textShadow && fx.textShadow !== 'none') {
    const OFF = 20000;
    parseShadows(fx.textShadow, size).reverse().forEach(function (d) {
      ctx.save();
      ctx.shadowColor = d.color; ctx.shadowBlur = d.blur;
      ctx.shadowOffsetX = d.x + OFF; ctx.shadowOffsetY = d.y;
      // forme de l'ombre opaque : sa transparence vient de la couleur d'ombre
      paint(-OFF, 0, '#000000', '#000000');
      ctx.restore();
    });
  }
  paint(0, 0, fill, sc);

  let cx = tx;
  for (const k of tokens) {
    if (k.emoji) {
      const img = await emojiImage(k.s);
      if (img) {
        const s = size * EMOJI_SIZE;
        ctx.drawImage(img, cx + (size * EMOJI_ADV - s) / 2, base - size * 0.88, s, s);
      }
      cx += size * EMOJI_ADV;
    } else cx += ctx.measureText(k.s).width;
  }
}

/* "0.05em 0.05em 0 #fff,0 0 .2em rgba(0,0,0,.5)" → [{x,y,blur,color}] en pixels */
function parseShadows(value, size) {
  return value.split(/,(?![^(]*\))/).map(function (part) {
    const t = part.trim().split(/\s+(?![^(]*\))/);
    const px = function (v) { return /em$/.test(v) ? parseFloat(v) * size : parseFloat(v) || 0; };
    const color = t.pop();
    return { x: px(t[0] || '0'), y: px(t[1] || '0'), blur: px(t[2] || '0'), color };
  });
}

/* linear-gradient / repeating-linear-gradient CSS appliqué à la boîte du texte */
function cssGradient(ctx, css, x, y, w, h) {
  const m = /^(repeating-)?linear-gradient\((\d+)deg,(.*)\)$/.exec(css);
  if (!m) return '#ffffff';
  const a = Number(m[2]) * Math.PI / 180, dx = Math.sin(a), dy = -Math.cos(a);
  const len = Math.abs(w * dx) + Math.abs(h * dy);
  const cx = x + w / 2, cy = y + h / 2;
  const g = ctx.createLinearGradient(cx - dx * len / 2, cy - dy * len / 2, cx + dx * len / 2, cy + dy * len / 2);
  const stops = m[3].split(/,(?![^(]*\))/).map(function (s) { return s.trim().split(/\s+/); });
  if (m[1]) { // rayures : positions en pixels, répétées
    const period = parseFloat(stops[stops.length - 1][stops[stops.length - 1].length - 1]) || 16;
    for (let o = 0; o < len; o += period) {
      stops.forEach(function (s) {
        s.slice(1).forEach(function (pos) { g.addColorStop(Math.min(1, (o + parseFloat(pos)) / len), s[0]); });
      });
    }
  } else {
    stops.forEach(function (s, i) {
      const pos = s[1] ? parseFloat(s[1]) / 100 : i / Math.max(1, stops.length - 1);
      g.addColorStop(Math.max(0, Math.min(1, pos)), s[0]);
    });
  }
  return g;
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

async function drawImageLayer(ctx, L, frame) {
  const x = num(L.x, 0, -CW * 2, CW * 3), y = num(L.y, 0, -CH * 2, CH * 3);
  const w = num(L.w, 100, 8, CW * 2), h = num(L.h, 100, 8, CH * 2);
  const r = num(L.radius, 0, 0, 200);
  const img = frame || await toImage(L.src);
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
/* ─────────── calques GIF animés ─────────── */
const MAX_OUT_FRAMES = 60, MAX_LOOP_MS = 6000, MAX_ANIMATED = 4;

function loadAnimation(L) {
  const m = typeof L.src === 'string' && /^data:image\/gif;base64,(.*)$/s.exec(L.src);
  if (!m) return null;
  try {
    const gif = decodeGif(Buffer.from(m[1], 'base64'));
    if (!gif || gif.frames.length < 2) return null;
    const frames = gif.frames.map(function (f) {
      const c = createCanvas(gif.width, gif.height), x = c.getContext('2d');
      const img = x.createImageData(gif.width, gif.height);
      img.data.set(f.data);
      x.putImageData(img, 0, 0);
      return { canvas: c, delay: f.delay };
    });
    return { frames, duration: frames.reduce(function (t, f) { return t + f.delay; }, 0) };
  } catch (e) { console.warn('[welcomeCard] GIF illisible :', e.message); return null; }
}
function frameAt(anim, t) {
  let r = t % anim.duration;
  for (const f of anim.frames) { if (r < f.delay) return f.canvas; r -= f.delay; }
  return anim.frames[0].canvas;
}
/* Instants à rendre : les images exactes s'il n'y a qu'un GIF, sinon un pas régulier. */
function timeline(anims) {
  if (anims.length === 1 && anims[0].frames.length <= MAX_OUT_FRAMES) {
    let t = 0;
    return anims[0].frames.map(function (f) { const s = { t, delay: f.delay }; t += f.delay; return s; });
  }
  const total = Math.min(MAX_LOOP_MS, Math.max.apply(null, anims.map(function (a) { return a.duration; })));
  const step = Math.max(40, Math.ceil(total / MAX_OUT_FRAMES / 10) * 10);
  const out = [];
  for (let t = 0; t < total; t += step) out.push({ t, delay: step });
  return out;
}

function newCanvas(W, H) {
  const canvas = createCanvas(W, H), ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

/* Dessine un calque sur « target » (opacité et ombre comprises). */
async function compose(target, scratch, L, vars, frame) {
  const sctx = scratch.ctx, ctx = target.ctx;
  sctx.clearRect(0, 0, scratch.canvas.width, scratch.canvas.height);
  sctx.shadowColor = 'rgba(0,0,0,0)'; sctx.shadowBlur = 0; sctx.shadowOffsetX = 0; sctx.shadowOffsetY = 0;
  if (L.t === 'text') await drawText(sctx, L, vars);
  else if (L.t === 'avatar') await drawAvatar(sctx, L, vars);
  else if (L.t === 'image') await drawImageLayer(sctx, L, frame);
  else if (L.t === 'shape') drawShape(sctx, L);
  else return;

  ctx.save();
  ctx.globalAlpha = num(L.o == null ? 100 : L.o, 100, 0, 100) / 100;
  // un effet qui a ses propres ombres (ou un dégradé) remplace l'option « Ombre »
  const fx = L.t === 'text' && L.effect && L.effect !== 'none' ? TFX.css(String(L.effect), ACCENT) : null;
  if (L.t === 'text' && L.shadow && !(fx && fx.textShadow)) { // text-shadow: 0 3px 12px rgba(0,0,0,.55)
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 12; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 3;
  }
  ctx.drawImage(scratch.canvas, 0, 0);
  ctx.restore();
}

/* GIF : palette unique (pas de scintillement) et seuls les pixels qui changent sont réécrits. */
async function encodeGif(W, H, steps, renderFrame) {
  const { GIFEncoder, quantize, applyPalette } = require('gifenc');
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  async function pixels(step) {
    const data = (await renderFrame(step.t)).getImageData(0, 0, W, H).data;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { // léger tramage contre les bandes du dégradé
      const o = (y * W + x) * 4, d = (BAYER[(y & 3) * 4 + (x & 3)] - 7.5) * 0.4;
      data[o] += d; data[o + 1] += d; data[o + 2] += d;
    }
    return data;
  }
  // échantillon de plusieurs images pour la palette
  const picks = [0, Math.floor(steps.length / 3), Math.floor(steps.length * 2 / 3)];
  const sample = new Uint8Array(W * H * 4);
  let n = 0;
  for (const i of picks) {
    const data = await pixels(steps[i]);
    for (let p = picks.indexOf(i); p < W * H; p += 3) { sample.set(data.subarray(p * 4, p * 4 + 4), n); n += 4; }
  }
  const palette = quantize(sample.subarray(0, n), 255);
  while (palette.length < 255) palette.push([0, 0, 0]);
  const full = palette.concat([[0, 0, 0]]); // index 255 = « inchangé »

  const gif = GIFEncoder();
  let previous = null;
  for (let i = 0; i < steps.length; i++) {
    const index = applyPalette(await pixels(steps[i]), palette);
    let out = index;
    if (previous) {
      out = new Uint8Array(index.length);
      for (let p = 0; p < index.length; p++) out[p] = index[p] === previous[p] ? 255 : index[p];
    }
    gif.writeFrame(out, W, H, { palette: i === 0 ? full : undefined, delay: steps[i].delay, repeat: 0, transparent: i > 0, transparentIndex: 255, dispose: 1 });
    previous = index;
    await new Promise(function (r) { setImmediate(r); }); // le bot reste réactif pendant l'encodage
  }
  gif.finish();
  return Buffer.from(gif.bytes());
}

/**
 * @param {object|string} rawModel  valeur de <welcome|goodbye>_appearance.cardLayers
 * @param {object} vars  { server, user, memberCount, avatar (URL ou Buffer) }
 * @returns {Promise<Buffer>} PNG, ou GIF si un calque image est un GIF animé
 */
async function renderWelcomeCard(rawModel, vars) {
  registerFonts();
  const model = normalize(rawModel);
  if (!model) throw new Error('modèle de carte invalide');
  vars = vars || {};
  if (vars.avatar) vars = Object.assign({}, vars, { avatar: await toImage(vars.avatar) || vars.avatar });

  const W = model.size[0], H = model.size[1];
  const scratch = newCanvas(W, H);

  // le calque n°0 de la liste est au-dessus : on dessine donc de la fin vers le début
  const order = model.layers.slice().reverse().filter(function (L) { return L.vis !== false; });
  const anims = new Map();
  order.forEach(function (L) {
    if (L.t !== 'image' || anims.size >= MAX_ANIMATED) return;
    const a = loadAnimation(L);
    if (a) anims.set(L, a);
  });

  // les calques fixes consécutifs sont rendus une seule fois, puis réutilisés à chaque image
  const parts = [];
  let still = newCanvas(W, H);
  await drawBackground(still.ctx, model);
  for (const L of order) {
    if (anims.has(L)) {
      if (still) parts.push({ canvas: still.canvas });
      parts.push({ layer: L });
      still = null;
    } else {
      if (!still) still = newCanvas(W, H);
      await compose(still, scratch, L, vars);
    }
  }
  if (still) parts.push({ canvas: still.canvas });
  if (!anims.size) return parts[0].canvas.toBuffer('image/png');

  const out = newCanvas(W, H);
  async function renderFrame(t) {
    out.ctx.clearRect(0, 0, W, H);
    for (const p of parts) {
      if (p.canvas) out.ctx.drawImage(p.canvas, 0, 0);
      else await compose(out, scratch, p.layer, vars, frameAt(anims.get(p.layer), t));
    }
    return out.ctx;
  }
  try {
    return await encodeGif(W, H, timeline(Array.from(anims.values())), renderFrame);
  } catch (e) { // gifenc absent ou erreur : carte fixe
    console.error('[welcomeCard] GIF impossible :', e.message);
    await renderFrame(0);
    return out.canvas.toBuffer('image/png');
  }
}

/* ─────────── helper bot : rend l'image à calques d'un membre (ou null) ─────────── */
// kind = 'welcome' | 'goodbye' ; cfg = getGuildConfig(guildId)
// Renvoie un Buffer (PNG, ou GIF animé) si l'image personnalisée du dashboard est activée, sinon null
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
