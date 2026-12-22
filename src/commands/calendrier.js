'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Calendriers (/calendrier) : calendrier de l'Avent, Halloween, Pâques, saisons,
// anniversaire du serveur, gaming, événement communautaire ou thème personnalisé.
//
//   • De 1 à 100 cases : ouvertes chaque jour, tous les N jours, à des dates choisies
//     case par case, ou à la main. Fuseau horaire et changements d'heure respectés.
//   • Contenu d'une case : message, annonce, défi, image, lien, quiz (réponse vérifiée)
//     ou surprise tirée au sort pour chaque membre.
//   • Récompenses : XP, rôle (permanent ou temporaire), pièces de l'Économie, message
//     (code, lot à réclamer…), événement double XP pour tout le serveur. Avec chance
//     d'obtention ou réservées aux N premiers. Jamais données deux fois.
//   • Sur Discord : un message toujours à jour (Ouvrir la case du jour / Toutes les cases /
//     Ma progression), annonce à chaque nouvelle case, accès par rôles et ancienneté,
//     cases manquées ouvrables ou non, statistiques par calendrier.
//   • Les cases se modifient, se réorganisent et se dupliquent sans perdre les participations
//     (chaque case a un identifiant stable, les participations s'y rattachent).
//
// Données : calendars.json  { [guildId]: { next, calendars: { [id]: calendrier } } }
// ─────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');
const {
  SlashCommandBuilder, PermissionFlagsBits: P, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags, ChannelType,
} = require('discord.js');
const { chargerDonnees, sauvegarderDonnees } = require('../core/data');
const { getGuildConfig } = require('../core/config');
const eco = require('../core/communityStore');

const FICHIER = 'calendars.json';
const MAX_CASES = 100;
const MAX_CALENDRIERS = 10;
const TICK_MS = 60 * 1000;
const EPH = MessageFlags.Ephemeral;
const donnees = chargerDonnees(FICHIER, {});

let minuteurSave = null;
function sauver() {
  if (minuteurSave) return;
  minuteurSave = setTimeout(() => { minuteurSave = null; sauvegarderDonnees(FICHIER, donnees); }, 1000);
}

function guilde(guildId) {
  const id = String(guildId);
  if (!donnees[id]) donnees[id] = { next: 1, calendars: {}, expirations: [], boost: null };
  const g = donnees[id];
  if (!g.calendars) g.calendars = {};
  if (!g.next) g.next = 1;
  if (!Array.isArray(g.expirations)) g.expirations = [];
  return g;
}

// ── Thèmes ──────────────────────────────────────────────────────────────
const THEMES = {
  noel: {
    label: 'Noël / Avent', nom: "Calendrier de l'Avent", couleur: '#C0392B', emojis: ['🎁', '🎄', '⭐', '🔔', '🧦', '🍪', '🦌', '⛄'], titre: '🎁',
    description: "Chaque jour jusqu'à Noël, une nouvelle case à ouvrir. Que vous réserve la suivante ? 🎅",
    annonce: '🎄 La case **{n}** du **{calendrier}** est ouverte ! Venez découvrir votre surprise.', cases: 24,
  },
  halloween: {
    label: 'Halloween', nom: "Calendrier d'Halloween", couleur: '#E67E22', emojis: ['🎃', '👻', '🦇', '🕷️', '💀', '🧙', '🕸️', '🍬'], titre: '🎃',
    description: "Une case chaque jour jusqu'à la nuit des monstres… Oserez-vous ouvrir la suivante ? 👻",
    annonce: '🎃 La case **{n}** du **{calendrier}** vient de s\'ouvrir… si tu oses ! 👻', cases: 31,
  },
  paques: {
    label: 'Pâques', nom: 'Chasse aux œufs', couleur: '#F1C40F', emojis: ['🥚', '🐰', '🐣', '🌷', '🍫', '🧺'], titre: '🥚',
    description: 'Une nouvelle case à ouvrir chaque jour : des œufs et des surprises vous attendent ! 🐰',
    annonce: '🥚 La case **{n}** de la **{calendrier}** est ouverte ! Allez voir ce qu\'elle cache.', cases: 10,
  },
  hiver: {
    label: 'Hiver', nom: "Calendrier d'hiver", couleur: '#5DADE2', emojis: ['❄️', '⛄', '🧣', '☕', '🎿', '🌨️'], titre: '❄️',
    description: "Une case chaque jour pour traverser l'hiver au chaud. ☕",
    annonce: '❄️ La case **{n}** du **{calendrier}** est ouverte !', cases: 30,
  },
  printemps: {
    label: 'Printemps', nom: 'Calendrier du printemps', couleur: '#58D68D', emojis: ['🌸', '🌷', '🐝', '🌱', '🦋', '☀️'], titre: '🌸',
    description: 'Le printemps arrive : une nouvelle case fleurit chaque jour. 🌸',
    annonce: '🌸 La case **{n}** du **{calendrier}** vient de s\'ouvrir !', cases: 30,
  },
  ete: {
    label: 'Été', nom: "Calendrier d'été", couleur: '#F5B041', emojis: ['☀️', '🏖️', '🍉', '🍦', '🕶️', '🌴'], titre: '☀️',
    description: "Une case chaque jour pour un été inoubliable. 🏖️",
    annonce: '☀️ La case **{n}** du **{calendrier}** est ouverte !', cases: 30,
  },
  automne: {
    label: 'Automne', nom: "Calendrier d'automne", couleur: '#CA6F1E', emojis: ['🍂', '🍁', '🌰', '🍄', '🧥', '🍎'], titre: '🍂',
    description: "Les feuilles tombent, les cases s'ouvrent. 🍁",
    annonce: '🍂 La case **{n}** du **{calendrier}** est ouverte !', cases: 30,
  },
  anniversaire: {
    label: 'Anniversaire du serveur', nom: 'Anniversaire du serveur', couleur: '#E8510D', emojis: ['🎂', '🎉', '🎈', '🥳', '🎊', '🍰'], titre: '🎂',
    description: "Le serveur fête son anniversaire : une surprise à ouvrir chaque jour ! 🥳",
    annonce: '🎂 La case **{n}** de **{calendrier}** est ouverte ! Venez fêter ça.', cases: 7,
  },
  gaming: {
    label: 'Gaming', nom: 'Calendrier gaming', couleur: '#8E44AD', emojis: ['🎮', '🕹️', '🏆', '👾', '⚔️', '🎲'], titre: '🎮',
    description: 'Défis, loot et surprises : une nouvelle case chaque jour. 🎮',
    annonce: '🎮 La case **{n}** du **{calendrier}** est dispo ! Loot à la clé.', cases: 30,
  },
  communaute: {
    label: 'Événement communautaire', nom: 'Événement communautaire', couleur: '#3498DB', emojis: ['🎉', '🤝', '💬', '🌟', '🎁', '📣'], titre: '🌟',
    description: 'Un événement, une case à ouvrir à chaque étape. 🌟',
    annonce: '🌟 La case **{n}** de **{calendrier}** est ouverte !', cases: 10,
  },
  custom: {
    label: 'Thème personnalisé', nom: 'Mon calendrier', couleur: '#E8510D', emojis: ['🎁', '⭐', '🔔', '🎉'], titre: '📅',
    description: 'Une nouvelle case à ouvrir. Que vous réserve la suivante ?',
    annonce: '🎁 La case **{n}** du **{calendrier}** est ouverte ! Venez découvrir votre surprise.', cases: 10,
  },
};

const TYPES_CASE = ['message', 'announce', 'challenge', 'image', 'link', 'quiz', 'surprise'];
const TYPES_RECOMPENSE = ['xp', 'role', 'coins', 'message', 'doublexp'];
const LIBELLE_TYPE = {
  message: '💬 Message', announce: '📣 Annonce', challenge: '⚔️ Défi', image: '🖼️ Image', link: '🔗 Lien', quiz: '❓ Quiz', surprise: '🎲 Surprise',
};

// ── Fuseaux horaires (sans librairie) ───────────────────────────────────
function tzValide(tz) {
  try { new Intl.DateTimeFormat('fr-FR', { timeZone: tz }); return true; } catch { return false; }
}
function decalage(ts, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ts));
  const o = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const enUtc = Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second);
  return enUtc - Math.floor(ts / 1000) * 1000;
}
/** Date locale (mois 1-12) d'un fuseau → timestamp UTC (ms). Les changements d'heure sont respectés. */
function localVersUtc(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const off1 = decalage(guess, tz);
  let ts = guess - off1;
  const off2 = decalage(ts, tz);
  if (off2 !== off1) ts = guess - off2;
  return ts;
}
function ajouterJours(y, mo, d, n) {
  const dt = new Date(Date.UTC(y, mo - 1, d + n));
  return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}
/** 'JJ/MM/AAAA' ou 'AAAA-MM-JJ' → { y, mo, d } (ou null). */
function lireDate(raw) {
  const s = String(raw || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let y, mo, d;
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else {
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (!m) return null;
    [d, mo, y] = [+m[1], +m[2], +m[3]];
  }
  const chk = new Date(Date.UTC(y, mo - 1, d));
  if (chk.getUTCFullYear() !== y || chk.getUTCMonth() !== mo - 1 || chk.getUTCDate() !== d) return null;
  return { y, mo, d };
}
function lireHeure(raw) {
  const m = String(raw || '').trim().match(/^(\d{1,2})[h:](\d{2})$/i);
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return { h: +m[1], mi: +m[2] };
}
/** 'AAAA-MM-JJ HH:MM' (ou avec T) → timestamp dans le fuseau du calendrier. */
function lireDateHeure(raw, tz) {
  const m = String(raw || '').trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})/);
  if (!m) return null;
  const dt = lireDate(m[1]); const hr = lireHeure(m[2]);
  if (!dt || !hr) return null;
  return localVersUtc(dt.y, dt.mo, dt.d, hr.h, hr.mi, tz);
}

// ── Calcul des cases ────────────────────────────────────────────────────
/** Moment d'ouverture (ms) de la case d'index i ; Infinity si jamais / pas encore décidé. */
function ouvertureDe(cal, i) {
  const box = cal.boxes[i];
  const tz = cal.tz || 'Europe/Paris';
  const s = cal.schedule || {};
  if (s.mode === 'manual') return box.manualAt || Infinity;
  if (s.mode === 'custom') return lireDateHeure(box.openAtLocal, tz) ?? Infinity;
  const dt = lireDate(s.start); const hr = lireHeure(s.time || '09:00');
  if (!dt || !hr) return Infinity;
  const pas = s.mode === 'every' ? Math.max(1, Math.floor(s.every || 1)) : 1;
  const j = ajouterJours(dt.y, dt.mo, dt.d, i * pas);
  return localVersUtc(j.y, j.mo, j.d, hr.h, hr.mi, tz);
}
function finDe(cal) { return cal.endAt || null; }

/** État global d'une case : 'locked' | 'open' | 'expired'. */
function etatCase(cal, i, now = Date.now()) {
  const fin = finDe(cal);
  const at = ouvertureDe(cal, i);
  if (at > now) return 'locked';
  if (fin && now > fin) return 'expired';
  if (!cal.allowMissed) {
    // une case plus récente est ouverte : celle-ci est expirée
    for (let j = 0; j < cal.boxes.length; j++) {
      if (j === i) continue;
      const aj = ouvertureDe(cal, j);
      if (aj <= now && (aj > at || (aj === at && j > i))) return 'expired';
    }
  }
  return 'open';
}
/** Index de la case « du jour » (la plus récemment ouverte) ou -1. */
function indexDuJour(cal, now = Date.now()) {
  let best = -1; let bestAt = -Infinity;
  cal.boxes.forEach((b, i) => {
    const at = ouvertureDe(cal, i);
    if (at <= now && at >= bestAt) { best = i; bestAt = at; }
  });
  return best;
}
function prochaineOuverture(cal, now = Date.now()) {
  let best = Infinity;
  for (let i = 0; i < cal.boxes.length; i++) { const at = ouvertureDe(cal, i); if (at > now && at < best) best = at; }
  return Number.isFinite(best) ? best : null;
}
function nbOuvertes(cal, now = Date.now()) {
  let n = 0;
  for (let i = 0; i < cal.boxes.length; i++) if (ouvertureDe(cal, i) <= now) n++;
  return n;
}

// ── Affichage ───────────────────────────────────────────────────────────
const pad = (n, w) => String(n).padStart(w, '0');
// Aucune barre pour la couleur automatique d'un modèle ; seule une couleur choisie à la main est gardée.
const couleurInt = hex => {
  const h = String(hex || '').toUpperCase();
  if (!h || Object.values(THEMES).some(t => t.couleur.toUpperCase() === h)) return null;
  return parseInt(h.replace('#', ''), 16);
};
const nettoyerNom = s => String(s || '').replace(/[*_~`|>]/g, '').trim();

function grille(cal, userId = null, now = Date.now()) {
  const w = cal.boxes.length >= 100 ? 3 : 2;
  const cellules = cal.boxes.map((box, i) => {
    let ico;
    if (userId && cal.opens?.[userId]?.[box.id]) ico = '✅';
    else {
      const e = etatCase(cal, i, now);
      ico = e === 'locked' ? '🔒' : e === 'expired' ? '⌛' : (box.emoji || '🎁');
    }
    return `\`${pad(i + 1, w)}\` ${ico}`;
  });
  const lignes = [];
  for (let i = 0; i < cellules.length; i += 6) lignes.push(cellules.slice(i, i + 6).join('  '));
  return lignes.join('\n');
}

function construireEmbed(cal, now = Date.now()) {
  const jour = indexDuJour(cal, now);
  const prochaine = prochaineOuverture(cal, now);
  const fin = finDe(cal);
  const lignes = [];
  if (cal.description) lignes.push(cal.description, '');
  lignes.push(grille(cal, null, now), '');
  if (cal.status === 'ended' || (fin && now > fin)) {
    lignes.push('**Ce calendrier est terminé.** Merci à tous d\'avoir participé !');
  } else {
    if (jour >= 0) lignes.push(`**Case du jour** : ${cal.boxes[jour].emoji || '🎁'} ${cal.boxes[jour].title || `Case ${jour + 1}`}`);
    else lignes.push('**Case du jour** : aucune pour le moment');
    if (prochaine) lignes.push(`**Prochaine case** : <t:${Math.floor(prochaine / 1000)}:R>`);
    else if (cal.schedule?.mode === 'manual') lignes.push('**Prochaine case** : ouverte à la main par le staff');
    if (fin) lignes.push(`Fin <t:${Math.floor(fin / 1000)}:f>`);
  }
  return new EmbedBuilder()
    .setTitle(`${cal.emoji || '🎁'} ${cal.name}`.slice(0, 256))
    .setCustomColor(couleurInt(cal.color))
    .setDescription(lignes.join('\n').slice(0, 4000))
    .setFooter({ text: '🔒 verrouillée · ⌛ expirée' });
}
function construireBoutons(cal, off = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`adv:open:${cal.id}`).setLabel('Ouvrir la case du jour').setEmoji('🎁').setStyle(ButtonStyle.Primary).setDisabled(off),
    new ButtonBuilder().setCustomId(`adv:all:${cal.id}`).setLabel('Toutes les cases').setEmoji('📅').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`adv:prog:${cal.id}`).setLabel('Ma progression').setEmoji('📊').setStyle(ButtonStyle.Secondary),
  );
}
const termine = cal => cal.status === 'ended' || !!(finDe(cal) && Date.now() > finDe(cal));

async function rafraichir(client, cal) {
  if (!cal.channelId || !cal.messageId) return false;
  const ch = await client.channels.fetch(cal.channelId).catch(() => null);
  const msg = ch?.messages ? await ch.messages.fetch(cal.messageId).catch(() => null) : null;
  if (!msg) { cal.messageId = null; sauver(); return false; }
  await msg.edit({ embeds: [construireEmbed(cal)], components: [construireBoutons(cal, termine(cal))] }).catch(() => {});
  cal.sig = signature(cal);
  return true;
}
function signature(cal) {
  const now = Date.now();
  let ouv = 0; let exp = 0;
  cal.boxes.forEach((_, i) => { const e = etatCase(cal, i, now); if (e === 'open') ouv++; else if (e === 'expired') exp++; });
  return `${ouv}|${exp}|${cal.status}|${cal.boxes.length}|${termine(cal) ? 1 : 0}`;
}

async function publier(client, guildId, calId) {
  const g = guilde(guildId);
  const cal = g.calendars[calId];
  if (!cal) return { error: 'not_found' };
  if (!cal.channelId) return { error: 'no_channel' };
  if (!cal.boxes.length) return { error: 'no_boxes' };
  const ch = await client.channels.fetch(cal.channelId).catch(() => null);
  if (!ch?.isTextBased?.()) return { error: 'bad_channel' };
  // ancien message : on le met à jour s'il existe encore, sinon on en poste un nouveau
  cal.status = 'active';
  cal.lastAnnounced = Math.max(cal.lastAnnounced || 0, nbOuvertes(cal));
  if (await rafraichir(client, cal)) { sauver(); return { ok: true, messageId: cal.messageId, updated: true }; }
  try {
    const msg = await ch.send({ embeds: [construireEmbed(cal)], components: [construireBoutons(cal, termine(cal))] });
    cal.messageId = msg.id;
    cal.sig = signature(cal);
    sauver();
    return { ok: true, messageId: msg.id, url: msg.url };
  } catch (e) {
    return { error: 'send_failed', reason: e.message };
  }
}

async function annoncer(client, cal, n) {
  if (!cal.announce?.enabled) return;
  const ch = await client.channels.fetch(cal.announce.channelId || cal.channelId).catch(() => null);
  if (!ch?.isTextBased?.()) return;
  const box = cal.boxes[n - 1];
  const modele = cal.announce.text || THEMES[cal.theme]?.annonce || THEMES.custom.annonce;
  const roleId = /^\d{17,20}$/.test(cal.announce.roleId || '') ? cal.announce.roleId : null;
  const texte = modele
    .replaceAll('{n}', String(n)).replaceAll('{calendrier}', cal.name).replaceAll('{titre}', box?.title || `Case ${n}`)
    + (roleId ? ` <@&${roleId}>` : '');
  await ch.send({ content: texte.slice(0, 1900), allowedMentions: { parse: [], roles: roleId ? [roleId] : [] } }).catch(() => {});
}

// ── Accès ───────────────────────────────────────────────────────────────
function verifierAcces(cal, member) {
  const a = cal.access || {};
  if (a.excludedRoles?.some(r => member.roles.cache.has(r))) return 'Ton rôle ne te permet pas de participer à ce calendrier.';
  if (a.requiredRoles?.length && !a.requiredRoles.some(r => member.roles.cache.has(r))) return 'Il te faut un rôle particulier pour participer à ce calendrier.';
  if (a.minDays > 0) {
    const depuis = member.joinedTimestamp ? (Date.now() - member.joinedTimestamp) / 86400000 : 0;
    if (depuis < a.minDays) return `Tu dois être sur le serveur depuis au moins **${a.minDays} jour${a.minDays > 1 ? 's' : ''}** pour participer.`;
  }
  return null;
}

// ── Récompenses ─────────────────────────────────────────────────────────
function multiplicateurXp(guildId) {
  const b = guilde(guildId).boost;
  if (!b) return 1;
  if (Date.now() >= b.until) { guilde(guildId).boost = null; sauver(); return 1; }
  return b.mult || 2;
}

async function appliquerRecompenses(cal, box, member) {
  const g = guilde(member.guild.id);
  const uid = member.id;
  const rec = cal.opens[uid][box.id];
  if (!rec.rewards) rec.rewards = {};
  if (!cal.counts) cal.counts = {};
  if (!cal.counts[box.id]) cal.counts[box.id] = {};
  const lignes = [];
  const messages = [];
  for (const r of box.rewards || []) {
    if (rec.rewards[r.id]) continue; // jamais deux fois
    const pris = cal.counts[box.id][r.id] || 0;
    if (r.firstN > 0 && pris >= r.firstN) continue;
    if (r.chance < 100 && Math.random() * 100 >= r.chance) continue;
    let ligne = null;
    try {
      if (r.type === 'xp') {
        const cfg = getGuildConfig(member.guild.id);
        if (!cfg.xp_enabled) continue;
        await require('../handlers/xpHandler').grantXp(member, cfg, r.amount, 'calendrier');
        ligne = `✨ **+${r.amount} XP**`;
      } else if (r.type === 'coins') {
        if (!eco.ecoAjouter(member.guild.id, uid, r.amount)) continue;
        ligne = `${eco.ecoEmoji(member.guild.id)} **+${r.amount}** pièces`;
      } else if (r.type === 'role') {
        if (!r.roleId) continue;
        const role = member.guild.roles.cache.get(r.roleId);
        if (!role || role.managed || !role.editable) continue;
        if (!member.roles.cache.has(role.id)) await member.roles.add(role, `Calendrier : ${cal.name} (case ${cal.boxes.indexOf(box) + 1})`);
        if (r.hours > 0) {
          g.expirations.push({ userId: uid, roleId: role.id, at: Date.now() + r.hours * 3600000, calId: cal.id });
          ligne = `🏷️ Rôle **${role.name}** pendant **${r.hours} h**`;
        } else ligne = `🏷️ Rôle **${role.name}**`;
      } else if (r.type === 'message') {
        if (!r.message) continue;
        ligne = '🎟️ **Lot gagné !** Détails ci-dessous.';
        messages.push(r.message);
        if (r.claim) {
          const lc = cal.logChannelId ? await member.client.channels.fetch(cal.logChannelId).catch(() => null) : null;
          if (lc?.isTextBased?.()) lc.send({ content: `🎁 ${member} a gagné un lot au calendrier **${cal.name}** (case ${cal.boxes.indexOf(box) + 1}) : ${r.message}`.slice(0, 1900), allowedMentions: { parse: [] } }).catch(() => {});
        }
      } else if (r.type === 'doublexp') {
        const ms = Math.max(1, r.hours || 1) * 3600000;
        const b = g.boost && g.boost.until > Date.now() ? g.boost : null;
        g.boost = { until: (b ? b.until : Date.now()) + ms, mult: r.multiplier || 2 };
        ligne = `⚡ **Double XP pour tout le serveur** pendant **${Math.max(1, r.hours || 1)} h** !`;
      }
    } catch (e) { console.error('[Calendrier] récompense :', e.message); continue; }
    if (!ligne) continue;
    rec.rewards[r.id] = { at: Date.now() };
    cal.counts[box.id][r.id] = pris + 1;
    lignes.push(ligne);
  }
  return { lignes, messages };
}

// ── Ouverture d'une case ────────────────────────────────────────────────
const normaliserReponse = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function contenuCase(cal, box, rec) {
  const e = new EmbedBuilder().setCustomColor(couleurInt(cal.color))
    .setTitle(`${box.emoji || '🎁'} Case ${cal.boxes.indexOf(box) + 1} · ${box.title || 'Surprise'}`.slice(0, 256));
  const parts = [];
  if (box.type === 'announce') parts.push('📣 **Annonce**');
  if (box.type === 'challenge') parts.push('⚔️ **Défi du jour**');
  if (box.type === 'surprise' && rec?.surprise != null) parts.push(`🎲 ${box.surprises[rec.surprise]?.text || ''}`);
  else if (box.content) parts.push(box.content);
  if (box.type === 'quiz' && box.quiz?.question) parts.unshift(`❓ **${box.quiz.question}**`);
  if (box.type === 'link' && box.linkUrl) parts.push(`🔗 ${box.linkUrl}`);
  e.setDescription((parts.join('\n\n') || '*Case vide.*').slice(0, 4000));
  if (box.imageUrl && /^https:\/\//i.test(box.imageUrl)) e.setImage(box.imageUrl);
  return e;
}
function composantsCase(box) {
  if (box.type === 'link' && /^https?:\/\//i.test(box.linkUrl || '')) {
    return [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(box.linkLabel || 'Ouvrir le lien').setURL(box.linkUrl))];
  }
  return [];
}

async function ouvrirCase(interaction, cal, i, reponse = null) {
  const member = interaction.member;
  const box = cal.boxes[i];
  const uid = interaction.user.id;
  if (!cal.opens) cal.opens = {};
  const dejaOuverte = cal.opens[uid]?.[box.id];

  if (dejaOuverte) {
    return interaction.reply({ content: 'Tu as déjà ouvert cette case, la voici :', embeds: [contenuCase(cal, box, dejaOuverte)], components: composantsCase(box), flags: EPH });
  }
  if (cal.status !== 'active' || cal.enabled === false) return interaction.reply({ content: '⏸️ Ce calendrier n\'est pas actif pour le moment.', flags: EPH });
  const etat = etatCase(cal, i);
  if (etat === 'locked') {
    const at = ouvertureDe(cal, i);
    return interaction.reply({ content: Number.isFinite(at) ? `🔒 Cette case s'ouvre <t:${Math.floor(at / 1000)}:R>.` : '🔒 Cette case sera ouverte plus tard par le staff.', flags: EPH });
  }
  if (etat === 'expired') return interaction.reply({ content: '⌛ Cette case a expiré : elle n\'est plus ouvrable.', flags: EPH });
  const refus = verifierAcces(cal, member);
  if (refus) return interaction.reply({ content: `⛔ ${refus}`, flags: EPH });

  // Quiz : la réponse est demandée puis vérifiée
  if (box.type === 'quiz') {
    if (reponse == null) {
      const modal = new ModalBuilder().setCustomId(`adv:quiz:${cal.id}:${box.id}`).setTitle(`Case ${i + 1} · Quiz`.slice(0, 45))
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('rep').setLabel((box.quiz?.question || 'Ta réponse').slice(0, 45)).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100),
        ));
      return interaction.showModal(modal);
    }
    if (!cal.attempts) cal.attempts = {};
    if (!cal.attempts[uid]) cal.attempts[uid] = {};
    const tentatives = (cal.attempts[uid][box.id] || 0) + 1;
    const max = box.quiz?.maxAttempts ?? 3;
    const juste = (box.quiz?.answers || []).some(a => normaliserReponse(a) === normaliserReponse(reponse));
    if (!juste) {
      cal.attempts[uid][box.id] = tentatives;
      sauver();
      if (max > 0 && tentatives >= max) {
        if (!cal.opens[uid]) cal.opens[uid] = {};
        cal.opens[uid][box.id] = { at: Date.now(), ok: false, rewards: {} };
        sauver();
        return interaction.reply({ content: '❌ Mauvaise réponse, et tu n\'as plus d\'essais pour cette case.', flags: EPH });
      }
      return interaction.reply({ content: `❌ Ce n'est pas la bonne réponse.${max > 0 ? ` Il te reste **${max - tentatives}** essai${max - tentatives > 1 ? 's' : ''}.` : ''}`, flags: EPH });
    }
  }

  if (!cal.opens[uid]) cal.opens[uid] = {};
  const rec = { at: Date.now(), ok: true, rewards: {} };
  if (box.type === 'surprise' && box.surprises?.length) {
    const total = box.surprises.reduce((s, x) => s + (x.weight || 1), 0);
    let tirage = Math.random() * total; rec.surprise = 0;
    for (let k = 0; k < box.surprises.length; k++) { tirage -= box.surprises[k].weight || 1; if (tirage < 0) { rec.surprise = k; break; } }
  }
  cal.opens[uid][box.id] = rec;
  await interaction.deferReply({ flags: EPH });
  const { lignes, messages } = await appliquerRecompenses(cal, box, member);
  sauver();
  const embed = contenuCase(cal, box, rec);
  if (lignes.length) embed.addFields({ name: '🎁 Récompenses', value: lignes.join('\n').slice(0, 1000) });
  if (messages.length) embed.addFields({ name: '🎟️ Ton lot', value: messages.join('\n').slice(0, 1000) });
  return interaction.editReply({ embeds: [embed], components: composantsCase(box) });
}

async function boutonOuvrirDuJour(interaction, cal) {
  const jour = indexDuJour(cal);
  if (jour < 0) {
    const p = prochaineOuverture(cal);
    return interaction.reply({ content: p ? `🔒 Aucune case n'est encore ouverte. La première s'ouvre <t:${Math.floor(p / 1000)}:R>.` : '🔒 Aucune case n\'est ouverte pour le moment.', flags: EPH });
  }
  return ouvrirCase(interaction, cal, jour);
}

function messageToutes(cal, userId, page = 0) {
  const now = Date.now();
  const ouvrables = [];
  cal.boxes.forEach((b, i) => { if (!cal.opens?.[userId]?.[b.id] && etatCase(cal, i, now) === 'open') ouvrables.push(i); });
  const pages = Math.max(1, Math.ceil(ouvrables.length / 25));
  page = Math.min(Math.max(0, page), pages - 1);
  const tranche = ouvrables.slice(page * 25, page * 25 + 25);
  const embed = new EmbedBuilder().setCustomColor(couleurInt(cal.color)).setTitle(`📅 ${cal.name}`.slice(0, 256))
    .setDescription(`${grille(cal, userId, now)}\n\n✅ ouverte par toi · 🔒 verrouillée · ⌛ expirée`.slice(0, 4000));
  const rows = [];
  if (tranche.length) {
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`adv:sel:${cal.id}`).setPlaceholder(`Ouvrir une case (${ouvrables.length} disponible${ouvrables.length > 1 ? 's' : ''})`)
        .addOptions(tranche.map(i => ({ label: `Case ${i + 1} · ${cal.boxes[i].title || 'Surprise'}`.slice(0, 100), value: cal.boxes[i].id, emoji: undefined, description: LIBELLE_TYPE[cal.boxes[i].type] || undefined }))),
    ));
    if (pages > 1) {
      rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`adv:pg:${cal.id}:${page - 1}`).setLabel('Précédent').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
        new ButtonBuilder().setCustomId(`adv:pg:${cal.id}:${page + 1}`).setLabel('Suivant').setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1),
      ));
    }
  } else embed.setFooter({ text: 'Aucune case à ouvrir pour le moment.' });
  return { embeds: [embed], components: rows };
}

function messageProgression(cal, userId) {
  const mes = cal.opens?.[userId] || {};
  const ouvertes = Object.values(mes).filter(r => r.ok).length;
  const total = cal.boxes.length;
  const dispo = nbOuvertes(cal);
  let recompenses = 0;
  for (const r of Object.values(mes)) recompenses += Object.keys(r.rewards || {}).length;
  const barre = '▰'.repeat(Math.round((ouvertes / Math.max(1, total)) * 12)).padEnd(12, '▱');
  return {
    embeds: [new EmbedBuilder().setCustomColor(couleurInt(cal.color)).setTitle(`📊 Ma progression · ${cal.name}`.slice(0, 256))
      .setDescription(`${barre}  **${ouvertes}/${total}**\n\n📬 Cases ouvertes : **${ouvertes}**\n🔓 Cases déjà disponibles : **${dispo}**\n🎁 Récompenses reçues : **${recompenses}**`)],
    flags: EPH,
  };
}

// ── Statistiques ────────────────────────────────────────────────────────
function statistiques(cal) {
  const opens = cal.opens || {};
  const participants = Object.keys(opens).filter(u => Object.keys(opens[u]).length).length;
  let ouvertes = 0; let recompenses = 0;
  const parJour = {};
  for (const u of Object.keys(opens)) {
    for (const r of Object.values(opens[u])) {
      if (!r.ok) continue;
      ouvertes++;
      recompenses += Object.keys(r.rewards || {}).length;
      const jour = new Intl.DateTimeFormat('en-CA', { timeZone: cal.tz || 'Europe/Paris' }).format(new Date(r.at));
      parJour[jour] = (parJour[jour] || 0) + 1;
    }
  }
  const dispo = nbOuvertes(cal);
  const possible = participants * dispo;
  return {
    participants, ouvertes, recompenses,
    tauxOuverture: possible ? Math.round((ouvertes / possible) * 1000) / 10 : 0,
    casesDisponibles: dispo, casesTotal: cal.boxes.length,
    activiteParJour: Object.entries(parJour).sort((a, b) => a[0].localeCompare(b[0])).map(([date, n]) => ({ date, n })),
  };
}

// ── Création / modification ─────────────────────────────────────────────
const id8 = () => crypto.randomBytes(4).toString('hex');
const txt = (v, max, def = '') => (typeof v === 'string' ? v.trim().slice(0, max) : def);
const num = (v, min, max, def) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const flake = v => (/^\d{17,20}$/.test(String(v || '')) ? String(v) : null);
const flakes = a => (Array.isArray(a) ? [...new Set(a.map(flake).filter(Boolean))].slice(0, 25) : []);
const couleur = (v, def) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v) : def);
const urlHttps = v => (/^https?:\/\/\S{3,500}$/i.test(String(v || '').trim()) ? String(v).trim() : '');

function normaliserRecompense(r, existant) {
  const type = TYPES_RECOMPENSE.includes(r?.type) ? r.type : null;
  if (!type) return null;
  const out = { id: /^[a-f0-9]{8}$/.test(r.id || '') ? r.id : (existant?.id || id8()), type };
  out.chance = num(r.chance, 1, 100, 100);
  out.firstN = num(r.firstN, 0, 100000, 0);
  if (type === 'xp' || type === 'coins') { out.amount = num(r.amount, 1, 1000000, 100); }
  if (type === 'role') { out.roleId = flake(r.roleId); out.hours = num(r.hours, 0, 24 * 365, 0); if (!out.roleId) return null; }
  if (type === 'message') { out.message = txt(r.message, 900); out.claim = !!r.claim; if (!out.message) return null; }
  if (type === 'doublexp') { out.hours = num(r.hours, 1, 24 * 30, 1); out.multiplier = num(r.multiplier, 2, 5, 2); }
  return out;
}
function normaliserCase(b, i, cal, anciennes, theme) {
  const t = THEMES[theme] || THEMES.custom;
  const id = /^[a-f0-9]{8}$/.test(b?.id || '') && !anciennes.has(b.id) ? b.id : id8();
  anciennes.add(id);
  const type = TYPES_CASE.includes(b?.type) ? b.type : 'message';
  const out = {
    id, type,
    emoji: txt(b?.emoji, 16) || t.emojis[i % t.emojis.length],
    title: txt(b?.title, 80) || `Case ${i + 1}`,
    content: txt(b?.content, 1800),
    imageUrl: urlHttps(b?.imageUrl), linkUrl: urlHttps(b?.linkUrl), linkLabel: txt(b?.linkLabel, 40),
    rewards: Array.isArray(b?.rewards) ? b.rewards.slice(0, 5).map(r => normaliserRecompense(r)).filter(Boolean) : [],
  };
  // ids de récompense uniques dans la case
  const vus = new Set();
  for (const r of out.rewards) { while (vus.has(r.id)) r.id = id8(); vus.add(r.id); }
  if (cal.schedule.mode === 'custom') out.openAtLocal = txt(b?.openAtLocal, 20);
  if (cal.schedule.mode === 'manual') out.manualAt = Number(b?.manualAt) > 0 ? Number(b.manualAt) : null;
  if (type === 'quiz') {
    out.quiz = {
      question: txt(b?.quiz?.question, 200),
      answers: (Array.isArray(b?.quiz?.answers) ? b.quiz.answers : []).map(a => txt(a, 100)).filter(Boolean).slice(0, 10),
      maxAttempts: num(b?.quiz?.maxAttempts, 0, 20, 3),
    };
  }
  if (type === 'surprise') {
    out.surprises = (Array.isArray(b?.surprises) ? b.surprises : []).map(s => ({ text: txt(s?.text, 500), weight: num(s?.weight, 1, 100, 1) })).filter(s => s.text).slice(0, 25);
  }
  return out;
}

/** Applique une saisie (dashboard ou commande) sur un calendrier ; renvoie { cal } ou { error, reason }. */
function appliquer(base, input) {
  const cal = base;
  const tz = tzValide(input.tz) ? input.tz : (cal.tz || 'Europe/Paris');
  cal.tz = tz;
  cal.theme = THEMES[input.theme] ? input.theme : (cal.theme || 'custom');
  const t = THEMES[cal.theme];
  cal.name = nettoyerNom(txt(input.name, 80)) || cal.name || t.nom;
  cal.description = input.description !== undefined ? txt(input.description, 600) : (cal.description ?? t.description);
  cal.emoji = txt(input.emoji, 16) || cal.emoji || t.titre;
  cal.color = couleur(input.color, cal.color || t.couleur);
  cal.channelId = flake(input.channelId) || cal.channelId || null;
  cal.logChannelId = input.logChannelId !== undefined ? flake(input.logChannelId) : (cal.logChannelId || null);
  cal.enabled = input.enabled !== undefined ? !!input.enabled : cal.enabled !== false;
  cal.allowMissed = input.allowMissed !== undefined ? !!input.allowMissed : !!cal.allowMissed;
  const s = input.schedule || {};
  const mode = ['daily', 'every', 'custom', 'manual'].includes(s.mode) ? s.mode : (cal.schedule?.mode || 'daily');
  const start = s.start !== undefined ? s.start : cal.schedule?.start;
  if (['daily', 'every'].includes(mode)) {
    if (!lireDate(start)) return { error: 'invalid_start', reason: 'Date de début invalide (JJ/MM/AAAA ou AAAA-MM-JJ).' };
    if (!lireHeure(s.time ?? cal.schedule?.time ?? '09:00')) return { error: 'invalid_time', reason: 'Heure invalide (HH:MM).' };
  }
  const dt = lireDate(start);
  cal.schedule = {
    mode,
    start: dt ? `${dt.y}-${pad(dt.mo, 2)}-${pad(dt.d, 2)}` : '',
    time: txt(s.time ?? cal.schedule?.time ?? '09:00', 5) || '09:00',
    every: num(s.every ?? cal.schedule?.every, 1, 60, 1),
  };
  if (input.endAt !== undefined) {
    if (!input.endAt) cal.endAt = null;
    else {
      const ts = typeof input.endAt === 'number' ? input.endAt : lireDateHeure(input.endAt, tz);
      if (!ts) return { error: 'invalid_end', reason: 'Date de fin invalide.' };
      cal.endAt = ts;
    }
  }
  const a = input.access || {};
  cal.access = {
    requiredRoles: a.requiredRoles !== undefined ? flakes(a.requiredRoles) : (cal.access?.requiredRoles || []),
    excludedRoles: a.excludedRoles !== undefined ? flakes(a.excludedRoles) : (cal.access?.excludedRoles || []),
    minDays: a.minDays !== undefined ? num(a.minDays, 0, 3650, 0) : (cal.access?.minDays || 0),
  };
  const an = input.announce || {};
  cal.announce = {
    enabled: an.enabled !== undefined ? !!an.enabled : !!cal.announce?.enabled,
    channelId: an.channelId !== undefined ? flake(an.channelId) : (cal.announce?.channelId || null),
    roleId: an.roleId !== undefined ? flake(an.roleId) : (cal.announce?.roleId || null),
    text: an.text !== undefined ? txt(an.text, 500) : (cal.announce?.text || ''),
  };
  if (Array.isArray(input.boxes)) {
    if (input.boxes.length < 1 || input.boxes.length > MAX_CASES) return { error: 'invalid_boxes', reason: `Un calendrier contient de 1 à ${MAX_CASES} cases.` };
    const vus = new Set();
    // les identifiants existants sont conservés : les participations restent attachées à leur case
    cal.boxes = input.boxes.map((b, i) => normaliserCase(b, i, cal, vus, cal.theme));
    // nettoyage des participations rattachées à des cases supprimées
    const ids = new Set(cal.boxes.map(b => b.id));
    for (const u of Object.keys(cal.opens || {})) for (const bid of Object.keys(cal.opens[u])) if (!ids.has(bid)) delete cal.opens[u][bid];
    for (const bid of Object.keys(cal.counts || {})) if (!ids.has(bid)) delete cal.counts[bid];
  }
  return { cal };
}

function caseParDefaut(i, theme) {
  const t = THEMES[theme] || THEMES.custom;
  return { id: id8(), type: 'message', emoji: t.emojis[i % t.emojis.length], title: `Case ${i + 1}`, content: 'Une surprise t\'attend ici. Reviens demain pour la suite !', rewards: [] };
}

function creer(guildId, input) {
  const g = guilde(guildId);
  if (Object.keys(g.calendars).length >= MAX_CALENDRIERS) return { error: 'limit', reason: `Maximum ${MAX_CALENDRIERS} calendriers par serveur.` };
  const theme = THEMES[input.theme] ? input.theme : 'custom';
  const nb = num(input.nbCases ?? input.boxes?.length, 1, MAX_CASES, THEMES[theme].cases);
  const id = pad(g.next++, 1);
  const base = {
    id, status: 'draft', enabled: true, createdAt: Date.now(), boxes: [], opens: {}, counts: {}, attempts: {}, messageId: null,
    schedule: { mode: 'daily', start: '', time: '09:00', every: 1 },
  };
  const entree = { ...input };
  if (!Array.isArray(entree.boxes)) entree.boxes = Array.from({ length: nb }, (_, i) => caseParDefaut(i, theme));
  entree.theme = theme;
  const r = appliquer(base, entree);
  if (r.error) { g.next--; return r; }
  g.calendars[id] = r.cal;
  sauver();
  return { cal: r.cal };
}

function supprimer(guildId, calId) {
  const g = guilde(guildId);
  if (!g.calendars[calId]) return false;
  delete g.calendars[calId];
  g.expirations = g.expirations.filter(e => e.calId !== calId);
  sauver();
  return true;
}

function ouvrirALaMain(guildId, calId, boxId) {
  const cal = guilde(guildId).calendars[calId];
  if (!cal) return { error: 'not_found' };
  if (cal.schedule?.mode !== 'manual') return { error: 'not_manual', reason: 'Ce calendrier n\'est pas en ouverture manuelle.' };
  let i = boxId ? cal.boxes.findIndex(b => b.id === boxId) : cal.boxes.findIndex(b => !b.manualAt);
  if (i < 0) return { error: 'nothing_to_open', reason: 'Toutes les cases sont déjà ouvertes.' };
  if (cal.boxes[i].manualAt) return { error: 'already_open', reason: 'Cette case est déjà ouverte.' };
  cal.boxes[i].manualAt = Date.now();
  sauver();
  return { cal, index: i };
}

/** Vue pour le dashboard : le calendrier sans les participations détaillées. */
function vue(cal) {
  const { opens, counts, attempts, ...reste } = cal;
  return { ...reste, boxes: cal.boxes.map((b, i) => ({ ...b, index: i + 1, openAt: Number.isFinite(ouvertureDe(cal, i)) ? ouvertureDe(cal, i) : null, state: etatCase(cal, i) })), stats: statistiques(cal) };
}

// ── Tâche : ouvertures, annonces, expirations de rôles ──────────────────
async function tick(client) {
  const now = Date.now();
  for (const [gid, g] of Object.entries(donnees)) {
    if (!g?.calendars) continue;
    if (g.boost && now >= g.boost.until) { g.boost = null; sauver(); }
    // rôles temporaires
    if (Array.isArray(g.expirations) && g.expirations.length) {
      const dus = g.expirations.filter(e => e.at <= now);
      if (dus.length) {
        g.expirations = g.expirations.filter(e => e.at > now);
        sauver();
        const guild = client.guilds.cache.get(gid);
        for (const e of dus) {
          const m = guild ? await guild.members.fetch(e.userId).catch(() => null) : null;
          if (m) await m.roles.remove(e.roleId, 'Calendrier : rôle temporaire expiré').catch(() => {});
        }
      }
    }
    for (const cal of Object.values(g.calendars)) {
      try {
        if (cal.status !== 'active' || cal.enabled === false) continue;
        if (finDe(cal) && now > finDe(cal) && cal.status === 'active') {
          cal.status = 'ended'; sauver();
          await rafraichir(client, cal);
          continue;
        }
        const ouvertes = nbOuvertes(cal, now);
        if ((cal.lastAnnounced || 0) < ouvertes) {
          const dernier = cal.lastAnnounced || 0;
          cal.lastAnnounced = ouvertes; sauver();
          // une annonce par passage (la plus récente) pour ne pas spammer après une coupure
          if (dernier >= 0) await annoncer(client, cal, indexDuJour(cal, now) + 1 || ouvertes);
        }
        if (cal.sig !== signature(cal)) await rafraichir(client, cal);
      } catch (e) { console.error('[Calendrier] tâche :', e.message); }
    }
  }
}

// ── Commande /calendrier ────────────────────────────────────────────────
const calendrier = {
  data: new SlashCommandBuilder()
    .setName('calendrier')
    .setDescription('Calendriers de l\'Avent et autres : cases à ouvrir chaque jour')
    .setDefaultMemberPermissions(P.ManageGuild)
    .setDMPermission(false)
    .addSubcommand(s => s.setName('creer').setDescription('Créer un calendrier à partir d\'un thème')
      .addStringOption(o => o.setName('theme').setDescription('Thème').setRequired(true).addChoices(...Object.entries(THEMES).map(([value, t]) => ({ name: t.label, value }))))
      .addStringOption(o => o.setName('nom').setDescription('Nom du calendrier (défaut : celui du thème)').setMaxLength(80))
      .addIntegerOption(o => o.setName('cases').setDescription('Nombre de cases (1 à 100)').setMinValue(1).setMaxValue(MAX_CASES))
      .addStringOption(o => o.setName('mode').setDescription('Ouverture des cases (défaut : chaque jour)').addChoices(
        { name: 'Chaque jour', value: 'daily' }, { name: 'Tous les N jours', value: 'every' }, { name: 'À la main', value: 'manual' }))
      .addIntegerOption(o => o.setName('intervalle').setDescription('Tous les N jours (mode « tous les N jours »)').setMinValue(1).setMaxValue(60))
      .addStringOption(o => o.setName('debut').setDescription('Date de la 1re case : JJ/MM/AAAA (défaut : demain)'))
      .addStringOption(o => o.setName('heure').setDescription('Heure d\'ouverture HH:MM (défaut : 09:00)'))
      .addChannelOption(o => o.setName('salon').setDescription('Salon du calendrier (défaut : ce salon)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand(s => s.setName('liste').setDescription('Voir les calendriers du serveur'))
    .addSubcommand(s => s.setName('publier').setDescription('Publier (ou mettre à jour) le message d\'un calendrier')
      .addStringOption(o => o.setName('calendrier').setDescription('Calendrier').setRequired(true).setAutocomplete(true)))
    .addSubcommand(s => s.setName('ouvrir').setDescription('Ouvrir la prochaine case (calendrier en ouverture manuelle)')
      .addStringOption(o => o.setName('calendrier').setDescription('Calendrier').setRequired(true).setAutocomplete(true)))
    .addSubcommand(s => s.setName('stats').setDescription('Statistiques d\'un calendrier')
      .addStringOption(o => o.setName('calendrier').setDescription('Calendrier').setRequired(true).setAutocomplete(true)))
    .addSubcommand(s => s.setName('supprimer').setDescription('Supprimer un calendrier')
      .addStringOption(o => o.setName('calendrier').setDescription('Calendrier').setRequired(true).setAutocomplete(true))),

  async autocomplete(interaction) {
    const g = guilde(interaction.guildId);
    const q = String(interaction.options.getFocused() || '').toLowerCase();
    const choix = Object.values(g.calendars).filter(c => c.name.toLowerCase().includes(q))
      .slice(0, 25).map(c => ({ name: `${c.emoji || '🎁'} ${c.name} (#${c.id})`.slice(0, 100), value: c.id }));
    return interaction.respond(choix);
  },

  async execute(interaction, client) {
    if (!interaction.guild) return;
    if (!interaction.memberPermissions?.has(P.ManageGuild)) return interaction.reply({ content: '❌ Réservé aux personnes ayant la permission « Gérer le serveur ».', flags: EPH });
    const sub = interaction.options.getSubcommand();
    const g = guilde(interaction.guildId);
    const recup = () => g.calendars[interaction.options.getString('calendrier')];

    if (sub === 'creer') {
      const theme = interaction.options.getString('theme');
      const mode = interaction.options.getString('mode') || 'daily';
      let debut = interaction.options.getString('debut');
      if (!debut) { const d = ajouterJours(...Object.values(lireDate(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date()))), 1); debut = `${d.y}-${pad(d.mo, 2)}-${pad(d.d, 2)}`; }
      const salon = interaction.options.getChannel('salon') || interaction.channel;
      const r = creer(interaction.guildId, {
        theme, name: interaction.options.getString('nom') || undefined, nbCases: interaction.options.getInteger('cases') || undefined,
        channelId: salon.id, schedule: { mode, start: debut, time: interaction.options.getString('heure') || '09:00', every: interaction.options.getInteger('intervalle') || 1 },
        announce: { enabled: true },
      });
      if (r.error) return interaction.reply({ content: `❌ ${r.reason || 'Impossible de créer le calendrier.'}`, flags: EPH });
      return interaction.reply({
        content: `✅ Calendrier **${r.cal.name}** créé (#${r.cal.id}, ${r.cal.boxes.length} cases). Personnalise les cases depuis le **dashboard** (Communauté › Calendriers), puis publie-le avec \`/calendrier publier\`.`,
        embeds: [construireEmbed(r.cal)], flags: EPH,
      });
    }
    if (sub === 'liste') {
      const cals = Object.values(g.calendars);
      if (!cals.length) return interaction.reply({ content: 'Aucun calendrier. Crée-en un avec `/calendrier creer`.', flags: EPH });
      const lignes = cals.map(c => `${c.emoji || '🎁'} **${c.name}** (#${c.id}) · ${c.boxes.length} cases · ${c.status === 'active' ? '🟢 actif' : c.status === 'ended' ? '⚫ terminé' : '📝 brouillon'}${c.channelId ? ` · <#${c.channelId}>` : ''}`);
      return interaction.reply({ content: lignes.join('\n').slice(0, 1900), allowedMentions: { parse: [] }, flags: EPH });
    }
    const cal = recup();
    if (!cal) return interaction.reply({ content: '❌ Calendrier introuvable.', flags: EPH });
    if (sub === 'publier') {
      await interaction.deferReply({ flags: EPH });
      const r = await publier(client, interaction.guildId, cal.id);
      const msg = { not_found: 'Calendrier introuvable.', no_channel: 'Aucun salon défini.', no_boxes: 'Aucune case.', bad_channel: 'Salon inaccessible.', send_failed: 'Envoi impossible (permissions du bot ?).' }[r.error];
      return interaction.editReply(r.ok ? `✅ Calendrier ${r.updated ? 'mis à jour' : 'publié'}.` : `❌ ${msg || 'Erreur.'}`);
    }
    if (sub === 'ouvrir') {
      const r = ouvrirALaMain(interaction.guildId, cal.id);
      if (r.error) return interaction.reply({ content: `❌ ${r.reason || 'Impossible.'}`, flags: EPH });
      await interaction.deferReply({ flags: EPH });
      cal.lastAnnounced = Math.max(cal.lastAnnounced || 0, nbOuvertes(cal) - 1);
      await tick(client);
      return interaction.editReply(`✅ Case **${r.index + 1}** ouverte.`);
    }
    if (sub === 'stats') {
      const s = statistiques(cal);
      const e = new EmbedBuilder().setCustomColor(couleurInt(cal.color)).setTitle(`📈 ${cal.name}`.slice(0, 256)).addFields(
        { name: 'Participants', value: String(s.participants), inline: true },
        { name: 'Cases ouvertes', value: String(s.ouvertes), inline: true },
        { name: 'Taux d\'ouverture', value: `${s.tauxOuverture} %`, inline: true },
        { name: 'Récompenses données', value: String(s.recompenses), inline: true },
        { name: 'Cases disponibles', value: `${s.casesDisponibles}/${s.casesTotal}`, inline: true },
        { name: 'Activité (7 derniers jours actifs)', value: s.activiteParJour.slice(-7).map(j => `\`${j.date}\` · ${j.n}`).join('\n') || '—' },
      );
      return interaction.reply({ embeds: [e], flags: EPH });
    }
    if (sub === 'supprimer') {
      supprimer(interaction.guildId, cal.id);
      return interaction.reply({ content: `🗑️ Calendrier **${cal.name}** supprimé (le message publié reste sur Discord, les boutons ne fonctionneront plus).`, flags: EPH });
    }
  },
};

// ── Interactions Discord ────────────────────────────────────────────────
async function traiterInteraction(interaction) {
  const [, action, calId, extra] = String(interaction.customId).split(':');
  const cal = guilde(interaction.guildId).calendars[calId];
  if (!cal) return interaction.reply({ content: '❌ Ce calendrier n\'existe plus.', flags: EPH });
  if (action === 'open') return boutonOuvrirDuJour(interaction, cal);
  if (action === 'all') return interaction.reply({ ...messageToutes(cal, interaction.user.id), flags: EPH });
  if (action === 'prog') return interaction.reply(messageProgression(cal, interaction.user.id));
  if (action === 'pg') return interaction.update(messageToutes(cal, interaction.user.id, Number(extra) || 0));
  if (action === 'sel') {
    const i = cal.boxes.findIndex(b => b.id === interaction.values[0]);
    if (i < 0) return interaction.reply({ content: '❌ Case introuvable.', flags: EPH });
    return ouvrirCase(interaction, cal, i);
  }
  if (action === 'quiz' && interaction.isModalSubmit()) {
    const i = cal.boxes.findIndex(b => b.id === extra);
    if (i < 0) return interaction.reply({ content: '❌ Case introuvable.', flags: EPH });
    return ouvrirCase(interaction, cal, i, interaction.fields.getTextInputValue('rep'));
  }
}

function registerCalendrier(client) {
  client.on('interactionCreate', interaction => {
    try {
      const id = interaction.customId;
      if (typeof id !== 'string' || !id.startsWith('adv:') || !interaction.guild) return;
      if (!interaction.isMessageComponent() && !interaction.isModalSubmit()) return;
      traiterInteraction(interaction).catch(e => {
        if (e?.code !== 10062 && e?.code !== 40060) console.error('[Calendrier] interaction :', e.message);
      });
    } catch (e) { console.error('[Calendrier] interaction :', e.message); }
  });
  const t = setInterval(() => { if (client.isReady()) tick(client).catch(e => console.error('[Calendrier] tâche :', e.message)); }, TICK_MS);
  if (t.unref) t.unref();
  console.log('✅ Calendriers initialisés (Avent, Halloween, Pâques…).');
}

// Accès pour le dashboard web (src/core/webDashboard.js)
const dashboard = {
  THEMES, TYPES_CASE, TYPES_RECOMPENSE, MAX_CASES,
  liste: guildId => Object.values(guilde(guildId).calendars).map(vue),
  lire: (guildId, calId) => { const c = guilde(guildId).calendars[calId]; return c ? vue(c) : null; },
  creer, supprimer, publier, ouvrirALaMain, statistiques,
  modifier(guildId, calId, input) {
    const cal = guilde(guildId).calendars[calId];
    if (!cal) return { error: 'not_found' };
    const r = appliquer(cal, input || {});
    if (r.error) return r;
    sauver();
    return { cal: vue(r.cal) };
  },
  apercu: (guildId, calId) => { const c = guilde(guildId).calendars[calId]; if (!c) return null; const e = construireEmbed(c); return { embed: e.toJSON(), grille: grille(c) }; },
  async rafraichir(client, guildId, calId) { const c = guilde(guildId).calendars[calId]; return c ? rafraichir(client, c) : false; },
};

module.exports = {
  commands: [calendrier], registerCalendrier, dashboard, multiplicateurXp,
  _test: { ouvertureDe, etatCase, indexDuJour, localVersUtc, lireDate, normaliserReponse, grille, appliquer, creer, statistiques, THEMES },
};