// ────────────────────────────────────────────────
// Radios en direct (partenariat BlockRadio) — lecture 24/7 dans un salon vocal.
// - 3 stations : BlockRadio, Block Rap, Block PLT (URLs des flux dans les variables d'environnement)
// - Titre en cours lu en direct (API JSON de la radio si fournie, sinon métadonnées ICY du flux)
//   et affiché dans l'annonce, mise à jour toutes les 25 s
// - Relance automatique si le flux ou la connexion se coupe (la radio tourne même salon vide)
// - Une seule radio par serveur ; en remplacer une déjà lancée est réservé aux DJ
//
// Variables d'environnement :
//   RADIO_BLOCKRADIO_URL / RADIO_BLOCKRAP_URL / RADIO_BLOCKPLT_URL      URL du flux audio (mp3/aac/icecast)
//   RADIO_BLOCKRADIO_META_URL / RADIO_BLOCKRAP_META_URL / RADIO_BLOCKPLT_META_URL   (facultatif) API JSON « titre en cours »
//   RADIO_LOGO_URL                                                       (facultatif) logo BlockRadio de l'annonce
// Dépendances audio : ffmpeg-static, opusscript, libsodium-wrappers (package.json).
// ────────────────────────────────────────────────
const http = require('http');
const https = require('https');
const { EmbedBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');

const COULEUR = 0xE8510D;
const UA = 'CoreLab-Bot/1.0 (radio Discord)';
const MAJ_TITRE_MS = 25_000;
const RELANCE_MAX_MS = 30_000;

const env = k => String(process.env[k] || '').trim();
const STATIONS = {
  blockradio: { label: 'BlockRadio', emoji: '📻', url: () => env('RADIO_BLOCKRADIO_URL'), meta: () => env('RADIO_BLOCKRADIO_META_URL'), envUrl: 'RADIO_BLOCKRADIO_URL' },
  blockrap:   { label: 'Block Rap',  emoji: '🎤', url: () => env('RADIO_BLOCKRAP_URL'),  meta: () => env('RADIO_BLOCKRAP_META_URL'),  envUrl: 'RADIO_BLOCKRAP_URL' },
  blockplt:   { label: 'Block PLT',  emoji: '🇫🇷', url: () => env('RADIO_BLOCKPLT_URL'),  meta: () => env('RADIO_BLOCKPLT_META_URL'),  envUrl: 'RADIO_BLOCKPLT_URL' }
};
const CLES = Object.keys(STATIONS);

const sessions = new Map(); // guildId -> session

// ── Titre en cours ──────────────────────────────────────────
function viderTitre(t) {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  return s && !/^(unknown|inconnu|-|n\/a)$/i.test(s) ? s.slice(0, 150) : null;
}

/** Cherche un titre dans les formats JSON courants (AzuraCast, Icecast, Shoutcast, API maison). */
function titreDepuisJson(j) {
  if (!j || typeof j !== 'object') return null;
  const essais = [
    () => { const s = j.now_playing?.song; return s ? [s.artist, s.title].filter(Boolean).join(' - ') || s.text : null; },
    () => { const s = j.icestats?.source; const x = Array.isArray(s) ? s[0] : s; return x?.title || x?.yp_currently_playing; },
    () => j.songtitle || j.song || j.title || j.titre || j.current_track?.title || j.current?.title,
    () => { const x = j.now_playing || j.nowplaying || j.current || j.track; return typeof x === 'string' ? x : (x ? [x.artist || x.artiste, x.title || x.titre].filter(Boolean).join(' - ') : null); },
    () => { const x = j.data || j.result; return x ? titreDepuisJson(x) : null; }
  ];
  for (const f of essais) {
    try { const v = viderTitre(f()); if (v) return v; } catch { /* format suivant */ }
  }
  return null;
}

async function titreJson(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (!r.ok) return null;
    return titreDepuisJson(await r.json());
  } catch { return null; } finally { clearTimeout(t); }
}

/** Métadonnées ICY (StreamTitle) lues dans le flux lui-même. */
function titreIcy(url, depth = 0) {
  return new Promise(resolve => {
    let fini = false;
    const fin = v => { if (!fini) { fini = true; resolve(v); } };
    try {
      const lib = url.startsWith('https') ? https : http;
      const req = lib.get(url, { headers: { 'Icy-MetaData': '1', 'User-Agent': UA } }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && depth < 3) {
          res.destroy();
          return titreIcy(new URL(res.headers.location, url).href, depth + 1).then(fin);
        }
        const metaint = parseInt(res.headers['icy-metaint'] || '0', 10);
        if (!metaint) { res.destroy(); return fin(null); }
        let buf = Buffer.alloc(0);
        res.on('data', c => {
          buf = Buffer.concat([buf, c]);
          if (buf.length <= metaint) return;
          const len = buf[metaint] * 16;
          if (buf.length < metaint + 1 + len) return;
          const meta = buf.slice(metaint + 1, metaint + 1 + len).toString('utf8');
          const m = meta.match(/StreamTitle='([\s\S]*?)';/);
          res.destroy();
          fin(m ? viderTitre(m[1]) : null);
        });
        res.on('error', () => fin(null));
        res.on('close', () => fin(null));
      });
      req.setTimeout(8000, () => { req.destroy(); fin(null); });
      req.on('error', () => fin(null));
    } catch { fin(null); }
  });
}

async function titreEnCours(key) {
  const st = STATIONS[key];
  if (!st) return null;
  const meta = st.meta();
  if (meta) { const t = await titreJson(meta); if (t) return t; }
  const url = st.url();
  return url ? titreIcy(url) : null;
}

// ── Annonce ─────────────────────────────────────────────────
function construireEmbed(s) {
  const st = STATIONS[s.key];
  const e = new EmbedBuilder()
    .setColor(COULEUR)
    .setTitle(`${st.emoji} ${st.label} — en direct`)
    .setDescription(`🎶 En ce moment : **${s.titre || 'titre indisponible'}**`)
    .setFooter({ text: `Salon vocal : ${s.nomSalon} • /radio stop pour arrêter` })
    .setTimestamp();
  const logo = env('RADIO_LOGO_URL');
  if (/^https?:\/\//i.test(logo)) e.setThumbnail(logo);
  return e;
}

async function majAnnonce(s) {
  const titre = await titreEnCours(s.key).catch(() => null);
  if (s.arrete) return;
  if (titre === s.titre || !s.message) return;
  s.titre = titre;
  await s.message.edit({ embeds: [construireEmbed(s)] }).catch(() => {});
}

// ── Lecture ─────────────────────────────────────────────────
function voix() { return require('@discordjs/voice'); }

function lancerFlux(s) {
  if (s.arrete) return;
  const V = voix();
  const url = STATIONS[s.key].url();
  if (!url) return;
  try {
    const ressource = V.createAudioResource(url, { inputType: V.StreamType.Arbitrary });
    s.player.play(ressource);
  } catch (e) {
    console.error('[Radio] lecture :', e.message);
    planifierRelance(s);
  }
}

function planifierRelance(s) {
  if (s.arrete || s.relanceTimer) return;
  const delai = Math.min(RELANCE_MAX_MS, 2000 * 2 ** Math.min(s.echecs, 4));
  s.echecs++;
  s.relanceTimer = setTimeout(() => { s.relanceTimer = null; lancerFlux(s); }, delai);
  if (s.relanceTimer.unref) s.relanceTimer.unref();
}

function arreter(guildId) {
  const s = sessions.get(guildId);
  if (!s) return false;
  s.arrete = true;
  sessions.delete(guildId);
  clearInterval(s.majTimer);
  clearTimeout(s.relanceTimer);
  clearTimeout(s.stableTimer);
  try { s.player.stop(true); } catch { /* déjà arrêté */ }
  try { s.connection.destroy(); } catch { /* déjà détruite */ }
  if (s.message) s.message.edit({ embeds: [new EmbedBuilder().setColor(COULEUR).setTitle(`${STATIONS[s.key].emoji} ${STATIONS[s.key].label}`).setDescription('⏹️ Radio arrêtée.')], components: [] }).catch(() => {});
  return true;
}

/**
 * Lance une station dans le salon vocal. Retourne { session } ou { erreur }.
 * Le message d'annonce est à renseigner ensuite avec session.message.
 */
async function demarrer({ guild, voiceChannel, key, user }) {
  const st = STATIONS[key];
  if (!st) return { erreur: 'Station inconnue.' };
  if (!st.url()) return { erreur: `La station **${st.label}** n'est pas encore configurée (variable \`${st.envUrl}\` manquante).` };
  if (!voiceChannel || voiceChannel.type !== ChannelType.GuildVoice) return { erreur: 'Rejoins d’abord un salon vocal (les salons de conférence ne sont pas pris en charge).' };
  const me = guild.members.me;
  const perms = voiceChannel.permissionsFor(me);
  if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    return { erreur: `Il me faut les permissions **Se connecter** et **Parler** dans ${voiceChannel}.` };
  }
  let V;
  try { V = voix(); } catch { return { erreur: 'Le module audio n’est pas installé sur le bot.' }; }

  arreter(guild.id);

  const connection = V.joinVoiceChannel({ channelId: voiceChannel.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator, selfDeaf: true });
  try {
    await V.entersState(connection, V.VoiceConnectionStatus.Ready, 20_000);
  } catch {
    try { connection.destroy(); } catch { /* rien */ }
    return { erreur: 'Impossible de rejoindre le salon vocal (délai dépassé).' };
  }

  const player = V.createAudioPlayer({ behaviors: { noSubscriber: V.NoSubscriberBehavior.Play } });
  connection.subscribe(player);
  const s = {
    key, guildId: guild.id, channelId: voiceChannel.id, nomSalon: voiceChannel.name, startedBy: user.id,
    connection, player, message: null, titre: null, echecs: 0, arrete: false,
    relanceTimer: null, stableTimer: null, majTimer: null
  };
  sessions.set(guild.id, s);

  player.on('stateChange', (ancien, nouveau) => {
    if (nouveau.status === V.AudioPlayerStatus.Playing) {
      clearTimeout(s.stableTimer);
      s.stableTimer = setTimeout(() => { s.echecs = 0; }, 30_000); // flux stable : on remet le délai de relance à zéro
      if (s.stableTimer.unref) s.stableTimer.unref();
    } else if (nouveau.status === V.AudioPlayerStatus.Idle && ancien.status !== V.AudioPlayerStatus.Idle) {
      clearTimeout(s.stableTimer);
      planifierRelance(s); // flux coupé : le bot relance tout seul
    }
  });
  player.on('error', e => { console.error('[Radio] flux :', e.message); clearTimeout(s.stableTimer); planifierRelance(s); });

  connection.on('stateChange', async (_a, n) => {
    if (n.status !== V.VoiceConnectionStatus.Disconnected || s.arrete) return;
    try {
      await Promise.race([
        V.entersState(connection, V.VoiceConnectionStatus.Signalling, 5_000),
        V.entersState(connection, V.VoiceConnectionStatus.Connecting, 5_000)
      ]); // déplacé de salon / reconnexion en cours
    } catch {
      if (sessions.get(guild.id) === s) arreter(guild.id); // expulsé du vocal
    }
  });

  lancerFlux(s);
  s.majTimer = setInterval(() => majAnnonce(s).catch(() => {}), MAJ_TITRE_MS);
  if (s.majTimer.unref) s.majTimer.unref();
  s.titre = await titreEnCours(key).catch(() => null);
  return { session: s };
}

// ── DJ ──────────────────────────────────────────────────────
function estDj(member) {
  if (!member) return false;
  const p = member.permissions;
  if (p.has(PermissionFlagsBits.Administrator) || p.has(PermissionFlagsBits.ManageGuild) || p.has(PermissionFlagsBits.ManageChannels) || p.has(PermissionFlagsBits.MoveMembers)) return true;
  try {
    const cfg = require('./config').getGuildConfig(member.guild.id);
    if (cfg?.dj_role_id && member.roles.cache.has(String(cfg.dj_role_id))) return true;
  } catch { /* pas de rôle DJ configuré */ }
  return member.roles.cache.some(r => r.name.toLowerCase() === 'dj');
}

module.exports = { STATIONS, CLES, sessions, demarrer, arreter, estDj, construireEmbed, titreEnCours };
