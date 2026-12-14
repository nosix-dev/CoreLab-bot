'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Annonce des mises à jour du bot dans un salon Discord.
//
// Au démarrage du bot (donc après chaque déploiement), on lit `update.json`
// à la racine du projet. L'annonce est postée dans le salon `channelId`
// UNIQUEMENT si update.json a été modifié depuis la dernière annonce
// (n'importe quelle modification du contenu, pas seulement la version).
//
// Redéployer sans toucher à update.json = aucun message.
// Modifier update.json + commit + déployer = nouveau message.
//
// L'annonce est aussi copiée dans le salon « 🛡️・logs-protection » de chaque serveur
// (salon créé à l'arrivée du bot) : sans @everyone, et une seule fois par version.
//
// Anti-doublon : une empreinte du fichier est cachée dans le message envoyé
// (lien invisible dans le pied du message) ; au démarrage le bot la cherche dans les derniers
// messages du salon, donc ça marche même si l'hébergeur efface les fichiers locaux.
// ─────────────────────────────────────────────────────────────────────────

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  AttachmentBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ChannelType
} = require('discord.js');

const REPO_ROOT = path.join(__dirname, '..', '..');
const UPDATE_FILE = path.join(REPO_ROOT, 'update.json');
// Si DATA_DIR est défini (disque persistant, comme core/data.js), l'état de la dernière annonce y est gardé
// et survit aux redéploiements. Sinon on retombe sur la vérification dans l'historique du salon.
const STATE_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : REPO_ROOT;
if (process.env.DATA_DIR) {
  try { fs.mkdirSync(STATE_DIR, { recursive: true }); } catch (e) { console.error('[Update] DATA_DIR inutilisable :', e.message); }
}
const kv = require('../core/db');
const NOM_ETAT = 'update_state.json';
const HISTORY_PAGE = 100;      // messages récupérés par requête (max Discord)
const HISTORY_PAGES = 5;       // 5 × 100 = 500 derniers messages du salon vérifiés (anti-doublon)
const MAX_CHARS = 3500;        // Discord : 4000 caractères de texte max par message (Components V2)
const DELAI_ENTRE_SERVEURS_MS = 1200; // pause entre deux serveurs (limites Discord)

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`[Update] Lecture de ${path.basename(file)} impossible :`, e.message);
    return null;
  }
}

// État : { hash, version, sentAt } pour le salon officiel, { logs: { idServeur: version } } pour les serveurs.
function lireEtat() {
  return kv.lireJson(NOM_ETAT, null) || {};
}

function ecrireEtat(patch) {
  try {
    kv.ecrireJson(NOM_ETAT, { ...lireEtat(), ...patch });
  } catch (e) {
    console.error('[Update] Sauvegarde de l\'état impossible :', e.message);
  }
}

function lastSentHash() {
  return String(lireEtat().hash ?? '');
}

function saveSentHash(hash, version) {
  ecrireEtat({ hash, version, sentAt: new Date().toISOString() });
}

/** Empreinte du contenu de update.json (indépendante des espaces / retours à la ligne). */
function hashOf(data) {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16);
}

const HASH_PREFIX = 'update:';
// Ancien marqueur (logo) + nouveau marqueur (lien invisible dans le pied du message).
const oldHashNeedle = hash => `"description":"${HASH_PREFIX}${hash}"`;
const hashNeedle = hash => `#update-${hash}`;
const hiddenMarker = hash => `[\u200B](https://discord.com/#update-${hash})`;

// Ligne « Version : x » du message : sert aussi de marqueur pour retrouver l'annonce dans le salon.
const versionLine = version => `**Version :** ${version}\n`;

/** Texte échappé tel qu'il apparaît dans le JSON d'un message (pour la détection anti-doublon). */
const markerNeedle = version => JSON.stringify(versionLine(version)).slice(1, -1);

const tagOf = line => (String(line).match(/^\[(.)\]/) || [])[1] || null;

// Puces façon « embed » : ✨ = nouveauté, 🔴 = changement classique.
const PUCES = { '+': '✨', '~': '🔴', '!': '⚠️', 'i': 'ℹ️' };
const PUCE_DEFAUT = '🔴';

/**
 * `modifications` : objet { "📨 Titre de section": ["[+] ...", "[~] ...", "[!] ...", "[i] ..."] } (ou simple liste).
 * Le tag [+] [~] [!] [i] est remplacé par une puce ; sans tag => 🔴.
 * Retourne une liste de sections { titre, lignes[] }.
 */
function buildSections(modifs, vert = false) {
  const clean = items => (Array.isArray(items) ? items : [items])
    .map(x => String(x ?? '').trim()).filter(Boolean)
    .map(x => {
      const t = tagOf(x);
      const corps = t ? x.replace(/^\[.\]\s*/, '') : x;
      // Option "vert": true dans update.json : [+] → ligne « + texte » affichée en VERT dans un bloc ```diff (le gras et les `code` n'existent pas dans un bloc)
      if (vert && t === '+') return `+ ${corps.replace(/\*\*|`/g, '')}`;
      return `${(t && PUCES[t]) || PUCE_DEFAUT} ${corps}`;
    });
  if (Array.isArray(modifs)) return [{ titre: null, lignes: clean(modifs) }];
  if (modifs && typeof modifs === 'object') {
    return Object.entries(modifs).map(([titre, items]) => ({ titre, lignes: clean(items) })).filter(s => s.lignes.length);
  }
  return [];
}

// Les lignes « + … » consécutives sont regroupées dans un bloc ```diff (texte vert sur Discord).
const joinLines = lignes => {
  const out = [];
  let diff = [];
  const flushDiff = () => { if (diff.length) { out.push('```diff\n' + diff.join('\n') + '\n```'); diff = []; } };
  for (const l of lignes) {
    if (l.startsWith('+ ')) diff.push(l);
    else { flushDiff(); out.push(l); }
  }
  flushDiff();
  return out.join('\n');
};

/** Découpe en blocs de texte ≤ MAX_CHARS : un bloc par section (coupé aux sauts de ligne si trop long). */
function buildBlocks(sections) {
  const blocks = [];
  for (const sec of sections) {
    const head = sec.titre ? `### ${sec.titre}\n` : '';
    let cur = [];
    let first = true;
    const flush = () => {
      if (!cur.length) return;
      blocks.push((first ? head : '') + joinLines(cur));
      first = false;
      cur = [];
    };
    for (const l of sec.lignes) {
      if (cur.length && (head.length + joinLines([...cur, l]).length) > MAX_CHARS) flush();
      cur.push(l.slice(0, MAX_CHARS - head.length - 10));
    }
    flush();
  }
  return blocks;
}

function frDate(input) {
  const d = input ? new Date(input) : new Date();
  const date = isNaN(d) ? new Date() : d;
  const parts = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'long', year: 'numeric' }).formatToParts(date);
  return parts.map(p => (p.type === 'month' ? p.value.charAt(0).toUpperCase() + p.value.slice(1) : p.value)).join('');
}

/** Un bouton lien { label, emoji?, url } ou null si l'URL est invalide. */
function linkButton(b, defLabel) {
  if (!b || !/^https?:\/\//i.test(String(b.url || ''))) return null;
  const btn = new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(String(b.url)).setLabel(String(b.label || defLabel).slice(0, 80));
  if (b.emoji) btn.setEmoji(String(b.emoji));
  return btn;
}

/** `boutons` : liste de { label, emoji?, url } (ou un seul objet `bouton`). 5 boutons maximum. Ligne de boutons en bas (optionnel). */
function buildButtonRow(list) {
  if (!list) return null;
  const buttons = (Array.isArray(list) ? list : [list]).slice(0, 5).map(b => linkButton(b, 'Lien')).filter(Boolean);
  return buttons.length ? new ActionRowBuilder().addComponents(buttons) : null;
}

// Discord ne transforme pas « :shield: » en emoji dans un message de bot : on le fait ici pour l'en-tête.
const SHORTCODES = {
  shield: '🛡️', pin: '📌', pushpin: '📌', round_pushpin: '📍', rocket: '🚀', sparkles: '✨', star: '⭐', fire: '🔥',
  tada: '🎉', bell: '🔔', new: '🆕', tools: '🛠️', wrench: '🔧', hammer: '🔨', gear: '⚙️',
  warning: '⚠️', white_check_mark: '✅', check: '✅', heart: '❤️', megaphone: '📢', loudspeaker: '📢'
};
const shortcodesToEmoji = text => String(text).replace(/:([a-z0-9_+-]+):/gi, (m, n) => SHORTCODES[n.toLowerCase()] || m);

const parseColor = (v, def) => {
  const m = String(v ?? '').trim().replace(/^#|^0x/i, '');
  return /^[0-9a-f]{6}$/i.test(m) ? parseInt(m, 16) : def;
};

/**
 * Format de update.json (tous les champs sauf channelId / version sont optionnels) :
 *  titre     : titre (sinon « 🛡️ <bot> (<version>) »)
 *  article   : { label, emoji?, url } -> bouton en haut à droite du titre
 *  intro     : phrase d'intro sous le titre (markdown, **gras** ok)
 *  modifications : { "📨 Section": ["[+] ...", "[~] ..."] }
 *  pied      : petite ligne de bas de message (markdown, [liens](url) ok)
 *  support   : { label, emoji?, url } -> bouton à droite du pied
 *  boutons   : [{ label, emoji?, url }] -> ligne de boutons en bas (si tu n'utilises pas `support`)
 *  image     : URL / chemin de bannière ; absent = bannière générée automatiquement ; false = aucune
 *  banner    : { ligne1, ligne2, commandes: ["/cmd"] } -> texte de la bannière automatique (facultatif)
 *  note      : second encadré (accent jaune) sous le message principal
 *  couleur / couleurNote : "#RRGGBB" (barre colorée à gauche)
 *  mention   : false pour couper le @everyone
 */
function buildMessages(data, client, hash) {
  const version = String(data.version);
  const nom = data.nom || client.user.username;
  const ping = data.mention !== false; // @everyone par défaut
  const titre = shortcodesToEmoji(data.titre || `🛡️ ${nom} (${version})`);
  const color = parseColor(data.couleur, null);
  const noteColor = parseColor(data.couleurNote, null);

  let blocks = buildBlocks(buildSections(data.modifications ?? data.changes, data.vert === true));
  if (!blocks.length) blocks = ['*Aucun détail fourni.*'];

  const intro = data.intro ? String(data.intro).slice(0, MAX_CHARS) : '';
  const head = `## ${titre}`;

  // Regroupe les blocs en messages (4000 caractères de texte max chacun).
  const groups = [[]];
  let size = head.length + intro.length;
  for (const b of blocks) {
    if (groups[groups.length - 1].length && size + b.length > MAX_CHARS) { groups.push([]); size = 0; }
    groups[groups.length - 1].push(b);
    size += b.length;
  }

  const articleBtn = linkButton(data.article, 'Lire l\'article');
  const supportBtn = linkButton(data.support, 'Support');
  const row = supportBtn ? null : buildButtonRow(data.boutons ?? data.bouton);
  // `image` : URL https ou chemin relatif au projet (ex. "assets/update_banner.png") → grande bannière en bas
  let bannerUrl = null;
  let bannerFile = null;
  // Aucune `image` fournie : bannière générée automatiquement (mettre "image": false pour la désactiver)
  if (!data.image && data.image !== false) {
    try {
      bannerFile = new AttachmentBuilder(require('../core/updateBanner').generateUpdateBanner({ ...data, version }), { name: 'update-banner.png' });
      bannerUrl = 'attachment://update-banner.png';
    } catch (e) {
      console.warn('[Update] Bannière automatique impossible :', e.message);
    }
  }
  if (data.image) {
    const img = String(data.image);
    if (/^https?:\/\//i.test(img)) bannerUrl = img;
    else {
      const abs = path.resolve(REPO_ROOT, img);
      if (abs.startsWith(REPO_ROOT) && fs.existsSync(abs)) {
        const name = `update-banner${path.extname(abs) || '.png'}`;
        bannerFile = new AttachmentBuilder(abs, { name });
        bannerUrl = `attachment://${name}`;
      } else console.warn(`[Update] image introuvable : ${img}`);
    }
  }
  const pied = data.pied ? `-# ${String(data.pied).replace(/\n+/g, ' ')}` : '';

  return groups.map((blks, i) => {
    const last = i === groups.length - 1;
    const container = new ContainerBuilder().setCustomColor(color);
    const withPing = ping && i === 0;

    if (i === 0) {
      if (articleBtn) {
        container.addSectionComponents(
          new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(head)).setButtonAccessory(articleBtn)
        );
      } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(head));
      }
      if (intro) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(intro));
    }
    blks.forEach(b => container.addTextDisplayComponents(new TextDisplayBuilder().setContent(b)));

    if (last && bannerUrl) {
      container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(bannerUrl)));
    }

    if (last) {
      // Le marqueur invisible (anti-doublon) est dans le dernier message : annonce complète = marqueur présent.
      const footText = `${pied} ${hiddenMarker(hash)}`.trim();
      if (supportBtn) {
        container.addSectionComponents(
          new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(footText)).setButtonAccessory(supportBtn)
        );
      } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(footText));
      }
      if (row) container.addActionRowComponents(row);
    }

    const components = [];
    if (withPing) components.push(new TextDisplayBuilder().setContent('@everyone'));
    components.push(container);
    if (last && data.note) {
      components.push(
        new ContainerBuilder().setCustomColor(noteColor).addTextDisplayComponents(new TextDisplayBuilder().setContent(String(data.note).slice(0, MAX_CHARS)))
      );
    }
    return {
      components,
      ...(last && bannerFile ? { files: [bannerFile] } : {}),
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: withPing ? { parse: ['everyone'] } : { parse: [] }
    };
  });
}

/**
 * true  : cette version exacte de update.json a déjà été annoncée dans le salon
 * false : jamais annoncée
 * null  : historique illisible (on ne sait pas → on n'envoie rien, par prudence)
 */
async function alreadyPosted(channel, botId, hash, version) {
  const hashN = hashNeedle(hash);
  const oldHashN = oldHashNeedle(hash);
  const legacyN = markerNeedle(version);
  let before;
  for (let page = 0; page < HISTORY_PAGES; page++) {
    let msgs;
    try {
      msgs = await channel.messages.fetch(before ? { limit: HISTORY_PAGE, before } : { limit: HISTORY_PAGE });
    } catch (e) {
      console.error('[Update] Historique du salon illisible (permission « Voir les anciens messages » ?) :', e.message);
      return null;
    }
    if (!msgs.size) break;
    const found = msgs.some(m => {
      if (m.author?.id !== botId) return false;
      let hay = '';
      try { hay += JSON.stringify(m.components ?? []); } catch { /* ignoré */ }
      try { hay += JSON.stringify(m.toJSON?.() ?? {}); } catch { /* ignoré */ }
      if (hay.includes(hashN) || hay.includes(oldHashN)) return true;
      // Annonce d'avant l'empreinte (même version, sans empreinte cachée) : considérée comme déjà envoyée.
      return hay.includes(legacyN) && !hay.includes(`"description":"${HASH_PREFIX}`);
    });
    if (found) return true;
    if (msgs.size < HISTORY_PAGE) break;
    before = [...msgs.values()].reduce((a, b) => (BigInt(a.id) < BigInt(b.id) ? a : b)).id; // plus ancien message de la page
  }
  return false;
}

/** Annonce dans le salon officiel (`channelId` de update.json). */
async function annoncerSalonOfficiel(client, data, version, channelId) {
  const hash = hashOf(data);
  if (lastSentHash() === hash) return; // update.json inchangé depuis la dernière annonce

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.() || !channel.send) {
    return console.error(`[Update] Salon ${channelId} introuvable ou inaccessible.`);
  }

  const posted = await alreadyPosted(channel, client.user.id, hash, version);
  if (posted === null) return;
  if (posted) {
    saveSentHash(hash, version);
    return;
  }

  try {
    for (const msg of buildMessages({ ...data, version }, client, hash)) await channel.send(msg);
    saveSentHash(hash, version);
    console.log(`[Update] Annonce de la version ${version} envoyée dans #${channel.name ?? channelId}.`);
  } catch (e) {
    console.error('[Update] Envoi impossible :', e.message);
  }
}

/** Salon « 🛡️・logs-protection » du serveur : celui créé à l'arrivée du bot (même renommé), sinon recherche par nom. */
function salonLogsProtection(guild) {
  const { getGuildConfig } = require('../core/config');
  const { LOG_CHANNEL_NAME } = require('./protectionSetup');
  const id = getGuildConfig(guild.id).protection_setup_channel_id;
  const channel = (id && guild.channels.cache.get(String(id)))
    || guild.channels.cache.find(c => c.type === ChannelType.GuildText && c.name === LOG_CHANNEL_NAME);
  return channel?.isTextBased?.() && channel.send ? channel : null;
}

/**
 * Copie de l'annonce dans le salon de logs de protection de chaque serveur.
 * Jamais de @everyone, et une seule fois par version et par serveur
 * (corriger une faute dans update.json sans changer la version ne renvoie rien aux serveurs).
 */
async function annoncerLogsProtection(client, data, version, salonOfficielId) {
  const marqueur = `v${version}-logs`; // marqueur caché anti-doublon, retrouvé même si l'état local est perdu
  const faits = { ...(lireEtat().logs || {}) };
  let messages = null; // construits une seule fois (bannière comprise), puis réutilisés
  let envoyes = 0;
  let echecs = 0;

  for (const guild of [...client.guilds.cache.values()]) {
    if (faits[guild.id] === version) continue;
    try {
      const channel = salonLogsProtection(guild);
      if (!channel || channel.id === salonOfficielId) continue;

      const posted = await alreadyPosted(channel, client.user.id, marqueur, version);
      if (posted === null) { echecs++; continue; }
      if (!posted) {
        messages ??= buildMessages({ ...data, version, mention: false }, client, marqueur);
        for (const msg of messages) await channel.send(msg);
        envoyes++;
        await new Promise(resolve => setTimeout(resolve, DELAI_ENTRE_SERVEURS_MS));
      }
      faits[guild.id] = version;
      ecrireEtat({ logs: faits });
    } catch (e) {
      // Un serveur en échec (permissions retirées…) ne bloque pas les autres
      echecs++;
      console.warn(`[Update] Logs de protection de ${guild.name} : envoi impossible (${e.message}).`);
    }
  }

  if (envoyes || echecs) {
    console.log(`[Update] Version ${version} → logs de protection : ${envoyes} serveur(s) servi(s), ${echecs} échec(s).`);
  }
}

async function notifyUpdate(client) {
  const data = readJson(UPDATE_FILE);
  if (!data) return;

  const version = data.version !== undefined ? String(data.version).trim() : '';
  const channelId = String(data.channelId || process.env.UPDATE_CHANNEL_ID || '').trim();
  if (!version) return console.warn('[Update] update.json : champ "version" manquant, rien envoyé.');
  if (!channelId) return console.warn('[Update] update.json : champ "channelId" manquant, rien envoyé.');
  if (channelId === 'ID_DU_SALON_ICI') return console.warn('[Update] update.json : remplace "ID_DU_SALON_ICI" par l\'ID de ton salon.');

  await require('../core/updateBanner').prechargerEmojis().catch(() => { }); // icône de la carte (rendu synchrone)
  await annoncerSalonOfficiel(client, data, version, channelId);
  await annoncerLogsProtection(client, data, version, channelId);
}

module.exports = { notifyUpdate };