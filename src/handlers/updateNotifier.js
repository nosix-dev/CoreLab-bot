#!/usr/bin/env node
'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Annonce des mises à jour du SITE dans un salon Discord — même système que le bot
// (src/handlers/updateNotifier.js), version « GitHub Actions » pour un site statique.
//
// Lit `update.json` à la racine du site et poste l'annonce dans `channelId`
// UNIQUEMENT si ce contenu n'a pas déjà été annoncé : une empreinte du fichier est cachée
// dans le message (lien invisible dans le pied) et recherchée dans les derniers messages du salon.
//
//   Modifier update.json + commit + push  => nouveau message (via GitHub Actions)
//   Pousser sans toucher à update.json    => aucun message
//
// Usage :
//   DISCORD_BOT_TOKEN=xxx node scripts/announce-update.js
//   node scripts/announce-update.js --dry-run   (affiche le message + enregistre un aperçu de la bannière, n'envoie rien, pas de token requis)
//   node scripts/announce-update.js --force     (renvoie même si déjà annoncé)
//
// Bannière : comme le bot, une image PNG est générée automatiquement depuis update.json
// (scripts/update-banner.js, nécessite @napi-rs/canvas). "image": false => aucune bannière ·
// "image": "https://…" ou "assets/x.png" => ta propre image. Sans @napi-rs/canvas, la bannière
// est remplacée par un petit bloc de texte (champ "banniere").
//
// Le bot doit voir le salon et avoir : Envoyer des messages, Voir les anciens messages, Joindre des fichiers
// et « Mentionner @everyone » si "mention" n'est pas false. Node 18+ (fetch intégré).
// Format de update.json : identique à celui du bot (titre, article, intro, banniere, modifications, pied, support/boutons, note, couleur, mention, vert, image).
// ─────────────────────────────────────────────────────────────────────────

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'update.json');
const API = 'https://discord.com/api/v10';
const MAX_CHARS = 3500;        // Discord : 4000 caractères de texte max par message (Components V2)
const HISTORY_PAGE = 100, HISTORY_PAGES = 5;
const V2 = 1 << 15;            // flag IsComponentsV2
const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry-run'), FORCE = args.has('--force');
const TOKEN = String(process.env.DISCORD_BOT_TOKEN || '').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── Mise en forme (copie du comportement du bot) ──────────────────────────
const PUCES = { '+': '✨', '~': '•', '!': '⚠️', i: 'ℹ️' };
const tagOf = l => (String(l).match(/^\[(.)\]/) || [])[1] || null;
const SHORTCODES = { shield: '🛡️', pin: '📌', pushpin: '📌', round_pushpin: '📍', rocket: '🚀', sparkles: '✨', star: '⭐', fire: '🔥', tada: '🎉', bell: '🔔', new: '🆕', tools: '🛠️', wrench: '🔧', hammer: '🔨', gear: '⚙️', warning: '⚠️', white_check_mark: '✅', check: '✅', heart: '❤️', megaphone: '📢', loudspeaker: '📢' };
const shortcodes = t => String(t).replace(/:([a-z0-9_+-]+):/gi, (m, n) => SHORTCODES[n.toLowerCase()] || m);
const parseColor = (v, def) => { const m = String(v ?? '').trim().replace(/^#|^0x/i, ''); return /^[0-9a-f]{6}$/i.test(m) ? parseInt(m, 16) : def; };
const hashOf = d => crypto.createHash('sha256').update(JSON.stringify(d)).digest('hex').slice(0, 16);
const hiddenMarker = h => `[\u200B](https://discord.com/#update-${h})`;

function buildSections(modifs, vert) {
  const clean = items => (Array.isArray(items) ? items : [items]).map(x => String(x ?? '').trim()).filter(Boolean).map(x => {
    const t = tagOf(x), corps = t ? x.replace(/^\[.\]\s*/, '') : x;
    if (vert && t === '+') return `+ ${corps.replace(/\*\*|`/g, '')}`;
    const c = corps.replace(/^(?:🔴|✨|ℹ️?|⚠️?)\s*(?=\S)/u, m => (t ? '' : m.trim() + ' '));
    return `${(t && PUCES[t]) || (/^(?:✨|ℹ|⚠)/u.test(c) ? '' : '•')} ${c}`.trim();
  });
  if (Array.isArray(modifs)) return [{ titre: null, lignes: clean(modifs) }];
  if (modifs && typeof modifs === 'object') return Object.entries(modifs).map(([titre, it]) => ({ titre, lignes: clean(it) })).filter(s => s.lignes.length);
  return [];
}
function joinLines(lignes) {
  const out = []; let diff = [];
  const flush = () => { if (diff.length) { out.push('```diff\n' + diff.join('\n') + '\n```'); diff = []; } };
  for (const l of lignes) { if (l.startsWith('+ ')) diff.push(l); else { flush(); out.push(l); } }
  flush(); return out.join('\n');
}
function buildBlocks(sections) {
  const blocks = [];
  for (const sec of sections) {
    const head = sec.titre ? `### ${sec.titre}\n` : '';
    let cur = [], first = true;
    const flush = () => { if (!cur.length) return; blocks.push((first ? head : '') + joinLines(cur)); first = false; cur = []; };
    for (const l of sec.lignes) {
      if (cur.length && head.length + joinLines([...cur, l]).length > MAX_CHARS) flush();
      cur.push(l.slice(0, MAX_CHARS - head.length - 10));
    }
    flush();
  }
  return blocks;
}
const text = content => ({ type: 10, content });
function linkButton(b, def) {
  if (!b || !/^https?:\/\//i.test(String(b.url || ''))) return null;
  const btn = { type: 2, style: 5, url: String(b.url), label: String(b.label || def).slice(0, 80) };
  if (b.emoji) btn.emoji = { name: String(b.emoji) };
  return btn;
}

// Bloc de texte de secours (utilisé seulement si la bannière PNG n'a pas pu être générée).
function bannerText(data) {
  const b = data.banniere || data.banner;
  if (!b || typeof b !== 'object') return '';
  const t1 = b.titre || b.ligne1, t2 = b.sousTitre || b.ligne2;
  const cmds = (Array.isArray(b.commandes) ? b.commandes : []).slice(0, 6).map(c => '`' + String(c).replace(/`/g, '') + '`').join(' · ');
  return [t1 ? `**${t1}**` : '', t2 ? `-# ${t2}` : '', cmds].filter(Boolean).join('\n');
}

// ── Bannière ───────────────────────────────────────────────────────────────
const MIMES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

/**
 * { url, file? } | { text } | null
 *  image absente  → bannière PNG générée automatiquement (comme le bot)
 *  image: false   → aucune bannière
 *  image: "https://…"  ou  "assets/x.png" (chemin dans le dépôt) → ta propre image
 */
function resolveBanner(data, version) {
  if (data.image === false) return null;
  if (data.image) {
    const img = String(data.image);
    if (/^https?:\/\//i.test(img)) return { url: img };
    const abs = path.resolve(ROOT, img);
    if (abs.startsWith(ROOT + path.sep) && fs.existsSync(abs)) {
      const ext = path.extname(abs).toLowerCase() || '.png';
      const name = `update-banner${ext}`;
      return { url: `attachment://${name}`, file: { name, mime: MIMES[ext] || 'application/octet-stream', data: fs.readFileSync(abs) } };
    }
    console.warn(`[Update] image introuvable : ${img}`);
    return null;
  }
  try {
    const { generateUpdateBanner } = require('./update-banner');
    const png = generateUpdateBanner({ ...data, version });
    return { url: 'attachment://update-banner.png', file: { name: 'update-banner.png', mime: 'image/png', data: png } };
  } catch (e) {
    console.warn('[Update] Bannière automatique impossible (@napi-rs/canvas installé ?) :', e.message);
    const t = bannerText(data);
    return t ? { text: t } : null;
  }
}

// ── Messages ───────────────────────────────────────────────────────────────
/** Retourne [{ payload, file? }] : un message par groupe de blocs ; la bannière est jointe au dernier. */
function buildMessages(data, hash, banner) {
  const version = String(data.version);
  const ping = data.mention !== false;               // comme le bot : @everyone par défaut, "mention": false pour le couper
  const titre = shortcodes(data.titre || `🛡️ CoreLab (${version})`);
  const color = parseColor(data.couleur, undefined), noteColor = parseColor(data.couleurNote, undefined);
  let blocks = buildBlocks(buildSections(data.modifications ?? data.changes, data.vert === true));
  if (!blocks.length) blocks = ['*Aucun détail fourni.*'];
  const intro = data.intro ? String(data.intro).slice(0, MAX_CHARS) : '';
  const ban = banner?.text || '';
  const head = `## ${titre}`;

  const groups = [[]]; let size = head.length + intro.length + ban.length;
  for (const b of blocks) {
    if (groups[groups.length - 1].length && size + b.length > MAX_CHARS) { groups.push([]); size = 0; }
    groups[groups.length - 1].push(b); size += b.length;
  }
  const articleBtn = linkButton(data.article, "Lire l'article");
  const supportBtn = linkButton(data.support, 'Support');
  const row = supportBtn ? null : (() => {
    const raw = data.boutons ?? data.bouton;
    const l = (raw ? (Array.isArray(raw) ? raw : [raw]) : []).slice(0, 5).map(b => linkButton(b, 'Lien')).filter(Boolean);
    return l.length ? { type: 1, components: l } : null;
  })();
  const pied = data.pied ? `-# ${String(data.pied).replace(/\n+/g, ' ')}` : '';

  return groups.map((blks, i) => {
    const last = i === groups.length - 1, withPing = ping && i === 0, inner = [];
    if (i === 0) {
      inner.push(articleBtn ? { type: 9, components: [text(head)], accessory: articleBtn } : text(head));
      if (intro) inner.push(text(intro));
      if (ban) inner.push(text(ban));
    }
    blks.forEach(b => inner.push(text(b)));
    if (last && banner?.url) inner.push({ type: 12, items: [{ media: { url: banner.url } }] });
    if (last) {
      // Le marqueur invisible (anti-doublon) est dans le dernier message : annonce complète = marqueur présent.
      const foot = `${pied} ${hiddenMarker(hash)}`.trim();
      inner.push(supportBtn ? { type: 9, components: [text(foot)], accessory: supportBtn } : text(foot));
      if (row) inner.push(row);
    }
    const components = [];
    if (withPing) components.push(text('@everyone'));
    components.push({ type: 17, accent_color: color, components: inner });
    if (last && data.note) components.push({ type: 17, accent_color: noteColor, components: [text(String(data.note).slice(0, MAX_CHARS))] });
    return {
      payload: { flags: V2, components, allowed_mentions: withPing ? { parse: ['everyone'] } : { parse: [] } },
      ...(last && banner?.file ? { file: banner.file } : {})
    };
  });
}

// ── Discord (REST) ────────────────────────────────────────────────────────
async function discord(method, route, body, file) {
  for (let i = 0; i < 3; i++) {
    const headers = { Authorization: 'Bot ' + TOKEN, 'User-Agent': 'CoreLab-Site-Updates (https://corelab-4cn.pages.dev, 1.0)' };
    let payload;
    if (file) {                                   // envoi avec pièce jointe : multipart (payload_json + files[0])
      const form = new FormData();
      form.append('payload_json', JSON.stringify({ ...body, attachments: [{ id: 0, filename: file.name }] }));
      form.append('files[0]', new Blob([file.data], { type: file.mime }), file.name);
      payload = form;
    } else if (body) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const r = await fetch(API + route, { method, headers, body: payload });
    if (r.status === 429) { const j = await r.json().catch(() => ({})); await sleep((j.retry_after || 1) * 1000 + 200); continue; }
    const raw = await r.text(); let data; try { data = JSON.parse(raw); } catch { data = raw; }
    return { ok: r.ok, status: r.status, data };
  }
  return { ok: false, status: 429, data: 'rate limited' };
}

/** true = déjà annoncé · false = jamais annoncé · null = historique illisible (on n'envoie rien, par prudence) */
async function alreadyPosted(channelId, hash) {
  const needle = `#update-${hash}`;
  let before;
  for (let p = 0; p < HISTORY_PAGES; p++) {
    const r = await discord('GET', `/channels/${channelId}/messages?limit=${HISTORY_PAGE}${before ? `&before=${before}` : ''}`);
    if (!r.ok) { console.error(`[Update] Historique illisible (HTTP ${r.status}) — permission « Voir les anciens messages » ? Le bot est-il dans ce serveur ?`); return null; }
    const msgs = r.data;
    if (!msgs.length) break;
    if (msgs.some(m => JSON.stringify(m).includes(needle))) return true;
    if (msgs.length < HISTORY_PAGE) break;
    before = msgs.reduce((a, b) => (BigInt(a.id) < BigInt(b.id) ? a : b)).id;
  }
  return false;
}

(async () => {
  let data;
  try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); }
  catch (e) { console.error('[Update] update.json illisible :', e.message); process.exit(1); }

  const version = data.version !== undefined ? String(data.version).trim() : '';
  const channelId = String(data.channelId || process.env.UPDATE_CHANNEL_ID || '').trim();
  if (!version) { console.error('[Update] update.json : champ "version" manquant.'); process.exit(1); }
  if (!/^\d{15,22}$/.test(channelId)) { console.error('[Update] update.json : "channelId" manquant ou invalide.'); process.exit(1); }

  const hash = hashOf(data);
  const banner = resolveBanner(data, version);
  const messages = buildMessages({ ...data, version }, hash, banner);

  if (DRY) {
    console.log(JSON.stringify(messages.map(m => m.payload), null, 2));
    const f = messages.find(m => m.file)?.file;
    if (f) {
      const p = path.join(os.tmpdir(), `corelab-site-${f.name}`);
      fs.writeFileSync(p, f.data);
      console.log(`\n[Update] Aperçu de la bannière : ${p}`);
    }
    console.log(`[Update] (dry-run) ${messages.length} message(s), empreinte ${hash}. Rien n'a été envoyé.`);
    return;
  }
  if (!TOKEN) { console.error('[Update] Variable DISCORD_BOT_TOKEN absente.'); process.exit(1); }

  if (!FORCE) {
    const posted = await alreadyPosted(channelId, hash);
    if (posted === null) process.exit(1);
    if (posted) { console.log(`[Update] Version ${version} déjà annoncée (empreinte ${hash}) : rien à faire.`); return; }
  }
  for (const { payload, file } of messages) {
    const r = await discord('POST', `/channels/${channelId}/messages`, payload, file);
    if (!r.ok) { console.error(`[Update] Envoi impossible (HTTP ${r.status}) :`, typeof r.data === 'string' ? r.data : JSON.stringify(r.data)); process.exit(1); }
  }
  console.log(`[Update] Annonce de la version ${version} envoyée dans le salon ${channelId}.`);
})().catch(e => { console.error('[Update] Erreur :', e.message); process.exit(1); });