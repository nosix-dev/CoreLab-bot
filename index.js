// Restauration des données depuis la sauvegarde Discord (avant que le bot ne charge ses fichiers)
try { require('child_process').execFileSync(process.execPath, [require('path').join(__dirname, 'restore.js')], { stdio: 'inherit', timeout: 60000 }); } catch (e) { console.error('[Restore] ignoré :', e.message); }
const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']);
// Réseau : IPv4 en priorité (IPv6 cassé sur certains nœuds) + délai de connexion plus long
// (corrige les « ConnectTimeoutError ... discord.com:443 » sur hébergement gratuit)
try { dns.setDefaultResultOrder('ipv4first'); } catch {}
try { require('net').setDefaultAutoSelectFamily(false); } catch {}
try {
  const { setGlobalDispatcher, Agent } = require('undici');
  setGlobalDispatcher(new Agent({ connect: { timeout: 30000 } }));
} catch (e) {
  console.error('Impossible de régler le timeout réseau :', e.message);
}
require('dotenv').config();
// Aucune barre colorée, sauf les couleurs réglées par l’utilisateur.
require('./src/core/defaultColor');
require('./src/core/noEmbedBar');
// Cache des cartes image + des avatars Discord (doit être chargé avant les commandes).
require('./src/core/cardCache');
// Conversion :nom: -> emoji personnalisé sur tous les messages sortants (doit être chargé tôt).
const { loadApplicationEmojis } = require('./src/core/emojiResolver');

// ────────────────────────────────────────────────
// Serveur HTTP minimal (requis par Render pour un Web Service).
// Démarre en premier pour que Render détecte le port tout de suite.
// Sert aussi de cible de ping (UptimeRobot) pour garder l'instance éveillée.
// ────────────────────────────────────────────────
try {
  const http = require('http');
  const os = require('os');
  const RENDER_PORT = process.env.PORT || 10000;

  // CPU du process, échantillonné toutes les 5 s
  let lastUsage = process.cpuUsage(), lastTime = Date.now(), cpuPct = 0;
  setInterval(() => {
    const t = Date.now() - lastTime;
    const u = process.cpuUsage(lastUsage);
    cpuPct = ((u.user + u.system) / 1000 / t / os.cpus().length) * 100;
    lastUsage = process.cpuUsage();
    lastTime = Date.now();
  }, 5000).unref();

  const buildStatus = () => {
    const fsl = require('fs');
    let storage = { used: 0, total: 0 };
    try {
      const s = fsl.statfsSync('/');
      storage = { total: s.bsize * s.blocks, used: s.bsize * (s.blocks - s.bavail) };
    } catch {}
    // Mémoire : limite du conteneur si elle existe, sinon RAM de la machine
    let memTotal = os.totalmem();
    try {
      const m = fsl.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
      if (m !== 'max') memTotal = Math.min(memTotal, Number(m));
    } catch {}
    return {
      bot: client.isReady() ? 'online' : 'offline',
      discord: client.ws.status === 0 ? 'ok' : 'down',
      latency_ms: Math.max(0, Math.round(client.ws.ping)),
      uptime_s: Math.floor((client.uptime || 0) / 1000),
      servers: client.guilds.cache.size,
      users: client.guilds.cache.reduce((a, g) => a + (g.memberCount || 0), 0),
      // Liste publique pour le défilement du site (nom, icône, membres). Masquer un serveur : STATUS_HIDE_GUILDS=id1,id2
      guilds: (() => {
        const hide = new Set((process.env.STATUS_HIDE_GUILDS || '').split(',').map(x => x.trim()).filter(Boolean));
        return [...client.guilds.cache.values()]
          .filter(g => !hide.has(g.id))
          .sort((a, b) => (b.memberCount || 0) - (a.memberCount || 0))
          .slice(0, 40)
          .map(g => ({ n: g.name, i: g.iconURL({ extension: 'png', size: 64 }) || null, m: g.memberCount || 0 }));
      })(),
      commands: client.commands?.size || 0,
      cpu: { percent: Math.min(100, +cpuPct.toFixed(1)), cores: os.cpus().length, model: os.cpus()[0]?.model || '' },
      memory: { used: process.memoryUsage().rss, total: memTotal },
      storage,
      history: require('./src/core/uptimeHistory').getHistory(),
      components: require('./src/core/uptimeHistory').getComponents(),
      latency: require('./src/core/uptimeHistory').getLatency(),
      incidents: require('./src/core/uptimeHistory').getIncidents(),
      since: require('./src/core/uptimeHistory').getSince(),
      db_latency_ms: require('./src/core/uptimeHistory').getDbLatency(),
      counters: require('./src/core/threatCounter').all(),
    };
  };

  http.createServer(async (req, res) => {
    // Webhook de votes top.gg (POST /topgg, en-tête Authorization = TOPGG_WEBHOOK_AUTH)
    if (req.method === 'POST' && req.url.split('?')[0] === '/topgg') {
      try { return require('./src/core/topggVotes').handleWebhook(req, res); }
      catch (e) { console.error('[TopGG] webhook :', e.message); res.writeHead(500); return res.end(); }
    }
    // Vérification par puzzle (Activity Discord) : /activity/...
    try { if (require('./src/core/captchaActivity').handle(req, res, { client })) return; }
    catch (e) { console.error('[Captcha] activity :', e.message); }
    // Nouveau dashboard web : /panel/... (connexion Discord + réglages des serveurs)
    if (req.url.split('?')[0].startsWith('/panel')) {
      try {
        const { getGuildBucket: getB, setGuildBucket: setB } = require('./src/core/data');
        if (require('./src/core/webDashboard').handle(req, res, { client, get: getB, set: setB })) return;
      } catch (e) {
        console.error('[WebDashboard] :', e);
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('WebDashboard erreur : ' + e.message);
      }
    }
    // Dashboard : GET /dashboard (public) et /dashboard/private (token)
    try { if (require('./src/core/dashboardApi').handle(req, res, { client, buildStatus })) return; }
    catch (e) { console.error('[Dashboard] :', e.message); }
    // Historique des mises à jour pour le site : GET /changelog (public, lecture seule)
    if (req.url.split('?')[0] === '/changelog') {
      const H = { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Cache-Control': 'public, max-age=60' };
      if (req.method === 'OPTIONS') { res.writeHead(204, H); return res.end(); }
      try { res.writeHead(200, H); return res.end(JSON.stringify(require('./src/core/changelog').getChangelog())); }
      catch (e) { console.error('[Changelog] :', e.message); res.writeHead(500, H); return res.end(JSON.stringify({ entries: [] })); }
    }
    if (['/status', '/statut'].includes(req.url.split('?')[0])) {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store'
      });
      try { return res.end(JSON.stringify(buildStatus())); }
      catch { return res.end(JSON.stringify({ bot: 'offline' })); }
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('CoreLab en ligne');
  }).on('error', err => {
    console.error('[HTTP] Serveur keep-alive non démarré :', err.message);
  }).listen(RENDER_PORT, '0.0.0.0', () => {
    console.log(`[HTTP] Serveur actif sur le port ${RENDER_PORT}`);
  });
} catch (e) {
  console.error('[HTTP] Erreur :', e.message);
}

const fs = require('fs');
const path = require('path');
const {
  MessageFlags,
  EmbedBuilder,
  ButtonBuilder,
  ActionRowBuilder,
  ButtonStyle,
  AttachmentBuilder,
  ChannelType,
  AuditLogEvent
} = require('discord.js');

const {
  createClient
} = require('./src/core/client');

const {
  registerCommands
} = require('./src/handlers/register');
const {
  normalizeCommandInteraction
} = require('./src/core/commandLocalizations');
const {
  setPremium,
  isPremium,
  setCustomization,
  setTotal,
  buildPremiumMessage
} = require('./src/core/premium');
const {
  broadcast,
  routeBroadcastInteraction,
  routeBroadcastEmbedInteraction
} = require('./src/commands/broadcast');
const {
  deleteDm
} = require('./src/commands/deleteDm');
const {
  dm,
  routeDmInteraction
} = require('./src/commands/dm');
const {
  pub
} = require('./src/commands/pub');
const {
  prefixCommands: automodPrefixCommands
} = require('./src/commands/automod');
const {
  registerAutomodOnJoinHandler
} = require('./src/handlers/automodOnJoin');
const {
  registerLogHandlers
} = require('./src/handlers/logs');
const {
  handleDirectMessage: modmailHandleDM,
  handleStaffMessage: modmailHandleStaff,
  routeModmailInteraction,
  registerModmailHandler
} = require('./src/handlers/modmail');
const {
  checkSlashPermissions,
  routeTicketInteraction,
  routeReglementInteraction
} = require('./src/handlers/interactions');
const {
  handleRulesReaction
} = require('./src/core/reglement');
const {
  registerWelcomeImageHandler
} = require('./src/handlers/welcomeImage');
const {
  registerXpHandler
} = require('./src/handlers/xpHandler');
const { registerFlammeHandler } = require('./src/handlers/flamme');
const {
  registerHelpHandler
} = require('./src/handlers/help');
const {
  registerCountingHandler
} = require('./src/handlers/counting');
const {
  registerCommunityHandlers
} = require('./src/handlers/community');
const {
  routeMarcheInteraction,
  startMarche
} = require('./src/handlers/cardMarket');
const {
  startCombat
} = require('./src/handlers/cardBattle');
const {
  registerWelcomeHandler
} = require('./src/handlers/welcome');
const { withChangeLog } = require('./src/core/protectionChangeLog');
const {
  registerProtectionSetupHandler,
  routeProtectionSetupInteraction
} = require('./src/handlers/protectionSetup');
const {
  getGuildBucket,
  setGuildBucket
} = require('./src/core/data');
const {
  registerGoodbyeHandler
} = require('./src/handlers/goodbye');
const {
  registerProtectionHandlers,
  routeProtectionInteraction
} = require('./src/handlers/protection');
const {
  routeIaInteraction,
  registerIaMessageHandler,
  rehydrateIaSessions
} = require('./src/handlers/aiChat');
const {
  registerStarboardHandlers,
  refreshNoticeAfterPhoto,
  routeStarboardInteraction
} = require('./src/handlers/starboard');
const {
  generateStarboardCard
} = require('./src/core/starboardCard');
const {
  registerAntiScamHandler
} = require('./src/handlers/antiScam');
const { registerAccountGuardHandler } = require('./src/handlers/accountGuard');
const { registerNightModeHandler } = require('./src/handlers/nightMode');
const { registerSensitivePermsHandler } = require('./src/handlers/sensitivePerms');
const { registerNetworkAlertsHandler } = require('./src/handlers/networkAlerts');
const {
  registerPartnershipAutoHandler
} = require('./src/handlers/partnershipAuto');
const {
  registerNicknameGuardHandler,
  synchroniserPseudosAuDemarrage
} = require('./src/handlers/nicknameGuard');
const {
  registerBotRoleHandler,
  synchroniserRoleAuDemarrage
} = require('./src/handlers/botRole');
const {
  registerAutoRoleHandler
} = require('./src/handlers/autoRoleHandler');
const {
  registerBumpReminderHandler
} = require('./src/handlers/bumpReminder');
const {
  libelleLangue
} = require('./src/core/languages');
const {
  traduireDeepL,
  memeLangue
} = require('./src/core/deeplTranslate');
const {
  routeSettingsInteraction
} = require('./src/handlers/settingsPanel');
const {
  routeEmbedInteraction
} = require('./src/core/embedManager');
const {
  handleEventButton,
  startEventLoop
} = require('./src/core/eventManager');
const {
  routeAgendaInteraction
} = require('./src/commands/agenda');
const {
  routeVoteInteraction
} = require('./src/core/vote');
const {
  PREMIUM_SKU_ID,
  CUSTOMIZATION_SKU_ID,
  TOTAL_SKU_ID,
  OWNER_IDS,
  PREFIX,
  FILES,
  BOT_OWNER_ID,
  STAR_THRESHOLD
} = require('./src/core/constants');
const {
  startTasks
} = require('./src/tasks');
const {
  loadData,
  saveData,
  store,
  persist
} = require('./src/core/data');
const {
  getGuildConfig
} = require('./src/core/config');

// Émoji par défaut si rien n'est configuré via /starboard-settings
const STAR_EMOJI_ID_DEFAULT = '1548657085699461121';
const STAR_EMOJI_DEFAULT = `<:heartwhite:${STAR_EMOJI_ID_DEFAULT}>`;

// Lit l'émoji configuré via /starboard-settings (cfg.starboard_emoji_id / starboard_emoji_raw).
// Retourne { display, reactValue } : display = format à afficher dans les embeds/textes,
// reactValue = valeur à passer à message.react() (id brut pour un émoji perso, ou l'unicode).
function getStarboardEmoji(cfg) {
  if (!cfg.starboard_emoji_customized) {
    return {
      display: STAR_EMOJI_DEFAULT,
      reactValue: STAR_EMOJI_ID_DEFAULT
    };
  }
  if (cfg.starboard_emoji_id) {
    return {
      display: cfg.starboard_emoji_raw || STAR_EMOJI_DEFAULT,
      reactValue: cfg.starboard_emoji_id
    };
  }
  if (cfg.starboard_emoji_raw) {
    return {
      display: cfg.starboard_emoji_raw,
      reactValue: cfg.starboard_emoji_raw
    };
  }
  return {
    display: STAR_EMOJI_DEFAULT,
    reactValue: STAR_EMOJI_ID_DEFAULT
  };
}
const PANEL_BANNER_PATH = path.join(__dirname, 'assets', 'standard.gif');
require('./src/core/colorPalette').installColorPickerFallback();
const client = createClient();

function truncate(text, maxLength = 1000) {
  if (text == null) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}
function compress_image(inputPath, outputPath = null, maxSizeMb = 8, quality = 85) {
  return outputPath || inputPath;
}
const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY || '';
const CONFIG_FILE = FILES.CONFIG;
const WARNS_FILE = FILES.WARNS;
const MUTE_DATA_FILE = FILES.MUTE;
const BAN_DATA_FILE = FILES.BAN;
const STARBOARD_FILE = FILES.STARBOARD;
const BIRTHDAYS_FILE = FILES.BIRTHDAYS;
const YT_NOTIFS_FILE = FILES.YT;
const BLOG_NOTIFS_FILE = FILES.BLOG;
const MEDAL_NOTIFS_FILE = FILES.MEDAL;
const XP_FILE = FILES.XP;
const REMINDERS_FILE = FILES.REMINDERS;
const EVENTS_FILE = FILES.EVENTS;
const REACTION_ROLES_FILE = FILES.REACTION_ROLES;
const POLLS_FILE = FILES.POLLS;
const GIVEAWAYS_FILE = FILES.GIVEAWAYS;
const HACKED_DETECTION_FILE = FILES.HACKED;
const TEMP_ROLES_FILE = FILES.TEMP_ROLES;
const AUTORESPONSE_FILE = FILES.AUTORESPONSE;
const TICKET_FORMS_FILE = FILES.TICKET_FORMS;
const PREMIUM_FILE = FILES.PREMIUM;
const AUTO_TRANSLATE_FILE = FILES.AUTO_TRANSLATE;
const WELCOME_IMAGES_DIR = require('./src/core/persistentPath').dossierPersistant('welcome_images');
function load_data(filePath, defaultValue = {}) {
  return loadData(filePath, defaultValue);
}
function save_data(filePath, data) {
  saveData(filePath, data);
}
const config = load_data(CONFIG_FILE);
const warns = load_data(WARNS_FILE);
const mute_data = load_data(MUTE_DATA_FILE);
const ban_data = load_data(BAN_DATA_FILE);
const starboard = load_data(STARBOARD_FILE);
const birthdays = load_data(BIRTHDAYS_FILE);
const yt_notifs = load_data(YT_NOTIFS_FILE);
const blog_notifs = load_data(BLOG_NOTIFS_FILE);
const medal_notifs = load_data(MEDAL_NOTIFS_FILE);
const xp_data = load_data(XP_FILE);
const reminders_data = load_data(REMINDERS_FILE, {
  reminders: []
});
const events_data = load_data(EVENTS_FILE, {
  events: []
});
const polls_data = load_data(POLLS_FILE, {});
const giveaways_data = load_data(GIVEAWAYS_FILE, {});
const reaction_roles = load_data(REACTION_ROLES_FILE);
const hacked_detection_data = load_data(HACKED_DETECTION_FILE);
const temp_roles_data = load_data(TEMP_ROLES_FILE);
const autoresponses_data = load_data(AUTORESPONSE_FILE);
const ticket_forms_data = load_data(TICKET_FORMS_FILE);
const auto_translate_data = load_data(AUTO_TRANSLATE_FILE);
const premium_data = load_data(PREMIUM_FILE, {
  users: {}
});
const HACKED_SPAM_CACHE = {};
const HACKED_DM_CACHE = {};
const HACKED_LINK_CACHE = {};
const TRANSLATIONS = {
  fr: {
    error_generic: '❌ Une erreur s\u2019est produite.',
    config_saved: '✅ Configuration sauvegardée.',
    reminder_set: '⏰ Rappel défini.',
    request_error: '❌ Impossible d\u2019effectuer cette action.'
  },
  en: {
    error_generic: '❌ An error occurred.',
    config_saved: '✅ Configuration saved.',
    reminder_set: '⏰ Reminder set.',
    request_error: '❌ Unable to complete this action.'
  }
};
async function premium_anti_raid(member, guild, hackedScore, target = null) {
  if (isPremium(member.id)) hackedScore *= 0.5;
  if (target && isPremium(target.id)) {
    for (const channel of guild.channels.cache.values()) {
      try {
        await channel.permissionOverwrites.edit(guild.id, {
          SendMessages: false
        });
      } catch { }
    }
  }
  return hackedScore;
}
async function safeReply(interaction, message, options = {}) {
  const payload = {
    content: message,
    ...options
  };
  if (interaction.deferred) {
    return interaction.editReply(payload);
  }
  if (interaction.replied) {
    return interaction.followUp(payload);
  }
  return interaction.reply(payload);
}
client.config = config;
client.warns = warns;
client.mute_data = mute_data;
client.ban_data = ban_data;
client.starboard = starboard;
client.birthdays = birthdays;
client.yt_notifs = yt_notifs;
client.blog_notifs = blog_notifs;
client.medal_notifs = medal_notifs;
client.xp_data = xp_data;
client.reminders_data = reminders_data;
client.events_data = events_data;
client.polls_data = polls_data;
client.giveaways_data = giveaways_data;
client.reaction_roles = reaction_roles;
client.hacked_detection_data = hacked_detection_data;
client.temp_roles_data = temp_roles_data;
client.autoresponses_data = autoresponses_data;
client.ticket_forms_data = ticket_forms_data;
client.auto_translate_data = auto_translate_data;
client.premium_data = premium_data;
client.owner_ids = OWNER_IDS;
client.prefix = PREFIX;
client.startTime = new Date();
client.truncate = truncate;
client.compress_image = compress_image;
client.premium_anti_raid = premium_anti_raid;
client.HACKED_SPAM_CACHE = HACKED_SPAM_CACHE;
client.HACKED_DM_CACHE = HACKED_DM_CACHE;
client.HACKED_LINK_CACHE = HACKED_LINK_CACHE;
client.TRANSLATIONS = TRANSLATIONS;
client.RAPIDAPI_KEY = RAPIDAPI_KEY;
const maintenance = require('./src/core/maintenance');
maintenance.installer(client);
const updateStatus = require('./src/core/updateStatus');
const auditJournal = require('./src/core/auditJournal');
auditJournal.installer(client);
client.BOT_OWNER_ID = BOT_OWNER_ID;
client.STAR_THRESHOLD = STAR_THRESHOLD;
client.load_data = load_data;
client.save_data = save_data;
client.prefixCommands = {
  broadcast,
  deletedm: deleteDm,
  dm,
  pub,
  maintenance: maintenance.commande,
  update: updateStatus.commande,
  ...automodPrefixCommands
};
let statusIndex = 0;
function getStatuses(client) {
  const totalMembers = client.guilds.cache.reduce((acc, g) => acc + g.memberCount, 0);
  return [{
    name: '!help | v5.6.17',
    type: 0
  }];
}
function startStatusRotation(client) {
  setInterval(() => {
    if (!client.isReady()) return;
    if (maintenance.actif()) { maintenance.appliquerPresence(client); return; }
    if (updateStatus.actif()) { updateStatus.appliquerPresence(client); return; }
    try {
      const statuses = getStatuses(client);
      const current = statuses[statusIndex];
      client.user.setPresence({
        status: 'online',
        activities: [{
          name: current.name,
          type: current.type
        }]
      });
      statusIndex = (statusIndex + 1) % statuses.length;
    } catch (e) {
      console.warn('change_status ignoré :', e.message);
    }
  }, 10000);
}

client.once('clientReady', async () => {
  console.log('══════════════════════════════════════════════');
  console.log(`CoreLab connecté : ${client.user.tag} | ${client.guilds.cache.size} serveurs`);
  await loadApplicationEmojis(client);
  try {
    require('./src/commands/general').reprendreConcours(client);
  } catch (e) {
    console.error('❌ Restauration des giveaways :', e.message);
  }
  try {
    require('./src/handlers/ticket').ensureTicketEditButtons(client)
      .catch(e => console.error('❌ Bouton Modifier des tickets :', e.message));
  } catch (e) {
    console.error('❌ Bouton Modifier des tickets :', e.message);
  }
  try {
    await registerCommands(client);
  } catch (e) {
    console.error('❌ Erreur sync commandes:', e.message);
  }
  try {
    require('./src/commands/staffVote').restaurer(client)
      .catch(e => console.error('❌ Restauration des votes du staff :', e.message));
  } catch (e) {
    console.error('❌ Restauration des votes du staff :', e.message);
  }
  startTasks(client);
  require('./src/core/ticketLifecycle').startTicketAutoClose(client);
  startEventLoop(client);
  startCombat();
  startMarche(client);
  startStatusRotation(client);
  try { require('./src/core/uptimeHistory').start(client); } catch (e) { console.error('❌ Uptime:', e.message); }
  maintenance.restaurer(client);
  updateStatus.restaurer(client);
  try { require('./src/core/discordBackup').demarrer(client); } catch (e) { console.error('❌ Backup Discord:', e.message); }
  try { require('./src/core/topggVotes').demarrer(client); } catch (e) { console.error('❌ Votes top.gg:', e.message); }
  try { require('./src/core/discipline').demarrer(client); } catch (e) { console.error('❌ Sanctions:', e.message); }
  synchroniserPseudosAuDemarrage(client);
  synchroniserRoleAuDemarrage(client);
  rehydrateIaSessions(client);
  require('./src/handlers/updateNotifier').notifyUpdate(client).catch(e => console.error('❌ Annonce de mise à jour:', e.message));
  console.log('══════════════════════════════════════════════');
});
client.on('interactionCreate', async interaction => {
  try {
    if (await require('./src/handlers/contextMenus').router(interaction)) return;
  } catch (e) {
    return console.error('❌ Menu contextuel :', e.message);
  }
  // Les commandes sont enregistrées sous leur nom anglais : on remet ici les noms internes
  // (commande / groupe / sous-commande) avant tout dispatch, pour que les handlers restent inchangés.
  if (interaction.isChatInputCommand() || interaction.isAutocomplete()) normalizeCommandInteraction(interaction);
  // Autocomplétion générique : toute commande qui exporte `autocomplete` (ex. /market)
  if (interaction.isAutocomplete()) {
    const cmd = client.commands.get(interaction.commandName);
    if (cmd?.autocomplete) {
      const retard = Date.now() - interaction.createdTimestamp; // délai entre l'envoi par Discord et la réception par le bot
      if (retard > 1500) console.warn(`[Autocomplete] /${interaction.commandName} reçu avec ${retard} ms de retard (Discord attend une réponse en 3 s).`);
      try {
        await cmd.autocomplete(interaction);
      } catch (e) {
        console.error(`[Autocomplete] /${interaction.commandName} (retard ${retard} ms) :`, e?.code ?? '', e?.message);
        if (!interaction.responded) interaction.respond([]).catch(() => {});
      }
    }
    return;
  }
  if (interaction.isChatInputCommand()) {
    const cmd = client.commands.get(interaction.commandName);
    if (!cmd) return;
    try {
      if (!require('./src/core/commandCustomization').isEnabled(interaction)) {
        return await interaction.reply({
          content: '❌ Cette commande est désactivée ou tu n’as pas accès à son rôle ou salon autorisé.',
          flags: MessageFlags.Ephemeral
        });
      }
      const allowed = await checkSlashPermissions(interaction);
      if (!allowed) return;
      const isPremiumCommand = cmd.data?.description?.includes('Premium');
      if (isPremiumCommand && !isPremium(interaction.user.id)) {
        return await interaction.reply(buildPremiumMessage());
      }

      // Filet de sécurité : si la commande n'a rien répondu au bout de 2s
      // (réseau lent, DNS, API externe qui traîne...), on defer automatiquement
      // pour éviter le "Unknown interaction" (10062) causé par un token expiré.
      const startedAt = Date.now();
      const autoDeferTimer = setTimeout(() => {
        if (!interaction.deferred && !interaction.replied) {
          interaction.deferReply({
            flags: MessageFlags.Ephemeral
          }).catch(() => { });
        }
      }, 2000);
      // Si le filet ci-dessus a déjà fait le defer, un interaction.reply() de la commande planterait
      // (« already replied ») et l'utilisateur verrait « L'application ne répond plus » : on le convertit en editReply().
      const origReply = interaction.reply.bind(interaction);
      interaction.reply = options => {
        if (interaction.deferred && !interaction.replied) {
          const o = typeof options === 'string' ? { content: options } : { ...options };
          if (typeof o.flags === 'number') o.flags &= ~MessageFlags.Ephemeral; // visibilité déjà fixée par le defer
          delete o.ephemeral;
          return interaction.editReply(o);
        }
        return origReply(options);
      };
      try {
        await withChangeLog(interaction, () => cmd.execute(interaction, client));
      } finally {
        clearTimeout(autoDeferTimer);
        auditJournal.enregistrerCommande(interaction, cmd);
        const ms = Date.now() - startedAt;
        if (ms > 2000) console.warn(`[lent] /${interaction.commandName} a mis ${ms} ms à répondre (bot ou hébergeur surchargé ?)`);
      }
    } catch (e) {
      if (e?.code === 10062) {
        console.error(`[interactionCreate] Interaction expirée pour /${interaction.commandName} (réseau lent probablement).`);
      } else {
        console.error(e);
        // Sans réponse ici, Discord reste bloqué sur « CoreLab réfléchit… »
        const content = e?.code === 50013
          ? '❌ Il me manque une permission, ou mon rôle est placé trop bas.'
          : '❌ Une erreur est survenue pendant cette commande.';
        const envoi = interaction.deferred || interaction.replied
          ? interaction.editReply({ content })
          : interaction.reply({ content, flags: MessageFlags.Ephemeral });
        envoi.catch(() => {});
      }
    }
    return;
  }
  if (interaction.isButton() || interaction.isChannelSelectMenu() || interaction.isModalSubmit() || interaction.isRoleSelectMenu() || interaction.isStringSelectMenu() || interaction.isMentionableSelectMenu()) {
    const id = interaction.customId || '';
    if (id.startsWith('staffvote:')) {
      return require('./src/commands/staffVote').routeButton(interaction).catch(e => console.error('[StaffVote] Bouton :', e.message));
    }
    if (id.startsWith('astats')) {
      return require('./src/commands/activityStats').routeActivityInteraction(interaction).catch(e => console.error('[ActivityStats] interaction :', e.message));
    }
    if (id.startsWith('prem_')) {
      return require('./src/commands/premiumPanel').routePremiumInteraction(interaction).catch(e => console.error('[Premium] interaction :', e.message));
    }
    if (id.startsWith('srvinfo_')) {
      return require('./src/commands/serverInfos').routeServerInfoInteraction(interaction).catch(e => console.error('[ServeurInfos] interaction :', e.message));
    }
    if (id.startsWith('topgg_')) {
      return require('./src/commands/topgg').routeTopggInteraction(interaction).catch(e => console.error('[TopGG] interaction :', e.message));
    }
    if (id.startsWith('mkt_')) {
      return routeMarcheInteraction(interaction);
    }
    if (id.startsWith('agenda_')) {
      return routeAgendaInteraction(interaction).catch(e => console.error('[Agenda] interaction :', e));
    }
    if (id.startsWith('evt_')) {
      return handleEventButton(interaction).catch(e => console.error('[Event] bouton :', e));
    }
    if (id.startsWith('modmail_')) {
      return routeModmailInteraction(interaction).catch(e => console.error('[Modmail] interaction :', e));
    }
    if (id.startsWith('sanct:')) {
      return require('./src/core/discipline').routeSanctionInteraction(interaction).catch(e => console.error('[Sanctions] interaction :', e.message));
    }
    if (id.startsWith('discon:')) {
      return require('./src/commands/discon').routeDisconInteraction(interaction).catch(e => console.error('[DISCON] interaction :', e.message));
    }
    if (id.startsWith('absence:')) {
      return require('./src/commands/absence').routeAbsenceInteraction(interaction).catch(e => console.error('[Absence] interaction :', e.message));
    }
    if (id.startsWith('secaudit:')) {
      return require('./src/commands/audit').routeSecAuditInteraction(interaction).catch(e => console.error('[Audit] sécurité :', e.message));
    }
    if (id.startsWith('auditp:')) {
      return auditJournal.handleAuditButton(interaction).catch(e => console.error('[Audit] bouton :', e.message));
    }
    if (id.startsWith('ticketrate:')) {
      return require('./src/core/ticketRating').handleRatingButton(interaction).catch(e => console.error('[Ticket] note :', e.message));
    }
    if (id.startsWith('ticket_')) {
      return routeTicketInteraction(interaction);
    }
    if (id.startsWith('partner_') || id.startsWith('mp_desabonner')) {
      return interaction.reply({ content: '⌛ Ce bouton n’est plus actif.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    if (id.startsWith('psetup_')) {
      return withChangeLog(interaction, () => routeProtectionSetupInteraction(interaction));
    }
    if (id.startsWith('protect_')) {
      return withChangeLog(interaction, () => routeProtectionInteraction(interaction));
    }
    if (id.startsWith('ia_')) {
      return routeIaInteraction(interaction);
    }
    if (id.startsWith('starboard_')) {
      return routeStarboardInteraction(interaction);
    }
    if (id.startsWith('broadcast_')) {
      return routeBroadcastInteraction(interaction);
    }
    if (id.startsWith('dm_')) {
      return routeDmInteraction(interaction);
    }
    if (id.startsWith('bcembed::')) {
      return routeBroadcastEmbedInteraction(interaction);
    }
    if (id.startsWith('vote_')) {
      return routeVoteInteraction(interaction);
    }
    if (id.startsWith('settings_trans_') || id.startsWith('settings_ar_')) {
      return routeSettingsInteraction(interaction);
    }
    if (id === 'reglement_role_select' || id.startsWith('reglement_rules_modal_') || id === 'accept_rules_global') {
      return routeReglementInteraction(interaction);
    }
    if (id.startsWith('embedm::')) {
      return routeEmbedInteraction(interaction);
    }
    if (id.startsWith('dmsg:')) {
      return require('./src/core/dashMessages').routeMenuInteraction(interaction).catch(e => console.error('[DashMessages] menu :', e.message));
    }
  }
  if (interaction.isButton() && interaction.customId.startsWith('rolebtn_')) {
    const {
      getGuildBucket,
      setGuildBucket
    } = require('./src/core/data');
    const id = interaction.customId.split('_')[1];
    const bucket = getGuildBucket(interaction.guild.id, 'buttonRoles', []);
    const entry = bucket.find(e => e.id === id);
    if (!entry) {
      return interaction.reply({
        content: '❌ Bouton introuvable.',
        ephemeral: true
      });
    }
    const role = interaction.guild.roles.cache.get(entry.roleId);
    if (!role) {
      return interaction.reply({
        content: '❌ Rôle introuvable.',
        ephemeral: true
      });
    }
    const member = interaction.member;
    try {
      if (member.roles.cache.has(role.id)) {
        await member.roles.remove(role);
        return interaction.reply({
          content: `🗑️ Rôle retiré : ${role.name}`,
          ephemeral: true
        });
      } else {
        await member.roles.add(role);
        return interaction.reply({
          content: `✅ Rôle ajouté : ${role.name}`,
          ephemeral: true
        });
      }
    } catch (err) {
      console.error('Erreur rôle bouton:', err);
      return interaction.reply({
        content: '❌ Impossible de modifier les rôles.',
        ephemeral: true
      });
    }
  }
  if (interaction.isButton() && (interaction.customId.startsWith('botleave_confirm_') || interaction.customId === 'botleave_cancel')) {
    if (interaction.user.id !== BOT_OWNER_ID) {
      return interaction.reply({
        content: '❌ Action réservée au propriétaire du bot.',
        flags: MessageFlags.Ephemeral
      }).catch(() => { });
    }
    if (interaction.customId === 'botleave_cancel') {
      return interaction.update({
        content: '❌ Annulé.',
        components: []
      }).catch(() => { });
    }
    const guildId = interaction.customId.replace('botleave_confirm_', '');
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      return interaction.update({
        content: '❌ Serveur introuvable (peut-être déjà quitté).',
        components: []
      }).catch(() => { });
    }
    const guildName = guild.name;
    try {
      await require('./src/handlers/botRole').supprimerRoleBot(guild).catch(() => { }); await guild.leave();
      await interaction.update({
        content: `✅ CoreLab a quitté **${guildName}**.`,
        components: []
      });
    } catch (e) {
      console.error('Erreur en quittant le serveur:', e.message);
      await interaction.update({
        content: `❌ Impossible de quitter **${guildName}** : ${e.message}`,
        components: []
      }).catch(() => { });
    }
    return;
  }
  if (interaction.isButton() && interaction.customId.startsWith('botadd_stats_')) {
    const guildId = interaction.customId.replace('botadd_stats_', '');
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      return interaction.reply({
        content: '❌ Serveur introuvable (le bot l\'a peut-être déjà quitté).',
        flags: MessageFlags.Ephemeral
      }).catch(() => { });
    }
    return require('./src/commands/activityStats').openGuildStats(interaction, guild).catch(async e => {
      console.error('[BotAdd] stats :', e);
      const msg = { content: '❌ Impossible d\'afficher les statistiques pour le moment.', flags: MessageFlags.Ephemeral };
      if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => { });
      else await interaction.reply(msg).catch(() => { });
    });
  }
  if (interaction.isButton() && interaction.customId.startsWith('botadd_blacklist_') && !interaction.customId.includes('_confirm_') && interaction.customId !== 'botadd_blacklist_cancel') {
    if (interaction.user.id !== BOT_OWNER_ID) {
      return interaction.reply({
        content: '❌ Action réservée au propriétaire du bot.',
        flags: MessageFlags.Ephemeral
      }).catch(() => { });
    }
    const guildId = interaction.customId.replace('botadd_blacklist_', '');
    const guild = client.guilds.cache.get(guildId);
    const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`botadd_blacklist_confirm_${guildId}`).setLabel('Confirmer').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId('botadd_blacklist_cancel').setLabel('Annuler').setStyle(ButtonStyle.Secondary));
    const embed = new EmbedBuilder().setTitle('⚠️ Confirmation requise').setDescription(`CoreLab va **quitter** ${guild ? `**${guild.name}**` : `\`${guildId}\``} et blacklister ce serveur **ainsi que son propriétaire** (et l'inviteur si identifiable) : ces personnes ne pourront plus réinviter le bot sur **aucun** serveur.\nConfirmez-vous ?`).setColor(0xE74C3C);
    return interaction.reply({
      embeds: [embed],
      components: [row],
      flags: MessageFlags.Ephemeral
    }).catch(() => { });
  }
  if (interaction.isButton() && interaction.customId === 'botadd_blacklist_cancel') {
    return interaction.update({
      content: '❌ Annulé.',
      components: []
    }).catch(() => { });
  }
  if (interaction.isButton() && interaction.customId.startsWith('botadd_blacklist_confirm_')) {
    if (interaction.user.id !== BOT_OWNER_ID) {
      return interaction.reply({
        content: '❌ Action réservée au propriétaire du bot.',
        flags: MessageFlags.Ephemeral
      }).catch(() => { });
    }
    const guildId = interaction.customId.replace('botadd_blacklist_confirm_', '');
    const guild = client.guilds.cache.get(guildId);
    const guildName = guild?.name ?? guildId;

    // Récupération du propriétaire et de l'inviteur (journal d'audit), pour
    // les blacklister eux aussi : ils ne pourront plus réinviter le bot
    // sur AUCUN serveur, pas seulement celui-ci.
    const utilisateursABlacklister = [];
    if (guild) {
      const owner = await guild.fetchOwner().catch(() => null);
      if (owner) utilisateursABlacklister.push({
        id: owner.id,
        tag: owner.user.tag,
        role: 'propriétaire',
        user: owner.user
      });
      try {
        const auditLogs = await guild.fetchAuditLogs({
          type: AuditLogEvent.BotAdd,
          limit: 5
        });
        const entry = auditLogs.entries.find(e => e.target?.id === client.user.id);
        const inviter = entry?.executor ?? null;
        if (inviter && !utilisateursABlacklister.some(u => u.id === inviter.id)) {
          utilisateursABlacklister.push({
            id: inviter.id,
            tag: inviter.tag,
            role: 'inviteur',
            user: inviter
          });
        }
      } catch (e) {
        console.warn(`Impossible de lire le journal d'audit pour ${guildName} (blacklist utilisateur) :`, e.message);
      }
    }

    // Notifie chaque utilisateur blacklisté par MP.
    for (const u of utilisateursABlacklister) {
      await notifierUtilisateurBlackliste(u.user, guildName);
    }
    if (!store.blacklistServeurs) store.blacklistServeurs = {};
    store.blacklistServeurs[guildId] = {
      name: guildName,
      by: interaction.user.id,
      at: new Date().toISOString()
    };
    persist('blacklistServeurs');
    if (!store.blacklistUtilisateurs) store.blacklistUtilisateurs = {};
    for (const u of utilisateursABlacklister) {
      store.blacklistUtilisateurs[u.id] = {
        tag: u.tag,
        role: u.role,
        fromGuild: guildId,
        fromGuildName: guildName,
        by: interaction.user.id,
        at: new Date().toISOString()
      };
    }
    if (utilisateursABlacklister.length) persist('blacklistUtilisateurs');
    const utilisateursTexte = utilisateursABlacklister.length ? `\n👤 Utilisateur(s) blacklisté(s) : ${utilisateursABlacklister.map(u => `**${u.tag}** (${u.role})`).join(', ')}` : '';
    try {
      if (guild) { await require('./src/handlers/botRole').supprimerRoleBot(guild).catch(() => { }); await guild.leave(); }
      await interaction.update({
        content: `⛔ **${guildName}** a été blacklisté et CoreLab a quitté ce serveur.${utilisateursTexte}`,
        components: []
      });
    } catch (e) {
      console.error('Erreur en quittant le serveur blacklisté :', e.message);
      await interaction.update({
        content: `⛔ **${guildName}** a été blacklisté (mais le bot n'a pas pu quitter automatiquement : ${e.message}).${utilisateursTexte}`,
        components: []
      }).catch(() => { });
    }
    return;
  }
  if (interaction.isButton() && interaction.customId.startsWith('botadd_whitelist_')) {
    if (interaction.user.id !== BOT_OWNER_ID) {
      return interaction.reply({
        content: '❌ Action réservée au propriétaire du bot.',
        flags: MessageFlags.Ephemeral
      }).catch(() => { });
    }
    const guildId = interaction.customId.replace('botadd_whitelist_', '');
    const guildName = store.blacklistServeurs?.[guildId]?.name ?? client.guilds.cache.get(guildId)?.name ?? guildId;
    const etaitBlackliste = !!(store.blacklistServeurs && store.blacklistServeurs[guildId]);
    if (etaitBlackliste) {
      delete store.blacklistServeurs[guildId];
      persist('blacklistServeurs');
    }

    // Retire également tous les utilisateurs blacklistés à cause de ce serveur
    // (propriétaire / inviteur), pour bien "remettre par défaut".
    const utilisateursRetires = [];
    if (store.blacklistUtilisateurs) {
      for (const [uid, data] of Object.entries(store.blacklistUtilisateurs)) {
        if (data.fromGuild === guildId) {
          utilisateursRetires.push(data.tag ?? uid);
          delete store.blacklistUtilisateurs[uid];
        }
      }
      if (utilisateursRetires.length) persist('blacklistUtilisateurs');
    }
    const utilisateursTexte = utilisateursRetires.length ? `\n👤 Utilisateur(s) retiré(s) de la blacklist : ${utilisateursRetires.map(t => `**${t}**`).join(', ')}` : '';
    return interaction.reply({
      content: etaitBlackliste ? `✅ **${guildName}** a été whitelisté (retiré de la blacklist, remis par défaut).${utilisateursTexte}` : `ℹ️ **${guildName}** n'était pas blacklisté, rien à faire.`,
      flags: MessageFlags.Ephemeral
    }).catch(() => { });
  }
  if (interaction.isButton() && interaction.customId.startsWith('concours_join_')) {
    const giveawayId = interaction.customId.replace('concours_join_', '');
    const bucket = getGuildBucket(interaction.guild.id, 'giveaways', []);
    const entry = bucket.find(g => g.id === giveawayId);
    if (!entry || !entry.active) return interaction.reply({
      content: '❌ Ce giveaway est terminé.',
      flags: MessageFlags.Ephemeral
    });
    if (entry.roleId && !interaction.member.roles.cache.has(entry.roleId)) {
      return interaction.reply({
        content: `❌ Tu dois avoir le rôle <@&${entry.roleId}> pour participer.`,
        flags: MessageFlags.Ephemeral
      });
    }
    const retrait = entry.participants.includes(interaction.user.id);
    if (retrait) entry.participants = entry.participants.filter(id => id !== interaction.user.id);
    else entry.participants.push(interaction.user.id);
    setGuildBucket(interaction.guild.id, 'giveaways', bucket);
    // La carte est mise à jour pour afficher le nombre de participants
    // Avec une image, le renvoi du fichier peut dépasser les 3 s accordées par Discord
    await interaction.deferUpdate();
    await interaction.editReply(require('./src/commands/general').editionConcours(entry));
    return interaction.followUp({
      content: retrait ? '➖ Tu ne participes plus.' : '✅ Tu participes au giveaway !',
      flags: MessageFlags.Ephemeral
    });
  }
});
client.on('messageReactionAdd', (reaction, user) => {
  if (user.bot) return;
  handleRulesReaction(reaction, user);
});
client.on('messageReactionRemove', (reaction, user) => {
  if (user.bot) return;
});
client.on('messageCreate', async message => {
  if (message.author.bot) return;
  if (!message.guild) {
    // Commandes préfixées en MP (ex. !deletedm, !dm, !broadcast)
    if (message.content.startsWith(client.prefix)) {
      const name = message.content.slice(client.prefix.length).trim().split(/\s+/)[0].toLowerCase();
      const handler = client.prefixCommands?.[name];
      if (handler) {
        if (maintenance.bloquerPrefixe(message)) return;
        try {
          await handler(message, client);
        } catch (e) {
          console.error(`[DM] Erreur commande DM ${name}:`, e);
        }
        return;
      }
    }
    // Modmail : le MP est transmis au staff du serveur (plus aucun transfert au propriétaire du bot)
    try {
      await modmailHandleDM(message, client);
    } catch (e) {
      console.error('[Modmail] Erreur MP :', e);
    }
    return;
  }
  // Modmail : un message du staff dans un salon Modmail est renvoyé en MP au membre
  try {
    if (await modmailHandleStaff(message, client)) return;
  } catch (e) {
    console.error('[Modmail] Erreur réponse staff :', e);
  }
  const isRealMention = message.content.includes(`<@${client.user.id}>`) || message.content.includes(`<@!${client.user.id}>`);
  if (isRealMention && !message.mentions.everyone) {
    const latency = Math.round(client.ws.ping);
    const uptime = client.uptime;
    const hours = Math.floor(uptime / 3600000);
    const minutes = Math.floor(uptime % 3600000 / 60000);
    const seconds = Math.floor(uptime % 60000 / 1000);
    const uptimeStr = hours > 0 ? `${hours}h ${minutes}m ${seconds}s` : `${minutes}m ${seconds}s`;
    const totalCommands = client.commands?.size || 0;
    // Panneau de contrôle : embed sans image, blocs ANSI colorés + boutons de navigation
    const ESC = '\u001b';
    const c = (code, text) => `${ESC}[${code}m${text}${ESC}[0m`;
    const ansi = text => `\`\`\`ansi\n${text}\n\`\`\``;
    const PANEL_COLOR = 0x393A41;
    const avatar = client.user.displayAvatarURL();
    const hhmm = () => new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
    const baseEmbed = () => new EmbedBuilder().setColor(PANEL_COLOR).setAuthor({ name: client.user.username, iconURL: avatar }).setThumbnail(avatar);
    const footerText = `${client.user.username} • Panneau principal • Aujourd'hui à ${hhmm()}`;
    const upStr = () => {
      const u = client.uptime;
      const h = Math.floor(u / 3600000), m = Math.floor(u % 3600000 / 60000), sec = Math.floor(u % 60000 / 1000);
      return h > 0 ? `${h}h ${m}m ${sec}s` : `${m}m ${sec}s`;
    };
    const buildHome = () => baseEmbed()
      .setDescription(
        `### ┃ Bienvenue sur le panneau de contrôle\n> *Système de gestion Discord avancé — en ligne et opérationnel.*\n` +
        ansi(`${c('2;33', '◈ STATUT SYSTÈME')}\n${c('2;32', '● En ligne')}  ·  Latence ${c('2;36', Math.round(client.ws.ping) + 'ms')}  ·  Uptime ${c('2;35', upStr())}`)
      )
      .addFields(
        { name: '📡 Serveurs actifs', value: ansi(`${c('2;36', client.guilds.cache.size)} serveurs`), inline: true },
        { name: '⚙️ Commandes', value: ansi(`${c('2;36', client.commands?.size || 0)} disponibles`), inline: true },
        { name: '🏷️ Serveur actuel', value: ansi(`${c('2;34', message.guild.name)}\n${c('2;30', `[${message.guild.id}]`)}`), inline: false },
        { name: '👨‍💻 Développeur', value: `<@${BOT_OWNER_ID}>`, inline: false }
      )
      .setFooter({ text: footerText, iconURL: avatar });
    const buildStats = () => {
      const members = client.guilds.cache.reduce((n, g) => n + (g.memberCount || 0), 0);
      const mem = Math.round(process.memoryUsage().rss / 1048576);
      return baseEmbed()
        .setDescription(
          `### ┃ Statistiques\n> *Chiffres en direct du bot.*\n` +
          ansi(`${c('2;33', '◈ GLOBAL')}\nServeurs    ${c('2;36', client.guilds.cache.size)}\nMembres     ${c('2;36', members.toLocaleString('fr-FR'))}\nCommandes   ${c('2;36', client.commands?.size || 0)}`)
        )
        .addFields(
          { name: '📡 Latence', value: ansi(c('2;32', Math.round(client.ws.ping) + ' ms')), inline: true },
          { name: '⏱️ Uptime', value: ansi(c('2;35', upStr())), inline: true },
          { name: '🧠 Mémoire', value: ansi(c('2;34', mem + ' Mo')), inline: true }
        )
        .setFooter({ text: footerText, iconURL: avatar });
    };
    const buildRow = active => new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('panel_home').setLabel('Accueil').setEmoji('🏠').setStyle(active === 'home' ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(active === 'home'),
      new ButtonBuilder().setCustomId('panel_stats').setLabel('Statistiques').setEmoji('📊').setStyle(active === 'stats' ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(active === 'stats'),
      new ButtonBuilder().setLabel('Liens').setEmoji('🔗').setStyle(ButtonStyle.Link).setURL(require('./src/core/supportJoin').lienInvitationBot(client.user.id))
    );
    // Animation de chargement (≈ 2 s) : checklist + barre ▰▱ + spinner, modifiée 3 fois (0,6 s d'écart,
    // sous la limite de Discord), puis le message se transforme en panneau sans laisser de doublon.
    const ETAPES = ['Analyse du serveur', 'Mesure de la latence', 'Chargement des modules'];
    const PCT = [25, 60, 92];
    const SPIN = ['⠋', '⠹', '⠼'];
    const barre = pct => { const n = Math.round(pct / 100 * 12); return '▰'.repeat(n) + '▱'.repeat(12 - n); };
    const attendre = ms => new Promise(r => setTimeout(r, ms));
    const buildLoading = i => {
      const lignes = ETAPES.map((nom, k) =>
        k < i ? `${c('2;32', '✔')} ${c('2;37', nom)}`
          : k === i ? `${c('2;36', SPIN[i])} ${c('1;37', nom + '…')}`
            : `${c('2;30', '·')} ${c('2;30', nom)}`);
      return baseEmbed()
        .setDescription(
          `### ┃ Démarrage du panneau\n` +
          ansi(`${c('2;33', '◈ CORELAB')}\n${lignes.join('\n')}\n\n${c('2;33', barre(PCT[i]))} ${c('2;35', PCT[i] + '%')}`)
        )
        .setFooter({ text: `${client.user.username} • Panneau principal`, iconURL: avatar });
    };
    let sent = await message.channel.send({ embeds: [buildLoading(0)] });
    for (let i = 1; i < ETAPES.length; i++) {
      await attendre(600);
      await sent.edit({ embeds: [buildLoading(i)] }).catch(() => { });
    }
    await attendre(600);
    const panneauFinal = { embeds: [buildHome()], components: [buildRow('home')] };
    // Si le message d'animation a disparu entre-temps, on renvoie simplement le panneau
    sent = await sent.edit(panneauFinal).catch(() => message.channel.send(panneauFinal));
    const panelCollector = sent.createMessageComponentCollector({
      filter: i => i.customId === 'panel_home' || i.customId === 'panel_stats',
      time: 10 * 60 * 1000
    });
    panelCollector.on('collect', async i => {
      try {
        const toStats = i.customId === 'panel_stats';
        await i.update({ embeds: [toStats ? buildStats() : buildHome()], components: [buildRow(toStats ? 'stats' : 'home')] });
      } catch (e) {
        console.error('Panneau principal :', e.message);
      }
    });
    panelCollector.on('end', () => {
      sent.edit({ components: [] }).catch(() => { });
    });
    return sent;
  }

  // ────────────────────────────────────────────────
  // Traduction personnalisée par utilisateur (/traduction)
  // Chaque membre choisit sa propre langue cible ; tout message écrit
  // dans une autre langue est traduit publiquement pour lui — y compris
  // ses propres messages s'ils ne sont pas déjà dans sa langue cible.
  // Respecte la portée choisie (un salon précis ou tout le serveur).
  // Indépendant du système admin ci-dessous (les deux tournent en parallèle).
  // ────────────────────────────────────────────────
  // cfgGuild vient désormais de getGuildConfig() (et non plus d'une lecture
  // brute sur store.config[id]) : getGuildConfig() garantit que
  // translation_enabled / translation_scope / translation_channel_id /
  // translation_target_lang existent toujours avec une valeur par défaut
  // explicite (false / null / null / 'fr'). Avant ce correctif, ces clés
  // pouvaient rester "undefined" sur une guilde déjà configurée avant
  // l'ajout du système de traduction, ce qui rendait la désactivation
  // via /settings incohérente selon les endroits du code.
  const cfgGuild = getGuildConfig(message.guild.id);
  const traductionDesactiveeParAdmin = cfgGuild.translation_enabled === false;
  const prefsTraductionPerso = getGuildBucket(message.guild.id, 'userTranslationPrefs', {});
  const preferencesActives = Object.entries(prefsTraductionPerso).filter(([, pref]) => {
    if (!pref?.code) return false;
    if (pref.scope === 'channel') return pref.channelId === message.channel.id;
    return true; // portée "server" (ou anciennes préférences sans portée définie)
  });
  if (!traductionDesactiveeParAdmin && preferencesActives.length && message.content && message.content.trim().length > 0) {
    // Regroupe par langue cible distincte pour ne traduire qu'une fois par langue,
    // même si plusieurs membres ont choisi la même cible.
    // DeepL détecte lui-même la langue source (pas besoin de sonde séparée).
    const languesCibles = new Set(preferencesActives.map(([, pref]) => pref.code).filter(Boolean));
    for (const codeCible of languesCibles) {
      try {
        const resultat = await traduireDeepL(message.content, codeCible);
        // On nettoie les retours à la ligne parasites que DeepL peut ajouter
        // en début/fin de traduction (et on réduit les sauts de ligne multiples internes).
        const texteTraduit = (resultat.text || '').trim().replace(/\n{2,}/g, '\n');
        // On ignore si : pas de texte, texte déjà dans la langue cible (DeepL l'a détecté comme source),
        // ou traduction identique au message d'origine.
        if (!texteTraduit || memeLangue(resultat.detectedSourceLang, codeCible) || texteTraduit.toLowerCase() === message.content.toLowerCase()) continue;
        const nomAuteur = message.member?.displayName || message.author.username;
        await message.channel.send(`🌐 **Traduction** (${libelleLangue(codeCible)})\n${texteTraduit}\n*Message original de ${nomAuteur}*`);
      } catch (erreur) {
        console.error(`Erreur traduction personnalisée (${codeCible}):`, erreur.message);
      }
    }
  }

  // ── Traduction automatique admin ──
  // Test strict === true : cfgGuild vient toujours de getGuildConfig(),
  // donc translation_enabled est garanti initialisé (plus de undefined fantôme).
  if (cfgGuild.translation_enabled === true && message.content) {
    const scope = cfgGuild.translation_scope;
    const inScope = scope === 'server' || scope === 'channel' && cfgGuild.translation_channel_id === message.channel.id;
    if (inScope) {
      try {
        let target;
        let resultat;
        if (cfgGuild.translation_omnidirectional === true) {
          // Mode omnidirectionnel : tout ce qui n'est pas en français part vers le français.
          // On traduit d'abord vers 'fr' (DeepL détecte la langue source au passage) ;
          // si la source détectée est déjà le français, on retraduit vers la langue
          // "non-francophones" configurée (translation_target_lang), sinon le résultat FR suffit.
          const secondaire = cfgGuild.translation_target_lang || 'en';
          resultat = await traduireDeepL(message.content, 'fr');
          if (memeLangue(resultat.detectedSourceLang, 'fr')) {
            target = secondaire;
            resultat = await traduireDeepL(message.content, secondaire, 'fr');
          } else {
            target = 'fr';
          }
        } else {
          target = cfgGuild.translation_target_lang || 'fr';
          resultat = await traduireDeepL(message.content, target);
        }
        const texteTraduit = (resultat.text || '').trim().replace(/\n{2,}/g, '\n');

        // On ignore si le message est déjà dans la langue cible, ou si la traduction
        // est identique au texte d'origine (rien à afficher dans ces cas).
        if (texteTraduit && !memeLangue(resultat.detectedSourceLang, target) && texteTraduit.toLowerCase() !== message.content.toLowerCase()) {
          const nomAuteur = message.member?.displayName || message.author.username;
          await message.channel.send(`🌐 **Traduction** (${libelleLangue(target)})\n${texteTraduit}\n*Message original de ${nomAuteur}*`);
        }
      } catch (e) {
        console.error('Erreur traduction:', e.message);
      }
      return;
    }
  }
  const gcfgStar = getGuildConfig(message.guild.id);
  if (gcfgStar.photo_channel_id === message.channel.id && message.attachments.size > 0) {
    // Le bot ajoute l'émoji sous la photo ; le repost (seuil de réactions) est géré par handlers/starboard.js
    try {
      const starEmoji = getStarboardEmoji(gcfgStar);
      await message.react(starEmoji.reactValue);
      refreshNoticeAfterPhoto(message.guild); // message d'explication renvoyé après la photo (sans log)
    } catch (e) {
      console.error('Starboard erreur:', e.message);
    }
  }
  const arBucket = store.autoresponses && store.autoresponses[message.guild.id] || [];
  if (arBucket.length && cfgGuild?.autoresponse_enabled !== false) {
    const contentLower = message.content.toLowerCase();
    const memberRoleIds = new Set(message.member?.roles?.cache?.keys?.() || []);
    const match = arBucket.find(ar => {
      if (!ar || ar.enabled === false || !ar.keyword) return false;
      if (Array.isArray(ar.channelIds) && ar.channelIds.length && !ar.channelIds.includes(message.channel.id)) return false;
      if (Array.isArray(ar.roleIds) && ar.roleIds.length
        && !ar.roleIds.some(roleId => memberRoleIds.has(String(roleId)))) return false;
      const keyword = String(ar.keyword).toLowerCase();
      return ar.mode === 'exact'
        ? contentLower.trim() === keyword
        : contentLower.includes(keyword);
    });
    if (match) {
      try {
        await message.reply(match.response);
      } catch (e) {
        console.error('Erreur auto-réponse:', e.message);
      }
      return;
    }
  }
  // Préfixe choisi par le serveur (/prefix ou dashboard web) — « ! » par défaut
  const guildPrefixes = require('./src/core/guildPrefix');
  const usedPrefix = guildPrefixes.get(message.guild.id);
  if (!guildPrefixes.startsWith(message.content, usedPrefix)) return;
  const name = message.content.slice(usedPrefix.length).trim().split(/\s+/)[0].toLowerCase();
  const handler = client.prefixCommands?.[name];
  if (!handler) return;
  if (!require('./src/core/commandCustomization').isPrefixAllowed(message, name)) {
    return message.reply('❌ Cette commande est désactivée ou tu n’as pas accès à son rôle ou salon autorisé.');
  }
  if (maintenance.bloquerPrefixe(message)) return;
  // broadcast réservé au propriétaire du bot uniquement
  if (name === 'broadcast' && message.author.id !== BOT_OWNER_ID) return;
  // Les commandes lisent le message avec le préfixe d'origine (client.prefix) : on le leur présente ainsi.
  const contenuOriginal = message.content;
  message.content = client.prefix + message.content.slice(usedPrefix.length);
  try {
    await handler(message, client);
  } catch (e) {
    console.error(`Erreur commande prefix ${name}:`, e);
  } finally {
    message.content = contenuOriginal;
  }
});
client.on('entitlementCreate', entitlement => {
  const skuId = String(entitlement.skuId);
  const expires = entitlement.endsAt?.toISOString?.() ?? null;
  if (skuId === PREMIUM_SKU_ID) return setPremium(entitlement.userId, true, expires);
  if (skuId === CUSTOMIZATION_SKU_ID) return setCustomization(entitlement.userId, true, expires);
  if (skuId === TOTAL_SKU_ID) return setTotal(entitlement.userId, true, expires);
});
client.on('entitlementUpdate', entitlement => {
  const skuId = String(entitlement.skuId);
  const expires = entitlement.endsAt?.toISOString?.() ?? null;
  const active = !(entitlement.endsAt && new Date() >= entitlement.endsAt);
  if (skuId === PREMIUM_SKU_ID) return setPremium(entitlement.userId, active, expires);
  if (skuId === CUSTOMIZATION_SKU_ID) return setCustomization(entitlement.userId, active, expires);
  if (skuId === TOTAL_SKU_ID) return setTotal(entitlement.userId, active, expires);
});
client.on('entitlementDelete', entitlement => {
  const skuId = String(entitlement.skuId);
  if (skuId === PREMIUM_SKU_ID) return setPremium(entitlement.userId, false);
  if (skuId === CUSTOMIZATION_SKU_ID) return setCustomization(entitlement.userId, false);
  if (skuId === TOTAL_SKU_ID) return setTotal(entitlement.userId, false);
});
const token = process.env.TOKEN || process.env.TOKEN;
if (!token) {
  console.error('⚠️ TOKEN ou TOKEN manquant dans .env');
  process.exit(1);
}
process.on('uncaughtException', err => {
  console.error('❌ Exception non gérée (le bot continue de tourner) :', err);
});

// Envoie un MP à un utilisateur pour l'informer qu'il (ou son serveur) est
// blacklisté et ne peut pas inviter CoreLab. Échoue silencieusement si les
// MP sont fermés.
async function notifierUtilisateurBlackliste(user, guildName) {
  if (!user) return;
  try {
    await user.send({
      content: `⛔ Vous avez tenté d'inviter **CoreLab** sur **${guildName}**, mais vous avez été **blacklisté par le créateur du bot**. Vous ne pouvez plus inviter CoreLab sur aucun serveur.`
    });
  } catch (e) {
    console.warn(`Impossible d'envoyer le MP de blacklist à ${user.tag ?? user.id} :`, e.message);
  }
}

// Quitte automatiquement (et en priorité, avant les logs/bienvenue) tout
// serveur figurant dans la blacklist, ou tout serveur dont le propriétaire
// ou l'inviteur du bot figure dans la blacklist utilisateurs (empêche un
// propriétaire blacklisté de réinviter le bot via un AUTRE serveur).
client.on('guildCreate', async guild => {
  if (store.blacklistServeurs && store.blacklistServeurs[guild.id]) {
    console.log(`⛔ Serveur blacklisté (${guild.name} / ${guild.id}) : le bot quitte immédiatement.`);
    const owner = await guild.fetchOwner().catch(() => null);
    if (owner) await notifierUtilisateurBlackliste(owner.user, guild.name);
    await require('./src/handlers/botRole').supprimerRoleBot(guild).catch(() => { }); await guild.leave().catch(() => { });
    return;
  }
  if (store.blacklistUtilisateurs && Object.keys(store.blacklistUtilisateurs).length) {
    const owner = await guild.fetchOwner().catch(() => null);
    if (owner && store.blacklistUtilisateurs[owner.id]) {
      console.log(`⛔ Propriétaire blacklisté (${owner.user.tag} / ${owner.id}) sur ${guild.name} : le bot quitte immédiatement.`);
      await notifierUtilisateurBlackliste(owner.user, guild.name);
      await require('./src/handlers/botRole').supprimerRoleBot(guild).catch(() => { }); await guild.leave().catch(() => { });
      return;
    }
    try {
      const auditLogs = await guild.fetchAuditLogs({
        type: AuditLogEvent.BotAdd,
        limit: 5
      });
      const entry = auditLogs.entries.find(e => e.target?.id === client.user.id);
      const inviter = entry?.executor ?? null;
      if (inviter && store.blacklistUtilisateurs[inviter.id]) {
        console.log(`⛔ Inviteur blacklisté (${inviter.tag} / ${inviter.id}) sur ${guild.name} : le bot quitte immédiatement.`);
        await notifierUtilisateurBlackliste(inviter, guild.name);
        await require('./src/handlers/botRole').supprimerRoleBot(guild).catch(() => { }); await guild.leave().catch(() => { });
      }
    } catch (e) {
      console.warn(`Impossible de lire le journal d'audit pour ${guild.name} (vérif blacklist utilisateur) :`, e.message);
    }
  }
});
console.log('Lancement CoreLab (JavaScript)...');
registerAccountGuardHandler(client); // avant les logs : le secret est rendu muet de façon synchrone
registerLogHandlers(client);
require('./src/core/activityTrail').enregistrer(client); // mémoire des 5 dernières minutes d'activité (signalements)
registerWelcomeImageHandler(client);
registerWelcomeHandler(client);
registerProtectionSetupHandler(client);
registerGoodbyeHandler(client);
registerXpHandler(client);
require('./src/commands/economy').registerEconomyHandler(client);
registerFlammeHandler(client);
registerProtectionHandlers(client);
require('./src/core/nukeRestore').register(client);
require('./src/commands/quests').registerQuests(client);
require('./src/commands/roleMenu').registerRoleMenus(client);
require('./src/commands/rankup').registerRankup(client);
require('./src/commands/interserveur').registerInterserveur(client);
require('./src/commands/calendrier').registerCalendrier(client);
require('./src/commands/anime').registerAnime(client);
registerStarboardHandlers(client);
registerModmailHandler(client);
registerAntiScamHandler(client);
try { require('./src/handlers/automodRules').registerAutomodRules(client); } catch (e) { console.error('❌ AutomodRules:', e.message); }
try { require('./src/handlers/aiModeration').registerAiModerationHandler(client); } catch (e) { console.error('❌ Modération IA:', e.message); }
registerNightModeHandler(client);
registerSensitivePermsHandler(client);
registerNetworkAlertsHandler(client);
registerNicknameGuardHandler(client);
registerPartnershipAutoHandler(client);
registerBotRoleHandler(client);
registerAutoRoleHandler(client);
require('./src/handlers/boostHandler').registerBoostHandler(client); // remerciements de boost, niveaux, rôle des boosters
require('./src/handlers/joinRequest').registerJoinRequestHandler(client);
registerBumpReminderHandler(client);
require('./src/commands/blacklist').registerBlacklistHandler(client);
registerAutomodOnJoinHandler(client);
registerIaMessageHandler(client);
require('./src/handlers/aiMedia').registerAiMediaHandler(client); // transcription des vocaux, description d'images
registerHelpHandler(client);
registerCountingHandler(client);
require('./src/handlers/birthdays').registerBirthdays(client); // annonces et rôle d'anniversaire
require('./src/handlers/tempVoice').registerTempVoice(client); // « ➕ Créer ton vocal »
require('./src/handlers/customCommands').registerCustomCommands(client); // commandes / par serveur
registerCommunityHandlers(client);
require('./src/handlers/greetingReaction').registerGreetingReaction(client);
require('./src/core/activityStats').registerActivityStatsHandler(client);
require('./src/handlers/inviteTracker').registerInviteTracker(client); // suivi des invitations (/invites)

// ────────────────────────────────────────────────
// DIAGNOSTIC TEMPORAIRE : à retirer une fois le souci résolu
// ────────────────────────────────────────────────
client.on('shardError', err => console.error('[SHARD ERROR]', err));
client.on('shardDisconnect', (event, id) => console.error(`[SHARD ${id}] Déconnecté :`, event));
client.on('shardReconnecting', id => console.log(`[SHARD ${id}] Reconnexion...`));
client.on('shardResume', (id, replayed) => console.log(`[SHARD ${id}] Reprise de la connexion (${replayed} évènements rejoués)`));
client.on('shardReady', id => console.log(`[SHARD ${id}] Connecté`));
// Détecteur de blocage : si la boucle d'événements reste figée > 1 s, les battements (heartbeat) vers Discord
// sont retardés, ce qui provoque des déconnexions/reconnexions et des commandes qui « ne répondent plus ».
let _lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const lag = now - _lastTick - 1000;
  _lastTick = now;
  if (lag > 1000) console.warn(`[LAG] boucle d'événements bloquée ~${lag} ms | RAM ${(process.memoryUsage().rss / 1048576).toFixed(0)} Mo | ping Discord ${client.ws?.ping ?? '?'} ms`);
}, 1000).unref();

// ────────────────────────────────────────────────
// Connexion avec retry automatique en cas d'échec réseau/DNS
// ────────────────────────────────────────────────
async function connectWithRetry(client, token, maxRetries = 10) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`[LOGIN] Tentative ${attempt}/${maxRetries}...`);
      await client.login(token);
      console.log('[LOGIN] ✅ Connexion réussie.');
      return;
    } catch (err) {
      console.error(`[LOGIN] ❌ Échec tentative ${attempt}: ${err.message}`);
      if (attempt === maxRetries) {
        console.error('[LOGIN] 🛑 Abandon après plusieurs tentatives. Le process va s\'arrêter (Render le relancera).');
        process.exit(1);
      }
      const delay = Math.min(5000 * attempt, 30000);
      console.log(`[LOGIN] ⏳ Nouvelle tentative dans ${delay / 1000}s...`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
}
// Diagnostic : si le bot n'est pas connecté après 60 s, on interroge l'API Discord pour savoir pourquoi
// (discord.js attend en silence quand Discord limite l'IP de l'hébergeur : on ne voyait alors aucune erreur).
async function diagnosticConnexion(tok) {
  try {
    const res = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bot ${tok}` },
      signal: AbortSignal.timeout(15000)
    });
    const retry = res.headers.get('retry-after');
    const body = (await res.text()).slice(0, 200).replace(/\s+/g, ' ');
    console.warn(`[DIAG] API Discord → HTTP ${res.status}${retry ? ` | retry-after ${retry} s` : ''}`);
    if (res.status === 200) console.warn('[DIAG] Token valide et API joignable : le blocage vient de la connexion temps réel (gateway) ou du réseau de l\'hébergeur.');
    else if (res.status === 401) console.error('[DIAG] ❌ TOKEN invalide : régénère-le sur le portail développeur Discord et mets-le dans Render → Environment (variable TOKEN).');
    else if (res.status === 429 || /1015|cloudflare|banned/i.test(body)) console.error('[DIAG] ⛔ Discord limite/bannit l\'IP de ton hébergeur (429/Cloudflare). Attends 1 à 2 h sans redéployer, puis change la région Render si ça persiste.');
    else console.warn('[DIAG] Réponse :', body);
  } catch (e) {
    console.error('[DIAG] ❌ Impossible de joindre discord.com depuis l\'hébergeur :', e.message);
  }
}
let _clientPret = false;
client.once('clientReady', () => { _clientPret = true; require('./src/core/discon').demarrerRenouvellement(client); });
setTimeout(() => { if (!_clientPret) diagnosticConnexion(token); }, 60000).unref();
connectWithRetry(client, token);