'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Lecteur de radios (FIP, Mouv', France Inter) dans les salons vocaux.
//
//  • 3 stations (flux par défaut dans STATIONS, modifiables via variables d'environnement)
//  • titre en cours lu dans les métadonnées ICY du flux, mis à jour toutes les 20 s
//  • l'annonce (embed) est éditée en direct
//  • relance automatique si le flux se coupe
//  • une seule radio par serveur ; elle remplace toute musique en cours
// ─────────────────────────────────────────────────────────────────────────

const { spawn } = require('child_process');
const axios = require('axios');
const { EmbedBuilder } = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus
} = require('@discordjs/voice');

let FFMPEG = 'ffmpeg';
try { FFMPEG = process.env.FFMPEG_PATH || require('ffmpeg-static') || 'ffmpeg'; } catch { /* ffmpeg système */ }

// Logo affiché dans l'annonce (URL publique). Laisse vide pour ne rien afficher.
const logoUrl = () => process.env.RADIO_LOGO_URL || '';

const STATIONS = {
  fip:         { label: 'FIP',         emoji: '📻', env: 'RADIO_FIP_URL',         def: 'https://icecast.radiofrance.fr/fip-midfi.mp3',         color: 0xe6007e },
  mouv:        { label: "Mouv'",       emoji: '🎤', env: 'RADIO_MOUV_URL',        def: 'https://icecast.radiofrance.fr/mouv-midfi.mp3',        color: 0xed4245 },
  franceinter: { label: 'France Inter', emoji: '🇫🇷', env: 'RADIO_FRANCEINTER_URL', def: 'https://icecast.radiofrance.fr/franceinter-midfi.mp3', color: 0xe30613 }
};

const MAX_RETRIES = 6;
const TITLE_REFRESH_MS = 20_000;

/** guildId → { stationKey, url, player, ffmpeg, channelId, textChannel, message, title, timers, retries, stopped } */
const sessions = new Map();

function streamUrl(stationKey) {
  const st = STATIONS[stationKey];
  return st ? ((process.env[st.env] || '').trim() || st.def) : '';
}

// ── Titre en cours (métadonnées ICY) ─────────────────────────────────────
async function fetchNowPlaying(url) {
  let res;
  try {
    res = await axios.get(url, {
      responseType: 'stream',
      headers: { 'Icy-MetaData': '1', 'User-Agent': 'CoreLab-Radio/1.0' },
      timeout: 8000
    });
  } catch { return null; }

  const stream = res.data;
  const metaint = parseInt(res.headers['icy-metaint'], 10);
  if (!metaint) { stream.destroy(); return null; }

  return new Promise(resolve => {
    let buf = Buffer.alloc(0);
    const finish = v => { clearTimeout(t); stream.destroy(); resolve(v); };
    const t = setTimeout(() => finish(null), 8000);
    stream.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < metaint + 1) return;
      const len = buf[metaint] * 16;
      if (buf.length < metaint + 1 + len) return;
      const raw = buf.subarray(metaint + 1, metaint + 1 + len).toString('utf8');
      const m = raw.match(/StreamTitle='([^]*?)';/);
      finish(m && m[1].trim() ? m[1].trim() : null);
    });
    stream.on('error', () => finish(null));
    stream.on('end', () => finish(null));
  });
}

// ── Annonce ──────────────────────────────────────────────────────────────
function buildEmbed(session) {
  const st = STATIONS[session.stationKey];
  const e = new EmbedBuilder()
    .setColor(st.color)
    .setTitle(`${st.emoji} ${st.label} — en direct`)
    .setDescription(session.title ? `🎶 **${session.title}**` : '🎙️ **Diffusion en direct**')
    .addFields({ name: 'Salon vocal', value: `<#${session.channelId}>`, inline: true })
    .setFooter({ text: 'Radio France' })
    .setTimestamp();
  if (logoUrl()) e.setThumbnail(logoUrl());
  return e;
}

async function refreshAnnouncement(session) {
  if (!session.message) return;
  try { await session.message.edit({ embeds: [buildEmbed(session)], allowedMentions: { parse: [] } }); }
  catch { session.message = null; }
}

async function refreshTitle(session) {
  const title = await fetchNowPlaying(session.url);
  if (session.stopped || !title || title === session.title) return;
  session.title = title;
  await refreshAnnouncement(session);
}

// ── Lecture ──────────────────────────────────────────────────────────────
function killFfmpeg(session) {
  if (session.http) { try { session.http.destroy(); } catch { /* déjà fermé */ } session.http = null; }
  if (session.ffmpeg) {
    try { session.ffmpeg.stdin.destroy(); } catch { /* déjà fermé */ }
    try { session.ffmpeg.kill('SIGKILL'); } catch { /* déjà arrêté */ }
    session.ffmpeg = null;
  }
}

/**
 * Node télécharge le flux et l'envoie à ffmpeg par l'entrée standard :
 * ffmpeg ne fait aucun accès réseau (certaines versions statiques plantent en SIGSEGV
 * dès qu'elles doivent résoudre un nom de domaine).
 */
function playStream(session) {
  killFfmpeg(session);
  // Par défaut ffmpeg encode directement en Opus (plus stable que l'encodeur JavaScript).
  // Si cette version de ffmpeg n'a pas libopus, on bascule automatiquement en PCM brut.
  const raw = !!session.raw;
  const sortie = raw
    ? ['-f', 's16le', '-ar', '48000', '-ac', '2']
    : ['-c:a', 'libopus', '-b:a', '96k', '-application', 'audio', '-frame_duration', '20', '-ar', '48000', '-ac', '2', '-f', 'ogg'];
  const proc = spawn(FFMPEG, [
    '-loglevel', 'error',
    '-analyzeduration', '0', '-probesize', '32768',
    '-i', 'pipe:0',
    '-vn', ...sortie, 'pipe:1'
  ], { stdio: ['pipe', 'pipe', 'pipe'] });
  session.ffmpeg = proc;
  console.log(`[Radio] ffmpeg lancé (${raw ? 'PCM' : 'Opus'}, flux téléchargé par Node) → ${session.url}`);

  proc.on('error', e => console.error('[Radio] ffmpeg impossible à lancer :', e.message));
  proc.on('close', (code, signal) => console.log(`[Radio] ffmpeg terminé (code ${code}, signal ${signal || 'aucun'})`));
  proc.stdin.on('error', () => { /* ffmpeg arrêté : on ignore l'écriture */ });
  const abandonner = () => { if (session.ffmpeg === proc) killFfmpeg(session); };   // → lecteur « idle » → relance auto
  proc.stderr.on('data', d => {
    const msg = String(d).trim();
    console.error('[Radio] ffmpeg erreur :', msg.slice(0, 400));
    if (!raw && /libopus|unknown encoder/i.test(msg)) {
      console.warn('[Radio] libopus indisponible dans ce ffmpeg : bascule en PCM');
      session.raw = true;
      abandonner();
    }
  });
  proc.stdout.once('data', () => console.log('[Radio] ffmpeg : audio reçu, lecture en cours'));

  axios.get(session.url, {
    responseType: 'stream',
    headers: { 'User-Agent': 'CoreLab-Radio/1.0', 'Icy-MetaData': '0' },
    timeout: 15_000
  }).then(res => {
    if (session.ffmpeg !== proc || session.stopped) { res.data.destroy(); return; }
    session.http = res.data;
    res.data.on('error', e => { console.error('[Radio] flux interrompu :', e.message); abandonner(); });
    res.data.on('end', () => { console.warn('[Radio] flux terminé par le serveur'); });
    res.data.pipe(proc.stdin);
  }).catch(e => { console.error('[Radio] téléchargement du flux impossible :', e.message); abandonner(); });

  session.player.play(createAudioResource(proc.stdout, { inputType: raw ? StreamType.Raw : StreamType.OggOpus }));
}

function scheduleRetry(guildId, session) {
  if (session.stopped || session.retryTimer) return;
  if (session.retries >= MAX_RETRIES) {
    console.warn(`[Radio] ${guildId} : abandon après ${MAX_RETRIES} tentatives`);
    session.textChannel?.send({ content: '❌ La radio s\'est coupée et n\'a pas pu être relancée.' }).catch(() => {});
    stopRadio(guildId);
    return;
  }
  session.retries++;
  const delay = session.retries === 1 ? 300 : Math.min(2000 * (session.retries - 1), 15_000);
  session.retryTimer = setTimeout(() => {
    session.retryTimer = null;
    if (session.stopped) return;
    playStream(session);
  }, delay);
}

/**
 * Lance (ou change) la radio dans le salon vocal donné.
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
async function startRadio({ guild, voiceChannel, textChannel, stationKey }) {
  const st = STATIONS[stationKey];
  if (!st) return { ok: false, error: 'Station inconnue.' };
  const url = streamUrl(stationKey);
  if (!url) return { ok: false, error: `La station ${st.label} n'est pas encore configurée (variable \`${st.env}\` manquante).` };

  stopRadio(guild.id, { keepConnection: true });

  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true
  });
  // Journal de diagnostic : montre où la connexion vocale se bloque (visible dans la console du bot)
  let lastClose = null;
  connection.on('stateChange', (a, b) => {
    console.log(`[Radio] vocal ${guild.id} : ${a.status} → ${b.status}${b.closeCode ? ` (code ${b.closeCode})` : ''}`);
    if (b.closeCode) lastClose = b.closeCode;
  });
  connection.on('error', e => console.error('[Radio] connexion vocale :', e.message));
  try { await entersState(connection, VoiceConnectionStatus.Ready, 15_000); }
  catch {
    const etat = connection.state.status;
    try { connection.destroy(); } catch { /* déjà détruite */ }
    console.error(`[Radio] connexion vocale impossible (état : ${etat}, code : ${lastClose ?? 'aucun'})`);
    const hint = lastClose === 4017
      ? 'Discord exige le chiffrement DAVE : mets à jour `@discordjs/voice` (>= 0.19) et installe `@snazzah/davey`.'
      : `La connexion vocale n'a pas abouti (état : ${etat}${lastClose ? `, code ${lastClose}` : ''}). Regarde la console du bot.`;
    return { ok: false, error: hint };
  }

  const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
  connection.subscribe(player);

  const session = {
    stationKey, url, player, connection, ffmpeg: null,
    channelId: voiceChannel.id, textChannel, message: null,
    title: null, http: null, retries: 0, stopped: false, retryTimer: null, titleTimer: null
  };
  sessions.set(guild.id, session);

  player.on('stateChange', (a, b) => console.log(`[Radio] lecteur ${guild.id} : ${a.status} → ${b.status}`));
  player.on(AudioPlayerStatus.Playing, () => { session.retries = 0; });
  player.on(AudioPlayerStatus.Idle, () => scheduleRetry(guild.id, session));   // flux terminé = coupure
  player.on('error', e => { console.error('[Radio] lecteur :', e.message); scheduleRetry(guild.id, session); });

  // Déconnexion forcée / déplacement : on tente de se reconnecter, sinon on arrête.
  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5000)
      ]);
    } catch { stopRadio(guild.id); }
  });

  playStream(session);

  if (textChannel) {
    try { session.message = await textChannel.send({ embeds: [buildEmbed(session)], allowedMentions: { parse: [] } }); }
    catch { /* pas de permission d'écrire */ }
  }
  refreshTitle(session);
  session.titleTimer = setInterval(() => refreshTitle(session), TITLE_REFRESH_MS);

  return { ok: true, station: st };
}

function stopRadio(guildId, { keepConnection = false } = {}) {
  const s = sessions.get(guildId);
  if (!s) return false;
  s.stopped = true;
  clearTimeout(s.retryTimer);
  clearInterval(s.titleTimer);
  killFfmpeg(s);
  try { s.player.stop(true); } catch { /* ignore */ }
  sessions.delete(guildId);
  if (!keepConnection) {
    const c = getVoiceConnection(guildId);
    if (c) { try { c.destroy(); } catch { /* déjà détruite */ } }
  }
  return true;
}

const getRadio = guildId => sessions.get(guildId) || null;

module.exports = { STATIONS, startRadio, stopRadio, getRadio, streamUrl };
