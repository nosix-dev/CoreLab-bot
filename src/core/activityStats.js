'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Suivi de l'activité des serveurs pour /server-stats et /user-stats :
//  • messages par jour / heure / salon / membre
//  • minutes passées en vocal
//  • arrivées / départs de membres
//
// Stockage : tables SQLite activity_* (voir activityStore.js). Les compteurs sont cumulés en mémoire,
// écrits par lots toutes les ~10 s et à l'arrêt du bot ; les /server-stats et /user-stats sont des requêtes SQL.
// Les stats commencent à être comptées à partir du déploiement de ce module.
// ─────────────────────────────────────────────────────────────────────────

const store = require('./activityStore');

const TZ = process.env.STATS_TZ || 'Europe/Paris'; // fuseau pour découper les jours / heures
const RETENTION_DAYS = 400;                        // historique agrégé gardé ~13 mois (page Statistiques du dashboard : jusqu'à 1 an)
const RETENTION_DETAIL_DAYS = 45;                  // tables détaillées par membre (salon / heure) : 45 jours
const VOICE_TICK_MS = 5 * 60 * 1000;
const VOICE_MAX_SESSION_MS = 12 * 60 * 60 * 1000;

// ── Dates (jour / heure locaux dans le fuseau TZ) ───────────────────────
let formatter;
try {
  formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
  });
} catch {
  formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
  });
}

function localParts(ts = Date.now()) {
  const p = {};
  for (const part of formatter.formatToParts(new Date(ts))) p[part.type] = part.value;
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
}

// Clés de jour (AAAA-MM-JJ) des `n` derniers jours, du plus ancien au plus récent (aujourd'hui inclus)
function dayKeysBack(n) {
  const [y, m, d] = localParts().day.split('-').map(Number);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push(new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10));
  }
  return out;
}

function shiftDay(key, delta) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

// Clés de jour entre deux dates incluses (AAAA-MM-JJ)
function dayKeysRange(from, to) {
  const out = [];
  for (let k = from; k <= to && out.length <= RETENTION_DAYS + 1; k = shiftDay(k, 1)) out.push(k);
  return out;
}

// Les `n` jours juste avant la première clé de `keys` (même durée → comparaison avec la période précédente)
function keysBefore(keys) {
  const out = [];
  for (let i = keys.length; i >= 1; i--) out.push(shiftDay(keys[0], -i));
  return out;
}

// ── Enregistrement des évènements (cumulés en mémoire, écrits en base par lots) ──
function recordMessage(guildId, userId, channelId) {
  const { day, hour } = localParts();
  store.ajouterMessage(guildId, day, hour, channelId, userId);
}

function recordJoin(guildId) {
  store.ajouterArrivee(guildId, localParts().day);
}

function recordLeave(guildId) {
  store.ajouterDepart(guildId, localParts().day);
}

function recordVoiceMinutes(guildId, userId, minutes) {
  if (!(minutes > 0)) return;
  store.ajouterVocal(guildId, localParts().day, userId, minutes);
}

// ── Lecture / agrégation (requêtes SQL, voir activityStore.js) ───────────
/**
 * Agrège les `days` derniers jours.
 * @param {string} guildId
 * @param {number} days
 * @param {string|null} userId  si fourni : stats de ce membre uniquement (messages / salons / heures / vocal)
 */
function summarize(guildId, days, userId = null) {
  const keys = Array.isArray(days) ? days : dayKeysBack(days);
  days = keys.length;
  const r = store.resume(guildId, keys, userId);
  const { perDay, hours, topUsers } = r;

  const total = perDay.reduce((a, b) => a + b, 0);
  const best = perDay.reduce((bi, v, i, arr) => (v > arr[bi] ? i : bi), 0);
  const peak = hours.reduce((bi, v, i, arr) => (v > arr[bi] ? i : bi), 0);
  const activeDays = perDay.filter(v => v > 0).length;

  return {
    keys,
    perDay,
    voicePerDay: r.voicePerDay || Array(keys.length).fill(0),
    total,
    avg: total / days,
    activeUsers: topUsers.length,
    topUsers,
    topChannels: r.topChannels,
    hours,
    peakHour: peak,
    bestDayIndex: best,
    activeDays,
    joins: r.joins,
    leaves: r.leaves,
    voiceMinutes: r.voice,
    rank: userId ? (topUsers.findIndex(([id]) => id === userId) + 1 || null) : null,
    rankedCount: topUsers.length
  };
}

/**
 * Période précédente (les `days` jours avant la période actuelle), pour les comparaisons.
 */
function previousPeriod(guildId, days, userId = null) {
  const keys = Array.isArray(days) ? keysBefore(days) : dayKeysBack(days * 2).slice(0, days);
  const r = store.resume(guildId, keys, userId);
  return {
    total: r.perDay.reduce((a, b) => a + b, 0),
    voice: r.voice,
    activeDays: r.perDay.filter(v => v > 0).length,
    activeUsers: r.topUsers.length,
    joins: r.joins,
    leaves: r.leaves
  };
}

/**
 * Séries jour par jour (pour les graphiques du dashboard web) sur les `days` derniers jours.
 * @returns {{keys:string[], messages:number[], voice:number[], joins:number[], leaves:number[]}}
 */
function dailySeries(guildId, days) {
  const keys = Array.isArray(days) ? days : dayKeysBack(days);
  return { keys, ...store.serie(guildId, keys) };
}

/** Début de collecte du serveur (AAAA-MM-JJ) : sert au bandeau « L'historique commence le … ». */
function trackingSince(guildId, exact = false) {
  return store.depuis(guildId, localParts().day, exact);
}

// Lundi = 0 … dimanche = 6
function weekdayIndex(day) {
  return (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
}

/**
 * Carte « quand la communauté est-elle active ? » : moyenne par créneau (jour de semaine × heure) sur les seules heures
 * collectées (après `since`, sans l'heure en cours). `membres` = membres distincts actifs au lieu des messages.
 * @returns {{avg:(number|null)[][], occ:number[][], tot:number[]}} avg[jour][heure] (null = jamais collecté), tot[jour] = somme
 */
function heatmap(guildId, keys, since, membres = false) {
  const now = localParts();
  const sum = Array.from({ length: 7 }, () => Array(24).fill(0));
  const occ = Array.from({ length: 7 }, () => Array(24).fill(0));
  const lastHour = day => (day === now.day ? now.hour - 1 : 23);
  for (const day of keys) {
    if (day < since || day > now.day) continue;
    const wd = weekdayIndex(day);
    for (let hh = 0; hh <= lastHour(day); hh++) occ[wd][hh]++;
  }
  for (const r of store.creneaux(guildId, keys, membres)) {
    if (r.day < since || r.day > now.day || r.hour > lastHour(r.day)) continue;
    sum[weekdayIndex(r.day)][r.hour] += r.n;
  }
  const avg = sum.map((row, d) => row.map((v, hh) => (occ[d][hh] ? Math.round((v / occ[d][hh]) * 100) / 100 : null)));
  return { avg, occ, tot: sum.map(row => row.reduce((a, b) => a + b, 0)) };
}

/** Messages heure par heure (24 valeurs) d'un jour : vue « 24 h ». */
function hoursOfDay(guildId, day) {
  return store.heuresJour(guildId, day);
}

// ── Branchement sur le client Discord ───────────────────────────────────
const voiceSessions = new Map(); // `${guildId}:${userId}` → timestamp de début

function startVoice(guildId, userId) {
  voiceSessions.set(`${guildId}:${userId}`, Date.now());
}

function endVoice(guildId, userId) {
  const key = `${guildId}:${userId}`;
  const start = voiceSessions.get(key);
  voiceSessions.delete(key);
  if (!start) return;
  const ms = Math.min(Date.now() - start, VOICE_MAX_SESSION_MS);
  recordVoiceMinutes(guildId, userId, ms / 60000);
}

function eligibleVoice(state) {
  if (!state?.channelId || state.member?.user?.bot) return false;
  return state.guild?.afkChannelId !== state.channelId;
}

function registerActivityStatsHandler(client) {
  client.on('messageCreate', message => {
    try {
      if (!message.guild || message.author?.bot || message.webhookId || message.system) return;
      const ch = message.channel;
      const channelId = ch?.isThread?.() ? (ch.parentId || ch.id) : ch.id;
      recordMessage(message.guild.id, message.author.id, channelId);
    } catch (e) {
      console.error('[ActivityStats] messageCreate :', e.message);
    }
  });

  client.on('guildMemberAdd', member => {
    try { if (!member.user?.bot) recordJoin(member.guild.id); } catch (e) { console.error('[ActivityStats] join :', e.message); }
  });
  client.on('guildMemberRemove', member => {
    try { if (!member.user?.bot) recordLeave(member.guild.id); } catch (e) { console.error('[ActivityStats] leave :', e.message); }
  });

  client.on('voiceStateUpdate', (oldState, newState) => {
    try {
      const guildId = newState.guild?.id || oldState.guild?.id;
      const userId = newState.id || oldState.id;
      if (!guildId || !userId) return;
      const was = eligibleVoice(oldState);
      const now = eligibleVoice(newState);
      if (was && !now) endVoice(guildId, userId);
      else if (!was && now) startVoice(guildId, userId);
    } catch (e) {
      console.error('[ActivityStats] voiceStateUpdate :', e.message);
    }
  });

  // Reprise des membres déjà en vocal au démarrage du bot
  const init = () => {
    for (const guild of client.guilds.cache.values()) {
      for (const state of guild.voiceStates.cache.values()) {
        if (eligibleVoice(state)) startVoice(guild.id, state.id);
      }
    }
  };
  // Début de collecte de chaque serveur (affiché dans la page Statistiques du dashboard)
  const marquerDebut = () => {
    try { for (const guild of client.guilds.cache.values()) trackingSince(guild.id); }
    catch (e) { console.error('[ActivityStats] début de collecte :', e.message); }
  };
  client.on('guildCreate', guild => { try { trackingSince(guild.id, true); } catch { /* ignoré */ } });

  if (client.isReady()) { init(); marquerDebut(); }
  else client.once('clientReady', () => { init(); marquerDebut(); });

  // Toutes les 5 min : on crédite le temps vocal écoulé (évite de tout perdre en cas de redémarrage)
  setInterval(() => {
    const now = Date.now();
    for (const [key, start] of voiceSessions) {
      const [guildId, userId] = key.split(':');
      recordVoiceMinutes(guildId, userId, Math.min(now - start, VOICE_MAX_SESSION_MS) / 60000);
      voiceSessions.set(key, now);
    }
  }, VOICE_TICK_MS).unref();

  const arret = () => { for (const key of [...voiceSessions.keys()]) { const [g, u] = key.split(':'); endVoice(g, u); } store.flush(); };
  process.once('SIGTERM', arret);
  process.once('SIGINT', arret);
  process.once('beforeExit', () => store.flush());

  // Au démarrage : crée les tables, migre l'ancien JSON, purge ce qui dépasse la rétention (puis 1 fois par jour)
  try {
    store.init();
    const purge = () => store.purger(dayKeysBack(RETENTION_DAYS)[0], dayKeysBack(RETENTION_DETAIL_DAYS)[0]);
    purge();
    setInterval(purge, 24 * 3600 * 1000).unref();
  } catch (e) {
    console.error('[ActivityStats] initialisation de la base :', e.message);
  }

  console.log('✅ Suivi des statistiques d\'activité initialisé (messages, vocal, arrivées/départs).');
}

module.exports = {
  registerActivityStatsHandler,
  summarize,
  previousPeriod,
  dailySeries,
  trackingSince,
  heatmap,
  hoursOfDay,
  dayKeysBack,
  dayKeysRange,
  keysBefore,
  shiftDay,
  RETENTION_DAYS,
  RETENTION_DETAIL_DAYS,
  localParts,
  TZ
};