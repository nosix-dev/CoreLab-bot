'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Carte de bienvenue / au revoir (image générée par le bot)
//
//  • renderWelcomeCard(o) : carte avec avatar, compteur de membres et pastilles.
//    Sans personnalisation, la carte utilise le rendu « tuile + bandeau » (core/compactCard.js) ;
//    avec une image de fond choisie par le serveur, elle utilise ce rendu sur mesure (panneaux unis).
//  • findCardBackground / CARD_BG_DIR / CARD_BG_EXTS : image de fond propre à chaque serveur.
// ─────────────────────────────────────────────────────────────────────────

const path = require('path');
const { dossierPersistant } = require('./persistentPath');
const fs = require('fs');
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');
const { getTheme } = require('./cardTheme');
const { preloadEmojis, measureRich, drawRich, splitUnits } = require('./cardEmoji');

// ── Polices (Poppins si présente, sinon police système) ──
const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
let FONT = 'sans-serif';
let FONT_BOLD = 'sans-serif';
try {
  const b = path.join(FONT_DIR, 'Poppins-Bold.ttf');
  const r = path.join(FONT_DIR, 'Poppins-Regular.ttf');
  if (fs.existsSync(b) && fs.existsSync(r)) {
    GlobalFonts.registerFromPath(b, 'WelcomeCardBold');
    GlobalFonts.registerFromPath(r, 'WelcomeCardRegular');
    FONT = 'WelcomeCardRegular';
    FONT_BOLD = 'WelcomeCardBold';
  }
} catch { /* police système */ }

const W = 1100;
const OUT = 14;   // marge extérieure du panneau
const PAD = 58;   // marge intérieure
const X0 = OUT + PAD;

const DARK = { text: '#ffffff', muted: 'rgba(255,255,255,0.62)', pill: 'rgba(255,255,255,0.07)', light: false };
const LIGHT = { text: '#1b2430', muted: 'rgba(27,36,48,0.62)', pill: 'rgba(255,255,255,0.55)', light: true };

const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const pad2 = n => String(n).padStart(2, '0');


function fmtDate(ts, style) {
  const d = new Date(ts * 1000);
  const date = `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  switch (style) {
    case 't': return time;
    case 'T': return `${time}:${pad2(d.getSeconds())}`;
    case 'd': return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
    case 'F': case 'f': return `${date} à ${time}`;
    default: return date;
  }
}



/** Âge lisible d'un compte / d'une arrivée (ex : « 3 ans 2 mois », « 5 jours »). */
function fmtAge(ts) {
  const ms = Date.now() - Number(ts);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const days = Math.floor(ms / 86400000);
  if (days < 1) return 'Aujourd’hui';
  if (days < 31) return `${days} jour${days > 1 ? 's' : ''}`;
  const months = Math.floor(days / 30.4375);
  if (months < 12) return `${months} mois`;
  const y = Math.floor(months / 12); const m = months % 12;
  return `${y} an${y > 1 ? 's' : ''}${m ? ` ${m} mois` : ''}`;
}

/** Nombre d'humains / de bots du serveur (null si le cache des membres est incomplet). */
async function guildHumanBotCount(guild) {
  try {
    if (!guild) return null;
    const total = guild.memberCount || 0;
    if (guild.members.cache.size < total && total <= 1500) await guild.members.fetch().catch(() => { });
    if (guild.members.cache.size < total) return null;
    const bots = guild.members.cache.filter(m => m.user.bot).size;
    return { bots, humans: Math.max(0, total - bots) };
  } catch { return null; }
}

function wrapRich(ctx, text, family, size, maxW, maxLines) {
  const out = [];
  for (const para of String(text).split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const w of para.split(' ')) {
      const test = line ? `${line} ${w}` : w;
      if (measureRich(ctx, test, family, size) <= maxW) { line = test; continue; }
      if (line) out.push(line);
      if (measureRich(ctx, w, family, size) > maxW) {
        let chunk = '';
        for (const u of splitUnits(w)) {
          if (measureRich(ctx, chunk + u, family, size) > maxW) { out.push(chunk); chunk = u; } else chunk += u;
        }
        line = chunk;
      } else line = w;
    }
    if (line) out.push(line);
  }
  if (out.length > maxLines) {
    out.length = maxLines;
    out[maxLines - 1] = out[maxLines - 1].replace(/[\s.,;:]*$/, '') + '…';
  }
  return out;
}


async function loadRemote(url) {
  if (!url) return null;
  try {
    let u = String(url);
    if (/cdn\.discordapp\.com/.test(u)) u = u.replace(/\.webp(\?|$)/, '.png$1');
    const res = await fetch(u, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return await loadImage(Buffer.from(await res.arrayBuffer()));
  } catch { return null; }
}

function drawCover(ctx, img, x, y, w, h) {
  const s = Math.max(w / img.width, h / img.height);
  const dw = img.width * s; const dh = img.height * s;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}


/** Panneau uni arrondi : le fond de la carte, une teinte par-dessus et une fine bordure (sans flou ni reflet). */
function panel(ctx, back, x, y, w, h, r, o = {}) {
  ctx.save();
  rrPath(ctx, x, y, w, h, r);
  ctx.clip();
  ctx.drawImage(back, 0, 0);
  ctx.fillStyle = o.tint || 'rgba(14,14,16,0.55)';
  ctx.fillRect(x, y, w, h);
  ctx.restore();
  rrPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r);
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function makeBackdrop(H, theme, custom = {}) {
  const light = theme.look === 'clair';
  let back;
  if (custom.bgHex) {
    back = createCanvas(W, H);
    const c = back.getContext('2d');
    const g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, shade(custom.bgHex, light ? 0.25 : -0.25));
    g.addColorStop(0.5, custom.bgHex);
    g.addColorStop(1, shade(custom.bgHex, light ? 0.1 : -0.5));
    c.fillStyle = g; c.fillRect(0, 0, W, H);
  } else if (light) {
    back = createCanvas(W, H);
    const c = back.getContext('2d');
    const g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#eef1f4'); g.addColorStop(0.5, '#d5dbe2'); g.addColorStop(1, '#e6eaef');
    c.fillStyle = g; c.fillRect(0, 0, W, H);
  } else {
    back = createCanvas(W, H);
    const c = back.getContext('2d');
    const g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#202125'); g.addColorStop(0.5, '#17181b'); g.addColorStop(1, '#1d1e22');
    c.fillStyle = g; c.fillRect(0, 0, W, H);
  }
  if (custom.bgImg) {
    const bctx = back.getContext('2d');
    const blurPx = Number(custom.bgBlur) || 0;
    if (blurPx > 0) {
      // flou : on réduit l'image puis on la ré-étire (rapide et sans dépendre de ctx.filter)
      const f = Math.max(1, blurPx / 2.5);
      const sw = Math.max(8, Math.round(W / f)); const sh = Math.max(8, Math.round(H / f));
      const small = createCanvas(sw, sh);
      const sctx = small.getContext('2d');
      sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = 'high';
      drawCover(sctx, custom.bgImg, 0, 0, sw, sh);
      bctx.imageSmoothingEnabled = true; bctx.imageSmoothingQuality = 'high';
      bctx.drawImage(small, 0, 0, sw, sh, 0, 0, W, H);
    } else {
      drawCover(bctx, custom.bgImg, 0, 0, W, H);
    }
    const dim = Number(custom.bgDim) || 0;
    if (dim > 0) { bctx.fillStyle = `rgba(0,0,0,${Math.min(0.9, dim / 100)})`; bctx.fillRect(0, 0, W, H); }
  }
  const ta = Number.isFinite(custom.tintAlpha) ? Math.max(0, Math.min(1, custom.tintAlpha)) : null;
  return { back, P: light ? LIGHT : DARK, tint: light ? `rgba(255,255,255,${ta ?? 0.5})` : `rgba(14,14,16,${ta ?? 0.55})` };
}

// ── Avatar à forme variable (rond / carré arrondi / carré) pour la carte de bienvenue ──
function rrPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
function avatarPath(ctx, cx, cy, r, shape) {
  if (shape === 'carre') rrPath(ctx, cx - r, cy - r, 2 * r, 2 * r, r * 0.1);
  else if (shape === 'arrondi') rrPath(ctx, cx - r, cy - r, 2 * r, 2 * r, r * 0.36);
  else { ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); }
}
function drawAvatarShaped(ctx, img, cx, cy, r, P, o = {}) {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 8;
  avatarPath(ctx, cx, cy, r, o.shape);
  ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fill();
  ctx.restore();
  if (img) {
    ctx.save();
    avatarPath(ctx, cx, cy, r, o.shape); ctx.clip();
    drawCover(ctx, img, cx - r, cy - r, r * 2, r * 2);
    ctx.restore();
  }
  if (o.ring === false) return;
  avatarPath(ctx, cx, cy, r + 1, o.shape);
  if (o.ringHex) ctx.strokeStyle = o.ringHex;
  else if (P.light) ctx.strokeStyle = 'rgba(20,24,29,0.35)';
  else {
    const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    g.addColorStop(0, 'rgba(255,255,255,0.85)'); g.addColorStop(0.5, 'rgba(255,255,255,0.15)'); g.addColorStop(1, 'rgba(255,255,255,0.55)');
    ctx.strokeStyle = g;
  }
  ctx.lineWidth = 4; ctx.stroke();
}
function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// ── Personnalisation de la carte de bienvenue / au revoir ──────────────────
// Réglages stockés dans cfg.welcome_card / cfg.goodbye_card (voir core/welcomeCardConfig.js) :
//   title, subtitle, pillMember, pillCreated, pillJoined  (texte ; « - » = masquer la pastille/le titre)
//   style ('clair' | 'sombre'), accent, bg, textColor (hex), hideAvatar (bool)
//   nameColor, titleColor, subColor, pillBg, ringColor (hex)
//   avatarShape ('arrondi' | 'carre'), avatarPos ('droite'), avatarSize ('petit' | 'grand'), avatarRing (false)
//   height ('compacte' | 'haute'), radius ('carre' | 'leger' | 'rond'), nameSize ('petit' | 'moyen' | 'enorme'), dateFormat ('texte')
//   customPillLabel, customPillValue, footer (texte) · bgDim (0-90), bgBlur (0-30), panelOpacity (0-100)
// + image de fond optionnelle : card_backgrounds/<guildId>_<welcome|goodbye>.<ext>
const CARD_BG_DIR = dossierPersistant('card_backgrounds');
const CARD_BG_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif'];

function findCardBackground(guildId, kind) {
  for (const ext of CARD_BG_EXTS) {
    const filePath = path.join(CARD_BG_DIR, `${guildId}_${kind}.${ext}`);
    if (fs.existsSync(filePath)) return { filePath, ext };
  }
  return null;
}

function validHex(v) {
  const m = String(v ?? '').trim().match(/^#?([0-9a-f]{6})$/i);
  return m ? `#${m[1].toLowerCase()}` : null;
}

function shade(hex, amt) { // amt > 0 éclaircit, < 0 assombrit
  const n = parseInt(hex.slice(1), 16);
  const f = c => Math.max(0, Math.min(255, Math.round(amt >= 0 ? c + (255 - c) * amt : c * (1 + amt))));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

function applyCardPlaceholders(text, o) {
  return String(text)
    .replace(/\{(?:user\.name|user\.mention|membre)\}/g, String(o.username || 'Membre'))
    .replace(/\{(?:server\.name|serveur)\}/g, String(o.serverName || ''))
    .replace(/\{(?:server\.member_count|nombre_membres)\}/g, Number.isFinite(o.memberCount) ? String(o.memberCount) : '');
}

async function renderWelcomeCard(o) {
  const card = o.card || {};
  const H = ({ compacte: 380, haute: 500 })[card.height] || 440;
  // Mise en page : normale (440) dessinée telle quelle, haute (500) recentrée, compacte (380) avec ses propres positions
  const dy = H > 440 ? (H - 440) / 2 : 0;
  const L = H < 440
    ? { titleY: 88, nameGap: 16, subGap: 40, subLine: 30, pillY: 256, avY: 190, footerY: 356 }
    : { titleY: 118, nameGap: 18, subGap: 46, subLine: 34, pillY: 312, avY: 220, footerY: 413 };
  const kind = o.kind === 'goodbye' ? 'goodbye' : 'welcome';
  // Style unifié (tuile + bandeau) pour les cartes non personnalisées ; une carte personnalisée
  // (couleur, style, fond…) garde son rendu sur mesure (option payante « Personnalisation »).
  const ccw = require('./compactCard');
  const PLAIN_KEYS = new Set(['title', 'subtitle', 'pillMember', 'pillCreated', 'pillJoined', 'hideAvatar']);
  // Anthracite partout : seule une image de fond choisie par le serveur garde le rendu sur mesure
  // L'image de fond ne change plus le look : la carte reste la même, l'image passe derrière.
  if (ccw.isCompact(o.guildId)) {
    const bgFileC = findCardBackground(o.guildId, kind);
    const bgImage = bgFileC ? await loadImage(bgFileC.filePath).catch(() => null) : null;
    const avatarPhoto = card.hideAvatar ? null : await loadRemote(o.avatarUrl).catch(() => null); // avatar du membre qui arrive / part
    const txt = t => (typeof t === 'string' && t.trim() && t.trim() !== '-' ? applyCardPlaceholders(t.trim(), o) : null);
    const isHidden = t => typeof t === 'string' && t.trim() === '-';
    const day = ts => new Date(ts).toLocaleDateString('fr-FR', card.dateFormat === 'texte'
      ? { timeZone: 'Europe/Paris', day: 'numeric', month: 'short', year: 'numeric' }
      : { timeZone: 'Europe/Paris' });
    const blocks = [];
    if (Number.isFinite(o.memberCount) && !isHidden(card.pillMember)) blocks.push({ label: txt(card.pillMember) || (kind === 'goodbye' ? 'Membres restants' : 'Membre n°'), value: String(o.memberCount) });
    if (o.createdTs && !isHidden(card.pillCreated)) blocks.push({ label: txt(card.pillCreated) || 'Compte créé', value: day(o.createdTs) });
    const accAge = o.createdTs ? fmtAge(o.createdTs) : null;
    if (accAge && !isHidden(card.pillAge)) blocks.push({ label: txt(card.pillAge) || 'Âge du compte', value: accAge });
    if (o.joinedTs && !isHidden(card.pillJoined)) blocks.push({ label: txt(card.pillJoined) || (kind === 'goodbye' ? 'Était arrivé le' : 'Arrivé le'), value: day(o.joinedTs) });
    if (kind === 'goodbye' && o.joinedTs && !isHidden(card.pillStay)) {
      const stay = fmtAge(o.joinedTs);
      if (stay) blocks.push({ label: txt(card.pillStay) || 'Resté sur le serveur', value: stay });
    }
    if (Number.isFinite(o.humanCount) && Number.isFinite(o.botCount) && !isHidden(card.pillBots)) {
      blocks.push({ label: txt(card.pillBots) || 'Humains / Bots', value: `${o.humanCount.toLocaleString('fr-FR')} / ${o.botCount.toLocaleString('fr-FR')}` });
    }
    // pastille libre (texte au choix)
    const extra = txt(card.customPillValue);
    if (extra) blocks.push({ label: isHidden(card.customPillLabel) ? '' : (txt(card.customPillLabel) || ''), value: extra });
    const heading = txt(card.title) || (kind === 'goodbye' ? 'AU REVOIR' : 'BIENVENUE');
    const footerText = isHidden(card.footer) ? undefined : (txt(card.footer) || (o.serverName ? String(o.serverName) : undefined));
    const custom = {};
    for (const k of ['accent', 'bg', 'textColor', 'titleColor', 'nameColor', 'subColor', 'pillBg', 'ringColor']) {
      const v = validHex(card[k]); if (v) custom[k] = v;
    }
    return ccw.renderCompact({
      guildId: o.guildId, theme: kind === 'goodbye' ? 'orange' : 'green',
      title: `${kind === 'goodbye' ? '👋' : '🎉'} ${heading}`,
      sub: String(o.username || 'Membre'),
      blocks,
      quotes: (txt(card.subtitle) || (o.subtitle && applyCardPlaceholders(o.subtitle, o))) ? [{ label: '', text: txt(card.subtitle) || applyCardPlaceholders(o.subtitle, o), maxLines: 3 }] : [],
      footerLeft: footerText,
      custom,
      ...(avatarPhoto ? { photo: avatarPhoto } : {}),
      ...(bgImage ? { bgImage, bgDim: Number.isFinite(Number(card.bgDim)) && card.bgDim !== undefined && card.bgDim !== '' ? Number(card.bgDim) : 35, bgBlur: Number(card.bgBlur) || 0 } : {})
    });
  }
  const baseTheme = getTheme(o.guildId);
  const accent = validHex(card.accent);
  const theme = {
    ...baseTheme,
    ...(card.style === 'sombre' ? { look: 'sombre' } : card.style === 'clair' ? { look: 'clair' } : {}),
    ...(accent ? { accent } : {})
  };
  const img = card.hideAvatar ? null : await loadRemote(o.avatarUrl);
  const custom = t => (typeof t === 'string' && t.trim() ? applyCardPlaceholders(t.trim(), o) : null);
  const hidden = t => typeof t === 'string' && t.trim() === '-';

  const title = custom(card.title) || (kind === 'goodbye' ? 'AU REVOIR' : 'BIENVENUE');
  const username = String(o.username || 'Membre');
  const server = String(o.serverName || '');
  const sub = custom(card.subtitle) || o.subtitle || (kind === 'goodbye'
    ? (server ? `a quitté ${server}` : 'a quitté le serveur')
    : (server ? `vient de rejoindre ${server}` : 'vient de rejoindre le serveur'));
  const dstyle = card.dateFormat === 'texte' ? 'D' : 'd';
  const pills = [];
  if (Number.isFinite(o.memberCount) && !hidden(card.pillMember)) {
    pills.push({ l: custom(card.pillMember) || (kind === 'goodbye' ? 'MEMBRES RESTANTS' : 'MEMBRE N°'), v: Number(o.memberCount).toLocaleString('fr-FR') });
  }
  if (o.createdTs && !hidden(card.pillCreated)) {
    pills.push({ l: custom(card.pillCreated) || 'COMPTE CRÉÉ', v: fmtDate(Math.floor(o.createdTs / 1000), dstyle) });
  }
  if (kind === 'goodbye' && o.joinedTs && !hidden(card.pillJoined)) {
    pills.push({ l: custom(card.pillJoined) || 'ARRIVÉ LE', v: fmtDate(Math.floor(o.joinedTs / 1000), dstyle) });
  }
  // pastille libre (texte au choix, variables autorisées)
  const extraValue = hidden(card.customPillValue) ? null : custom(card.customPillValue);
  if (extraValue) pills.push({ l: hidden(card.customPillLabel) ? '' : (custom(card.customPillLabel) || ''), v: extraValue });
  const footer = hidden(card.footer) ? null : custom(card.footer);
  await preloadEmojis([username, sub, title, ...(footer ? [footer] : []), ...pills.map(p => p.l), ...pills.map(p => p.v)]);

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const bgHex = validHex(card.bg);
  const bgFile = findCardBackground(o.guildId, kind);
  const bgImg = bgFile ? await loadImage(bgFile.filePath).catch(() => null) : null;
  const panelOp = Number(card.panelOpacity);
  const { back, P: baseP, tint } = makeBackdrop(H, theme, {
    bgHex, bgImg,
    bgDim: Number(card.bgDim) || 0,
    bgBlur: Number(card.bgBlur) || 0,
    tintAlpha: card.panelOpacity !== undefined && Number.isFinite(panelOp) ? panelOp / 100 : undefined
  });
  const textHex = validHex(card.textColor);
  const P = textHex ? { ...baseP, text: textHex, muted: shade(textHex, baseP.light ? 0.35 : -0.35) } : baseP;
  const nameCol = validHex(card.nameColor) || P.text;
  const titleCol = validHex(card.titleColor) || P.muted;
  const subCol = validHex(card.subColor) || P.muted;
  const pillHex = validHex(card.pillBg);
  const pillTint = pillHex ? hexToRgba(pillHex, 0.55) : P.pill;
  const ringHex = validHex(card.ringColor);

  const R = ({ carre: 10, leger: 26, rond: 70 })[card.radius] ?? 44;
  const pillR = R <= 10 ? 10 : R <= 26 ? 16 : R >= 70 ? 34 : 26;
  panel(ctx, back, OUT, OUT, W - 2 * OUT, H - 2 * OUT, R, { tint });
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  ctx.translate(0, dy);

  // avatar dans un grand panneau (taille, forme et côté au choix)
  const AS = ({ petit: 0.8, grand: 1.15 })[card.avatarSize] || 1;
  const BOX = Math.round(256 * AS); const AR = Math.round(100 * AS);
  const avRight = card.avatarPos === 'droite';
  const boxX = avRight ? W - OUT - 50 - BOX : X0 - 8;
  let tx; let tw;
  if (card.hideAvatar) { tx = X0; tw = W - OUT - PAD - tx; }
  else if (avRight) { tx = X0; tw = boxX - 36 - tx; }
  else { tx = boxX + BOX + 36; tw = W - OUT - PAD - tx; }
  if (!card.hideAvatar) {
    const boxR = card.avatarShape === 'carre' ? 14 : card.avatarShape === 'arrondi' ? 40 : 52;
    panel(ctx, back, boxX, L.avY - BOX / 2, BOX, BOX, Math.round(boxR * AS), { tint: pillTint });
    drawAvatarShaped(ctx, img, boxX + BOX / 2, L.avY, AR, P, { shape: card.avatarShape, ring: card.avatarRing !== false, ringHex });
  }

  ctx.fillStyle = titleCol; ctx.font = `22px ${FONT_BOLD}`;
  if (!hidden(card.title)) ctx.fillText(title, tx, L.titleY);
  const maxName = ({ petit: 44, moyen: 52, enorme: 72 })[card.nameSize] || 60;
  const size = (() => { let s = maxName; while (s > 28 && measureRich(ctx, username, FONT_BOLD, s) > tw) s -= 2; return s; })();
  let nameTxt = username; // pseudo vraiment trop long, même à la taille minimale : on coupe avec « … »
  if (measureRich(ctx, nameTxt, FONT_BOLD, size) > tw) {
    const chars = [...nameTxt];
    while (chars.length > 1 && measureRich(ctx, `${chars.join('')}…`, FONT_BOLD, size) > tw) chars.pop();
    nameTxt = `${chars.join('')}…`;
  }
  drawRich(ctx, nameTxt, tx, L.titleY + L.nameGap + size, FONT_BOLD, size, { color: nameCol });
  const lines = wrapRich(ctx, sub, FONT, 26, tw, 2);
  lines.forEach((ln, i) => drawRich(ctx, ln, tx, L.titleY + L.nameGap + size + L.subGap + i * L.subLine, FONT, 26, { color: subCol }));

  // pastilles de stats (les textes trop longs rétrécissent pour rester dans la pastille)
  const pw = Math.floor((tw - 16 * (pills.length - 1)) / Math.max(1, pills.length));
  pills.forEach((p, i) => {
    const px = tx + i * (pw + 16); const py = L.pillY - (footer && H === 440 ? 8 : 0);
    panel(ctx, back, px, py, pw, 80, pillR, { tint: pillTint });
    if (p.l) {
      let ls = 15; ctx.font = `${ls}px ${FONT_BOLD}`;
      while (ls > 10 && ctx.measureText(p.l).width > pw - 44) { ls -= 1; ctx.font = `${ls}px ${FONT_BOLD}`; }
      ctx.fillStyle = P.muted; ctx.fillText(p.l, px + 22, py + 30);
    }
    let vs = 28;
    while (vs > 14 && measureRich(ctx, p.v, FONT_BOLD, vs) > pw - 44) vs -= 1;
    drawRich(ctx, p.v, px + 22, py + (p.l ? 62 : 52), FONT_BOLD, vs, { color: P.text });
  });

  // pied de carte (texte libre)
  if (footer) {
    let fs = 14;
    while (fs > 10 && measureRich(ctx, footer, FONT, fs) > tw) fs -= 1;
    drawRich(ctx, footer, tx, L.footerY, FONT, fs, { color: P.muted });
  }

  return canvas.toBuffer('image/png');
}

module.exports = {
  renderWelcomeCard,
  guildHumanBotCount,
  findCardBackground,
  CARD_BG_DIR,
  CARD_BG_EXTS
};