// src/core/webDashboard.js : API du dashboard web CoreLab
// Fonctionne avec le serveur http natif de index.js (pas besoin d'Express).
// Routes : /panel/auth/login, /panel/auth/callback, /panel/api/...
// Variables d'environnement : DISCORD_CLIENT_SECRET, DISCORD_REDIRECT_URI, DASHBOARD_URL
//   (DISCORD_CLIENT_ID est facultatif : 1403513450273177772 par défaut)
//
// Les réglages lus/écrits ici sont EXACTEMENT ceux de /settings, /protect, /xp_config, /rankup…
// (bot_config.json via obtenirConfigGuilde, et rankup.json pour le Rankup).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ChannelType, PermissionFlagsBits, Routes, CDN } = require('discord.js');
const { obtenirConfigGuilde, persister } = require('./config');
const { dossierPersistant } = require('./persistentPath');
const sec = require('./securityStore');
const AM = require('./automodStore');
const SEC = require('./securitySettings');
const {
  BOT_PROFILE_EFFECTS,
  DEFAULT_PROFILE_COLOR,
  DISCORD_PROFILE_EFFECT_IDS,
  DISCORD_PROFILE_FONT_IDS,
  FONT_KEYS,
  PREVIEW_FONT_KEYS,
  isKnownBotProfileEffect,
  normalizeBotProfileEffect,
  styleNickname
} = require('./botProfile');
const discordCdn = new CDN();

const DISCORD = 'https://discord.com/api/v10';
const ADMIN = 0x8n;
const MANAGE_GUILD = 0x20n;
const TEXT_CHANNEL_TYPES = [0, 5];
const ANN_SEND_LAST = new Map(); // anti-spam de l'envoi immédiat d'annonces (utilisateur + serveur)
const CATEGORY_TYPE = 4;
const MAX_LIST = 25;
const welcomeTestBusy = new Map(); // userId → horodatage du dernier message de bienvenue de test
const previewBusy = new Map(); // userId → horodatage du dernier rendu d'aperçu (-1 = rendu en cours)
const GIVEAWAY_ACTION_LAST = new Map();
const TICKET_IMAGE_DIR = dossierPersistant('src/data/ticket_images', 'ticket_images');
const HONEYPOT_MEDIA_DIR = dossierPersistant('src/data/protect_images', 'protect_images');

/* ============================================================
   Modules affichés dans le dashboard.
   store : 'config' (bot_config.json, par défaut), 'rankup' ou 'economy'
   Types : bool | text | longtext | number | select | color
           channel | category | role | channels | roles | ranks | xproles
   Options : section (titre de groupe), hint, dep (clé bool qui active le champ),
             premium (réservé aux abonnés personnalisation), assign (le bot donne ce rôle),
             emptyDelete (champ vide = clé supprimée → valeur par défaut du bot)
   ============================================================ */
const B = (key, label, def, x) => ({ key, label, type: 'bool', def, ...x });
const T = (key, label, max, x) => ({ key, label, type: 'text', max, def: '', ...x });
const L = (key, label, max, x) => ({ key, label, type: 'longtext', max, def: '', ...x });
const N = (key, label, def, min, max, x) => ({ key, label, type: 'number', def, min, max, ...x });
const S = (key, label, def, options, x) => ({ key, label, type: 'select', def, options, ...x });
const CH = (key, label, x) => ({ key, label, type: 'channel', def: '', ...x });
const CAT = (key, label, x) => ({ key, label, type: 'category', def: '', ...x });
const RO = (key, label, x) => ({ key, label, type: 'role', def: '', assign: true, ...x });
const CHS = (key, label, x) => ({ key, label, type: 'channels', def: [], ...x });
const ROS = (key, label, x) => ({ key, label, type: 'roles', def: [], assign: true, ...x });
const D = (key, label, unit, scale, def, min, max, x) => ({ key, label, type: 'duration', unit, scale, def, min, max, ...x });
const O = (...pairs) => pairs.map(([v, l]) => ({ v, l }));
// Champs des modules « Mode nuit », « Alertes réseau » et « Permissions sensibles »
const TM = (key, label, def, x) => ({ key, label, type: 'time', def, ...x });
const DY = (key, label, x) => ({ key, label, type: 'days', def: [0, 1, 2, 3, 4, 5, 6], ...x });
const TZ = (key, label, x) => ({ key, label, type: 'tz', def: 'Europe/Paris', ...x });
const NS = (key, label, def, values, x) => ({ key, label, type: 'numselect', def, options: values.map(v => ({ v, l: String(v) })), ...x });

/* Événements de logs choisis un par un depuis le dashboard (page « Logs »).
   cat = ancien réglage par catégorie (log_messages…) utilisé tant que l'événement n'a jamais été enregistré.
   sent:false = le bot n'envoie pas encore ce log. */
const LOG_EVENTS = {
  thread_create: { label: 'Création d’un fil', cat: 'log_channels', sent: true },
  thread_delete: { label: 'Suppression d’un fil', cat: 'log_channels', sent: false },
  invite_create: { label: 'Création d’une invitation', cat: 'log_server', sent: true },
  invite_delete: { label: 'Suppression d’une invitation', cat: 'log_server', sent: false },
  voice_join: { label: 'Connexion vocale', cat: 'log_voice', sent: true },
  voice_leave: { label: 'Déconnexion vocale', cat: 'log_voice', sent: true },
  voice_move: { label: 'Changement de salon vocal', cat: 'log_voice', sent: true },
  message_delete: { label: 'Message supprimé', cat: 'log_messages', sent: true },
  message_edit: { label: 'Message modifié', cat: 'log_messages', sent: true },
  member_join: { label: 'Arrivée d’un membre', cat: 'log_members', sent: true },
  member_leave: { label: 'Départ d’un membre', cat: 'log_members', sent: true },
  nickname_change: { label: 'Changement de pseudo', cat: 'log_members_update', sent: true },
  channel_create: { label: 'Création d’un salon', cat: 'log_channels', sent: true },
  channel_delete: { label: 'Suppression d’un salon', cat: 'log_channels', sent: true },
  role_create: { label: 'Création d’un rôle', cat: 'log_roles', sent: true },
  role_delete: { label: 'Suppression d’un rôle', cat: 'log_roles', sent: true },
  mod_ban: { label: 'Bannissement', cat: 'log_bans', sent: true },
  mod_unban: { label: 'Débannissement', cat: 'log_bans', sent: true },
  mod_kick: { label: 'Expulsion', cat: 'log_members', sent: false },
  mod_timeout: { label: 'Exclusion temporaire', cat: 'log_members_update', sent: true },
  mod_warn: { label: 'Avertissement', cat: 'log_sanctions', sent: false },
  mod_purge: { label: 'Suppression en masse', cat: 'log_messages', sent: true }
};
// Lecture : un événement jamais enregistré reprend le comportement historique (salon des logs + type de log).
function readLogEvents(cfg) {
  const saved = (cfg && typeof cfg.logs_events === 'object' && cfg.logs_events) || {};
  const out = {};
  for (const [k, m] of Object.entries(LOG_EVENTS)) {
    const e = saved[k];
    if (e && typeof e === 'object') out[k] = { enabled: e.enabled === true, channel: e.channel ? String(e.channel) : '' };
    else out[k] = { enabled: !!m.sent && !!cfg?.log_channel_id && cfg?.[m.cat] !== false, channel: cfg?.log_channel_id ? String(cfg.log_channel_id) : '' };
  }
  return out;
}

const ACTIONS = O(['kick', 'Expulser'], ['ban', 'Bannir'], ['timeout', 'Mettre en sourdine (timeout)']);
const GHOSTPING_ACTIONS = O(
  ['none', 'Aucune (journaliser seulement)'],
  ['warn', 'Avertissement'],
  ['timeout', 'Timeout temporaire'],
  ['kick', 'Expulser'],
  ['ban', 'Bannir']
);
const HONEYPOT_ACTIONS = O(
  ['ban', 'Bannir'],
  ['kick', 'Expulser'],
  ['timeout', 'Timeout temporaire'],
  ['mute', 'Mute (timeout)'],
  ['warn', 'Avertissement']
);
const LANGS = O(['fr', 'Français'], ['en', 'English'], ['es', 'Español'], ['de', 'Deutsch'], ['it', 'Italiano'], ['pt', 'Português'], ['nl', 'Nederlands'], ['pl', 'Polski'], ['ru', 'Русский'], ['tr', 'Türkçe'], ['ar', 'العربية'], ['ja', '日本語'], ['ko', '한국어'], ['zh-CN', '中文 (简体)']);


/* ---------- Cartes de bienvenue / d'au revoir (image générée par le bot) ----------
   Mêmes réglages que le bouton « 🎨 Carte » du panneau /settings (cfg.welcome_card / cfg.goodbye_card).
   Valeur vide ou « par défaut » = la clé est supprimée, comme le fait l'éditeur du bot. */
function cardModule(kind) {
  const bye = kind === 'goodbye', k = `${kind}_card.`;
  const P = { premium: true, emptyDelete: true };
  const HID = 'Vide = valeur par défaut · « - » = masquer.';
  const VARS = 'Variables : {user.name} {server.name} {server.member_count}.';
  const TX = (key, label, max, hint, x) => T(k + key, label, max, { ...P, hint, ...x });
  const HX = (key, label, x) => ({ key: k + key, label, type: 'hexcolor', def: '', hint: 'Désactivé = couleur par défaut du thème.', ...P, ...x });
  const SL = (key, label, options, x) => S(k + key, label, 'defaut', options, { ...P, delValue: 'defaut', ...x });
  const ON = (key, label, min, max, hint, x) => ({ key: k + key, label, type: 'optnumber', min, max, def: '', hint, ...P, ...x });
  const fields = [
    TX('title', 'Titre de la carte', 40, `${HID} Défaut : ${bye ? 'AU REVOIR' : 'BIENVENUE'}.`, { section: 'Texte' }),

    HX('accent', 'Couleur d’accent', { section: 'Couleurs', hint: 'Barre à gauche, trait sous le titre, halo et contour de l’avatar. Désactivé = orange CoreLab.' }),
    HX('bg', 'Couleur de fond', { hint: 'Fond de la carte. Désactivé = anthracite par défaut.' }),
    HX('titleColor', 'Couleur du titre', { hint: 'Désactivé = blanc.' }),
    HX('ringColor', 'Contour de l’avatar', { hint: 'Désactivé = même couleur que l’accent.' }),

    B(k + 'hideAvatar', 'Masquer l’avatar du membre', false, { premium: true, delWhen: false, section: 'Avatar (à droite)' }),
    SL('avatarShape', 'Forme', O(['defaut', 'Rond'], ['arrondi', 'Carré arrondi'], ['carre', 'Carré'])),
    B(k + 'avatarRing', 'Afficher le contour de l’avatar', true, { premium: true, delWhen: true }),

    B(k + 'watermark', 'Afficher le logo CoreLab en filigrane', true, { premium: true, delWhen: true, section: 'Logo en filigrane' }),
    ON('watermarkOpacity', 'Visibilité du logo (0-40)', 0, 40, '0 = invisible, 40 = bien visible. Vide = défaut (10).'),

    ON('bgDim', 'Assombrissement de l’image de fond (0-90)', 0, 90, 'Pour que le texte reste lisible. Vide = défaut (55).', { section: 'Image de fond' })
  ];
  return {
    id: `${kind}card`, name: bye ? '🎨 Carte d’au revoir' : '🎨 Carte de bienvenue', group: 'Membres', toggle: null, preview: kind,
    desc: `Apparence de l’image envoyée ${bye ? 'quand un membre part' : 'quand un membre arrive'} (personnalisation Premium) : un titre et l’avatar du membre à droite, sur fond sombre avec le logo en filigrane. Tous les réglages s’appliquent directement ; l’image de fond se choisit plus bas sur cette page.`,
    fields
  };
}

const MODULES = [
  /* ---------- Général ---------- */
  {
    id: 'general', name: '⚙️ Général', group: 'Général', toggle: null,
    desc: 'Langue du bot, rôle de mute et salons divers.',
    fields: [
      S('language', 'Langue du bot', 'fr', O(['fr', 'Français'], ['en', 'English'])),
      T('prefix', 'Préfixe des commandes', 5, { def: '!', validate: v => require('./guildPrefix').valider(v), hint: 'Caractère(s) à taper avant une commande texte (ex. !help). 1 à 5 caractères, sans espace. Défaut : !' }),
      RO('mute_role', 'Rôle de mute', { hint: 'Utilisé par les commandes de sanction.' }),
      CH('suggestion_channel_id', 'Salon des suggestions', { section: 'Salons' }),
      CH('photo_channel_id', 'Salon photo'),
      CH('repost_channel_id', 'Salon de repost'),
      RO('photo_winner_role_id', 'Rôle du gagnant photo'),
      CH('announce_channel_id', 'Salon des annonces', { section: 'Salons', hint: 'Utilisé pour les annonces d’événements du bot.' })
    ]
  },
  {
    id: 'logs', name: '📋 Logs', group: 'Général', toggle: null,
    desc: 'Journal des événements du serveur (messages, membres, bans…).',
    fields: [
      B('logs_enabled', 'Activer les logs', true),
      { key: 'logs_events', label: 'Événements', type: 'logevents', def: {}, hidden: true },
      CH('log_channel_id', 'Salon des logs', { hint: 'Sans salon, aucun log n’est envoyé.' }),
      S('log_style', 'Style des logs', 'image', O(['image', 'Carte image'], ['embed', 'Embed classique'])),
      B('log_messages', 'Messages (supprimés / modifiés)', true, { section: 'Types de logs' }),
      B('log_members', 'Arrivées et départs', true),
      B('log_members_update', 'Changements de profil et de rôles', true),
      B('log_roles', 'Création / suppression de rôles', true),
      B('log_channels', 'Salons', true),
      B('log_voice', 'Salons vocaux', true),
      B('log_emojis', 'Emojis', true),
      B('log_server', 'Réglages du serveur', true),
      B('log_bans', 'Bans et débans', true),
      B('log_messages_sent', 'Messages envoyés', true),
      B('log_sanctions', 'Sanctions (warns, mutes, blacklist…)', true)
    ]
  },
  {
    id: 'translation', name: '🌐 Traduction auto', group: 'Général', toggle: 'translation_enabled',
    desc: 'Traduit automatiquement les messages.',
    fields: [
      B('translation_enabled', 'Activer la traduction', false),
      S('translation_scope', 'Portée', 'server', O(['server', 'Serveur entier'], ['channel', 'Salon précis']), { dep: 'translation_enabled' }),
      CH('translation_channel_id', 'Salon à traduire', { hint: 'Utilisé si la portée est « Salon précis ».', dep: 'translation_enabled' }),
      S('translation_target_lang', 'Langue cible', 'fr', LANGS, { dep: 'translation_enabled' }),
      B('translation_omnidirectional', 'Traduction dans les deux sens', false, { dep: 'translation_enabled' })
    ]
  },

  /* ---------- Membres ---------- */
  {
    id: 'welcome', name: '👋 Bienvenue & départs', group: 'Membres', toggle: null,
    desc: 'Messages d’arrivée, de départ et de boost, MP de bienvenue, rôles d’arrivée.',
    fields: [
      /* ----- Message de bienvenue ----- */
      B('welcome_enabled', 'Envoyer un message de bienvenue', true, { section: 'Message de bienvenue' }),
      CH('welcome_channel_id', 'Salon de bienvenue', { hint: 'Sans salon, aucun message de bienvenue.' }),
      T('welcome_appearance.title', 'Titre', 256, { premium: true, emptyDelete: true, hint: 'Vide = titre par défaut. Variables : {user.mention} {user.name} {server.name} {server.member_count}' }),
      L('welcome_appearance.description', 'Message', 1500, { premium: true, emptyDelete: true, hint: 'Variables : {user.mention} {user.name} {user.id} {user.joined_at} {server.name} {server.member_count} {rules} {roles}' }),
      T('welcome_appearance.footer', 'Pied de message', 200, { emptyDelete: true, hint: 'Petite ligne en bas du message. Mêmes variables que le message. Vide = aucun pied.' }),
      { key: 'welcome_appearance.color', label: 'Couleur', type: 'color', def: '#e8510d', premium: true },
      B('welcome_appearance.showAvatar', 'Afficher l’avatar du membre', true),
      B('welcome_appearance.showMemberCount', 'Afficher le nombre de membres', true, { hint: 'Dans le message par défaut et sur la carte de bienvenue.' }),
      B('welcome_appearance.showCard', 'Afficher la carte détaillée en bas du message', true, { hint: 'Décochez cette option pour retirer la carte générée sous le texte. La bannière et le logo restent indépendants.' }),
      CH('welcome_rules_channel_id', 'Salon des règles', { hint: 'Cité dans le message par défaut et par la variable {rules}.' }),
      CH('welcome_roles_channel_id', 'Salon des rôles', { hint: 'Cité dans le message par défaut et par la variable {roles}.' }),
      S('welcome_appearance.cardStyle', 'Style de la carte de bienvenue', 'banniere', O(['banniere', 'Image de bannière'], ['classique', 'Carte classique']), { premium: true, emptyDelete: true, delValue: 'banniere', hint: 'Classique = carte image générée par le bot. Bannière = ton image personnalisée en grand en bas du message (sans image, la carte classique est utilisée).' }),
      B('welcome_appearance.showBanner', 'Afficher la bannière du haut', true, { delWhen: true, hint: 'La bannière du serveur affichée juste sous le titre du message de bienvenue. Décoche pour la masquer.' }),
      { key: 'welcome_appearance.cardLayers', label: 'Image personnalisée (éditeur à calques)', type: 'longtext', max: 1500000, def: '', premium: true, emptyDelete: true,
        validate: v => { if (!v) return null; try { const m = JSON.parse(v); return (m && Array.isArray(m.layers) && m.layers.length <= 20) ? null : 'Image personnalisée invalide.'; } catch { return 'Image personnalisée invalide.'; } } },
      { key: 'welcome_appearance.buttons', label: 'Boutons avec lien (bienvenue)', type: 'linkbuttons', def: [], premium: true, hint: '5 boutons maximum. Avec une description, le bouton s’affiche sur sa propre ligne à droite du texte.' },
      B('welcome_dm_enabled', 'Envoyer aussi un message privé', true, { section: 'Message privé' }),
      L('welcome_dm_message', 'Message privé', 1000, { dep: 'welcome_dm_enabled', hint: 'Variables : {user.mention} {user.name} {server.name} {server.member_count}' }),
      B('send_rules_dm', 'Envoyer le règlement en MP', false),
      L('rules_dm_text', 'Texte du règlement en MP', 1500, { dep: 'send_rules_dm' }),

      /* ----- Message de départ ----- */
      B('goodbye_enabled', 'Dire au revoir quand quelqu’un part', true, { section: 'Message de départ' }),
      CH('goodbye_channel_id', 'Salon d’au revoir', { hint: 'Sans salon, aucun message de départ.' }),
      T('goodbye_appearance.title', 'Titre', 256, { premium: true, emptyDelete: true, hint: 'Vide = titre par défaut. Variables : {user.mention} {user.name} {server.name} {server.member_count}' }),
      L('goodbye_appearance.description', 'Message', 1500, { premium: true, emptyDelete: true, hint: 'Variables : {user.mention} {user.name} {user.id} {user.joined_at} {server.name} {server.member_count}' }),
      T('goodbye_appearance.footer', 'Pied de message', 200, { emptyDelete: true, hint: 'Petite ligne en bas du message. Mêmes variables que le message. Vide = aucun pied.' }),
      { key: 'goodbye_appearance.color', label: 'Couleur', type: 'color', def: '#e8510d', premium: true },
      B('goodbye_appearance.showAvatar', 'Afficher l’avatar du membre', true),
      B('goodbye_appearance.showMemberCount', 'Afficher le nombre de membres', true, { hint: 'Dans le message par défaut et sur la carte d’au revoir.' }),
      S('goodbye_appearance.cardStyle', 'Style de la carte d’au revoir', 'banniere', O(['banniere', 'Image de bannière'], ['classique', 'Carte classique']), { premium: true, emptyDelete: true, delValue: 'banniere', hint: 'Classique = carte image générée par le bot. Bannière = ton image personnalisée en grand en bas du message (sans image, la carte classique est utilisée).' }),
      B('goodbye_appearance.showBanner', 'Afficher la bannière du haut', true, { delWhen: true, hint: 'La bannière du serveur affichée juste sous le titre du message d’au revoir. Décoche pour la masquer.' }),
      { key: 'goodbye_appearance.cardLayers', label: 'Image personnalisée (éditeur à calques)', type: 'longtext', max: 1500000, def: '', premium: true, emptyDelete: true,
        validate: v => { if (!v) return null; try { const m = JSON.parse(v); return (m && Array.isArray(m.layers) && m.layers.length <= 20) ? null : 'Image personnalisée invalide.'; } catch { return 'Image personnalisée invalide.'; } } },
      { key: 'goodbye_appearance.buttons', label: 'Boutons avec lien (au revoir)', type: 'linkbuttons', def: [], premium: true, hint: '5 boutons maximum. Avec une description, le bouton s’affiche sur sa propre ligne à droite du texte.' },

      /* ----- Boosts ----- */
      B('boost_enabled', 'Remercier les membres qui boostent', false, { section: 'Boosts' }),
      CH('boost_channel_id', 'Salon des boosts', { hint: 'Reçoit les remerciements et les annonces de niveau.' }),
      T('boost_title', 'Titre', 256, { dep: 'boost_enabled', emptyDelete: true, hint: 'Vide = « Serveur boosté ! ». Variables : {user.name} {server.name} {boost_count} {boost_level}' }),
      L('boost_message', 'Message', 1500, { dep: 'boost_enabled', emptyDelete: true, hint: 'Vide = message par défaut. Variables : {user.mention} {user.name} {user.id} {server.name} {server.member_count} {boost_count} {boost_level}' }),
      B('boost_levelup_enabled', 'Annoncer les nouveaux niveaux de boost', true),
      L('boost_levelup_message', 'Message de montée de niveau', 1500, { dep: 'boost_levelup_enabled', emptyDelete: true, hint: 'Vide = message par défaut. Variables : {server.name} {server.member_count} {boost_count} {boost_level}' }),
      RO('boost_role_id', 'Rôle des boosters', { hint: 'Donné quand un membre booste, retiré quand il arrête. Ne touche pas au rôle booster de Discord.' }),

      /* ----- Rôles à l'arrivée ----- */
      B('autorole_enabled', 'Donner des rôles à l’arrivée', false, { section: 'Rôles à l’arrivée', hint: 'Délai et validation du règlement : page « Rôles automatiques ».' }),
      ROS('autorole_role_ids', 'Rôles des nouveaux membres', { dep: 'autorole_enabled' }),
      ROS('autorole_bot_role_ids', 'Rôles des nouveaux bots', { dep: 'autorole_enabled' }),
      RO('member_role_id', 'Rôle membre (après le règlement)', { section: 'Règlement et sécurité' }),
      RO('member_role_id_2', 'Second rôle membre'),
      N('min_account_age_days', 'Âge minimum du compte (jours)', 0, 0, 365, { hint: '0 = désactivé. Les comptes plus récents sont expulsés.' })
    ]
  },
  {
    id: 'autorole', name: '🎭 Rôles automatiques', group: 'Membres', toggle: 'autorole_enabled',
    desc: 'Donne automatiquement des rôles aux nouveaux arrivants et aux bots.',
    fields: [
      B('autorole_enabled', 'Activer les rôles automatiques', false),
      ROS('autorole_role_ids', 'Rôles donnés aux membres', { dep: 'autorole_enabled' }),
      ROS('autorole_bot_role_ids', 'Rôles donnés aux bots', { dep: 'autorole_enabled' }),
      N('autorole_delay_seconds', 'Délai avant attribution (secondes)', 0, 0, 3600, { dep: 'autorole_enabled' }),
      B('autorole_wait_screening', 'Attendre la validation du règlement Discord', true, { dep: 'autorole_enabled' })
    ]
  },
  {
    id: 'tagrole', name: '🏷️ Rôle de tag', group: 'Membres', toggle: 'tag_role_enabled',
    desc: 'Donne un rôle aux membres qui portent le tag du serveur.',
    fields: [
      B('tag_role_enabled', 'Activer le rôle de tag', false),
      RO('tag_role_id', 'Rôle donné', { dep: 'tag_role_enabled' })
    ]
  },
  {
    id: 'birthday', name: '🎂 Anniversaires', group: 'Membres', toggle: null,
    desc: 'Annonce des anniversaires et rôle du jour.',
    fields: [
      CH('anniversaire_channel_id', 'Salon des anniversaires'),
      RO('anniversaire_role_id', 'Rôle d’anniversaire')
    ]
  },

  /* ---------- Animation ---------- */
  {
    id: 'levels', name: '⭐ Niveaux & XP', group: 'Animation', toggle: 'xp_enabled',
    desc: 'Les messages donnent de l’XP, des niveaux et des rôles de récompense.',
    fields: [
      B('xp_enabled', 'Activer l’XP', false),
      N('xp_cooldown', 'Délai entre deux gains (secondes)', 60, 0, 3600, { dep: 'xp_enabled' }),
      N('xp_min', 'XP minimum par message', 15, 1, 1000, { dep: 'xp_enabled' }),
      N('xp_max', 'XP maximum par message', 25, 1, 1000, { dep: 'xp_enabled' }),
      CH('xp_level_channel_id', 'Salon des annonces de niveau', { dep: 'xp_enabled', hint: 'Vide = dans le salon du message.' }),
      CHS('xp_ignored_channels', 'Salons ignorés (pas d’XP)', { dep: 'xp_enabled' }),
      S('xp_roles_mode', 'Mode des rôles de récompense', 'stack', O(['stack', 'Cumulatif : garde tous les rôles'], ['replace', 'Remplacement : garde le plus haut']), { section: 'Récompenses', dep: 'xp_enabled' }),
      { key: 'xp_roles', label: 'Rôles par niveau', type: 'xproles', def: [], assign: true, dep: 'xp_enabled' },
      { key: 'xp_channel_multipliers', label: 'Multiplicateurs par salon', type: 'channelmultipliers', def: [], dep: 'xp_enabled', section: 'Multiplicateurs', hint: 'Un seul multiplicateur s’applique par salon. Il se cumule avec le meilleur multiplicateur de rôle; le résultat est limité entre ×0,1 et ×5.' },
      { key: 'xp_role_multipliers', label: 'Multiplicateurs par rôle', type: 'rolemultipliers', def: [], dep: 'xp_enabled', hint: 'Si un membre possède plusieurs rôles listés, seul le multiplicateur le plus élevé est pris en compte.' }
    ],
    check: v => (v.xp_min > v.xp_max ? 'L’XP minimum doit être inférieur ou égal à l’XP maximum.' : null)
  },
  {
    id: 'birthdays', name: '🎂 Anniversaires', group: 'Animation', toggle: 'birthday_enabled',
    desc: 'Annonce le jour J et rôle temporaire. Les membres enregistrent leur date avec /anniversaire.',
    fields: [
      B('birthday_enabled', 'Activer les anniversaires', false),
      CH('birthday_channel_id', 'Salon des annonces', { dep: 'birthday_enabled' }),
      RO('birthday_role_id', 'Rôle porté le jour J', { dep: 'birthday_enabled' }),
      T('birthday_message', 'Message', 500, { dep: 'birthday_enabled', emptyDelete: true, hint: 'Variables : {membre} {serveur}. Vide = message par défaut.' })
    ]
  },
  {
    id: 'tempvoice', name: '🔊 Vocaux temporaires', group: 'Animation', toggle: 'tempvoice_enabled',
    desc: 'Rejoindre « ➕ Créer ton vocal » crée un salon perso. Le salon d’entrée est créé automatiquement en moins d’une minute.',
    fields: [
      B('tempvoice_enabled', 'Activer les vocaux temporaires', false),
      CAT('tempvoice_category_id', 'Catégorie des salons', { dep: 'tempvoice_enabled' }),
      T('tempvoice_name', 'Nom des salons', 90, { dep: 'tempvoice_enabled', emptyDelete: true, hint: '{pseudo} = nom du membre.' }),
      N('tempvoice_limit', 'Places par salon (0 = illimité)', 0, 0, 99, { dep: 'tempvoice_enabled' })
    ]
  },
  {
    id: 'customcommands', name: '🧩 Commandes personnalisées', group: 'Serveur', toggle: 'custom_commands_enabled',
    desc: 'Tes propres commandes /. Une par ligne : nom | réponse. Prises en compte en moins d’une minute (25 maximum).',
    fields: [
      B('custom_commands_enabled', 'Activer les commandes personnalisées', false),
      L('custom_commands_text', 'Commandes', 12000, { dep: 'custom_commands_enabled', emptyDelete: true, hint: 'Exemple : site | Notre site : https://exemple.fr — \\n pour un saut de ligne ; {membre} {serveur} {membres}' })
    ]
  },
  {
    id: 'interserveur', name: '🌐 Interserveur', group: 'Réseau', toggle: 'enabled', store: 'interserveur',
    desc: 'Relie un salon au réseau CoreLab et discute avec d’autres communautés.',
    fields: [
      B('enabled', 'Activer le réseau', false),
      CH('channelId', 'Salon relié', { dep: 'enabled' })
    ]
  },
  {
    id: 'rankup', name: '🏆 Rankup', group: 'Animation', toggle: 'enabled', store: 'rankup',
    desc: 'Des rôles automatiques selon les messages et le temps passé en vocal.',
    fields: [
      B('enabled', 'Activer le Rankup', false),
      S('mode', 'Condition quand un palier demande messages et vocal', 'all', O(['all', 'Les deux'], ['any', 'L’un des deux']), { dep: 'enabled' }),
      CH('channelId', 'Salon d’annonce (optionnel)', { dep: 'enabled' }),
      { key: 'ranks', label: 'Paliers', type: 'ranks', def: [], assign: true, dep: 'enabled', hint: '0 = pas de condition sur ce critère. Les rôles dangereux, gérés par un bot ou au-dessus du bot sont refusés.' }
    ]
  },
  {
    id: 'economy', name: '💰 Économie', group: 'Économie', toggle: 'enabled', store: 'economy',
    desc: 'Monnaie, gains automatiques, boutique de rôles et paramètres de l’économie du serveur.',
    fields: [
      B('enabled', 'Activer l’économie', false),
      T('currencyName', 'Nom de la monnaie', 32, { section: 'Monnaie' }),
      T('currencyEmoji', 'Emoji de la monnaie', 32),
      N('dailyAmount', 'Gain quotidien', 200, 0, 1000000000, { section: 'Récompenses existantes' }),
      D('dailyCooldownMs', 'Délai du daily (heures)', 'heures', 3600000, 24, 1, 168),
      N('workMin', 'Gain minimum du travail', 80, 0, 1000000000),
      N('workMax', 'Gain maximum du travail', 220, 0, 1000000000),
      D('workCooldownMs', 'Délai entre deux travaux (minutes)', 'minutes', 60000, 60, 1, 10080),
      D('fishCooldownMs', 'Délai entre deux pêches (minutes)', 'minutes', 60000, 10, 1, 1440),
      N('goalAmount', 'Objectif de progression du portefeuille', 1000000, 1, 1000000000),
      B('messageEnabled', 'Activer les gains par message', false, { section: 'Gains par message' }),
      N('messageMin', 'Gain minimum par message', 1, 0, 1000000, { dep: 'messageEnabled' }),
      N('messageMax', 'Gain maximum par message', 3, 0, 1000000, { dep: 'messageEnabled' }),
      D('messageCooldownMs', 'Délai entre deux gains (minutes)', 'minutes', 60000, 1, 0, 1440, { dep: 'messageEnabled' }),
      N('messageDailyCap', 'Plafond quotidien par membre', 100, 0, 1000000000, { dep: 'messageEnabled', hint: '0 = aucun gain automatique par message.' }),
      CHS('messageExcludedChannels', 'Salons sans gains', { dep: 'messageEnabled' }),
      B('voiceEnabled', 'Activer les gains en vocal', false, { section: 'Gains en vocal' }),
      N('voiceAmount', 'Gain par intervalle vocal', 5, 0, 1000000, { dep: 'voiceEnabled' }),
      D('voiceIntervalMs', 'Durée de l’intervalle (minutes)', 'minutes', 60000, 5, 1, 1440, { dep: 'voiceEnabled' }),
      N('voiceDailyCap', 'Plafond quotidien par membre', 100, 0, 1000000000, { dep: 'voiceEnabled', hint: '0 = aucun gain automatique en vocal.' }),
      CHS('voiceExcludedChannels', 'Salons sans gains', { dep: 'voiceEnabled' }),
      { key: 'roleShop', label: 'Rôles à acheter', type: 'roleshop', def: [], assign: true, section: 'Boutique de rôles', hint: 'Achat permanent avec le solde du portefeuille. Chaque rôle ne peut être acheté que si le membre ne le possède pas déjà.' },
      N('wheelCost', 'Prix d’un tour de roue', 100, 1, 1000000000, { section: 'Collection' }),
      D('wheelCooldownMs', 'Délai entre deux tours (secondes)', 'secondes', 1000, 15, 0, 86400),
      { key: 'sellRatio', label: 'Rachat des objets (pourcentage)', type: 'percent', def: 50, min: 1, max: 100, hint: 'Part de la valeur d’un objet reversée lors d’une vente à la boutique.' }
    ],
    check: v => {
      if (v.workMin > v.workMax) return 'Le gain minimum du travail doit être inférieur ou égal au maximum.';
      if (v.messageMin > v.messageMax) return 'Le gain minimum par message doit être inférieur ou égal au maximum.';
      return null;
    },
    extra: (guildId, guild) => {
      const api = economyApi();
      if (!api) throw new Error('Économie indisponible');
      return { ranking: api.top(guildId).map(row => ({ ...row, name: guild.members.cache.get(row.userId)?.displayName || row.userId })) };
    }
  },
  {
    id: 'starboard', name: '🌟 Starboard', group: 'Animation', toggle: 'starboard_enabled',
    desc: 'Met en avant les messages qui reçoivent assez d’étoiles.',
    fields: [
      B('starboard_enabled', 'Activer le starboard', false),
      CH('starboard_channel_id', 'Salon du starboard', { dep: 'starboard_enabled' }),
      // Emoji du starboard : tous les emojis Unicode + ceux du serveur. Vide = cœur par défaut du bot.
      { key: 'starboard_emoji_raw', label: 'Emoji du starboard', type: 'emoji', def: '', emptyDelete: true, customFlag: 'starboard_emoji_customized',
        hint: 'L’emoji sur lequel les membres réagissent. Vide = cœur par défaut de CoreLab.', dep: 'starboard_enabled',
        after: (dest, v) => { const c = parseCustomEmoji(v); dest.starboard_emoji_customized = !!v; dest.starboard_emoji_id = c ? c.id : null; if (!v) delete dest.starboard_emoji_raw; } },
      N('starboard_threshold', 'Nombre de réactions requises', 3, 1, 100, { dep: 'starboard_enabled' }),
      S('starboard_content_filter', 'Messages acceptés', 'all', O(['all', 'Tous les messages'], ['media', 'Uniquement les messages avec image / vidéo'], ['text', 'Uniquement les messages texte (sans pièce jointe)']), { dep: 'starboard_enabled', delValue: 'all' }),
      { key: 'starboard_max_age_days', label: 'Âge maximum du message (jours)', type: 'optnumber', min: 1, max: 365, def: '', emptyDelete: true, dep: 'starboard_enabled',
        hint: 'Les messages plus vieux ne peuvent plus entrer dans le starboard. Vide = pas de limite.' },
      CHS('starboard_ignored_channels', 'Salons ignorés', { dep: 'starboard_enabled' }),
      ROS('starboard_ignored_roles', 'Rôles ignorés', { dep: 'starboard_enabled', assign: false, hint: 'Les messages des membres ayant l’un de ces rôles ne montent jamais dans le starboard.' }),
      B('starboard_allow_self_star', 'Compter la réaction de l’auteur', true, { dep: 'starboard_enabled' }),
      B('starboard_ignore_nsfw', 'Ignorer les salons NSFW', false, { dep: 'starboard_enabled' }),
      B('starboard_remove_on_unstar', 'Retirer le message si les réactions repassent sous le seuil', true, { dep: 'starboard_enabled' })
    ]
  },
  {
    id: 'counting', name: '🔢 Comptage', group: 'Animation', toggle: 'counting_enabled',
    desc: 'Jeu de comptage dans un salon.',
    fields: [
      B('counting_enabled', 'Activer le comptage', false),
      CH('counting_channel_id', 'Salon de comptage', { dep: 'counting_enabled' }),
      B('counting_allow_consecutive', 'Autoriser un membre à compter deux fois de suite', false, { dep: 'counting_enabled', section: 'Règles du jeu' }),
      B('counting_delete_wrong', 'Supprimer les mauvais nombres', true, { dep: 'counting_enabled' }),
      B('counting_reset_on_error', 'Remettre à zéro en cas d’erreur', true, { dep: 'counting_enabled' }),
      B('counting_math', 'Accepter les calculs (ex. 2+2, 3*4, 10/2)', false, { dep: 'counting_enabled', hint: 'Le résultat du calcul doit être un nombre entier. Seuls + − × ÷ et les parenthèses sont acceptés.' }),
      B('counting_ignore_text', 'Autoriser la discussion (ignorer les messages qui ne sont pas des nombres)', false, { dep: 'counting_enabled', hint: 'Un message sans nombre n’est ni supprimé ni compté comme une erreur. Un mauvais nombre reste sanctionné.' }),
      ROS('counting_ignored_roles', 'Rôles exclus du comptage', { dep: 'counting_enabled', assign: false, hint: 'Les messages des membres ayant l’un de ces rôles sont ignorés par le jeu.' }),
      B('counting_react_ok', 'Réagir ✅ aux bons nombres', true, { dep: 'counting_enabled', section: 'Réactions et annonces' }),
      B('counting_announce_break', 'Annoncer quand le compte est cassé', true, { dep: 'counting_enabled' }),
      B('counting_celebrate', 'Célébrer les paliers atteints', true, { dep: 'counting_enabled' }),
      N('counting_milestone_every', 'Palier de célébration : tous les X nombres', 0, 0, 100000, { dep: 'counting_celebrate', hint: '0 = paliers par défaut (50, 100, 250, 500, 1000).' })
    ]
  },
  {
    id: 'bump', name: '📣 Rappel de bump', group: 'Animation', toggle: 'bump_enabled',
    desc: 'Rappelle de bumper le serveur et remercie les membres.',
    fields: [
      B('bump_enabled', 'Activer le rappel de bump', false),
      CH('bump_channel_id', 'Salon du rappel', { dep: 'bump_enabled' }),
      { key: 'bump_role_id', label: 'Rôle à mentionner', type: 'role', def: '', dep: 'bump_enabled' },
      ROS('bump_extra_roles', 'Rôles supplémentaires à mentionner', { dep: 'bump_enabled', assign: false }),
      B('bump_mention_last', 'Mentionner aussi le dernier membre qui a bumpé', false, { dep: 'bump_enabled' }),
      B('bump_delete_previous', 'Supprimer l’ancien rappel quand le serveur est bumpé', false, { dep: 'bump_enabled' }),
      T('bump_reminder_title', 'Titre du rappel', 100, { dep: 'bump_enabled', emptyDelete: true, section: 'Message du rappel', hint: 'Vide = titre par défaut.' }),
      L('bump_reminder_message', 'Texte du rappel', 1000, { dep: 'bump_enabled', emptyDelete: true, hint: 'Variables : {role} (rôles mentionnés), {user} (dernier bumpeur), {server}. Vide = texte par défaut.' }),
      N('bump_repeat_after_min', 'Relancer si personne ne bumpe après X minutes (0 = jamais)', 0, 0, 720, { dep: 'bump_enabled', section: 'Relances' }),
      N('bump_repeat_max', 'Nombre maximum de relances', 1, 1, 5, { dep: 'bump_enabled' }),
      B('bump_thanks', 'Remercier après un bump', true, { dep: 'bump_enabled', section: 'Remerciement' }),
      L('bump_thanks_message', 'Texte du remerciement', 500, { dep: 'bump_thanks', emptyDelete: true, hint: 'Variables : {user} et {next} (prochain bump possible). Vide = texte par défaut.' }),
      B('bump_quiet_enabled', 'Ne pas envoyer de rappel pendant des heures calmes', false, { dep: 'bump_enabled', section: 'Heures calmes', hint: 'Le rappel est envoyé dès la fin de la plage.' }),
      TM('bump_quiet_start', 'Début', '23:00', { dep: 'bump_quiet_enabled' }),
      TM('bump_quiet_end', 'Fin', '08:00', { dep: 'bump_quiet_enabled' }),
      TZ('bump_quiet_tz', 'Fuseau horaire', { dep: 'bump_quiet_enabled' })
    ]
  },

  /* ---------- Protection ---------- */
  {
    id: 'automod', name: '🛡️ Anti-spam & anti-scam', group: 'Protection', toggle: null,
    desc: 'Filtres automatiques de messages et de comptes.',
    fields: [
      CH('protection_log_channel_id', 'Salon des logs de protection'),
      B('antispam', 'Anti-spam', false, { section: 'Messages' }),
      B('antieveryone', 'Anti @everyone / @here', false),
      B('anti_link_enabled', 'Anti-liens', false),
      B('anti_phishing', 'Anti-phishing', false),
      B('anti_scam_image', 'Anti-scam par image', false),
      B('anti_scam_ai', 'Anti-scam par IA', false),
      B('anti_token_enabled', 'Anti-token / anti-secret (tokens, clés, webhooks)', false),
      B('dangerous_files_enabled', 'Filtre de fichiers dangereux (.exe, .bat, macros…)', false),
      B('compromised_account_enabled', 'Détection de compte piraté (spam multi-salons)', false),
      B('anti_ghostping_enabled', 'Détection des ghost pings', false),
      S('anti_ghostping_action', 'Sanction des ghost pings', 'none', GHOSTPING_ACTIONS, { dep: 'anti_ghostping_enabled', hint: 'Appliquée à l’auteur d’un message mentionnant quelqu’un puis supprimé par lui-même. Les administrateurs et modérateurs sont ignorés (sauf option « Appliquer l’automodération aussi aux administrateurs »).' }),
      N('anti_ghostping_duration_minutes', 'Durée du timeout ghost ping (minutes)', 10, 1, 40320, { dep: 'anti_ghostping_enabled', hint: 'Utilisée uniquement si la sanction est « Timeout temporaire ».' }),
      B('anti_bot_enabled', 'Anti-bot (refuser les bots non autorisés)', false, { section: 'Comptes' }),
      B('anti_alt_enabled', 'Anti-alt (comptes trop récents)', false),
      N('anti_alt_min_days', 'Âge minimum anti-alt (jours)', 7, 1, 365, { dep: 'anti_alt_enabled' }),
      B('automod_apply_staff', 'Appliquer l’automodération aussi aux administrateurs et modérateurs', false),
      // Page « Automodération » du dashboard (règles, automod intelligent, liens, nouveaux membres, limite)
      { key: 'automod_rules', label: 'Règles', type: 'amrules', def: [], hidden: true },
      { key: 'automod_smart', label: 'Automod intelligent', type: 'amsmart', def: {}, hidden: true },
      { key: 'automod_links', label: 'Filtre de liens', type: 'amlinks', def: {}, hidden: true },
      { key: 'automod_newmembers', label: 'Nouveaux membres', type: 'amnewm', def: {}, hidden: true },
      { key: 'automod_ratelimit', label: 'Limite de publication', type: 'amrate', def: {}, hidden: true },
      { key: 'automod_stats', label: 'Statistiques', type: 'amstats', def: {}, hidden: true }
    ]
  },
  // Tous les filtres de /protect (onglets Protection et Arrivées) dans la section Protection du dashboard.
  // Mêmes clés que le module « automod » ci-dessus : /protect, l'automodération et cette page restent alignés.
  {
    id: 'filters', name: '🚫 Filtres de protection', group: 'Protection', toggle: null,
    desc: 'Tous les filtres de /protect : spam, liens, arnaques, fuites de secrets, fichiers dangereux, comptes suspects, anti-raid, anti-nuke et anti-flood.',
    fields: [
      CH('protection_log_channel_id', 'Salon des logs de protection'),
      B('antispam', 'Anti-spam', false, { section: 'Messages' }),
      B('antieveryone', 'Anti @everyone / @here', false),
      B('anti_link_enabled', 'Anti-liens', false),
      B('anti_ghostping_enabled', 'Détection des ghost pings', false),
      S('anti_ghostping_action', 'Sanction des ghost pings', 'none', GHOSTPING_ACTIONS, { dep: 'anti_ghostping_enabled', hint: 'Appliquée à l’auteur d’un message mentionnant quelqu’un puis supprimé par lui-même. Les administrateurs et modérateurs sont ignorés (sauf option « Appliquer l’automodération aussi aux administrateurs »).' }),
      N('anti_ghostping_duration_minutes', 'Durée du timeout ghost ping (minutes)', 10, 1, 40320, { dep: 'anti_ghostping_enabled', hint: 'Utilisée uniquement si la sanction est « Timeout temporaire ».' }),
      B('anti_phishing', 'Anti-phishing (faux Nitro, faux Steam, domaines imitant Discord)', false, { section: 'Arnaques' }),
      B('anti_scam_image', 'Anti-scam par image (OCR)', false),
      B('anti_scam_ai', 'Anti-scam et modération par IA', false),
      B('anti_token_enabled', 'Anti-token / anti-secret (tokens, clés, webhooks)', false, { section: 'Fuites et attaques' }),
      B('dangerous_files_enabled', 'Filtre de fichiers dangereux (.exe, .bat, macros…)', false),
      B('compromised_account_enabled', 'Détection de compte piraté (spam multi-salons)', false),
      B('anti_bot_enabled', 'Anti-bot (refuser les bots non autorisés)', false, { section: 'Comptes' }),
      B('anti_alt_enabled', 'Anti-alt (comptes trop récents)', false),
      N('anti_alt_min_days', 'Âge minimum anti-alt (jours)', 7, 1, 365, { dep: 'anti_alt_enabled' }),
      N('min_account_age_days', 'Âge minimum du compte pour rejoindre (jours)', 0, 0, 365, { hint: '0 = désactivé. Les comptes plus récents sont expulsés.' }),
      // Anti-raid, Anti-nuke et Anti-flood : mêmes clés que les pages dédiées (#/g/<id>/raid, /antinuke, /ddos)
      B('raidmode_enabled', 'Anti-raid (arrivées massives de membres)', false, { section: 'Anti-raid' }),
      N('raidmode_threshold', 'Arrivées avant déclenchement', 10, 2, 200, { dep: 'raidmode_enabled' }),
      N('raidmode_window_seconds', 'Fenêtre de détection (secondes)', 30, 5, 600, { dep: 'raidmode_enabled' }),
      S('raidmode_action', 'Action', 'kick', ACTIONS, { dep: 'raidmode_enabled' }),
      N('raidmode_duration_minutes', 'Durée de la sanction (minutes)', 15, 1, 10080, { dep: 'raidmode_enabled', hint: 'Pour le timeout.' }),
      B('dm_lock_enabled', 'Verrouiller les MP des membres entrants', false, { dep: 'raidmode_enabled' }),
      B('anti_nuke_enabled', 'Anti-nuke (suppressions massives de salons, rôles et membres)', false, { section: 'Anti-nuke' }),
      N('anti_nuke_threshold', 'Actions tolérées', 3, 1, 50, { dep: 'anti_nuke_enabled' }),
      N('anti_nuke_window_seconds', 'Fenêtre de détection (secondes)', 10, 1, 300, { dep: 'anti_nuke_enabled' }),
      B('anti_perm_escalation_enabled', 'Bloquer l’escalade de permissions', false),
      B('anti_ddos_enabled', 'Anti-flood des salons textuels (vagues de messages)', false, { section: 'Anti-flood' }),
      N('anti_ddos_threshold', 'Messages avant déclenchement', 30, 5, 1000, { dep: 'anti_ddos_enabled' }),
      N('anti_ddos_window_seconds', 'Fenêtre (secondes)', 10, 1, 300, { dep: 'anti_ddos_enabled' }),
      N('anti_ddos_min_users', 'Membres différents minimum', 5, 1, 100, { dep: 'anti_ddos_enabled' }),
      N('anti_ddos_duration_minutes', 'Durée de la protection (minutes)', 10, 1, 1440, { dep: 'anti_ddos_enabled' }),
      S('anti_ddos_action', 'Action', 'slowmode', O(['slowmode', 'Mode lent'], ['lock', 'Verrouiller le salon']), { dep: 'anti_ddos_enabled' }),
      B('anti_ddos_voice_enabled', 'Anti-flood des salons vocaux (vagues de connexions)', false),
      N('anti_ddos_voice_threshold', 'Connexions avant déclenchement', 15, 3, 500, { dep: 'anti_ddos_voice_enabled' }),
      N('anti_ddos_voice_window_seconds', 'Fenêtre vocal (secondes)', 10, 1, 300, { dep: 'anti_ddos_voice_enabled' }),
      N('anti_ddos_voice_min_users', 'Membres différents minimum (vocal)', 6, 1, 100, { dep: 'anti_ddos_voice_enabled' }),
      N('anti_ddos_voice_duration_minutes', 'Durée de la protection vocale (minutes)', 10, 1, 1440, { dep: 'anti_ddos_voice_enabled' }),
      S('anti_ddos_voice_action', 'Action vocal', 'lock', O(['lock', 'Verrouiller le salon'], ['slowmode', 'Mode lent']), { dep: 'anti_ddos_voice_enabled' }),
      B('automod_apply_staff', 'Appliquer aussi aux administrateurs et modérateurs', false, { section: 'Staff' })
    ]
  },
  // Page « CoreLab Security » du dashboard (vue d'ensemble, Anti-Nuke, verrouillage, configuration)
  {
    id: 'security', name: '🛡️ CoreLab Security', group: 'Protection', toggle: null, internal: true,
    desc: 'Centre de sécurité : mode, alertes, Anti-Nuke et verrouillage d’urgence.',
    fields: [
      B('security_enabled', 'Activer CoreLab Security', false),
      S('security_mode', 'Mode', 'monitor', O(['monitor', 'Surveillance'], ['protect', 'Protection'])),
      CH('security_alert_channel', 'Salon des alertes'),
      ROS('security_alert_roles', 'Rôles à mentionner', { assign: false }),
      S('security_alert_min', 'Niveau minimum des alertes', 'medium', O(['low', 'Tous'], ['medium', 'Moyens et plus'], ['high', 'Graves et critiques'])),
      NS('security_retention_days', 'Conservation des incidents (jours)', 90, [30, 60, 90, 180, 365]),
      ROS('security_ignored_roles', 'Rôles ignorés', { assign: false }),
      { key: 'security_antinuke', label: 'Anti-Nuke', type: 'secanti', def: {}, hidden: true },
      { key: 'security_lockdown', label: 'Verrouillage', type: 'seclock', def: {}, hidden: true }
    ]
  },
  {
    id: 'antinuke', name: '☢️ Anti-nuke', group: 'Protection', toggle: 'anti_nuke_enabled',
    desc: 'Bloque les suppressions massives de salons, rôles et membres.',
    fields: [
      B('anti_nuke_enabled', 'Activer l’anti-nuke', false),
      N('anti_nuke_threshold', 'Actions tolérées', 3, 1, 50, { dep: 'anti_nuke_enabled' }),
      N('anti_nuke_window_seconds', 'Fenêtre de détection (secondes)', 10, 1, 300, { dep: 'anti_nuke_enabled' }),
      B('anti_perm_escalation_enabled', 'Bloquer l’escalade de permissions', false)
    ]
  },
  {
    id: 'nukerestore', name: '♻️ Restauration après un nuke', group: 'Protection', toggle: 'nuke_restore_enabled',
    desc: 'Recrée les salons et rôles supprimés, avec leurs permissions.',
    fields: [
      B('nuke_restore_enabled', 'Activer la restauration', false, { hint: 'Seules les suppressions faites après l’activation peuvent être restaurées. Les messages ne sont pas récupérables.' }),
      B('nuke_restore_auto', 'Restaurer automatiquement lors d’un nuke', true, { dep: 'nuke_restore_enabled', hint: 'Se déclenche avec le seuil et la fenêtre de l’Anti-nuke.' }),
      B('nuke_restore_owner', 'Restaurer aussi les suppressions du propriétaire', true, { dep: 'nuke_restore_enabled', hint: 'Désactive-la avant de faire un grand ménage toi-même.' }),
      B('nuke_restore_members', 'Rendre les rôles recréés à leurs membres', true, { dep: 'nuke_restore_enabled' })
    ]
  },
  {
    id: 'raid', name: '🚨 Anti-raid', group: 'Protection', toggle: 'raidmode_enabled',
    desc: 'Détecte les arrivées massives de membres.',
    fields: [
      B('raidmode_enabled', 'Activer le mode anti-raid', false),
      N('raidmode_threshold', 'Arrivées avant déclenchement', 10, 2, 200, { dep: 'raidmode_enabled' }),
      N('raidmode_window_seconds', 'Fenêtre de détection (secondes)', 30, 5, 600, { dep: 'raidmode_enabled' }),
      S('raidmode_action', 'Action', 'kick', ACTIONS, { dep: 'raidmode_enabled' }),
      N('raidmode_duration_minutes', 'Durée de la sanction (minutes)', 15, 1, 10080, { dep: 'raidmode_enabled', hint: 'Pour le timeout.' }),
      B('dm_lock_enabled', 'Verrouiller les MP des membres entrants', false)
    ]
  },
  {
    id: 'ddos', name: '🌊 Anti-flood', group: 'Protection', toggle: null,
    desc: 'Réagit aux vagues de messages et de connexions en vocal.',
    fields: [
      B('anti_ddos_enabled', 'Anti-flood des salons textuels', false, { section: 'Texte' }),
      N('anti_ddos_threshold', 'Messages avant déclenchement', 30, 5, 1000, { dep: 'anti_ddos_enabled' }),
      N('anti_ddos_window_seconds', 'Fenêtre (secondes)', 10, 1, 300, { dep: 'anti_ddos_enabled' }),
      N('anti_ddos_min_users', 'Membres différents minimum', 5, 1, 100, { dep: 'anti_ddos_enabled' }),
      N('anti_ddos_duration_minutes', 'Durée de la protection (minutes)', 10, 1, 1440, { dep: 'anti_ddos_enabled' }),
      S('anti_ddos_action', 'Action', 'slowmode', O(['slowmode', 'Mode lent'], ['lock', 'Verrouiller le salon']), { dep: 'anti_ddos_enabled' }),
      B('anti_ddos_voice_enabled', 'Anti-flood des salons vocaux', false, { section: 'Vocal' }),
      N('anti_ddos_voice_threshold', 'Connexions avant déclenchement', 15, 3, 500, { dep: 'anti_ddos_voice_enabled' }),
      N('anti_ddos_voice_window_seconds', 'Fenêtre (secondes)', 10, 1, 300, { dep: 'anti_ddos_voice_enabled' }),
      N('anti_ddos_voice_min_users', 'Membres différents minimum', 6, 1, 100, { dep: 'anti_ddos_voice_enabled' }),
      N('anti_ddos_voice_duration_minutes', 'Durée de la protection (minutes)', 10, 1, 1440, { dep: 'anti_ddos_voice_enabled' }),
      S('anti_ddos_voice_action', 'Action', 'lock', O(['lock', 'Verrouiller le salon'], ['slowmode', 'Mode lent']), { dep: 'anti_ddos_voice_enabled' })
    ]
  },
  {
    id: 'captcha', name: '🔒 Captcha', group: 'Protection', toggle: 'captcha_enabled',
    desc: 'Vérifie les nouveaux membres avant de leur donner l’accès.',
    fields: [
      B('captcha_enabled', 'Activer le captcha', false),
      CH('captcha_channel_id', 'Salon de vérification', { dep: 'captcha_enabled' }),
      RO('captcha_role_id', 'Rôle donné pendant la vérification', { dep: 'captcha_enabled' }),
      RO('captcha_verified_role_id', 'Rôle donné une fois vérifié', { dep: 'captcha_enabled' }),
      S('captcha_mode', 'Type de captcha', 'code', O(['code', 'Code à recopier'], ['puzzle', 'Puzzle à glisser (Activity Discord)']), { dep: 'captcha_enabled' }),
      S('captcha_difficulty', 'Difficulté du défi', 'standard', O(['easy', 'Facile (4 lettres)'], ['standard', 'Standard (5 caractères)'], ['hard', 'Difficile (7 caractères)']), { dep: 'captcha_enabled' }),
      { key: 'captcha_exempt_roles', label: 'Rôles dispensés de vérification', type: 'roles', def: [], dep: 'captcha_enabled', hint: 'Ces membres n’ont pas de captcha à passer.' },
      N('captcha_timeout_minutes', 'Temps pour répondre (minutes)', 5, 1, 120, { dep: 'captcha_enabled' }),
      N('captcha_max_attempts', 'Essais autorisés', 3, 1, 20, { dep: 'captcha_enabled' }),
      B('captcha_kick_on_fail', 'Expulser en cas d’échec', true, { dep: 'captcha_enabled' })
    ]
  },
  {
    id: 'nightmode', name: '🌙 Mode nuit', group: 'Protection', toggle: 'night_enabled',
    desc: 'Renforce automatiquement la protection pendant les horaires de nuit.',
    fields: [
      B('night_enabled', 'Activer le mode nuit', false),
      TM('night_start', 'Début', '00:00'),
      TM('night_end', 'Fin', '08:00'),
      TZ('night_tz', 'Fuseau horaire'),
      DY('night_days', 'Nuits concernées'),
      B('night_slowmode', 'Mode lent', false),
      NS('night_slowmode_delay', 'Délai entre deux messages (secondes)', 10, [5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]),
      CHS('night_slowmode_channels', 'Salons'),
      B('night_block_links', 'Liens des nouveaux membres', false),
      B('night_block_media', 'Images et fichiers des nouveaux membres', false),
      N('night_new_days', 'Un membre est « nouveau » s’il est arrivé il y a moins de (jours)', 7, 1, 90),
      B('night_block_invites', 'Invitations vers d’autres serveurs', false),
      B('night_pause_invites', 'Suspendre les arrivées', false),
      B('night_antiraid', 'Anti-raid renforcé', false),
      CH('night_announce_channel', 'Annoncer le début et la fin dans'),
      ROS('night_exempt_roles', 'Rôles jamais concernés', { assign: false }),
      TZ('night_schedule_tz', 'Fuseau horaire des horaires de salons'),
      { key: 'night_schedules', label: 'Horaires des salons', type: 'schedules', def: [] }
    ],
    check(v) {
      if (v.night_start === v.night_end && v.night_enabled) return 'le début et la fin de la nuit doivent être différents';
      return null;
    }
  },
  {
    id: 'netalerts', name: '🌐 Alertes réseau', group: 'Protection', toggle: 'net_receive_alerts',
    desc: 'Alertes partagées entre serveurs sur les comptes et menaces connus.',
    fields: [
      B('net_share_bans', 'Partager mes bans', false),
      B('net_receive_alerts', 'Recevoir les alertes', false)
    ],
    extra: guildId => ({ stats: sec.networkStats(guildId) })
  },
  {
    id: 'sensperms', name: '🔑 Permissions sensibles', group: 'Protection', toggle: 'perm_alerts_enabled',
    desc: 'Surveille les permissions dangereuses données à des rôles ou des membres.',
    fields: [
      B('perm_alerts_enabled', 'Alertes de permissions', false),
      { key: 'perm_watched', label: 'Permissions surveillées', type: 'perms', def: sec.PERM_DEF },
      NS('perm_autorevert', 'Annulation automatique (minutes, 0 = jamais)', 0, [0, 5, 10, 30, 60]),
      B('perm_bots', 'Bots ajoutés', true),
      B('perm_ignore_owner', 'Ignorer le propriétaire', true),
      { key: 'perm_trusted', label: 'Membres de confiance', type: 'members', def: [] }
    ],
    extra: guildId => ({ alerts: sec.recentPermAlerts(guildId, 10) })
  },
  {
    id: 'honeypot', name: '🍯 HoneyPot', group: 'Protection', toggle: 'honeypot_enabled',
    desc: 'Génère le salon piège et son avertissement, puis configure les sanctions, les images, la couleur, le salon de revue, le rôle ignoré et les logs.',
    fields: [
      B('honeypot_enabled', 'Activer le HoneyPot', false),
      CH('honeypot_channel_id', 'Salon piège', { dep: 'honeypot_enabled' }),
      CH('honeypot_review_channel_id', 'Salon de revue du staff', { dep: 'honeypot_enabled', hint: 'Si défini, le membre reçoit un timeout de 24 h et le staff choisit ensuite de le bannir ou non.' }),
      { key: 'honeypot_ignored_role_id', label: 'Rôle ignoré par le HoneyPot', type: 'role', def: '', dep: 'honeypot_enabled' },
      CH('infraction_channel_id', 'Salon des infractions', { section: 'Sanctions par défaut' }),
      S('infraction_default_action', 'Action par défaut', 'timeout', HONEYPOT_ACTIONS, { hint: 'Utilisée par le HoneyPot si aucun salon de revue staff n’est configuré.' }),
      N('infraction_default_duration_minutes', 'Durée par défaut (minutes)', 1440, 1, 40320, { hint: 'Utilisée uniquement si l’action par défaut est « Timeout ».' }),
      T('infraction_default_reason', 'Raison par défaut', 500, { emptyDelete: true, hint: 'Vide = aucune raison pré-remplie.' }),
      S('honeypot_lang', 'Langue du message du salon piège', 'fr', O(['fr', 'Français'], ['en', 'English']), { section: 'HoneyPot' }),
      { key: 'honeypot_color', label: 'Couleur du composant V2', type: 'color', def: '#393a41', premium: true, section: 'Apparence du message', hint: 'Couleur de la bordure du message. Enregistre, puis clique sur « Régénérer le message » pour l’appliquer.' }
    ]
  },
  {
    id: 'auth', name: '🪪 Vérification des comptes', group: 'Protection', toggle: 'auth_enabled',
    desc: 'Contrôle manuel des nouveaux comptes suspects.',
    fields: [
      B('auth_enabled', 'Activer la vérification', false),
      RO('auth_pending_role_id', 'Rôle en attente de validation', { dep: 'auth_enabled' }),
      CH('auth_review_channel_id', 'Salon de validation par le staff', { dep: 'auth_enabled' }),
      B('auth_double_detection_enabled', 'Détection des doubles comptes', true, { dep: 'auth_enabled' })
    ]
  },
  {
    id: 'transparency', name: '🔍 Signalements & transparence', group: 'Protection', toggle: null,
    desc: 'Signalements des membres et journal public des sanctions.',
    fields: [
      B('signalement_enabled', 'Activer les signalements', false),
      CH('signalement_channel_id', 'Salon des signalements', { dep: 'signalement_enabled' }),
      B('transparence_enabled', 'Activer le journal de transparence', false),
      CH('transparence_channel_id', 'Salon de transparence', { dep: 'transparence_enabled' })
    ]
  },

  /* ---------- Serveur ---------- */
  {
    id: 'rules', name: '📜 Règlement', group: 'Serveur', toggle: null,
    desc: 'Personnalise le titre, le texte, la couleur et le délai avec un aperçu en direct. Les réglages s’appliquent immédiatement au message publié, ou à la prochaine publication avec /reglement.',
    fields: [
      CH('rules_channel_id', 'Salon du règlement', { hint: 'Normalement défini par /reglement.' }),
      T('rules_title', 'Titre du règlement', 256, { emptyDelete: true, hint: 'Vide = « 📜 Règlement du serveur ».' }),
      { key: 'rules_color', label: 'Couleur du règlement', type: 'color', def: '#393a41' },
      N('rules_accept_delay', 'Délai avant de pouvoir accepter (secondes)', 0, 0, 3600, { hint: '0 = acceptation immédiate.' })
    ]
  },
  {
    id: 'tickets', name: '🎫 Tickets', group: 'Serveur', toggle: null,
    desc: 'Crée et personnalise les panneaux de tickets : message, motifs, accès, questions, équipe, transcriptions et logs.',
    fields: [
      CH('ticket_channel_id', 'Salon des logs de tickets'),
      CH('ticket_panel_channel_id', 'Salon du panel de tickets')
    ]
  },
  {
    id: 'partenariat', name: '🤝 Partenariats auto', group: 'Serveur', toggle: null,
    desc: 'Message envoyé automatiquement quand un partenariat est enregistré.',
    fields: [
      CH('partenariatAuto.salonId', 'Salon du message', { hint: 'Vide = désactivé.' }),
      RO('partenariatAuto.roleId', 'Rôle donné au partenaire'),
      T('partenariatAuto.titre', 'Titre du message', 256, { emptyDelete: true }),
      L('partenariatAuto.description', 'Texte du message', 1500, { emptyDelete: true })
    ]
  },
  {
    id: 'autoresponses', name: '💬 Réponses automatiques', group: 'Serveur', toggle: 'autoresponse_enabled',
    desc: 'Choisis les mots ou phrases déclencheurs, la réponse envoyée, les salons autorisés et les rôles concernés.',
    fields: [
      B('autoresponse_enabled', 'Activer les réponses automatiques', true)
    ]
  },
  {
    id: 'flamme', name: '🔥 Flamme', group: 'Serveur', toggle: 'flamme_gains_enabled',
    desc: 'La flamme de chaque membre, à nourrir avec /flamme. Elle le suit sur tous les serveurs.',
    fields: [
      B('flamme_gains_enabled', 'Activer les gains de pièces', true),
      B('flamme_sparks_enabled', 'Étincelles sauvages dans les salons', false),
      B('flamme_duels_enabled', 'Autoriser les duels', true),
      CH('flamme_announcement_channel_id', 'Salon des annonces d’évolution'),
      N('flamme_message_coins', 'Pièces gagnées par message', 2, 0, 1000, { section: 'Gains par message' }),
      D('flamme_message_cooldown_ms', 'Délai entre deux gains (minutes)', 'minutes', 60000, 1, 0, 1440),
      N('flamme_message_daily_cap', 'Plafond quotidien par membre', 40, 0, 100000),
      N('flamme_voice_coins', 'Pièces gagnées par intervalle vocal', 5, 0, 1000, { section: 'Gains en vocal' }),
      D('flamme_voice_interval_ms', 'Durée de l’intervalle vocal (minutes)', 'minutes', 60000, 5, 1, 1440),
      N('flamme_voice_daily_cap', 'Plafond quotidien par membre', 50, 0, 100000),
      CHS('flamme_excluded_channels', 'Salons sans gain')
    ]
  },
  {
    id: 'ai', name: '🤖 Assistant IA', group: 'Serveur', toggle: null,
    desc: 'L’assistant IA CoreLab. Le salon et la catégorie se créent avec /config-ia.',
    fields: [
      B('ia_enabled', 'Activer l’assistant IA', false, { hint: 'Sans salon IA enregistré (/config-ia), l’assistant ne répondra pas.' }),
      B('ia_mention_enabled', 'Répondre quand on écrit « corelab »', true, { hint: 'Si un membre écrit le mot « corelab » dans n’importe quel salon, CoreLab lui répond comme ChatGPT. Fonctionne sans /config-ia.' }),
      CH('ia_channel_id', 'Salon de l’assistant', { dep: 'ia_enabled' }),
      CAT('ia_category_id', 'Catégorie de l’assistant', { dep: 'ia_enabled' })
    ]
  },
  {
    id: 'ai_media', name: '♿ Accessibilité IA', group: 'Accessibilité', toggle: null,
    desc: 'Transcription des messages vocaux et description des images par IA.',
    fields: [
      B('ai_media.voice', 'Transcrire les messages vocaux', false),
      B('ai_media.images', 'Décrire les images (réaction 🖼️)', false)
    ]
  },
  {
    id: 'serverstats', name: '📊 Statistiques du serveur', group: 'Serveur', toggle: 'serverstats_enabled',
    desc: 'Salons vocaux compteurs mis à jour toutes les 10 minutes. Les compteurs se créent avec /bot-stats.',
    fields: [
      B('serverstats_enabled', 'Activer les compteurs', false),
      CAT('serverstats_category_id', 'Catégorie des compteurs', { dep: 'serverstats_enabled' })
    ]
  },
  {
    id: 'stafftools', name: '🛠️ Outils staff', group: 'Serveur', toggle: 'stafftools_enabled',
    desc: 'Votes du staff (délai, minimum de votants) et alerte quand aucun membre du staff n’est actif.',
    extra: guildId => require('../commands/staffVote').dashboardData(guildId),
    fields: [
      B('stafftools_enabled', 'Activer le module', false),
      CH('stafftools_vote_channel', 'Salon privé du vote', { dep: 'stafftools_enabled', hint: 'Le vote est publié dans ce salon. Vérifie que @everyone ne peut pas le voir ; les membres avec des permissions de modération pourront voter.' }),
      S('stafftools_vote_hours', 'Délai du vote', '24', O(['6', '6 heures'], ['12', '12 heures'], ['24', '24 heures'], ['48', '48 heures'], ['72', '72 heures']), { dep: 'stafftools_enabled' }),
      N('stafftools_vote_min', 'Minimum de votants', 3, 1, 50, { dep: 'stafftools_enabled', hint: 'Sans ce nombre de votes à la fin du délai, le vote est rejeté.' }),
      B('stafftools_gap_alert', 'Alerter quand aucun staff n’est actif', false, { hint: 'Une alerte est envoyée quand aucun membre du staff n’a été actif pendant la durée choisie.' }),
      S('stafftools_gap_hours', 'Durée sans staff avant l’alerte', '4', O(['2', '2 heures'], ['4', '4 heures'], ['6', '6 heures'], ['8', '8 heures']), { dep: 'stafftools_gap_alert' }),
      CH('stafftools_gap_channel', 'Salon d’alerte', { dep: 'stafftools_gap_alert' })
    ]
  },

  /* ---------- Modules internes (pages Modération du dashboard ; absents de la liste des modules) ---------- */
  {
    id: 'pending', name: 'À traiter', group: 'Modération', toggle: null, internal: true,
    desc: 'Délai des conversations sans réponse et récap quotidien du staff.',
    fields: [
      N('pending_unanswered_hours', 'Conversation sans réponse après (heures)', 4, 1, 72),
      B('pending_recap_enabled', 'Récap quotidien', false),
      CH('pending_recap_channel', 'Salon du staff', { dep: 'pending_recap_enabled' }),
      { key: 'pending_recap_time', label: 'Heure d’envoi', type: 'time', def: '09:00', dep: 'pending_recap_enabled' }
    ]
  },
  {
    id: 'discipline', name: 'Sanctions', group: 'Modération', toggle: null, internal: true,
    desc: 'Paliers de sanctions, strikes, quarantaine, validation et contestations.',
    fields: [
      { key: 'discipline_tiers', label: 'Paliers de sanctions', type: 'tiers', def: [] },
      N('discipline_strike_expiry_days', 'Durée de vie d’un strike (jours)', 0, 0, 365),
      B('discipline_strike_dm', 'Prévenir le membre en message privé', true),
      B('discipline_quarantine_enabled', 'Activer la quarantaine', false),
      RO('discipline_quarantine_role', 'Rôle de quarantaine', { dep: 'discipline_quarantine_enabled' }),
      B('discipline_validation_enabled', 'Faire valider les sanctions lourdes', false),
      CH('discipline_validation_channel', 'Salon de validation', { dep: 'discipline_validation_enabled' }),
      B('discipline_appeals_enabled', 'Autoriser les contestations', false),
      CH('discipline_appeals_channel', 'Salon des contestations', { dep: 'discipline_appeals_enabled' }),
      N('discipline_appeals_days', 'Délai pour contester (jours)', 7, 1, 90, { dep: 'discipline_appeals_enabled' })
    ]
  }
];
MODULES.splice(MODULES.findIndex(m => m.id === 'welcome') + 1, 0, cardModule('welcome'), cardModule('goodbye'));

/* ============================================================ */

const sessions = new Map(); // (conservé pour les tests) token -> { user, guilds, exp }
const SESSION_MS = 30 * 24 * 3600 * 1000; // 30 jours

/* Session « sans état » : le jeton contient lui-même la session, signé en HMAC.
   Elle survit donc aux redémarrages / mises en veille de Render. */
function signerSession(data, secret) {
  const body = Buffer.from(JSON.stringify(data)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function lireSession(tok, secret) {
  if (!tok || !secret || tok.length > 12000) return null;
  const [body, sig] = tok.split('.');
  if (!body || !sig) return null;
  const attendu = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(attendu);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const d = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return d && d.exp > Date.now() ? d : null;
  } catch { return null; }
}
const states = new Map();   // state -> timestamp
setInterval(() => {
  const now = Date.now();
  for (const [k, s] of sessions) if (s.exp < now) sessions.delete(k);
  for (const [k, s] of states) {
    const timestamp = typeof s === 'number' ? s : s?.timestamp;
    if (timestamp && now - timestamp > 600000) states.delete(k);
  }
}, 300000).unref();

const hasAccess = (perms, owner) => {
  if (owner) return true;
  try { const p = BigInt(perms || '0'); return (p & ADMIN) === ADMIN || (p & MANAGE_GUILD) === MANAGE_GUILD; }
  catch { return false; }
};
function dashboardPageList() {
  const pages = [
    { id: 'overview', name: 'Vue d’ensemble' }, { id: 'commands', name: 'Commandes' },
    { id: 'announcements', name: 'Annonces' }, { id: 'embeds', name: 'Messages' }, { id: 'dm', name: 'Messages privés' }, { id: 'roles', name: 'Rôles' }, { id: 'social', name: 'Alertes réseaux' },
    { id: 'giveaways', name: 'Giveaways' },
    { id: 'community', name: 'Hall of Fame & votes' },
    { id: 'invites', name: 'Invitations' },
    { id: 'bot-profile', name: 'Profil du bot' }
  ];
  for (const mod of MODULES) if (!pages.some(page => page.id === mod.id)) pages.push({ id: mod.id, name: mod.name });
  return pages;
}
function dashboardRules(guildId) {
  const value = obtenirConfigGuilde(guildId).dashboard_access;
  return value && typeof value === 'object' && Array.isArray(value.roles) ? value.roles : [];
}
function managerAccess(guild, member) {
  return !!member && (String(guild.ownerId) === String(member.id) || member.permissions.has(PermissionFlagsBits.Administrator) || member.permissions.has(PermissionFlagsBits.ManageGuild));
}
function roleDashboardAccess(guildId, member) {
  const roles = dashboardRules(guildId).filter(rule => member.roles.cache.has(String(rule.roleId)));
  const viewPages = new Set(), editPages = new Set();
  for (const rule of roles) {
    for (const page of Array.isArray(rule.viewPages) ? rule.viewPages : []) viewPages.add(String(page));
    for (const page of Array.isArray(rule.editPages) ? rule.editPages : []) {
      viewPages.add(String(page));
      editPages.add(String(page));
    }
  }
  return { viewPages: [...viewPages], editPages: [...editPages] };
}
async function dashboardMemberAccess(client, guildId, userId) {
  const guild = client.guilds.cache.get(String(guildId));
  if (!guild) return null;
  const member = guild.members.cache.get(String(userId)) || await guild.members.fetch(String(userId)).catch(() => null);
  if (!member) return null;
  if (managerAccess(guild, member)) return { guild, member, manager: true, viewPages: ['*'], editPages: ['*'] };
  const access = roleDashboardAccess(guildId, member);
  return access.viewPages.length ? { guild, member, manager: false, ...access } : null;
}
function canAccessDashboardPage(access, pageId, write = false) {
  if (!access) return false;
  if (access.manager) return true;
  if (pageId === '__any__') return access.viewPages.length > 0;
  if (pageId === 'history') return access.viewPages.length > 0;
  if (['access', 'backup'].includes(pageId)) return false;
  const pages = write ? access.editPages : access.viewPages;
  return pages.includes(pageId);
}
function dashboardApiPage(pathname) {
  const match = pathname.match(/^\/api\/guilds\/\d+(?:\/(.*))?$/);
  if (!match) return null;
  const suffix = match[1] || '';
  if (!suffix) return '__any__';
  const mod = suffix.match(/^modules\/(\w+)$/);
  if (mod) return mod[1];
  if (suffix === 'mod/staff') return 'stafftools';
  if (['bot-profile', 'bot-profile/avatar', 'bot-profile/banner'].includes(suffix)) return 'bot-profile';
  if (suffix === 'commands') return 'commands';
  if (['meta', 'members'].includes(suffix)) return '__any__';
  if (['activity', 'health'].includes(suffix)) return 'overview';
  if (suffix === 'access') return 'access';
  if (suffix === 'history' || suffix.startsWith('history/')) return 'history';
  if (suffix.startsWith('config-backup')) return 'backup';
  const first = suffix.split('/')[0];
  const aliases = {
    'ticket-settings': 'tickets', transcripts: 'tickets', transcript: 'tickets',
    reports: 'discipline', 'quarantine-setup': 'discipline', mod: 'discipline',
    announcements: 'announcements', embeds: 'embeds', messages: 'embeds', dm: 'dm', roles: 'roles', giveaways: 'giveaways',
    community: 'community', notifs: 'social', radar: 'security', 'honeypot-media': 'honeypot', 'welcome-logo': 'welcome', 'cmd-image': 'customcommands',
    audit: 'logs', staff: 'stafftools', absences: 'stafftools', invites: 'invites'
  };
  if (aliases[first]) return aliases[first];
  return MODULES.some(item => item.id === first) ? first : null;
}
/* Jetons OAuth Discord, chiffrés (AES-256-GCM, clé dérivée du secret) et gardés dans un fichier persistant.
   Ils servent à relire la liste des serveurs d'une personne à la demande (bouton « Actualiser » du dashboard) :
   serveur créé ou rejoint après la connexion, même si CoreLab n'y est pas encore, sans devoir se reconnecter. */
const { fichierPersistant } = require('./persistentPath');
const TOKENS_FILE = fichierPersistant('src/data/dash_tokens.json');
let dashTokens = null, dashTokensTimer = null;
const refreshLast = new Map(); // userId -> horodatage de la dernière actualisation (anti-spam)
const tkKey = secret => crypto.createHash('sha256').update('dash-tokens:' + secret).digest();
function tkSeal(obj, secret) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', tkKey(secret), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
function tkOpen(str, secret) {
  try {
    const b = Buffer.from(String(str), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', tkKey(secret), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  } catch { return null; }
}
function tkLoad() {
  if (dashTokens) return dashTokens;
  try { dashTokens = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8')); } catch { dashTokens = {}; }
  return dashTokens;
}
function tkSave() {
  clearTimeout(dashTokensTimer);
  dashTokensTimer = setTimeout(() => {
    try { fs.mkdirSync(path.dirname(TOKENS_FILE), { recursive: true }); fs.writeFileSync(TOKENS_FILE, JSON.stringify(dashTokens || {})); }
    catch (e) { console.error('[WebDashboard] jetons non enregistrés :', e.message); }
  }, 500);
  if (dashTokensTimer.unref) dashTokensTimer.unref();
}
function tkStore(uid, tk, secret) {
  if (!uid || !tk || !tk.access_token || !tk.refresh_token) return;
  tkLoad()[String(uid)] = tkSeal({ a: tk.access_token, r: tk.refresh_token, e: Date.now() + (Number(tk.expires_in) || 604800) * 1000 - 60000 }, secret);
  tkSave();
}
/* Relit les serveurs de la personne chez Discord. Renvoie null s'il faut se reconnecter (aucun jeton ou jeton révoqué). */
async function rafraichirGuildes(uid, secret, clientId) {
  const all = tkLoad(), st = all[uid] && tkOpen(all[uid], secret);
  if (!st) return null;
  let access = st.a;
  if (Date.now() >= st.e) {
    const r = await fetch(`${DISCORD}/oauth2/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: secret, grant_type: 'refresh_token', refresh_token: st.r })
    });
    const tk = await r.json().catch(() => ({}));
    if (!tk.access_token) {
      if (r.status === 400 || r.status === 401) { delete all[uid]; tkSave(); return null; }
      throw new Error('renouvellement du jeton impossible (' + r.status + ')');
    }
    tkStore(uid, tk, secret);
    access = tk.access_token;
  }
  const r = await fetch(`${DISCORD}/users/@me/guilds`, { headers: { Authorization: `Bearer ${access}` } });
  if (r.status === 401) { delete all[uid]; tkSave(); return null; }
  const guilds = await r.json().catch(() => null);
  if (!Array.isArray(guilds)) throw new Error('liste des serveurs illisible (' + r.status + ')');
  return guilds.filter(g => hasAccess(g.permissions, g.owner)).slice(0, 100)
    .map(g => ({ id: g.id, name: String(g.name || '').slice(0, 60), icon: g.icon }));
}
/* Serveurs où CoreLab est présent et où la personne a un accès de gestion ou un rôle dashboard autorisé. */
const extraGuilds = new Map();   // userId -> { n, ts, list }
const noAccess = new Map();      // "userId:guildId" -> date du dernier refus
async function guildsSupplementaires(client, sess) {
  const uid = String(sess.user?.id || '');
  if (!uid) return [];
  const n = client.guilds.cache.size;
  const c = extraGuilds.get(uid);
  if (c && c.n === n && Date.now() - c.ts < 60000) return c.list;
  if (noAccess.size > 5000) noAccess.clear();
  const known = new Set(sess.guilds.map(g => g.id));
  const found = [], todo = [];
  for (const g of client.guilds.cache.values()) {
    if (known.has(g.id)) continue;
    if (String(g.ownerId) === uid) { found.push(g); continue; }
    const m = g.members.cache.get(uid);
    if (m) { if (managerAccess(g, m) || roleDashboardAccess(g.id, m).viewPages.length) found.push(g); continue; }
    const t = noAccess.get(`${uid}:${g.id}`);
    if (t && Date.now() - t < 600000) continue;
    todo.push(g);
  }
  for (let i = 0; i < todo.length && i < 300; i += 10) {
    await Promise.all(todo.slice(i, i + 10).map(async g => {
      const m = await g.members.fetch(uid).catch(() => null);
      if (m && (managerAccess(g, m) || roleDashboardAccess(g.id, m).viewPages.length)) found.push(g);
      else noAccess.set(`${uid}:${g.id}`, Date.now());
    }));
  }
  const list = found.map(g => ({ id: g.id, name: String(g.name || '').slice(0, 60), icon: g.icon }));
  extraGuilds.set(uid, { n, ts: Date.now(), list });
  return list;
}
const publicField = f => ({ key: f.key, label: f.label, type: f.type, hint: f.hint, min: f.min, max: f.max, options: f.options, section: f.section, dep: f.dep, premium: !!f.premium, assign: !!f.assign, unit: f.unit, scale: f.scale, step: f.step });

const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
const setPath = (o, p, v) => {
  const ks = p.split('.'); let c = o;
  for (let i = 0; i < ks.length - 1; i++) { if (c[ks[i]] == null || typeof c[ks[i]] !== 'object') c[ks[i]] = {}; c = c[ks[i]]; }
  c[ks[ks.length - 1]] = v;
};
const delPath = (o, p) => {
  const ks = p.split('.'); let c = o;
  for (let i = 0; i < ks.length - 1; i++) { c = c?.[ks[i]]; if (c == null) return; }
  delete c[ks[ks.length - 1]];
};

function readRaw(req, limit) {
  return new Promise((ok, ko) => {
    const parts = []; let n = 0;
    req.on('data', c => { const b = Buffer.isBuffer(c) ? c : Buffer.from(c); n += b.length; if (n > limit) { ko(new Error('trop gros')); req.destroy(); return; } parts.push(b); });
    req.on('end', () => ok(Buffer.concat(parts)));
    req.on('error', ko);
  });
}
// Reconnaît le type réel de l'image (on ne se fie pas au Content-Type envoyé)
function sniffImage(b) {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function readBody(req, limit = 60000) {
  return new Promise((ok, ko) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > limit) { ko(new Error('trop gros')); req.destroy(); } });
    req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { ko(e); } });
    req.on('error', ko);
  });
}

/* ---------- Accès aux données (config du bot, Rankup ou Économie) ---------- */
function rankupApi() { try { return require('../commands/rankup').dashboard || null; } catch { return null; } }
function interserveurApi() { try { return require('../commands/interserveur').dashboard || null; } catch { return null; } }
function economyApi() { try { return require('../commands/economy').dashboard || null; } catch { return null; } }
function source(mod, guildId) {
  if (mod.store === 'interserveur') {
    const api = interserveurApi();
    const v = api ? api.cfgOf(guildId, false) : null;
    return { enabled: v ? v.enabled !== false : false, channelId: v?.channelId || null, blocked: v?.blocked || [] };
  }
  if (mod.store === 'rankup') {
    const api = rankupApi();
    return api.cfgOf(guildId, false) || { enabled: false, mode: 'all', channelId: null, ranks: [] };
  }
  if (mod.store === 'economy') {
    const api = economyApi();
    if (!api) throw new Error('Économie indisponible');
    return api.settingsOf(guildId);
  }
  return obtenirConfigGuilde(guildId);
}
function commit(mod, guildId) {
  if (mod.store === 'interserveur') {
    const api = interserveurApi();
    if (!api) throw new Error('Interserveur indisponible');
    return api.save();
  }
  if (mod.store === 'rankup') {
    const api = rankupApi();
    if (!api) throw new Error('Rankup indisponible');
    api.cfgOf(guildId, true); // crée l'entrée si besoin
    return api.save();
  }
  if (mod.store === 'economy') {
    const api = economyApi();
    if (!api) throw new Error('Économie indisponible');
    return api.save();
  }
  return persister('configuration');
}
function target(mod, guildId) {
  if (mod.store === 'interserveur') {
    const api = interserveurApi();
    if (!api) throw new Error('Interserveur indisponible');
    return api.cfgOf(guildId, true);
  }
  if (mod.store === 'rankup') {
    const api = rankupApi();
    if (!api) throw new Error('Rankup indisponible');
    return api.cfgOf(guildId, true);
  }
  if (mod.store === 'economy') {
    const api = economyApi();
    if (!api) throw new Error('Économie indisponible');
    return api.settingsOf(guildId);
  }
  return obtenirConfigGuilde(guildId);
}

function dashboardHistoryOf(guildId) {
  const cfg = obtenirConfigGuilde(guildId);
  if (!Array.isArray(cfg.dashboard_history)) cfg.dashboard_history = [];
  return cfg.dashboard_history;
}
function recordDashboardHistory(guildId, actor, kind, pageId, before, after, action = 'update') {
  if (JSON.stringify(before) === JSON.stringify(after)) return null;
  const beforeObj = before && typeof before === 'object' && !Array.isArray(before) ? before : {};
  const afterObj = after && typeof after === 'object' && !Array.isArray(after) ? after : {};
  const keys = [...new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)])];
  const changed = keys.filter(key => JSON.stringify(beforeObj[key]) !== JSON.stringify(afterObj[key]));
  const module = MODULES.find(item => item.id === pageId);
  const labels = changed.map(key => module?.fields.find(field => field.key === key)?.label || key).slice(0, 20);
  const entry = {
    id: crypto.randomBytes(10).toString('hex'),
    at: new Date().toISOString(),
    actorId: String(actor?.id || ''),
    actorName: String(actor?.username || actor?.global_name || 'Utilisateur').slice(0, 100),
    kind, pageId, action, changedKeys: changed, labels, before, after
  };
  const history = dashboardHistoryOf(guildId);
  history.unshift(entry);
  if (history.length > 100) history.length = 100;
  persister('configuration');
  return entry;
}
function validateDashboardAccess(guild, roles) {
  if (!Array.isArray(roles) || roles.length > 25) return { error: '25 rôles maximum.' };
  const pageIds = new Set(dashboardPageList().map(page => page.id));
  const seen = new Set(), output = [];
  for (const raw of roles) {
    const roleId = String(raw?.roleId || '');
    const role = guild.roles.cache.get(roleId);
    if (!role || role.id === guild.id) return { error: 'Un rôle configuré est introuvable.' };
    if (seen.has(roleId)) return { error: 'Un rôle ne peut apparaître qu’une fois.' };
    seen.add(roleId);
    const viewPages = Array.isArray(raw.viewPages) ? raw.viewPages.map(String) : [];
    const editPages = Array.isArray(raw.editPages) ? raw.editPages.map(String) : [];
    if (viewPages.length > pageIds.size || editPages.length > pageIds.size) return { error: 'Trop de pages pour un rôle.' };
    if ([...viewPages, ...editPages].some(page => !pageIds.has(page))) return { error: 'Une page configurée est inconnue.' };
    const view = [...new Set([...viewPages, ...editPages])];
    output.push({ roleId, viewPages: view, editPages: [...new Set(editPages)] });
  }
  return { roles: output };
}
function dashboardAccessValues(guild) {
  return dashboardRules(guild.id).map(rule => ({
    roleId: String(rule.roleId),
    roleName: guild.roles.cache.get(String(rule.roleId))?.name || 'Rôle supprimé',
    viewPages: Array.isArray(rule.viewPages) ? rule.viewPages : [],
    editPages: Array.isArray(rule.editPages) ? rule.editPages : []
  }));
}
function exportDashboardConfig(client, guild) {
  const modules = {};
  for (const mod of MODULES.filter(item => !item.internal)) {
    const values = readValues(mod, guild.id);
    modules[mod.id] = Object.fromEntries(mod.fields.filter(field => !field.hidden).map(field => [field.key, values[field.key]]));
  }
  const customization = require('./commandCustomization');
  const commands = Object.fromEntries(customization.listCommands(client, guild.id).filter(item => item.canToggle)
    .map(item => [item.path, { enabled: item.enabled, roleIds: item.roleIds || [], channelIds: item.channelIds || [] }]));
  return {
    format: 'corelab-dashboard-config',
    version: 1,
    source: {
      guildId: guild.id,
      guildName: guild.name,
      roles: guild.roles.cache.filter(role => role.id !== guild.id).map(role => ({ id: role.id, name: role.name })),
      channels: guild.channels.cache.map(channel => ({ id: channel.id, name: channel.name, type: channel.type }))
    },
    modules,
    commands,
    access: dashboardRules(guild.id)
  };
}
function remapResourceId(id, sourceResources, targetCollection, kind, warnings) {
  if (!id) return '';
  const source = (sourceResources || []).find(item => String(item.id) === String(id));
  if (targetCollection.has(String(id))) return String(id);
  if (!source) { warnings.push(`Référence ${kind} inconnue (${id}).`); return ''; }
  const matches = [...targetCollection.values()].filter(item =>
    item.name.toLocaleLowerCase() === String(source.name || '').toLocaleLowerCase() &&
    (kind !== 'salon' || source.type === undefined || item.type === source.type));
  if (matches.length === 1) return matches[0].id;
  warnings.push(matches.length ? `Référence ${kind} ambiguë : ${source.name}.` : `Référence ${kind} non trouvée : ${source.name}.`);
  return '';
}
function remapDashboardValue(field, value, resources, guild, warnings) {
  const roleId = id => remapResourceId(id, resources?.roles, guild.roles.cache, 'rôle', warnings);
  const channelId = id => remapResourceId(id, resources?.channels, guild.channels.cache, 'salon', warnings);
  if (field.type === 'role') return value ? roleId(value) : '';
  if (field.type === 'channel' || field.type === 'category') return value ? channelId(value) : '';
  if (field.type === 'roles') return Array.isArray(value) ? value.map(roleId).filter(Boolean) : value;
  if (field.type === 'channels') return Array.isArray(value) ? value.map(channelId).filter(Boolean) : value;
  if (field.type === 'ranks' || field.type === 'xproles' || field.type === 'roleshop' || field.type === 'rolemultipliers') {
    if (!Array.isArray(value)) return value;
    return value.map(item => ({ ...item, roleId: roleId(item.roleId) })).filter(item => item.roleId);
  }
  if (field.type === 'channelmultipliers') {
    if (!Array.isArray(value)) return value;
    return value.map(item => ({ ...item, channelId: channelId(item.channelId) })).filter(item => item.channelId);
  }
  return value;
}
function remapCommandSettings(settings, resources, guild, warnings) {
  const out = {};
  for (const [commandPath, value] of Object.entries(settings || {})) {
    const rule = typeof value === 'boolean' ? { enabled: value } : value;
    if (!rule || typeof rule !== 'object') { out[commandPath] = value; continue; }
    out[commandPath] = {
      enabled: rule.enabled,
      roleIds: (Array.isArray(rule.roleIds) ? rule.roleIds : []).map(id => remapResourceId(id, resources?.roles, guild.roles.cache, 'rôle', warnings)).filter(Boolean),
      channelIds: (Array.isArray(rule.channelIds) ? rule.channelIds : []).map(id => remapResourceId(id, resources?.channels, guild.channels.cache, 'salon', warnings)).filter(Boolean)
    };
  }
  return out;
}
function remapDashboardAccess(roles, resources, guild, warnings) {
  return (Array.isArray(roles) ? roles : []).map(rule => ({
    ...rule,
    roleId: remapResourceId(rule.roleId, resources?.roles, guild.roles.cache, 'rôle', warnings)
  })).filter(rule => rule.roleId);
}
async function importDashboardConfig(client, guild, actor, bundle) {
  if (!bundle || bundle.format !== 'corelab-dashboard-config' || bundle.version !== 1 ||
      !bundle.modules || typeof bundle.modules !== 'object' || Array.isArray(bundle.modules)) {
    return { error: 'Fichier de configuration CoreLab invalide.' };
  }
  const { roleProblem } = require('../commands/roleMenu');
  const executor = await guild.members.fetch(actor.id).catch(() => null);
  const ctx = {
    guild, roleProblem, executor,
    chanIds: new Set(guild.channels.cache.filter(channel => TEXT_CHANNEL_TYPES.includes(channel.type)).map(channel => channel.id)),
    catIds: new Set(guild.channels.cache.filter(channel => channel.type === CATEGORY_TYPE).map(channel => channel.id))
  };
  const allowPremium = premiumOk(actor.id), warnings = [], stagedModules = [];
  for (const [moduleId, values] of Object.entries(bundle.modules)) {
    const mod = MODULES.find(item => item.id === moduleId && !item.internal);
    if (!mod || !values || typeof values !== 'object' || Array.isArray(values)) return { error: `Module invalide : ${moduleId}.` };
    const fields = new Map(mod.fields.filter(field => !field.hidden).map(field => [field.key, field]));
    if (Object.keys(values).some(key => !fields.has(key))) return { error: `Réglage inconnu dans le module ${moduleId}.` };
    const current = readValues(mod, guild.id), dest = source(mod, guild.id), staged = [];
    for (const [key, incoming] of Object.entries(values)) {
      const field = fields.get(key);
      const raw = remapDashboardValue(field, incoming, bundle.source, guild, warnings);
      if (JSON.stringify(raw) === JSON.stringify(current[key])) continue;
      if (field.premium && !allowPremium) return { error: `Le réglage « ${field.label} » nécessite Premium.`, premium: true };
      const checked = checkField(field, raw, getPath(dest, field.key), ctx);
      if (checked.err) return { error: `${field.label} : ${checked.err}` };
      staged.push([field, checked.value]);
    }
    if (mod.check && staged.length) {
      const next = { ...current };
      for (const [field, value] of staged) next[field.key] = field.type === 'color' ? '#' + value.toString(16).padStart(6, '0') : (value === null ? '' : value);
      const problem = mod.check(next);
      if (problem) return { error: `Module ${mod.name} : ${problem}` };
    }
    if (staged.length) stagedModules.push({ mod, current, staged });
  }

  const customization = require('./commandCustomization');
  let nextCommands = null;
  if (bundle.commands !== undefined) {
    nextCommands = remapCommandSettings(bundle.commands, bundle.source, guild, warnings);
    const reason = customization.validateSettings(client, guild.id, nextCommands);
    if (reason) return { error: reason };
  }
  let nextAccess = null;
  if (bundle.access !== undefined) {
    const mapped = remapDashboardAccess(bundle.access, bundle.source, guild, warnings);
    const validated = validateDashboardAccess(guild, mapped);
    if (validated.error) return { error: validated.error };
    nextAccess = validated.roles;
  }

  for (const { mod, current, staged } of stagedModules) {
    const dest = target(mod, guild.id);
    for (const [field, value] of staged) {
      if ((field.emptyDelete && value === '') || (field.type === 'bool' && field.delWhen !== undefined && value === field.delWhen)) delPath(dest, field.key);
      else setPath(dest, field.key, value);
      if (field.after) field.after(dest, value);
    }
    if (mod.id === 'automod' && staged.some(([field]) => field.type.startsWith('am'))) AM.syncFlags(dest);
    if (mod.id === 'security' && staged.some(([field]) => field.key === 'security_antinuke')) SEC.syncFlags(dest);
    await commit(mod, guild.id);
    recordDashboardHistory(guild.id, actor, 'module', mod.id, current, readValues(mod, guild.id), 'import');
  }
  if (nextCommands) {
    const cfg = obtenirConfigGuilde(guild.id), before = JSON.parse(JSON.stringify(cfg.command_settings || {}));
    customization.saveSettings(guild.id, nextCommands);
    recordDashboardHistory(guild.id, actor, 'commands', 'commands', before, JSON.parse(JSON.stringify(cfg.command_settings || {})), 'import');
  }
  if (nextAccess) {
    const cfg = obtenirConfigGuilde(guild.id), before = JSON.parse(JSON.stringify(cfg.dashboard_access?.roles || []));
    cfg.dashboard_access = { roles: nextAccess };
    await persister('configuration');
    recordDashboardHistory(guild.id, actor, 'access', 'access', before, nextAccess, 'import');
  }
  return { modulesUpdated: stagedModules.length, commandsUpdated: !!nextCommands, accessUpdated: !!nextAccess, warnings: [...new Set(warnings)].slice(0, 40) };
}
function dashboardHealth(client, guild) {
  const modules = MODULES.filter(mod => !mod.internal && mod.id !== 'stafftools').map(mod => {
    const values = readValues(mod, guild.id);
    return { id: mod.id, name: mod.name, enabled: mod.toggle ? !!values[mod.toggle] : null, values, mod };
  });
  const toggles = modules.filter(mod => mod.enabled !== null), active = toggles.filter(mod => mod.enabled);
  const alerts = [], bot = guild.members.me;
  const addAlert = (id, severity, title, detail) => alerts.push({ id, severity, title, detail });
  if (!bot) addAlert('bot-member', 'error', 'Membre du bot introuvable', 'Actualise les membres du serveur puis réessaie.');
  else {
    const needsModeration = active.some(mod => /discipline|moderation|security|automod/i.test(mod.id + ' ' + mod.name));
    if (needsModeration && !bot.permissions.has(PermissionFlagsBits.BanMembers)) {
      addAlert('ban-members', 'warning', 'CoreLab ne peut pas bannir', 'Accorde-lui la permission « Bannir des membres » pour les actions de modération.');
    }
    const needsRoles = modules.some(({ mod, values }) => mod.fields.some(field => {
      if (!field.assign) return false;
      const value = values[field.key];
      return Array.isArray(value) ? value.length > 0 : !!value;
    }));
    if (needsRoles && !bot.permissions.has(PermissionFlagsBits.ManageRoles)) {
      addAlert('manage-roles', 'warning', 'CoreLab ne peut pas attribuer de rôles', 'Accorde-lui la permission « Gérer les rôles ».');
    }
    const botHighest = bot.roles.highest.position;
    for (const { mod, values } of modules) for (const field of mod.fields) {
      if (!field.assign) continue;
      const value = values[field.key], ids = [];
      if (typeof value === 'string') ids.push(value);
      else if (Array.isArray(value)) for (const item of value) {
        if (typeof item === 'string') ids.push(item);
        else if (item?.roleId) ids.push(String(item.roleId));
      }
      for (const id of ids) {
        const role = guild.roles.cache.get(String(id));
        if (role && role.position >= botHighest) addAlert(`role-hierarchy-${id}`, 'warning', 'Rôle trop haut pour CoreLab', `Le rôle « ${role.name} » doit être placé sous le rôle du bot.`);
      }
    }
    const missingChannels = new Set();
    for (const { mod, values } of modules) for (const field of mod.fields) {
      if (!['channel', 'category', 'channels'].includes(field.type)) continue;
      const ids = Array.isArray(values[field.key]) ? values[field.key] : [values[field.key]];
      for (const id of ids.filter(Boolean)) if (!guild.channels.cache.has(String(id))) missingChannels.add(String(id));
    }
    for (const id of missingChannels) addAlert(`channel-${id}`, 'error', 'Salon configuré introuvable', `Le salon ${id} a peut-être été supprimé ou CoreLab n’y a plus accès.`);
  }
  const enabledModules = active.map(({ id, name }) => ({ id, name }));
  return {
    configured: active.length,
    total: toggles.length,
    percent: toggles.length ? Math.round(active.length * 100 / toggles.length) : 0,
    enabledModules,
    alerts: alerts.slice(0, 30)
  };
}

function premiumOk(userId) {
  try { return !!require('./premium').estPremiumCustomisation(userId); } catch { return false; }
}

/* ---------- Emoji du starboard ---------- */
function parseCustomEmoji(v) {
  const m = /^<(a?):(\w{2,32}):(\d{17,20})>$/.exec(String(v || ''));
  return m ? { animated: !!m[1], name: m[2], id: m[3] } : null;
}
// Emoji unicode (y compris drapeaux, claviers, teintes, séquences ZWJ) : refuse le texte ordinaire.
const UNICODE_EMOJI_RE = /^[\p{Extended_Pictographic}\p{Emoji_Component}\p{Regional_Indicator}\u{E0020}-\u{E007F}]+$/u;
function validEmoji(v) {
  const s = String(v || '');
  if (!s || s.length > 40 || /^[0-9#*\uFE0F]+$/.test(s)) return false;
  return UNICODE_EMOJI_RE.test(s);
}

/* ---------- Lecture d'un champ ---------- */
function readField(f, raw) {
  switch (f.type) {
    case 'bool': return raw === undefined || raw === null ? !!f.def : raw !== false;
    case 'text': case 'longtext': case 'emoji': return typeof raw === 'string' ? raw : (f.def || '');
    case 'number': { const n = Number(raw); return raw === null || raw === undefined || !Number.isFinite(n) ? f.def : n; }
    case 'select': return typeof raw === 'string' && raw ? raw : f.def;
    case 'channel': case 'category': case 'role': return raw ? String(raw) : '';
    case 'channels': case 'roles': return Array.isArray(raw) ? raw.map(String) : [];
    case 'time': return typeof raw === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw) ? raw : f.def;
    case 'days': return Array.isArray(raw) ? raw.map(Number).filter(n => n >= 0 && n <= 6) : f.def;
    case 'tz': return typeof raw === 'string' && sec.validTz(raw) ? raw : f.def;
    case 'numselect': { const n = Number(raw); return raw !== null && raw !== undefined && f.options.some(o => o.v === n) ? n : f.def; }
    case 'perms': return Array.isArray(raw) ? raw.filter(k => sec.PERM_KEYS.includes(k)) : f.def;
    case 'members': return Array.isArray(raw) ? raw.map(String) : [];
    case 'duration': { const n = Number(raw); return Number.isFinite(n) ? n / f.scale : f.def; }
    case 'percent': { const n = Number(raw); return Number.isFinite(n) ? n * 100 : f.def; }
    case 'roleshop': return Array.isArray(raw) ? raw.map(r => ({ roleId: String(r.roleId || ''), price: Number(r.price) || 0 })) : [];
    case 'channelmultipliers': return Array.isArray(raw) ? raw.map(r => ({ channelId: String(r.channelId || ''), multiplier: Number(r.multiplier) || 1 })) : [];
    case 'rolemultipliers': return Array.isArray(raw) ? raw.map(r => ({ roleId: String(r.roleId || ''), multiplier: Number(r.multiplier) || 1 })) : [];
    case 'schedules': return Array.isArray(raw) ? raw : [];
    case 'tiers': return Array.isArray(raw) ? raw : [];
    case 'linkbuttons': return Array.isArray(raw) ? raw.slice(0, 5).map(b => ({ label: String(b?.label || ''), url: String(b?.url || ''), description: String(b?.description || '') })) : [];
    case 'hexcolor': return typeof raw === 'string' && /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : '';
    case 'optnumber': return raw === null || raw === undefined || raw === '' || !Number.isFinite(Number(raw)) ? '' : Number(raw);
    case 'color': return Number.isInteger(raw) ? '#' + raw.toString(16).padStart(6, '0') : (f.def || '#ffffff');
    case 'ranks': return Array.isArray(raw) ? raw.map(r => ({ roleId: String(r.roleId), messages: r.messages | 0, minutes: r.minutes | 0 })) : [];
    case 'xproles': return Array.isArray(raw) ? raw.map(r => ({ level: r.level | 0, roleId: String(r.roleId) })) : [];
    default: return raw;
  }
}
function readValues(mod, guildId) {
  const src = source(mod, guildId), out = {};
  for (const f of mod.fields) {
    const key = mod.store === 'rankup' ? f.key : f.key;
    if (f.customFlag && !getPath(src, f.customFlag)) { out[f.key] = ''; continue; } // emoji jamais personnalisé = valeur par défaut
    out[f.key] = f.type === 'logevents' ? readLogEvents(src) : f.type.startsWith('am') ? AM.read(f.type, src) : f.type.startsWith('sec') ? SEC.read(f.type, src) : readField(f, getPath(src, key));
  }
  return out;
}

/* ---------- Validation d'un champ ---------- */
function checkField(f, v, cur, ctx) {
  const bad = reason => ({ err: reason });
  const roleCheck = id => {
    const role = ctx.guild.roles.cache.get(String(id));
    if (!role || role.id === ctx.guild.id) return 'rôle introuvable';
    if (f.assign) { const p = ctx.roleProblem(ctx.guild, role, ctx.executor); if (p) return `${role.name} : ${p}`; }
    return null;
  };
  switch (f.type) {
    case 'bool': return { value: v === true };
    case 'text': case 'longtext': {
      const s = String(v ?? '').slice(0, f.max || 200);
      if (f.validate) { const e = f.validate(s); if (e) return bad(e); }
      return { value: s };
    }
    case 'number': {
      const n = Number(v);
      if (!Number.isFinite(n)) return bad('nombre invalide');
      return { value: Math.min(f.max ?? 1e9, Math.max(f.min ?? -1e9, Math.round(n))) };
    }
    case 'duration': {
      const n = Number(v);
      if (!Number.isFinite(n) || !Number.isFinite(f.scale) || f.scale <= 0) return bad('durée invalide');
      return { value: Math.round(Math.min(f.max ?? 1e9, Math.max(f.min ?? 0, n)) * f.scale) };
    }
    case 'percent': {
      const n = Number(v);
      if (!Number.isFinite(n)) return bad('pourcentage invalide');
      return { value: Math.min(f.max ?? 100, Math.max(f.min ?? 0, n)) / 100 };
    }
    case 'select': {
      const s = String(v ?? '');
      if (!f.options.some(o => o.v === s) && s !== cur) return bad('choix invalide');
      return { value: f.delValue !== undefined && s === f.delValue ? '' : s };
    }
    case 'emoji': {
      const s = String(v ?? '').trim();
      if (!s) return { value: '' };
      const c = parseCustomEmoji(s);
      if (c) {
        const cc = parseCustomEmoji(cur);
        if ((!cc || cc.id !== c.id) && !ctx.guild.emojis.cache.has(c.id)) return bad('cet emoji n’existe pas sur ce serveur');
        return { value: s };
      }
      return validEmoji(s) ? { value: s } : bad('emoji invalide');
    }
    case 'hexcolor': {
      if (v === '' || v == null) return { value: '' };
      const m = /^#?([0-9a-f]{6})$/i.exec(String(v));
      return m ? { value: '#' + m[1].toLowerCase() } : bad('couleur invalide');
    }
    case 'optnumber': {
      if (v === '' || v == null) return { value: '' };
      const n = Number(v);
      if (!Number.isFinite(n)) return bad('nombre invalide');
      return { value: Math.min(f.max ?? 1e9, Math.max(f.min ?? -1e9, Math.round(n))) };
    }
    case 'color': {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(v ?? ''));
      return m ? { value: parseInt(m[1], 16) } : bad('couleur invalide');
    }
    case 'channel': case 'category': {
      const id = v ? String(v) : '';
      if (id && id !== String(cur || '') && !(f.type === 'channel' ? ctx.chanIds : ctx.catIds).has(id)) return bad('salon introuvable');
      return { value: id || null };
    }
    case 'role': {
      const id = v ? String(v) : '';
      if (id && id !== String(cur || '')) { const e = roleCheck(id); if (e) return bad(e); }
      return { value: id || null };
    }
    case 'channels': {
      if (!Array.isArray(v) || v.length > MAX_LIST * 2) return bad('liste invalide');
      const ids = [...new Set(v.map(String))];
      const old = new Set((cur || []).map(String));
      for (const id of ids) if (!old.has(id) && !ctx.chanIds.has(id)) return bad('salon introuvable');
      return { value: ids };
    }
    case 'roles': {
      if (!Array.isArray(v) || v.length > MAX_LIST) return bad('liste invalide');
      const ids = [...new Set(v.map(String))];
      const old = new Set((cur || []).map(String));
      for (const id of ids) if (!old.has(id)) { const e = roleCheck(id); if (e) return bad(e); }
      return { value: ids };
    }
    case 'ranks': {
      if (!Array.isArray(v) || v.length > MAX_LIST) return bad(`${MAX_LIST} paliers maximum`);
      const old = new Set((cur || []).map(r => String(r.roleId)));
      const seen = new Set(), out = [];
      for (const r of v) {
        const roleId = String(r?.roleId || '');
        const messages = Math.min(10_000_000, Math.max(0, Math.round(Number(r?.messages) || 0)));
        const minutes = Math.min(6_000_000, Math.max(0, Math.round(Number(r?.minutes) || 0)));
        if (!roleId) return bad('choisis un rôle pour chaque palier');
        if (seen.has(roleId)) return bad('un rôle ne peut être utilisé que dans un seul palier');
        if (!messages && !minutes) return bad('chaque palier demande au moins des messages ou du vocal');
        if (!old.has(roleId)) { const e = roleCheck(roleId); if (e) return bad(e); }
        seen.add(roleId); out.push({ roleId, messages, minutes });
      }
      return { value: out };
    }
    case 'amrules': case 'amsmart': case 'amlinks': case 'amnewm': case 'amrate': return AM.check(f.type, v, cur, ctx);
    case 'amstats': return bad('lecture seule');
    case 'secanti': case 'seclock': return SEC.check(f.type, v, cur, ctx);
    case 'logevents': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return bad('format invalide');
      const out = {};
      for (const k of Object.keys(LOG_EVENTS)) {
        const e = v[k];
        if (!e || typeof e !== 'object') continue;
        const ch = e.channel ? String(e.channel) : '';
        const old = String(cur?.[k]?.channel || '');
        if (ch && ch !== old && !ctx.chanIds.has(ch)) return bad(`salon introuvable (${LOG_EVENTS[k].label})`);
        out[k] = { enabled: e.enabled === true, channel: ch };
      }
      return { value: out };
    }
    case 'xproles': {
      if (!Array.isArray(v) || v.length > 50) return bad('50 rôles maximum');
      const old = new Set((cur || []).map(r => String(r.roleId)));
      const out = [];
      for (const r of v) {
        const roleId = String(r?.roleId || '');
        const level = Math.min(1000, Math.max(1, Math.round(Number(r?.level) || 0)));
        if (!roleId) return bad('choisis un rôle pour chaque niveau');
        if (!old.has(roleId)) { const e = roleCheck(roleId); if (e) return bad(e); }
        out.push({ level, roleId });
      }
      return { value: out };
    }
    case 'roleshop': {
      if (v === '' || v == null) return { value: Array.isArray(cur) ? cur : [] };
      if (!Array.isArray(v)) return bad('liste invalide');
      if (v.length > MAX_LIST) return bad(`${MAX_LIST} rôles maximum`);
      const seen = new Set(), out = [];
      for (const r of v) {
        const roleId = String(r?.roleId || '');
        const price = Math.round(Number(r?.price));
        if (!roleId) return bad('choisis un rôle pour chaque article');
        if (seen.has(roleId)) return bad('un rôle ne peut apparaître qu’une fois dans la boutique');
        if (!Number.isInteger(price) || price < 1 || price > 1000000000) return bad('le prix doit être compris entre 1 et 1 000 000 000');
        const e = roleCheck(roleId); if (e) return bad(e);
        seen.add(roleId); out.push({ roleId, price });
      }
      return { value: out };
    }
    case 'channelmultipliers': case 'rolemultipliers': {
      if (v === '' || v == null) return { value: Array.isArray(cur) ? cur : [] };
      if (!Array.isArray(v)) return bad('liste invalide');
      if (v.length > MAX_LIST) return bad(`${MAX_LIST} multiplicateurs maximum`);
      const channelType = f.type === 'channelmultipliers', idKey = channelType ? 'channelId' : 'roleId';
      const old = new Set((cur || []).map(r => String(r[idKey]))), seen = new Set(), out = [];
      for (const r of v) {
        const id = String(r?.[idKey] || '');
        const multiplier = Number(r?.multiplier);
        if (!id) return bad(channelType ? 'choisis un salon pour chaque multiplicateur' : 'choisis un rôle pour chaque multiplicateur');
        if (seen.has(id)) return bad(channelType ? 'un salon ne peut apparaître qu’une fois' : 'un rôle ne peut apparaître qu’une fois');
        if (!Number.isFinite(multiplier) || multiplier < 0.1 || multiplier > 5) return bad('le multiplicateur doit être compris entre ×0,1 et ×5');
        if (channelType) {
          if (!old.has(id) && !ctx.chanIds.has(id)) return bad('salon introuvable');
        } else if (!old.has(id)) {
          const role = ctx.guild.roles.cache.get(id);
          if (!role || role.id === ctx.guild.id) return bad('rôle introuvable');
        }
        seen.add(id); out.push({ [idKey]: id, multiplier: Math.round(multiplier * 100) / 100 });
      }
      return { value: out };
    }
    case 'linkbuttons': {
      if (!Array.isArray(v) || v.length > 5) return bad('5 boutons maximum');
      const out = [];
      for (let n = 0; n < v.length; n++) {
        const label = String(v[n]?.label || '').trim();
        const url = String(v[n]?.url || '').trim();
        const description = String(v[n]?.description || '').trim();
        if (!label && !url && !description) continue; // ligne vide ignorée
        if (!label) return bad(`bouton ${n + 1} : texte manquant`);
        if (!/^https?:\/\/\S+$/i.test(url) || url.length > 512) return bad(`bouton ${n + 1} : lien invalide (il doit commencer par https://)`);
        const b = { label: label.slice(0, 80), url };
        if (description) b.description = description.slice(0, 200);
        out.push(b);
      }
      return { value: out };
    }
    case 'tiers': {
      if (!Array.isArray(v) || v.length > 20) return bad('20 paliers maximum');
      const out = [];
      for (const r of v) {
        const strikes = Math.round(Number(r?.strikes));
        const action = String(r?.action || '');
        const duration = Math.max(0, Math.round(Number(r?.duration) || 0));
        if (!Number.isFinite(strikes) || strikes < 1 || strikes > 50) return bad('nombre de strikes invalide (1 à 50)');
        if (!['warn', 'timeout', 'kick', 'ban', 'quarantine', 'strip_roles'].includes(action)) return bad('sanction invalide');
        if (action === 'timeout' && (duration < 1 || duration > 40320)) return bad('durée de timeout invalide (28 jours maximum)');
        out.push({ strikes, action, duration: ['kick', 'warn', 'strip_roles'].includes(action) ? 0 : duration });
      }
      return { value: out.sort((a, b) => a.strikes - b.strikes) };
    }
    case 'time': {
      const t = String(v ?? '');
      return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? { value: t } : bad('heure invalide (HH:MM)');
    }
    case 'days': {
      if (!Array.isArray(v)) return bad('jours invalides');
      const ds = [...new Set(v.map(Number))];
      if (ds.some(n => !Number.isInteger(n) || n < 0 || n > 6)) return bad('jours invalides');
      return { value: ds.sort((a, b) => a - b) };
    }
    case 'tz': return sec.validTz(v) ? { value: String(v) } : bad('fuseau horaire invalide');
    case 'numselect': {
      const n = Number(v);
      return f.options.some(o => o.v === n) ? { value: n } : bad('choix invalide');
    }
    case 'perms': {
      if (!Array.isArray(v)) return bad('liste invalide');
      const ks = [...new Set(v.map(String))];
      if (ks.some(k => !sec.PERM_KEYS.includes(k))) return bad('permission inconnue');
      return { value: sec.PERM_KEYS.filter(k => ks.includes(k)) };
    }
    case 'members': {
      if (!Array.isArray(v) || v.length > 50) return bad('50 membres maximum');
      const out = [];
      for (const raw of v) {
        const q = String(raw || '').trim().replace(/^<@!?(\d+)>$/, '$1').replace(/^@/, '');
        if (!q) continue;
        let id = null;
        if (/^\d{17,20}$/.test(q)) id = q;
        else {
          const low = q.toLowerCase();
          const m = ctx.guild.members.cache.find(x => x.user.username.toLowerCase() === low || (x.displayName || '').toLowerCase() === low || (x.user.globalName || '').toLowerCase() === low);
          if (m) id = m.id;
        }
        if (!id) return bad(`membre introuvable : « ${q.slice(0, 40)} » (utilise son ID)`);
        if (!out.includes(id)) out.push(id);
      }
      return { value: out };
    }
    case 'schedules': {
      if (!Array.isArray(v) || v.length > 25) return bad('25 horaires maximum');
      const hm = /^([01]\d|2[0-3]):[0-5]\d$/, seen = new Set(), out = [];
      const oldIds = new Set((cur || []).map(r => String(r.channelId)));
      for (const r of v) {
        const channelId = String(r?.channelId || '');
        if (!channelId) return bad('choisis un salon pour chaque horaire');
        if (seen.has(channelId)) return bad('un salon ne peut avoir qu’un seul horaire');
        if (!oldIds.has(channelId) && !ctx.chanIds.has(channelId) && !ctx.guild.channels.cache.has(channelId)) return bad('salon introuvable');
        if (!hm.test(String(r.open)) || !hm.test(String(r.close))) return bad('heure invalide');
        if (r.open === r.close) return bad('l’ouverture et la fermeture doivent être différentes');
        const days = [...new Set((Array.isArray(r.days) ? r.days : []).map(Number))].filter(n => Number.isInteger(n) && n >= 0 && n <= 6).sort((a, b) => a - b);
        if (!days.length) return bad('choisis au moins un jour pour chaque horaire');
        seen.add(channelId); out.push({ channelId, open: r.open, close: r.close, days });
      }
      return { value: out };
    }
    default: return bad('type inconnu');
  }
}

// Retourne true si la requête concerne /panel (elle est alors traitée ici)
exports.handle = function (req, res, ctx) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/panel' && !url.pathname.startsWith('/panel/')) return false;
  route(req, res, ctx, url).catch(e => {
    console.error('[WebDashboard] :', e.message);
    if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end('{"error":"server"}'); }
  });
  return true;
};
exports.MODULES = MODULES;
exports._test = { sessions, checkField, readValues };

async function route(req, res, { client }, url) {
  const env = process.env;
  const DEFAULT_ID = '1403513450273177772';
  const envId = (env.DISCORD_CLIENT_ID || '').trim();
  // Un vrai Client ID est un nombre de 17 à 20 chiffres : sinon (ex. un secret collé par erreur) on prend l'ID par défaut
  const CLIENT_ID = /^\d{17,20}$/.test(envId) ? envId : DEFAULT_ID;
  const SECRET = (env.DISCORD_CLIENT_SECRET || '').trim(), REDIRECT = (env.DISCORD_REDIRECT_URI || '').trim(), SITE = (env.DASHBOARD_URL || '').trim();
  if (envId && CLIENT_ID !== envId) console.warn('[WebDashboard] DISCORD_CLIENT_ID invalide (ce n\'est pas un nombre) : ID par défaut utilisé');
  if (SECRET && /^\d+$/.test(SECRET)) console.warn('[WebDashboard] DISCORD_CLIENT_SECRET ne contient que des chiffres : c\'est probablement l\'ID et non le secret');
  const cors = origin => ({
    'Access-Control-Allow-Origin': origin, 'Vary': 'Origin',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, PUT, POST, PATCH, DELETE, OPTIONS', 'Cache-Control': 'no-store'
  });
  if (!SECRET || !REDIRECT || !SITE) {
    res.writeHead(503, { 'Content-Type': 'application/json', ...cors('*') });
    return res.end('{"error":"not_configured"}');
  }
  const ORIGIN = new URL(SITE).origin;
  const J = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...cors(ORIGIN) }); res.end(JSON.stringify(obj)); };
  const go = loc => { res.writeHead(302, { Location: loc }); res.end(); };

  if (req.method === 'OPTIONS') { res.writeHead(204, cors(ORIGIN)); return res.end(); }
  const p = url.pathname.slice('/panel'.length) || '/';

  /* ---------- Connexion Discord ---------- */
  if (p === '/auth/login') {
    const state = crypto.randomBytes(16).toString('hex');
    const returnTo = url.searchParams.get('return') === 'flamme' ? 'flamme' : 'dashboard';
    states.set(state, { timestamp: Date.now(), returnTo });
    console.log(`[WebDashboard] login : client_id=${CLIENT_ID} secret=${SECRET.length} car. redirect=${REDIRECT}`);
    const q = new URLSearchParams({ client_id: CLIENT_ID, response_type: 'code', scope: 'identify guilds', redirect_uri: REDIRECT, state });
    return go(`https://discord.com/oauth2/authorize?${q}`);
  }
  if (p === '/auth/callback') {
    const code = url.searchParams.get('code'), state = url.searchParams.get('state');
    if (url.searchParams.get('error')) return go(url.searchParams.get('state') === require('./supportJoin').STATE_SUPPORT ? SITE : `${SITE}#error=denied`); // refus ou annulation sur Discord
    // Invitation du bot avec ajout automatique au serveur support (state fixe, lien statique)
    if (state === require('./supportJoin').STATE_SUPPORT && code) {
      const sj = require('./supportJoin');
      console.log('[SupportJoin] callback reçu (guild_id=' + (url.searchParams.get('guild_id') || 'aucun') + ')');
      try {
        const { guildId, userId, deja } = await sj.rejoindreSupport(client, { code, clientId: CLIENT_ID, secret: SECRET, redirect: REDIRECT });
        console.log(`[SupportJoin] OK : ${userId} ${deja ? 'était déjà' : 'ajouté au'} serveur support (${guildId})`);
        return go(`https://discord.com/channels/${guildId}`);
      } catch (e) {
        console.error('[SupportJoin] ajout au serveur support impossible :', e.message);
        return go(sj.SUPPORT_INVITE_URL); // repli : lien d'invitation classique
      }
    }
    if (!code || !state || !states.has(state)) return go(`${SITE}#error=state`);
    const stateInfo = states.get(state);
    states.delete(state);
    try {
      const r = await fetch(`${DISCORD}/oauth2/token`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: SECRET, grant_type: 'authorization_code', code, redirect_uri: REDIRECT })
      });
      const raw = await r.text();
      let tk = {};
      try { tk = JSON.parse(raw); } catch {}
      if (!tk.access_token) {
        console.error('[WebDashboard] token', r.status, raw.slice(0, 200));
        throw new Error('jeton refusé par Discord');
      }
      const headers = { Authorization: `Bearer ${tk.access_token}` };
      const [user, guilds] = await Promise.all([
        fetch(`${DISCORD}/users/@me`, { headers }).then(x => x.json()),
        fetch(`${DISCORD}/users/@me/guilds`, { headers }).then(x => x.json())
      ]);
      if (!user.id || !Array.isArray(guilds)) throw new Error('profil illisible');
      tkStore(user.id, tk, SECRET);
      const token = signerSession({
        user: { id: user.id, username: user.global_name || user.username, avatar: user.avatar },
        guilds: guilds.filter(g => hasAccess(g.permissions, g.owner)).slice(0, 100).map(g => ({ id: g.id, name: String(g.name || '').slice(0, 60), icon: g.icon })),
        exp: Date.now() + SESSION_MS
      }, SECRET);
      const destination = stateInfo?.returnTo === 'flamme'
        ? `${SITE.replace(/\/$/, '')}/flamme.html#token=${token}`
        : `${SITE}#token=${token}`;
      return go(destination);
    } catch (e) {
      console.error('[WebDashboard] connexion :', e.message);
      return go(`${SITE}#error=login`);
    }
  }

  /* ---------- Transcript de ticket (lien signé temporaire, ouvert dans un nouvel onglet) ---------- */
  const trm = p.match(/^\/transcript\/(\d+)\/([\w.-]+\.html)$/);
  if (trm) {
    if (req.method !== 'GET') return J(405, { error: 'method' });
    const ta = require('./transcriptArchive');
    if (!ta.verifier(trm[1], trm[2], url.searchParams.get('exp'), url.searchParams.get('sig'), SECRET)) return J(403, { error: 'link_expired' });
    const f = ta.cheminFichier(trm[1], trm[2]);
    if (!f) return J(404, { error: 'not_found' });
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
    });
    return res.end(require('fs').readFileSync(f));
  }

  /* ---------- Classement Flamme : public, « me » seulement si connecté ---------- */
  if (p === '/api/flammes' && req.method === 'GET') {
    try {
      const flamme = require('./flamme');
      const tri = url.searchParams.get('tri') === 'duels' ? 'duelsGagnes' : 'xp';
      const visiteur = lireSession((req.headers.authorization || '').replace('Bearer ', ''), SECRET);
      const toutes = flamme.classement(tri, Infinity);
      const fiche = async ({ id, f }, index) => {
        const user = client.users.cache.get(id) || await client.users.fetch(id).catch(() => null);
        const stade = flamme.stadeDe(f);
        return {
          rank: index + 1, name: user?.globalName || user?.username || f.nom,
          avatar: user?.displayAvatarURL({ size: 128 }) || 'https://cdn.discordapp.com/embed/avatars/0.png',
          flamme: f.nom, temperament: f.temperament, stage: stade.nom, stageNumber: stade.num,
          level: flamme.niveauDe(f.xp), xp: f.xp, duels: f.duelsGagnes || 0, streak: f.serie || 0,
          // Voie et progression vers le niveau suivant (page classement du site)
          voie: require('./flammeConstants').FLAMME.VOIES[f.voie]?.nom || null,
          progress: flamme.progression(f.xp),
        };
      };
      const ranking = await Promise.all(toutes.slice(0, 50).map(fiche));
      let me = null;
      if (visiteur) {
        const i = toutes.findIndex(l => l.id === String(visiteur.user.id));
        if (i >= 0) me = { ...await fiche(toutes[i], i), coins: toutes[i].f.pieces, mood: toutes[i].f.humeur };
      }
      const total = toutes.length;
      const stats = {
        total,
        level: total ? Math.round(toutes.reduce((t, l) => t + flamme.niveauDe(l.f.xp), 0) / total) : 0,
        streak: toutes.reduce((t, l) => Math.max(t, l.f.meilleureSerie || 0), 0),
      };
      return J(200, { updatedAt: new Date().toISOString(), connected: Boolean(visiteur), stats, me, ranking });
    } catch (e) {
      console.error('[WebDashboard] classement flamme :', e.message);
      return J(500, { error: 'flammes' });
    }
  }

  /* ---------- Session ---------- */
  const tok = (req.headers.authorization || '').replace('Bearer ', '');
  const sess = lireSession(tok, SECRET);
  if (!sess) return J(401, { error: 'unauthorized' });

  /* ---------- Ma Flamme (CoreBoard) ---------- */
  if (p === '/api/me/flamme') {
    const web = require('./flammeWeb'), uid = String(sess.user?.id || '');
    try {
      if (req.method === 'GET') return J(200, web.etat(uid));
      if (req.method !== 'POST') return J(405, { error: 'method' });
      const corps = await readBody(req, 2000);
      return J(200, web.jouer(uid, typeof corps === 'string' ? JSON.parse(corps) : corps));
    } catch (e) {
      console.error('[WebDashboard] ma flamme :', e.message);
      return J(500, { error: 'flamme' });
    }
  }
  /* Actualisation de la liste des serveurs : relit Discord et renvoie un nouveau jeton de session */
  if (p === '/api/me/refresh' && req.method === 'POST') {
    const uid = String(sess.user?.id || '');
    if (Date.now() - (refreshLast.get(uid) || 0) < 10000) return J(429, { error: 'rate_limited' });
    refreshLast.set(uid, Date.now());
    if (refreshLast.size > 2000) for (const [k, t] of refreshLast) if (Date.now() - t > 60000) refreshLast.delete(k);
    let list;
    try { list = await rafraichirGuildes(uid, SECRET, CLIENT_ID); }
    catch (e) { console.error('[WebDashboard] actualisation des serveurs :', e.message); return J(502, { error: 'discord_unavailable' }); }
    if (!list) return J(409, { error: 'relogin' });
    return J(200, { token: signerSession({ user: sess.user, guilds: list, exp: sess.exp }, SECRET) });
  }
  {
    let extra = [];
    if (p === '/api/me' && req.method === 'GET') { try { extra = await guildsSupplementaires(client, sess); } catch (e) { console.error('[WebDashboard] serveurs supplémentaires :', e.message); } }
    else extra = (extraGuilds.get(String(sess.user?.id || '')) || {}).list || [];
    if (extra.length) { const have = new Set(sess.guilds.map(g => g.id)); sess.guilds = sess.guilds.concat(extra.filter(g => !have.has(g.id))); }
  }

  const guildRoute = p.match(/^\/api\/guilds\/(\d+)(?:\/.*)?$/);
  if (guildRoute) {
    const access = await dashboardMemberAccess(client, guildRoute[1], sess.user.id);
    if (!access) return J(403, { error: 'forbidden' });
    const pageId = dashboardApiPage(p);
    if ((!pageId && !access.manager) || (pageId && !canAccessDashboardPage(access, pageId, req.method !== 'GET' && pageId !== 'history'))) {
      return J(403, { error: 'forbidden' });
    }
  }

  if (p === '/api/me' && req.method === 'GET') {
    const owner = require('./constants').IDS_PROPRIETAIRES.has(String(sess.user?.id));
    return J(200, { user: sess.user, owner, guilds: sess.guilds.map(g => ({ ...g, botIn: client.guilds.cache.has(g.id) })) });
  }
  if (p === '/api/me/premium' && req.method === 'GET') {
    return J(200, require('../commands/premiumPanel').dashboardInfo(sess.user.id));
  }
  const giveawayListRoute = p.match(/^\/api\/guilds\/(\d+)\/giveaways$/);
  const giveawayRerollRoute = p.match(/^\/api\/guilds\/(\d+)\/giveaways\/([\w-]{1,80})\/reroll$/);
  if (giveawayListRoute || giveawayRerollRoute) {
    const guildId = (giveawayListRoute || giveawayRerollRoute)[1];
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return J(404, { error: 'bot_absent' });
    const { getGuildBucket } = require('./config');
    const giveaways = getGuildBucket(guildId, 'giveaways', []);
    if (giveawayListRoute && req.method === 'GET') {
      const entries = (Array.isArray(giveaways) ? giveaways : []).map(entry => ({
        id: String(entry.id || ''),
        prize: String(entry.prize || ''),
        winnersCount: Number(entry.winnersCount) || 0,
        channelId: String(entry.channelId || ''),
        channelName: guild.channels.cache.get(String(entry.channelId || ''))?.name || null,
        messageId: String(entry.messageId || ''),
        participantsCount: Array.isArray(entry.participants) ? entry.participants.length : 0,
        endsAt: Number(entry.endsAt) || 0,
        active: entry.active === true
      }));
      return J(200, { giveaways: entries });
    }
    if (giveawayListRoute && req.method === 'POST') {
      let body;
      try { body = await readBody(req, 8000); } catch { return J(400, { error: 'invalid' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return J(400, { error: 'invalid' });
      const prize = typeof body.prize === 'string' ? body.prize.trim() : '';
      const channelId = String(body.channelId || '');
      const durationHours = Number(body.durationHours);
      const winnersCount = Number(body.winnersCount);
      const roleId = body.roleId ? String(body.roleId) : null;
      const winMessage = typeof body.winMessage === 'string' ? body.winMessage.trim() : '';
      if (!prize || prize.length > 256) return J(400, { error: 'invalid', reason: 'Le lot doit contenir entre 1 et 256 caractères.' });
      if (!Number.isInteger(durationHours) || durationHours < 1 || durationHours > 720) return J(400, { error: 'invalid', reason: 'La durée doit être comprise entre 1 et 720 heures.' });
      if (!Number.isInteger(winnersCount) || winnersCount < 1 || winnersCount > 100) return J(400, { error: 'invalid', reason: 'Le nombre de gagnants doit être compris entre 1 et 100.' });
      if (winMessage.length > 500) return J(400, { error: 'invalid', reason: 'Le message gagnant ne peut pas dépasser 500 caractères.' });
      const channel = guild.channels.cache.get(channelId);
      if (!channel || !TEXT_CHANNEL_TYPES.includes(channel.type)) return J(400, { error: 'invalid', reason: 'Choisis un salon textuel de ce serveur.' });
      if (roleId && !guild.roles.cache.has(roleId)) return J(400, { error: 'invalid', reason: 'Le rôle sélectionné n’existe plus.' });
      const botMember = guild.members.me;
      const perms = botMember ? channel.permissionsFor(botMember) : null;
      if (!perms || !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) return J(403, { error: 'missing_permissions' });
      const actionKey = `create:${sess.user.id}:${guildId}`;
      if (Date.now() - (GIVEAWAY_ACTION_LAST.get(actionKey) || 0) < 2000) return J(429, { error: 'too_fast' });
      GIVEAWAY_ACTION_LAST.set(actionKey, Date.now());
      try {
        const entry = await require('../commands/general').creerConcours(client, guild, channel, sess.user, {
          prize,
          durationMs: durationHours * 60 * 60 * 1000,
          winnersCount,
          roleId,
          winMessage
        });
        console.log(`[WebDashboard] ${sess.user.username} a créé un giveaway sur ${guild.name} (#${channel.name})`);
        return J(201, { ok: true, id: entry.id });
      } catch (e) {
        console.error(`[WebDashboard] création du giveaway sur ${guild.name} :`, e.message);
        return J(502, { error: 'send_failed', reason: 'Discord n’a pas pu publier le giveaway.' });
      }
    }
    if (giveawayRerollRoute && req.method === 'POST') {
      const actionKey = `reroll:${sess.user.id}:${guildId}`;
      if (Date.now() - (GIVEAWAY_ACTION_LAST.get(actionKey) || 0) < 2000) return J(429, { error: 'too_fast' });
      const giveaway = (Array.isArray(giveaways) ? giveaways : []).find(entry => String(entry.id) === giveawayRerollRoute[2]);
      if (!giveaway || giveaway.active === true) return J(404, { error: 'giveaway_not_found' });
      const winnerId = require('../commands/general').selectionnerNouveauGagnant(giveaway);
      if (!winnerId) return J(400, { error: 'no_participants' });
      const channel = guild.channels.cache.get(String(giveaway.channelId || ''));
      if (!channel || !TEXT_CHANNEL_TYPES.includes(channel.type)) return J(404, { error: 'channel_not_found' });
      const botMember = guild.members.me;
      const perms = botMember ? channel.permissionsFor(botMember) : null;
      if (!perms || !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) return J(403, { error: 'missing_permissions' });
      GIVEAWAY_ACTION_LAST.set(actionKey, Date.now());
      try {
        await channel.send({
          content: `🎉 Nouveau gagnant pour **${String(giveaway.prize || 'ce giveaway')}** : <@${winnerId}> !`,
          allowedMentions: { parse: [], users: [winnerId] }
        });
        console.log(`[WebDashboard] ${sess.user.username} a relancé le tirage sur ${guild.name} (giveaway ${giveaway.id})`);
        return J(200, { ok: true, winnerId });
      } catch (e) {
        console.error(`[WebDashboard] relance du tirage sur ${guild.name} :`, e.message);
        return J(502, { error: 'send_failed', reason: 'Discord n’a pas pu publier le nouveau gagnant.' });
      }
    }
    return J(405, { error: 'method' });
  }
  /* ---------- Interserveur : état, liste du réseau, liaison du salon (accès contrôlé plus haut) ---------- */
  const isvRoute = p.match(/^\/api\/guilds\/(\d+)\/interserveur$/);
  if (isvRoute) {
    const iGuild = client.guilds.cache.get(isvRoute[1]);
    if (!iGuild) return J(404, { error: 'bot_absent' });
    let iBody = {};
    if (req.method === 'POST') { try { iBody = await readBody(req); } catch { return J(400, { error: 'invalid' }); } }
    try {
      const mod = MODULES.find(m => m.id === 'interserveur');
      const before = req.method === 'POST' ? readValues(mod, iGuild.id) : null;
      const r = await require('./interserveurDashboard').handle({ client, guild: iGuild, method: req.method, body: iBody, user: sess.user });
      if (before && r.code === 200) recordDashboardHistory(iGuild.id, sess.user, 'module', mod.id, before, readValues(mod, iGuild.id));
      return J(r.code, r.body);
    } catch (e) {
      console.error('[WebDashboard] interserveur :', e.message);
      return J(500, { error: 'interserveur' });
    }
  }
  /* ---------- Assistant serveur : aperçu, création et suivi (gestionnaires uniquement) ---------- */
  const sbRoute = p.match(/^\/api\/guilds\/(\d+)\/server-builder$/);
  if (sbRoute) {
    const bGuild = client.guilds.cache.get(sbRoute[1]);
    if (!bGuild) return J(404, { error: 'bot_absent' });
    const builder = require('./serverBuilder');
    const bMember = await bGuild.members.fetch(sess.user.id).catch(() => null);
    if (req.method === 'GET') {
      const k = url.searchParams.get('type');
      const cible = k === 'ia' ? require('./serverBuilderAI').brouillon(bGuild.id) : k;
      const ex = bMember && builder.peutSupprimer(bGuild, bMember) ? builder.existant(bGuild, bMember) : null;
      const existant = ex && { salons: ex.salons.length, categories: ex.categories.length, roles: ex.roles.length };
      return J(200, { existant, types: builder.listeTypes(), plan: cible ? builder.plan(bGuild, cible) : null, blocked: builder.blocage(bGuild, bMember), job: builder.etat(bGuild.id) });
    }
    if (req.method !== 'POST') return J(405, { error: 'method' });
    let body = {};
    try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
    const ia = require('./serverBuilderAI');
    if (body.demande !== undefined) {
      // Même contrôle que pour la création : l'IA n'est pas ouverte à n'importe qui.
      const non = builder.blocage(bGuild, bMember);
      if (non) return J(409, { error: 'builder', reason: non });
      const g = await ia.generer(bGuild, body.demande);
      if (g.erreur) return J(409, { error: 'builder', reason: g.erreur });
      return J(200, { nom: g.def.nom, plan: builder.plan(bGuild, g.def), blocked: null });
    }
    const r = builder.lancer(bGuild, bMember, {
      type: body.type === 'ia' ? ia.brouillon(bGuild.id) : String(body.type || ''),
      categories: Array.isArray(body.categories) ? body.categories : [],
      roles: Array.isArray(body.roles) ? body.roles : [],
      supprimer: { salons: body.supprimer?.salons === true, roles: body.supprimer?.roles === true },
    });
    if (r.erreur) return J(409, { error: 'builder', reason: r.erreur });
    console.log(`[WebDashboard] ${sess.user.username} a lancé l'assistant serveur (${body.type}) sur ${bGuild.name}`);
    return J(202, { job: r.suivi });
  }
  const botProfileRoute = p.match(/^\/api\/guilds\/(\d+)\/bot-profile(?:\/(avatar|banner))?$/);
  if (botProfileRoute) {
    const guildId = botProfileRoute[1], asset = botProfileRoute[2], guild = client.guilds.cache.get(guildId);
    if (!guild) return J(404, { error: 'bot_absent' });
    const cfg = obtenirConfigGuilde(guildId);
    if (asset) {
      if (!premiumOk(sess.user.id)) return J(403, { error: 'premium' });
      if (req.method !== 'POST' && req.method !== 'DELETE') return J(405, { error: 'method' });
      let value = null;
      if (req.method === 'POST') {
        let buf;
        try { buf = await readRaw(req, 8 * 1024 * 1024); } catch (e) {
          if (e.message === 'trop gros') return J(413, { error: 'too_big' });
          throw e;
        }
        const ext = sniffImage(buf);
        if (!ext) return J(400, { error: 'invalid_image' });
        const mime = ext === 'jpg' ? 'jpeg' : ext;
        value = `data:image/${mime};base64,${buf.toString('base64')}`;
      }
      try {
        await client.rest.patch(Routes.guildMember(guildId, '@me'), { body: { [asset]: value } });
      } catch (e) {
        console.error(`[WebDashboard] modification du profil (${asset}) sur ${guild.name} :`, e.message);
        return J(502, { error: 'discord_unavailable' });
      }
      console.log(`[WebDashboard] ${sess.user.username} a modifié le profil du bot (${asset}) sur ${guild.name}`);
      return J(200, { ok: true });
    }
    if (req.method === 'GET') {
      let member;
      try { member = await guild.members.fetchMe({ force: true }); }
      catch (e) {
        console.error(`[WebDashboard] lecture du profil sur ${guild.name} :`, e.message);
        return J(502, { error: 'discord_unavailable' });
      }
      const saved = cfg.bot_profile && typeof cfg.bot_profile === 'object' ? cfg.bot_profile : {};
      const userId = member.id;
      return J(200, {
        premium: premiumOk(sess.user.id),
        defaultName: client.user.username,
        nickname: typeof saved.nickname === 'string' ? saved.nickname : (cfg.bot_nickname || member.nickname || ''),
        font: FONT_KEYS.includes(saved.font) ? saved.font : 'normal',
        previewFont: PREVIEW_FONT_KEYS.includes(saved.previewFont) ? saved.previewFont : 'default',
        effect: normalizeBotProfileEffect(saved.effect),
        integrationColor: /^#[0-9a-f]{6}$/i.test(saved.integrationColor || '') ? saved.integrationColor : DEFAULT_PROFILE_COLOR,
        integrationColor2: /^#[0-9a-f]{6}$/i.test(saved.integrationColor2 || '') ? saved.integrationColor2 : '#ffffff',
        avatarUrl: member.avatar ? discordCdn.guildMemberAvatar(guildId, userId, member.avatar, { size: 512 }) : null,
        bannerUrl: member.banner ? discordCdn.guildMemberBanner(guildId, userId, member.banner, { size: 1024 }) : null
      });
    }
    if (req.method !== 'PUT') return J(405, { error: 'method' });
    if (!premiumOk(sess.user.id)) return J(403, { error: 'premium' });
    let body;
    try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
    if (!body || typeof body.nickname !== 'string' || typeof body.font !== 'string' || !FONT_KEYS.includes(body.font)) {
      return J(400, { error: 'invalid' });
    }
    const savedProfile = cfg.bot_profile && typeof cfg.bot_profile === 'object' ? cfg.bot_profile : {};
    const savedEffect = normalizeBotProfileEffect(savedProfile.effect);
    const savedPreviewFont = PREVIEW_FONT_KEYS.includes(savedProfile.previewFont) ? savedProfile.previewFont : 'default';
    const savedColor = /^#[0-9a-f]{6}$/i.test(savedProfile.integrationColor || '') ? savedProfile.integrationColor : DEFAULT_PROFILE_COLOR;
    const effect = body.effect === undefined ? savedEffect : normalizeBotProfileEffect(body.effect);
    const previewFont = body.previewFont === undefined ? savedPreviewFont : body.previewFont;
    const integrationColor = body.integrationColor === undefined ? savedColor : body.integrationColor;
    const savedColor2 = /^#[0-9a-f]{6}$/i.test(savedProfile.integrationColor2 || '') ? savedProfile.integrationColor2 : '#ffffff';
    const integrationColor2 = body.integrationColor2 === undefined ? savedColor2 : body.integrationColor2;
    if ((body.effect !== undefined && !isKnownBotProfileEffect(body.effect))
      || !/^#[0-9a-f]{6}$/i.test(String(integrationColor2))
      || !BOT_PROFILE_EFFECTS.includes(effect)
      || !PREVIEW_FONT_KEYS.includes(previewFont)
      || typeof integrationColor !== 'string'
      || !/^#[0-9a-f]{6}$/i.test(integrationColor)) {
      return J(400, { error: 'invalid_style' });
    }
    const rawNickname = body.nickname.trim();
    if (Array.from(rawNickname).length > 32 || /[\u0000-\u001f\u007f]/.test(rawNickname)) return J(400, { error: 'invalid_nickname' });
    const nickname = rawNickname ? styleNickname(rawNickname, body.font) : null;
    const previousNickname = cfg.bot_nickname, previousProfile = cfg.bot_profile;
    cfg.bot_nickname = nickname;
    cfg.bot_profile = { nickname: rawNickname, font: body.font, previewFont, effect, integrationColor, integrationColor2 };
    try {
      await client.rest.patch(Routes.guildMember(guildId, '@me'), {
        body: {
          nick: nickname,
          display_name_font_id: DISCORD_PROFILE_FONT_IDS[previewFont],
          display_name_effect_id: DISCORD_PROFILE_EFFECT_IDS[effect],
          // Le dégradé demande deux couleurs, les autres effets une seule
          display_name_colors: (effect === 'gradient' ? [integrationColor, integrationColor2] : [integrationColor])
            .map(c => Number.parseInt(c.slice(1), 16))
        }
      });
    }
    catch (e) {
      cfg.bot_nickname = previousNickname;
      cfg.bot_profile = previousProfile;
      console.error(`[WebDashboard] modification du pseudo sur ${guild.name} :`, e.message);
      const styleRejected = [400, 403, 404].includes(Number(e.status));
      return J(styleRejected ? 409 : 502, { error: styleRejected ? 'discord_style_unavailable' : 'discord_unavailable' });
    }
    await persister('configuration');
    console.log(`[WebDashboard] ${sess.user.username} a modifié le profil du bot sur ${guild.name}`);
    return J(200, { ok: true, nickname });
  }
  const accessRoute = p.match(/^\/api\/guilds\/(\d+)\/access$/);
  if (accessRoute) {
    const guild = client.guilds.cache.get(accessRoute[1]);
    if (!guild) return J(404, { error: 'bot_absent' });
    const access = await dashboardMemberAccess(client, guild.id, sess.user.id);
    if (!access?.manager) return J(403, { error: 'forbidden' });
    if (req.method === 'GET') return J(200, { pages: dashboardPageList(), roles: dashboardAccessValues(guild) });
    if (req.method !== 'PUT') return J(405, { error: 'method' });
    let body;
    try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
    const result = validateDashboardAccess(guild, body.roles);
    if (result.error) return J(400, { error: 'invalid', reason: result.error });
    const cfg = obtenirConfigGuilde(guild.id), before = JSON.parse(JSON.stringify(cfg.dashboard_access?.roles || []));
    cfg.dashboard_access = { roles: result.roles };
    await persister('configuration');
    recordDashboardHistory(guild.id, sess.user, 'access', 'access', before, result.roles);
    console.log(`[WebDashboard] ${sess.user.username} a modifié les accès au dashboard sur ${guild.name}`);
    return J(200, { ok: true, roles: dashboardAccessValues(guild) });
  }
  const historyRoute = p.match(/^\/api\/guilds\/(\d+)\/history(?:\/([a-f0-9]{20})\/restore)?$/);
  if (historyRoute) {
    const guild = client.guilds.cache.get(historyRoute[1]);
    if (!guild) return J(404, { error: 'bot_absent' });
    const access = await dashboardMemberAccess(client, guild.id, sess.user.id);
    if (!access) return J(403, { error: 'forbidden' });
    if (req.method === 'GET' && !historyRoute[2]) {
      const entries = dashboardHistoryOf(guild.id).filter(entry =>
        access.manager || entry.pageId === 'commands' && access.viewPages.includes('commands') || access.viewPages.includes(entry.pageId)
      ).map(entry => ({
        id: entry.id, at: entry.at, actorName: entry.actorName, pageId: entry.pageId,
        action: entry.action, labels: entry.labels,
        canRestore: access.manager || entry.kind === 'module' && access.editPages.includes(entry.pageId) ||
          entry.kind === 'commands' && access.editPages.includes('commands')
      }));
      return J(200, { entries });
    }
    if (req.method !== 'POST' || !historyRoute[2]) return J(405, { error: 'method' });
    const entry = dashboardHistoryOf(guild.id).find(item => item.id === historyRoute[2]);
    if (!entry) return J(404, { error: 'history_entry' });
    const requiredPage = entry.kind === 'commands' ? 'commands' : entry.pageId;
    if (entry.kind === 'config' || !canAccessDashboardPage(access, requiredPage, true)) return J(403, { error: 'forbidden' });
    if (entry.kind === 'module') {
      const mod = MODULES.find(item => item.id === entry.pageId && !item.internal);
      if (!mod) return J(400, { error: 'history_entry' });
      const { roleProblem } = require('../commands/roleMenu');
      const executor = await guild.members.fetch(sess.user.id).catch(() => null);
      const ctx = {
        guild, roleProblem, executor,
        chanIds: new Set(guild.channels.cache.filter(channel => TEXT_CHANNEL_TYPES.includes(channel.type)).map(channel => channel.id)),
        catIds: new Set(guild.channels.cache.filter(channel => channel.type === CATEGORY_TYPE).map(channel => channel.id))
      };
      const current = readValues(mod, guild.id), dest = target(mod, guild.id), staged = [];
      for (const key of entry.changedKeys || []) {
        const field = mod.fields.find(item => item.key === key);
        if (!field || !(key in entry.before)) continue;
        if (field.premium && !premiumOk(sess.user.id)) return J(403, { error: 'premium', field: key });
        const checked = checkField(field, entry.before[key], getPath(dest, key), ctx);
        if (checked.err) return J(400, { error: 'invalid', field: key, reason: checked.err });
        staged.push([field, checked.value]);
      }
      const next = { ...current };
      for (const [field, value] of staged) next[field.key] = field.type === 'color' ? '#' + value.toString(16).padStart(6, '0') : (value === null ? '' : value);
      if (mod.check) {
        const problem = mod.check(next);
        if (problem) return J(400, { error: 'invalid', reason: problem });
      }
      for (const [field, value] of staged) {
        if ((field.emptyDelete && value === '') || (field.type === 'bool' && field.delWhen !== undefined && value === field.delWhen)) delPath(dest, field.key);
        else setPath(dest, field.key, value);
        if (field.after) field.after(dest, value);
      }
      if (mod.id === 'automod' && staged.some(([field]) => field.type.startsWith('am'))) AM.syncFlags(dest);
      if (mod.id === 'security' && staged.some(([field]) => field.key === 'security_antinuke')) SEC.syncFlags(dest);
      await commit(mod, guild.id);
      recordDashboardHistory(guild.id, sess.user, 'module', mod.id, current, readValues(mod, guild.id), 'restore');
    } else if (entry.kind === 'commands') {
      const customization = require('./commandCustomization');
      const reason = customization.validateSettings(client, guild.id, entry.before);
      if (reason) return J(400, { error: 'invalid', reason });
      const cfg = obtenirConfigGuilde(guild.id), before = JSON.parse(JSON.stringify(cfg.command_settings || {}));
      customization.saveSettings(guild.id, entry.before);
      recordDashboardHistory(guild.id, sess.user, 'commands', 'commands', before, JSON.parse(JSON.stringify(cfg.command_settings || {})), 'restore');
    } else if (entry.kind === 'access' && access.manager) {
      const validated = validateDashboardAccess(guild, entry.before);
      if (validated.error) return J(400, { error: 'invalid', reason: validated.error });
      const cfg = obtenirConfigGuilde(guild.id), before = JSON.parse(JSON.stringify(cfg.dashboard_access?.roles || []));
      cfg.dashboard_access = { roles: validated.roles };
      await persister('configuration');
      recordDashboardHistory(guild.id, sess.user, 'access', 'access', before, validated.roles, 'restore');
    } else {
      return J(400, { error: 'history_entry' });
    }
    return J(200, { ok: true });
  }
  const configBackupRoute = p.match(/^\/api\/guilds\/(\d+)\/config-backup$/);
  if (configBackupRoute) {
    const guild = client.guilds.cache.get(configBackupRoute[1]);
    if (!guild) return J(404, { error: 'bot_absent' });
    const access = await dashboardMemberAccess(client, guild.id, sess.user.id);
    if (!access?.manager) return J(403, { error: 'forbidden' });
    if (req.method === 'GET') return J(200, { config: exportDashboardConfig(client, guild) });
    if (req.method !== 'POST') return J(405, { error: 'method' });
    let body;
    try { body = await readBody(req, 2_000_000); } catch { return J(400, { error: 'invalid' }); }
    let bundle = body.config;
    if (body.sourceGuildId) {
      const sourceGuild = client.guilds.cache.get(String(body.sourceGuildId));
      const sourceAccess = sourceGuild && await dashboardMemberAccess(client, sourceGuild.id, sess.user.id);
      if (!sourceAccess?.manager) return J(403, { error: 'source_forbidden' });
      bundle = exportDashboardConfig(client, sourceGuild);
    }
    const result = await importDashboardConfig(client, guild, sess.user, bundle);
    if (result.error) return J(result.premium ? 403 : 400, { error: result.premium ? 'premium' : 'invalid', reason: result.error });
    console.log(`[WebDashboard] ${sess.user.username} a importé une configuration sur ${guild.name}`);
    return J(200, { ok: true, ...result });
  }
  const healthRoute = p.match(/^\/api\/guilds\/(\d+)\/health$/);
  if (healthRoute) {
    if (req.method !== 'GET') return J(405, { error: 'method' });
    const guild = client.guilds.cache.get(healthRoute[1]);
    if (!guild) return J(404, { error: 'bot_absent' });
    return J(200, dashboardHealth(client, guild));
  }
  /* Blog : sauvegarde d'un article depuis l'éditeur (réservé au propriétaire du bot) */
  if (p === '/api/blog' && req.method === 'PUT') {
    if (!require('./constants').IDS_PROPRIETAIRES.has(String(sess.user?.id))) return J(403, { error: 'forbidden' });
    let article;
    try { article = await readBody(req, 4_000_000); } catch { return J(400, { error: 'invalid' }); }
    const erreur = require('./changelog').enregistrer(article);
    if (erreur) return J(400, { error: erreur });
    return J(200, { ok: true });
  }
  /* Éditeur : envoi de l'annonce sur Discord (réservé au propriétaire du bot) */
  if (p === '/api/blog-discord' && req.method === 'POST') {
    if (!require('./constants').IDS_PROPRIETAIRES.has(String(sess.user?.id))) return J(403, { error: 'forbidden' });
    let annonce;
    try { annonce = await readBody(req, 200000); } catch { return J(400, { error: 'invalid' }); }
    try {
      const { annoncer, annoncerLogsProtection } = require('../handlers/updateNotifier');
      const { logsProtection, ...contenu } = annonce;
      const erreur = await annoncer(client, contenu);
      // « déjà envoyée » dans le salon principal n'empêche pas l'envoi dans les logs-protection
      if (erreur && !(erreur === 'deja' && logsProtection === true)) return J(400, { error: erreur });
      const logs = logsProtection === true ? await annoncerLogsProtection(client, contenu) : null;
      return J(200, { ok: true, deja: erreur === 'deja', logs });
    } catch (e) {
      console.error('[Update] envoi depuis l\'éditeur :', e.message);
      return J(500, { error: 'envoi' });
    }
  }
  /* Blog : suppression d'un article (réservé au propriétaire du bot) */
  const blogm = p.match(/^\/api\/blog\/([^/]{1,40})$/);
  if (blogm && req.method === 'DELETE') {
    if (!require('./constants').IDS_PROPRIETAIRES.has(String(sess.user?.id))) return J(403, { error: 'forbidden' });
    let version = '';
    try { version = decodeURIComponent(blogm[1]); } catch { return J(400, { error: 'bad_version' }); }
    if (!require('./changelog').supprimer(version)) return J(400, { error: 'bad_version' });
    return J(200, { ok: true, version });
  }
  /* Synthèse de l'accueil : infractions / avertissements / notes sur 7 jours + total des membres (serveurs où CoreLab est présent) */
  if (p === '/api/me/summary' && req.method === 'GET') {
    try {
      const { store } = require('./data');
      const { chargerDonnees } = require('./data');
      const sanctions = require('./sanctionsLog');
      const since = Date.now() - 7 * 24 * 3600 * 1000;
      const recent = d => { const t = new Date(d).getTime(); return Number.isFinite(t) && t >= since; };
      const ids = new Set(sess.guilds.filter(g => client.guilds.cache.has(g.id)).map(g => g.id));
      let infractions = 0, warns = 0, notes = 0, members = 0;
      for (const id of ids) {
        members += client.guilds.cache.get(id)?.memberCount || 0;
        infractions += sanctions.lister(id).filter(e => e.ts >= since).length;
        for (const h of Object.values((store.infractions || {})[id] || {})) {
          if (Array.isArray(h)) infractions += h.filter(e => e && e.date && recent(e.date)).length;
        }
      }
      for (const list of Object.values(store.warns || {})) {
        if (Array.isArray(list)) warns += list.filter(w => w && ids.has(String(w.guild_id)) && recent(w.date)).length;
      }
      const nd = chargerDonnees('mod_notes.json', {});
      for (const id of ids) {
        for (const list of Object.values(nd[id] || {})) {
          if (Array.isArray(list)) notes += list.filter(n => n && recent(n.date)).length;
        }
      }
      return J(200, { infractions, warns, notes, members, servers: ids.size });
    } catch (e) {
      console.error('[WebDashboard] summary :', e.message);
      return J(500, { error: 'summary' });
    }
  }
  if (p === '/api/logout' && req.method === 'POST') { return J(200, { ok: true }); }

  /* ---------- Notifications (YouTube, Twitch, TikTok, Instagram, Medal, Blog) ---------- */
  const nm = p.match(/^\/api\/guilds\/(\d+)\/notifs$/);
  if (nm) {
    if (!sess.guilds.some(g => g.id === nm[1])) return J(403, { error: 'forbidden' });
    const nGuild = client.guilds.cache.get(nm[1]);
    if (!nGuild) return J(404, { error: 'bot_absent' });
    let nBody = {};
    if (req.method === 'POST') { try { nBody = await readBody(req); } catch { return J(400, { error: 'invalid' }); } }
    else if (req.method !== 'GET') return J(405, { error: 'method' });
    try {
      const r = await require('./dashboardNotifs').handle({ guild: nGuild, method: req.method, body: nBody, premium: premiumOk(sess.user.id) });
      if (req.method === 'POST' && r.code === 200) console.log(`[WebDashboard] ${sess.user.username} a modifié les notifications (${nBody.action}) sur ${nGuild.name}`);
      return J(r.code, r.body);
    } catch (e) {
      console.error('[WebDashboard] notifications :', e.message);
      return J(500, { error: 'notifs' });
    }
  }

  const aum = p.match(/^\/api\/guilds\/(\d+)\/audit-media\/([\w-]+\.(?:png|jpg|gif|webp))$/);
  if (aum) {
    if (req.method !== 'GET') return J(405, { error: 'method' });
    if (!sess.guilds.some(g => g.id === aum[1])) return J(403, { error: 'forbidden' });
    const f = require('./auditJournal').cheminMedia(aum[1], aum[2]);
    if (!f) return J(404, { error: 'not_found' });
    const ext = aum[2].split('.').pop();
    res.writeHead(200, { 'Content-Type': { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext], 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', ...cors(ORIGIN) });
    return res.end(require('fs').readFileSync(f));
  }

  /* ---------- Transcripts des tickets fermés ---------- */
  const trl = p.match(/^\/api\/guilds\/(\d+)\/transcripts$/);
  if (trl) {
    if (req.method !== 'GET') return J(405, { error: 'method' });
    if (!sess.guilds.some(g => g.id === trl[1])) return J(403, { error: 'forbidden' });
    if (!client.guilds.cache.get(trl[1])) return J(404, { error: 'bot_absent' });
    try {
      const ta = require('./transcriptArchive');
      const base = new URL(REDIRECT).origin;
      return J(200, {
        transcripts: ta.lister(trl[1]).map(t => {
          const s = ta.signer(trl[1], t.file, SECRET);
          return { id: t.id, name: t.name, user: t.user, closedBy: t.closedBy, ts: t.ts, messages: t.messages, url: `${base}/panel/transcript/${trl[1]}/${t.file}?exp=${s.exp}&sig=${s.sig}` };
        })
      });
    } catch (e) {
      console.error('[WebDashboard] transcripts :', e.message);
      return J(500, { error: 'transcripts' });
    }
  }

  /* ---------- Journal d'audit : évènements négatifs (messages supprimés, sanctions, départs…) ---------- */
  const au = p.match(/^\/api\/guilds\/(\d+)\/audit$/);
  if (au) {
    if (req.method !== 'GET') return J(405, { error: 'method' });
    if (!sess.guilds.some(g => g.id === au[1])) return J(403, { error: 'forbidden' });
    if (!client.guilds.cache.get(au[1])) return J(404, { error: 'bot_absent' });
    try {
      return J(200, require('./auditJournal').pourDashboard(au[1], {
        type: url.searchParams.get('type') || '', q: url.searchParams.get('q') || '',
        before: url.searchParams.get('before'), limit: url.searchParams.get('limit'),
        actor: url.searchParams.get('actor') || '', action: url.searchParams.get('action') || '',
        target: url.searchParams.get('target') || '', channel: url.searchParams.get('channel') || '',
        role: url.searchParams.get('role') || '',
        roleName: client.guilds.cache.get(au[1])?.roles.cache.get(url.searchParams.get('role') || '')?.name || '',
        from: url.searchParams.get('from') || '', to: url.searchParams.get('to') || ''
      }));
    } catch (e) {
      console.error('[WebDashboard] audit :', e.message);
      return J(500, { error: 'audit' });
    }
  }

  /* ---------- Liste des membres (sélecteur du dashboard) : recherche par pseudo / ID, ou résolution d'une liste d'ID ---------- */
  const memr = p.match(/^\/api\/guilds\/(\d+)\/members$/);
  if (memr) {
    if (req.method !== 'GET') return J(405, { error: 'method' });
    if (!sess.guilds.some(g => g.id === memr[1])) return J(403, { error: 'forbidden' });
    const mg = client.guilds.cache.get(memr[1]);
    if (!mg) return J(404, { error: 'bot_absent' });
    try {
      const bots = url.searchParams.get('bots') === '1';
      const ser = m => ({
        id: m.id, username: m.user.username, display_name: m.displayName,
        avatar: m.displayAvatarURL({ extension: 'png', size: 64 }), bot: !!m.user.bot
      });
      const ids = String(url.searchParams.get('ids') || '').split(',').map(x => x.trim()).filter(x => /^\d{17,20}$/.test(x)).slice(0, 50);
      if (ids.length) {
        const found = await Promise.all(ids.map(id => mg.members.cache.get(id) || mg.members.fetch(id).catch(() => null)));
        return J(200, { members: found.filter(Boolean).map(ser) });
      }
      const q = String(url.searchParams.get('q') || '').trim().replace(/^@/, '').slice(0, 60);
      const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit'), 10) || 25, 1), 25);
      const ok = m => m && (bots || !m.user.bot);
      const low = q.toLowerCase();
      let list = [];
      if (/^\d{17,20}$/.test(q)) {
        const m = mg.members.cache.get(q) || await mg.members.fetch(q).catch(() => null);
        if (ok(m)) list.push(m);
      } else {
        const name = m => [m.displayName, m.user.username, m.user.globalName || ''].map(x => x.toLowerCase());
        const match = m => !low || name(m).some(x => x.includes(low));
        const rang = m => (name(m).some(x => x === low) ? 0 : name(m).some(x => x.startsWith(low)) ? 1 : 2);
        list = [...mg.members.cache.values()].filter(m => ok(m) && match(m));
        if (list.length < limit) { // le cache peut être partiel : compléter via Discord (préfixe du pseudo)
          const more = await mg.members.fetch(low ? { query: low, limit } : { limit: 100 }).catch(() => null);
          if (more) for (const m of more.values()) if (ok(m) && match(m) && !list.some(x => x.id === m.id)) list.push(m);
        }
        list.sort((a, b) => (low ? rang(a) - rang(b) : 0) || a.displayName.localeCompare(b.displayName, 'fr'));
      }
      return J(200, { members: list.slice(0, limit).map(ser) });
    } catch (e) {
      console.error('[WebDashboard] membres :', e.message);
      return J(500, { error: 'members' });
    }
  }

  /* ---------- Activation des commandes slash et à préfixe ---------- */
  const cm = p.match(/^\/api\/guilds\/(\d+)\/commands$/);
  if (cm) {
    if (!sess.guilds.some(g => g.id === cm[1])) return J(403, { error: 'forbidden' });
    const cGuild = client.guilds.cache.get(cm[1]);
    if (!cGuild) return J(404, { error: 'bot_absent' });
    const customization = require('./commandCustomization');
    try {
      if (req.method === 'GET') {
        return J(200, { commands: customization.listCommands(client, cm[1]) });
      }
      if (req.method === 'PUT') {
        let body;
        try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
        const reason = customization.validateSettings(client, cm[1], body.settings);
        if (reason) return J(400, { error: 'invalid', reason });
        const before = JSON.parse(JSON.stringify(obtenirConfigGuilde(cm[1]).command_settings || {}));
        customization.saveSettings(cm[1], body.settings);
        const after = JSON.parse(JSON.stringify(obtenirConfigGuilde(cm[1]).command_settings || {}));
        recordDashboardHistory(cm[1], sess.user, 'commands', 'commands', before, after);
        console.log(`[WebDashboard] ${sess.user.username} a personnalisé les commandes sur ${cGuild.name}`);
        return J(200, { ok: true, commands: customization.listCommands(client, cm[1]) });
      }
      return J(405, { error: 'method' });
    } catch (e) {
      console.error('[WebDashboard] personnalisation commandes :', e.message);
      return J(500, { error: 'commands', reason: e.message });
    }
  }

  const art = p.match(/^\/api\/guilds\/(\d+)\/autoresponses\/toggle$/);
  if (art) {
    const guildId = art[1];
    if (!sess.guilds.some(g => g.id === guildId)) return J(403, { error: 'forbidden' });
    if (!client.guilds.cache.get(guildId)) return J(404, { error: 'bot_absent' });
    if (req.method !== 'POST') return J(405, { error: 'method' });
    const cfg = obtenirConfigGuilde(guildId);
    cfg.autoresponse_enabled = cfg.autoresponse_enabled === false ? true : false;
    persister('configuration');
    return J(200, { enabled: cfg.autoresponse_enabled });
  }

  const ar = p.match(/^\/api\/guilds\/(\d+)\/autoresponses(?:\/(\d+))?$/);
  if (ar) {
    const [, guildId, responseIndex] = ar;
    if (!sess.guilds.some(g => g.id === guildId)) return J(403, { error: 'forbidden' });
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return J(404, { error: 'bot_absent' });
    const cfg = obtenirConfigGuilde(guildId);
    const { store, persist } = require('./data');
    if (!store.autoresponses) store.autoresponses = {};
    if (!Array.isArray(store.autoresponses[guildId])) store.autoresponses[guildId] = [];
    const bucket = store.autoresponses[guildId];

    const normalize = body => {
      const keyword = typeof body.keyword === 'string' ? body.keyword.trim() : '';
      const response = typeof body.response === 'string' ? body.response.trim() : '';
      const mode = body.mode === 'exact' ? 'exact' : 'contains';
      const enabled = body.enabled !== false;
      const channelIds = Array.isArray(body.channelIds)
        ? [...new Set(body.channelIds.map(String).slice(0, 50))]
        : [];
      const roleIds = Array.isArray(body.roleIds)
        ? [...new Set(body.roleIds.map(String).slice(0, 50))]
        : [];
      if (!keyword || keyword.length > 100) return { error: 'Le mot-clé est obligatoire et doit contenir au maximum 100 caractères.' };
      if (!response || response.length > 1000) return { error: 'La réponse est obligatoire et doit contenir au maximum 1 000 caractères.' };
      const validChannels = new Set(guild.channels.cache.filter(c => TEXT_CHANNEL_TYPES.includes(c.type)).map(c => c.id));
      const validRoles = new Set(guild.roles.cache.filter(r => r.id !== guild.id).map(r => r.id));
      if (channelIds.some(id => !validChannels.has(id))) return { error: 'Un salon sélectionné n’existe plus.' };
      if (roleIds.some(id => !validRoles.has(id))) return { error: 'Un rôle sélectionné n’existe plus.' };
      return { value: { keyword, response, mode, enabled, channelIds, roleIds } };
    };

    if (req.method === 'GET') {
      return J(200, {
        enabled: cfg.autoresponse_enabled !== false,
        responses: bucket.map((item, index) => ({
          index,
          keyword: String(item.keyword || ''),
          response: String(item.response || ''),
          mode: item.mode === 'exact' ? 'exact' : 'contains',
          enabled: item.enabled !== false,
          channelIds: Array.isArray(item.channelIds) ? item.channelIds.map(String) : [],
          roleIds: Array.isArray(item.roleIds) ? item.roleIds.map(String) : []
        }))
      });
    }

    if (req.method === 'POST' || req.method === 'PUT') {
      let body;
      try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
      const normalized = normalize(body);
      if (normalized.error) return J(400, { error: 'invalid', reason: normalized.error });

      if (req.method === 'POST') {
        if (bucket.some(item => String(item.keyword).toLowerCase() === normalized.value.keyword.toLowerCase())) {
          return J(400, { error: 'invalid', reason: 'Ce mot-clé existe déjà.' });
        }
        bucket.push(normalized.value);
      } else {
        const index = Number(responseIndex);
        if (!Number.isInteger(index) || index < 0 || index >= bucket.length) return J(404, { error: 'not_found' });
        const existing = bucket[index];
        if (bucket.some((item, i) => i !== index && String(item.keyword).toLowerCase() === normalized.value.keyword.toLowerCase())) {
          return J(400, { error: 'invalid', reason: 'Ce mot-clé existe déjà.' });
        }
        bucket[index] = { ...existing, ...normalized.value };
      }
      persist('autoresponses');
      return J(200, { ok: true, enabled: cfg.autoresponse_enabled !== false, responses: bucket });
    }

    if (req.method === 'DELETE') {
      const index = Number(responseIndex);
      if (!Number.isInteger(index) || index < 0 || index >= bucket.length) return J(404, { error: 'not_found' });
      bucket.splice(index, 1);
      persist('autoresponses');
      return J(200, { ok: true, responses: bucket });
    }
    return J(405, { error: 'method' });
  }

  const ss = p.match(/^\/api\/guilds\/(\d+)\/serverstats$/);
  if (ss) {
    const guildId = ss[1];
    if (!sess.guilds.some(g => g.id === guildId)) return J(403, { error: 'forbidden' });
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return J(404, { error: 'bot_absent' });
    const cfg = obtenirConfigGuilde(guildId);
    const stats = require('./serverStatsCounters');

    if (req.method === 'GET') {
      await stats.preparerCompteurs(guild, ['humains', 'bots', 'en_ligne']);
      const counters = Array.isArray(cfg.serverstats_counters) ? cfg.serverstats_counters : [];
      return J(200, {
        enabled: cfg.serverstats_enabled !== false,
        categoryId: cfg.serverstats_category_id ? String(cfg.serverstats_category_id) : '',
        counters: counters.map(counter => ({
          type: String(counter.type),
          channelId: String(counter.channelId),
        })).filter(counter => stats.TYPES_COMPTEURS[counter.type]),
        types: Object.entries(stats.TYPES_COMPTEURS).map(([type, def]) => ({
          type,
          label: def.libelle,
          emoji: def.emoji,
          value: stats.calculerValeur(guild, type),
        })),
      });
    }

    if (req.method === 'PUT') {
      let body;
      try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
      const enabled = body.enabled !== false;
      const types = Array.isArray(body.types)
        ? [...new Set(body.types.map(String).filter(type => stats.TYPES_COMPTEURS[type]))]
        : [];
      const categoryId = typeof body.categoryId === 'string' ? body.categoryId : '';
      if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return J(403, { error: 'invalid', reason: 'Le bot doit avoir la permission Gérer les salons.' });
      }

      if (!enabled) {
        const oldCounters = Array.isArray(cfg.serverstats_counters) ? cfg.serverstats_counters : [];
        for (const counter of oldCounters) {
          await guild.channels.cache.get(String(counter.channelId))
            ?.delete('CoreLab Dashboard : statistiques désactivées')
            .catch(() => {});
        }
        const oldCategoryId = cfg.serverstats_category_id ? String(cfg.serverstats_category_id) : '';
        if (oldCategoryId) {
          await guild.channels.cache.get(oldCategoryId)
            ?.delete('CoreLab Dashboard : statistiques désactivées')
            .catch(() => {});
        }
        cfg.serverstats_counters = [];
        cfg.serverstats_category_id = null;
        cfg.serverstats_enabled = false;
        persister('configuration');
        return J(200, { ok: true, enabled: false, categoryId: '', counters: [] });
      }

      if (!types.length) {
        return J(400, { error: 'invalid', reason: 'Sélectionne au moins un compteur avant d’activer les statistiques.' });
      }

      let category = categoryId ? guild.channels.cache.get(categoryId) : null;
      if (category && category.type !== ChannelType.GuildCategory) category = null;

      if (types.length && body.createCategory) {
        if (!category) {
          category = await guild.channels.create({
            name: '📊 CoreLabStats',
            type: ChannelType.GuildCategory,
            permissionOverwrites: [{
              id: guild.roles.everyone.id,
              allow: [PermissionFlagsBits.ViewChannel],
              deny: [PermissionFlagsBits.Connect],
            }],
          }).catch(() => null);
        }
      } else if (categoryId && !category) {
        return J(400, { error: 'invalid', reason: 'La catégorie sélectionnée n’existe plus.' });
      }

      if (types.length && !category) {
        return J(400, { error: 'invalid', reason: 'Sélectionne ou crée une catégorie pour les compteurs.' });
      }

      const oldCounters = Array.isArray(cfg.serverstats_counters) ? cfg.serverstats_counters : [];
      const selected = new Set(types);
      const next = [];

      await stats.preparerCompteurs(guild, types);
      for (const counter of oldCounters) {
        const channel = guild.channels.cache.get(String(counter.channelId));
        if (selected.has(counter.type) && channel) {
          await channel.setName(stats.construireNomSalon(counter.type, stats.calculerValeur(guild, counter.type)))
            .catch(() => {});
          next.push({ type: counter.type, channelId: channel.id });
          selected.delete(counter.type);
        } else if (channel) {
          await channel.delete('CoreLab Dashboard : compteur retiré').catch(() => {});
        }
      }

      for (const type of types) {
        if (!selected.has(type)) continue;
        const channel = await guild.channels.create({
          name: stats.construireNomSalon(type, stats.calculerValeur(guild, type)),
          type: ChannelType.GuildVoice,
          parent: category.id,
          permissionOverwrites: [{
            id: guild.roles.everyone.id,
            allow: [PermissionFlagsBits.ViewChannel],
            deny: [PermissionFlagsBits.Connect],
          }],
        }).catch(() => null);
        if (channel) next.push({ type, channelId: channel.id });
      }

      // Catégorie tout en haut, tout de suite (nouvelle ou déjà existante).
      const erreurPlacement = await stats.remonterCategorie(guild, category);

      cfg.serverstats_counters = next;
      cfg.serverstats_category_id = types.length && category ? category.id : null;
      cfg.serverstats_enabled = types.length > 0;
      if (!types.length && cfg.serverstats_category_id) {
        await guild.channels.cache.get(cfg.serverstats_category_id)?.delete('CoreLab Dashboard : aucun compteur').catch(() => {});
        cfg.serverstats_category_id = null;
      } else if (!types.length) {
        if (categoryId) await guild.channels.cache.get(categoryId)?.delete('CoreLab Dashboard : aucun compteur').catch(() => {});
      }
      persister('configuration');
      return J(200, { ok: true, enabled: cfg.serverstats_enabled, categoryId: cfg.serverstats_category_id, counters: next,
        warning: erreurPlacement ? `Catégorie non remontée : ${erreurPlacement}` : undefined });
    }
    return J(405, { error: 'method' });
  }

  // ---------- Envoi immédiat d'une annonce (sans toucher à la programmation) ----------
  //   POST /api/guilds/:id/announcements/send-now     { message, channelId, image?: dataURL, announcementId? }
  //   POST /api/guilds/:id/announcements/:annId/send  (envoie l'annonce enregistrée, image comprise)
  const annSend = p.match(/^\/api\/guilds\/(\d+)\/announcements\/(?:(send-now)|([\w-]{1,40})\/send)$/);
  if (annSend) {
    const [, guildId, isNow, annId] = annSend;
    if (req.method !== 'POST') return J(405, { error: 'method' });
    if (!sess.guilds.some(g => g.id === guildId)) return J(403, { error: 'forbidden' });
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return J(404, { error: 'bot_absent' });
    const { getGuildBucket } = require('./config');
    const list = getGuildBucket(guildId, 'scheduled', []);

    const lastKey = `${sess.user.id}:${guildId}`;
    if (Date.now() - (ANN_SEND_LAST.get(lastKey) || 0) < 3000) return J(429, { error: 'too_fast' });

    let body = {};
    try { body = await readBody(req, isNow ? 12 * 1024 * 1024 : 2000); } catch (e) {
      return e && e.message === 'trop gros' ? J(413, { error: 'too_big' }) : J(400, { error: 'invalid' });
    }

    let message, channelId, files = [];
    const savedFile = entry => (entry && entry.imagePath && fs.existsSync(entry.imagePath)) ? [entry.imagePath] : [];
    if (annId) {
      const entry = list.find(e => String(e.id) === annId);
      if (!entry) return J(404, { error: 'not_found_announcement' });
      message = String(entry.message || '').trim();
      channelId = String(entry.channelId || '');
      files = savedFile(entry);
    } else {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return J(400, { error: 'invalid', reason: 'Données invalides.' });
      message = typeof body.message === 'string' ? body.message.trim() : '';
      channelId = String(body.channelId || '');
      if (typeof body.image === 'string' && body.image) {
        const head = /^data:image\/(?:png|jpeg|gif|webp);base64,/i.exec(body.image.slice(0, 60));
        if (!head) return J(400, { error: 'invalid_image' });
        const buf = Buffer.from(body.image.slice(head[0].length), 'base64');
        if (buf.length > 8 * 1024 * 1024) return J(413, { error: 'too_big' });
        const ext = sniffImage(buf);
        if (!ext) return J(400, { error: 'invalid_image' });
        files = [{ attachment: buf, name: `annonce.${ext}` }];
      } else if (typeof body.announcementId === 'string' && /^[\w-]{1,40}$/.test(body.announcementId)) {
        files = savedFile(list.find(e => String(e.id) === body.announcementId));
      }
    }
    if (!message || message.length > 1900) return J(400, { error: 'invalid', reason: 'Le message doit faire entre 1 et 1 900 caractères.' });
    const channel = guild.channels.cache.get(channelId);
    if (!channel || !TEXT_CHANNEL_TYPES.includes(channel.type)) return J(400, { error: 'invalid', reason: 'Choisis un salon textuel de ce serveur.' });
    const perms = guild.members.me ? channel.permissionsFor(guild.members.me) : null;
    const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
    if (files.length) need.push(PermissionFlagsBits.AttachFiles);
    if (!perms || !perms.has(need)) return J(403, { error: 'missing_permissions' });

    // Mentions autorisées : calculées ici à partir du texte (on ne fait pas confiance au client)
    const roleIds = [...new Set([...message.matchAll(/<@&(\d{17,20})>/g)].map(m => m[1]))].filter(id => guild.roles.cache.has(id));
    const wantsEveryone = /(^|\s)@(everyone|here)(?=\s|$|[.,!?;:])/.test(message);
    const canPingAll = perms.has(PermissionFlagsBits.MentionEveryone);
    const warnings = [];
    if (wantsEveryone && !canPingAll) warnings.push('everyone');
    if (roleIds.some(id => !guild.roles.cache.get(id).mentionable) && !canPingAll) warnings.push('roles');

    ANN_SEND_LAST.set(lastKey, Date.now());
    try {
      const sent = await channel.send({
        content: message,
        files,
        allowedMentions: { parse: wantsEveryone ? ['users', 'everyone'] : ['users'], roles: roleIds }
      });
      console.log(`[WebDashboard] ${sess.user.username} a envoyé une annonce immédiate sur ${guild.name} (#${channel.name})`);
      return J(200, { ok: true, messageId: sent.id, warnings });
    } catch (e) {
      console.error('[WebDashboard] Envoi immédiat impossible:', e.message);
      return J(502, { error: 'send_failed', reason: 'Discord a refusé le message.' });
    }
  }

  // ---------- Page « Hall of Fame & votes » du dashboard (voir dashCommunity.js) ----------
  if (await require('./dashCommunity').handle({ req, p, J, sess, client, readBody })) return;

  // ---------- Page « Messages » du dashboard : publier / modifier / modèles / menus (voir dashMessages.js) ----------
  if (await require('./dashMessages').handle({ req, p, J, sess, client, readBody, ANN_SEND_LAST, TEXT_CHANNEL_TYPES })) return;

  // ---------- Page « Messages privés » : envoi de MP à des membres / rôles (voir dashDM.js) ----------
  if (await require('./dashDM').handle({ req, p, J, sess, client, readBody })) return;

  // ---------- Page « Rôles » : nom, couleur, permissions, création / suppression (voir dashRoles.js) ----------
  if (await require('./dashRoles').handle({ req, p, J, sess, client, readBody })) return;

  // ---------- Annonces programmées (même stockage que /planifier) ----------
  // ---------- Image d'une annonce (envoyée depuis le PC) ----------
  const annImg = p.match(/^\/api\/guilds\/(\d+)\/announcements\/([\w-]{1,40})\/image$/);
  if (annImg) {
    const [, guildId, annId] = annImg;
    if (!sess.guilds.some(g => g.id === guildId)) return J(403, { error: 'forbidden' });
    if (!client.guilds.cache.get(guildId)) return J(404, { error: 'bot_absent' });
    const { getGuildBucket, setGuildBucket } = require('./config');
    const { dossierPersistant } = require('./persistentPath');
    const DIR = dossierPersistant('src/data/scheduled_images', 'scheduled_images');
    const list = getGuildBucket(guildId, 'scheduled', []);
    const entry = list.find(e => String(e.id) === annId);
    if (!entry) return J(404, { error: 'not_found_announcement' });
    const removeOld = keep => {
      if (entry.imagePath && entry.imagePath !== keep && fs.existsSync(entry.imagePath)) {
        try { fs.unlinkSync(entry.imagePath); } catch { }
      }
    };
    if (req.method === 'GET') {
      if (!entry.imagePath || !fs.existsSync(entry.imagePath)) return J(404, { error: 'image_not_found' });
      const type = ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' })[path.extname(entry.imagePath).toLowerCase()];
      if (!type) return J(404, { error: 'image_not_found' });
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', ...cors(ORIGIN) });
      return res.end(fs.readFileSync(entry.imagePath));
    }
    if (req.method === 'POST') {
      let buf;
      try { buf = await readRaw(req, 8 * 1024 * 1024); } catch (e) {
        if (e.message === 'trop gros') return J(413, { error: 'too_big' });
        throw e;
      }
      const ext = sniffImage(buf);
      if (!ext) return J(400, { error: 'invalid_image' });
      fs.mkdirSync(DIR, { recursive: true });
      const file = path.join(DIR, `${guildId}_${entry.id}_${Date.now()}.${ext}`);
      fs.writeFileSync(file, buf);
      removeOld(file);
      entry.imagePath = file;
      setGuildBucket(guildId, 'scheduled', list);
      return J(200, { ok: true, hasImage: true });
    }
    if (req.method === 'DELETE') {
      removeOld(null);
      entry.imagePath = null;
      setGuildBucket(guildId, 'scheduled', list);
      return J(200, { ok: true, hasImage: false });
    }
    return J(405, { error: 'method' });
  }

  const ann = p.match(/^\/api\/guilds\/(\d+)\/announcements(?:\/([\w-]{1,40}))?$/);
  if (ann) {
    const [, guildId, annId] = ann;
    if (!sess.guilds.some(g => g.id === guildId)) return J(403, { error: 'forbidden' });
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return J(404, { error: 'bot_absent' });
    const { getGuildBucket, setGuildBucket } = require('./config');
    const MAX_ANNONCES = 20;
    const REPEATS = { once: 0, day: 86400000, week: 604800000, month: 0 };
    const list = getGuildBucket(guildId, 'scheduled', []);
    const view = e => ({
      id: String(e.id),
      message: e.message || '',
      channelId: String(e.channelId || ''),
      nextRun: e.nextRun,
      repeat: e.repeat || 'custom',
      intervalMs: Number(e.intervalMs) || 0,
      intervalValue: e.intervalValue ?? null,
      intervalUnit: e.intervalUnit ?? null,
      hasImage: !!e.imagePath,
      paused: !!e.paused,
      lastRun: e.lastRun || null
    });
    const validate = (body, isNew) => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Données invalides.' };
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message || message.length > 1900) return { error: 'Le message doit faire entre 1 et 1 900 caractères.' };
      const channelId = String(body.channelId || '');
      if (!guild.channels.cache.some(ch => ch.id === channelId && TEXT_CHANNEL_TYPES.includes(ch.type))) {
        return { error: 'Choisis un salon textuel de ce serveur.' };
      }
      const nextRun = Number(body.nextRun);
      if (!Number.isFinite(nextRun) || nextRun > Date.now() + 366 * 86400000) return { error: 'Date du premier envoi invalide.' };
      if (isNew && nextRun < Date.now() - 60000) return { error: 'Le premier envoi doit être dans le futur.' };
      const repeat = String(body.repeat || 'once');
      if (!(repeat in REPEATS) && !(repeat === 'custom' && !isNew)) return { error: 'Répétition invalide.' };
      return { data: {
        message, channelId, nextRun: Math.round(nextRun), repeat,
        intervalMs: REPEATS[repeat],
        dayOfMonth: repeat === 'month' ? new Date(nextRun).getDate() : undefined,
        paused: body.paused === true
      } };
    };
    let body = null;
    if (req.method === 'POST' || req.method === 'PUT') {
      try { body = await readBody(req, 20000); } catch { return J(400, { error: 'invalid' }); }
    }
    if (!annId && req.method === 'GET') {
      return J(200, { announcements: list.map(view).sort((a, b) => a.nextRun - b.nextRun), max: MAX_ANNONCES });
    }
    if (!annId && req.method === 'POST') {
      if (list.length >= MAX_ANNONCES) return J(400, { error: 'invalid', reason: `${MAX_ANNONCES} annonces maximum.` });
      const r = validate(body, true);
      if (r.error) return J(400, { error: 'invalid', reason: r.error });
      const entry = { id: `${Date.now()}`, ...r.data, imagePath: null, createdBy: sess.user.id, source: 'dashboard' };
      if (entry.dayOfMonth === undefined) delete entry.dayOfMonth;
      list.push(entry);
      setGuildBucket(guildId, 'scheduled', list);
      return J(201, { announcement: view(entry) });
    }
    const idx = list.findIndex(e => String(e.id) === annId);
    if (idx < 0) return J(404, { error: 'not_found_announcement' });
    if (req.method === 'PUT') {
      const r = validate(body, false);
      if (r.error) return J(400, { error: 'invalid', reason: r.error });
      const old = list[idx];
      // Une ancienne entrée /planifier garde son intervalle si on ne change pas la répétition
      const keepLegacy = !old.repeat && body.repeat === 'custom';
      if (body.repeat === 'custom' && !keepLegacy) return J(400, { error: 'invalid', reason: 'Répétition invalide.' });
      const entry = { ...old, ...r.data };
      if (keepLegacy) { delete entry.repeat; entry.intervalMs = old.intervalMs; }
      if (entry.dayOfMonth === undefined) delete entry.dayOfMonth;
      if (entry.nextRun < Date.now() - 60000) return J(400, { error: 'invalid', reason: 'Le prochain envoi doit être dans le futur.' });
      list[idx] = entry;
      setGuildBucket(guildId, 'scheduled', list);
      return J(200, { announcement: view(entry) });
    }
    if (req.method === 'DELETE') {
      const [removed] = list.splice(idx, 1);
      if (removed?.imagePath && fs.existsSync(removed.imagePath)) { try { fs.unlinkSync(removed.imagePath); } catch { } }
      setGuildBucket(guildId, 'scheduled', list);
      return J(200, { ok: true });
    }
    return J(405, { error: 'method' });
  }

  const ts = p.match(/^\/api\/guilds\/(\d+)\/ticket-settings$/);
  if (ts) {
    const guildId = ts[1];
    if (!sess.guilds.some(g => g.id === guildId)) return J(403, { error: 'forbidden' });
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return J(404, { error: 'bot_absent' });
    const cfg = obtenirConfigGuilde(guildId);
    const { getTicketSettings, normalizeTicketSettings } = require('./ticketSettings');
    if (req.method === 'GET') return J(200, { settings: getTicketSettings(cfg), logChannelId: String(cfg.ticket_channel_id || '') });
    if (req.method === 'PUT') {
      let body;
      try { body = await readBody(req, 200000); } catch { return J(400, { error: 'invalid' }); }
      const result = normalizeTicketSettings(body && body.settings, guild);
      if (result.error) return J(400, { error: 'invalid', reason: result.error });
      const logChannelId = typeof body.logChannelId === 'string' ? body.logChannelId.trim() : '';
      if (logChannelId && !guild.channels.cache.some(ch => ch.id === logChannelId && TEXT_CHANNEL_TYPES.includes(ch.type))) {
        return J(400, { error: 'invalid', reason: 'Le salon des transcriptions et logs doit être un salon textuel de ce serveur.' });
      }
      cfg.ticket_channel_id = logChannelId || null;
      // Complète le pseudo des membres ajoutés à la blacklist (cache uniquement, sans appel réseau)
      for (const entry of result.settings.blacklist) {
        if (!entry.tag) {
          const member = guild.members.cache.get(entry.id);
          if (member) entry.tag = member.user.tag;
        }
      }
      cfg.ticket_settings = result.settings;
      persister('configuration');
      console.log(`[WebDashboard] ${sess.user.username} a modifié les réglages des tickets sur ${guild.name}`);
      return J(200, { ok: true, settings: result.settings, logChannelId: logChannelId });
    }
    return J(405, { error: 'method' });
  }

  const tp = p.match(/^\/api\/guilds\/(\d+)\/ticket-panels(?:\/([a-f0-9]{16}|\d{17,20})(?:\/(publish|image))?)?$/i);
  const rules = p.match(/^\/api\/guilds\/(\d+)\/rules$/);
  if (rules) {
    const guildId = rules[1];
    if (!sess.guilds.some(g => g.id === guildId)) return J(403, { error: 'forbidden' });
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return J(404, { error: 'bot_absent' });
    const cfg = obtenirConfigGuilde(guildId);
    const reglement = require('./reglement');

    if (req.method === 'GET') {
      try {
        return J(200, {
          ...await reglement.lireReglementPourDashboard(guild, cfg),
          delai: Number(cfg.rules_accept_delay) || 0,
          salonId: String(cfg.rules_channel_id || ''),
          roleIds: [cfg.member_role_id, cfg.member_role_id_2].filter(Boolean).map(String),
        });
      } catch (e) {
        console.error('[WebDashboard] lecture du règlement :', e.message);
        return J(500, { error: 'rules', reason: e.message });
      }
    }

    if (req.method === 'PUT') {
      let body;
      try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return J(400, { error: 'invalid' });
      const titre = typeof body.titre === 'string' ? body.titre.trim() : null;
      const contenu = typeof body.contenu === 'string' ? body.contenu.trim() : null;
      const couleur = typeof body.couleur === 'string' ? body.couleur : '';
      const delai = body.delai;
      const salonId = typeof body.salonId === 'string' ? body.salonId : '';
      const roleIds = Array.isArray(body.roleIds)
        ? [...new Set(body.roleIds.map(String).slice(0, 2))]
        : [];
      const textChannelIds = new Set(guild.channels.cache
        .filter(channel => TEXT_CHANNEL_TYPES.includes(channel.type))
        .map(channel => channel.id));
      const roleIdsDisponibles = new Set(guild.roles.cache
        .filter(role => role.id !== guild.id)
        .map(role => role.id));
      if (titre === null || titre.length > 256
        || contenu === null || contenu.length < 30 || contenu.length > 3900
        || !/^#[0-9a-f]{6}$/i.test(couleur)
        || !Number.isInteger(delai) || delai < 0 || delai > 3600
        || !textChannelIds.has(salonId)
        || !roleIds.length
        || roleIds.some(roleId => !roleIdsDisponibles.has(roleId))) {
        return J(400, { error: 'invalid', reason: 'Vérifie le titre, le texte (30 à 3 900 caractères), la couleur, le délai (0 à 3 600 secondes), le salon et les rôles sélectionnés.' });
      }

      const titreEnregistre = titre || null;
      const couleurEnregistree = parseInt(couleur.slice(1), 16);
      try {
        const ancienSalonId = String(cfg.rules_channel_id || '');
        const result = ancienSalonId && ancienSalonId !== salonId
          ? await reglement.déplacerReglementDepuisDashboard(guild, cfg, {
              salonId,
              titre: titreEnregistre || '📜 Règlement du serveur',
              contenu,
              couleur: couleurEnregistree,
            })
          : await reglement.mettreAJourReglementDepuisDashboard(guild, cfg, {
              titre: titreEnregistre || '📜 Règlement du serveur',
              contenu,
              couleur: couleurEnregistree,
            });
        cfg.rules_title = titreEnregistre;
        cfg.rules_content = contenu;
        cfg.rules_color = couleurEnregistree;
        cfg.rules_accept_delay = delai;
        cfg.rules_channel_id = salonId || null;
        cfg.member_role_id = roleIds[0] || null;
        cfg.member_role_id_2 = roleIds[1] || null;
        persister('configuration');
        console.log(`[WebDashboard] ${sess.user.username} a personnalisé le règlement sur ${guild.name}`);
        return J(200, { ok: true, ...result });
      } catch (e) {
        console.error('[WebDashboard] mise à jour du règlement :', e.message);
        return J(500, { error: 'rules', reason: e.message });
      }
    }
    return J(405, { error: 'method' });
  }

  if (tp) {
    const [, guildId, panelId, action] = tp;
    if (!sess.guilds.some(g => g.id === guildId)) return J(403, { error: 'forbidden' });
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return J(404, { error: 'bot_absent' });
    const cfg = obtenirConfigGuilde(guildId);
    const { defaultPanel, createPanelId, normalizePanel } = require('./ticketPanels');
    const { store, persist } = require('./data');
    if (!cfg.ticket_panels || typeof cfg.ticket_panels !== 'object' || Array.isArray(cfg.ticket_panels)) cfg.ticket_panels = {};
    if (!store.ticketForms[guildId]) store.ticketForms[guildId] = {};
    const savePanel = (panel, preserveQuestions = false) => {
      cfg.ticket_panels[panel.id] = panel;
      if (!cfg.ticket_reasons) cfg.ticket_reasons = {};
      if (!cfg.ticket_categories) cfg.ticket_categories = {};
      if (!cfg.ticket_appearance) cfg.ticket_appearance = {};
      if (!cfg.ticket_claim_enabled) cfg.ticket_claim_enabled = {};
      cfg.ticket_reasons[panel.id] = panel.reasons;
      cfg.ticket_categories[panel.id] = panel.categoryId || null;
      cfg.ticket_appearance[panel.id] = {
        title: panel.title,
        description: panel.description,
        color: parseInt(panel.color.slice(1), 16),
        footerText: panel.footerText,
        statusLine: panel.statusLine,
        openTitle: panel.openTitle || undefined,
        openDescription: panel.openDescription || undefined,
        bannerImageFile: panel.bannerImageFile || undefined
      };
      cfg.ticket_claim_enabled[panel.id] = panel.claimEnabled;
      if (!preserveQuestions) {
        const formPrefix = `${panel.id}_`;
        for (const key of Object.keys(store.ticketForms[guildId])) {
          if (key.startsWith(formPrefix)) delete store.ticketForms[guildId][key];
        }
        if (panel.questions.length) {
          for (const reason of panel.reasons) {
            store.ticketForms[guildId][`${panel.id}_${reason.value}`] = panel.questions.map(question => ({ ...question }));
          }
        }
      }
      persist('configuration');
      persist('ticketForms');
    };
    const legacyPanel = id => {
      const reasons = cfg.ticket_reasons?.[id];
      if (!/^\d{17,20}$/.test(id) || !Array.isArray(reasons) || !reasons.length) return null;
      const appearance = cfg.ticket_appearance?.[id] || {};
      const forms = store.ticketForms[guildId];
      const reasonForms = reasons.map(reason => forms[`${id}_${reason.value}`] || []);
      const questionsVary = reasonForms.some(form => JSON.stringify(form) !== JSON.stringify(reasonForms[0]));
      const color = Number.isInteger(appearance.color) ? `#${appearance.color.toString(16).padStart(6, '0')}` : '#e8510d';
      return {
        ...defaultPanel(id),
        id,
        legacy: true,
        questionsVary,
        name: guild.channels.cache.get(id)?.name || `Panneau ${id.slice(-4)}`,
        channelId: id,
        categoryId: cfg.ticket_categories?.[id] || '',
        layout: reasons.length === 1 ? 'button' : 'buttons',
        title: appearance.title || 'Centre d’aide',
        description: appearance.description || 'Une question, un souci ? L’équipe te répond ici.',
        color,
        footerText: appearance.footerText || '',
        statusLine: appearance.statusLine || '',
        openTitle: appearance.openTitle || '',
        openDescription: appearance.openDescription || '',
        bannerImageFile: appearance.bannerImageFile || null,
        claimEnabled: !!cfg.ticket_claim_enabled?.[id],
        logChannelId: cfg.ticket_channel_id || '',
        reasons: reasons.map(reason => ({ ...reason })),
        questions: questionsVary ? [] : reasonForms[0]
      };
    };
    try {
      if (!panelId && req.method === 'GET') {
        const panels = Object.values(cfg.ticket_panels);
        const storedIds = new Set(panels.map(panel => panel.id));
        for (const id of Object.keys(cfg.ticket_reasons || {})) {
          if (!storedIds.has(id)) {
            const legacy = legacyPanel(id);
            if (legacy) panels.push(legacy);
          }
        }
        return J(200, { panels });
      }
      if (!panelId && req.method === 'POST') {
        const legacyCount = Object.keys(cfg.ticket_reasons || {}).filter(id =>
          !cfg.ticket_panels[id] && !!legacyPanel(id)
        ).length;
        if (Object.keys(cfg.ticket_panels).length + legacyCount >= 20) return J(400, { error: 'invalid', reason: '20 panneaux maximum.' });
        let body;
        try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
        if (!body || typeof body !== 'object' || Array.isArray(body) || !body.panel) return J(400, { error: 'invalid' });
        const id = createPanelId();
        const result = normalizePanel({ ...body.panel, id }, defaultPanel(id), guild);
        if (result.error) return J(400, { error: 'invalid', reason: result.error });
        savePanel(result.panel);
        return J(201, { panel: result.panel });
      }
      const panel = cfg.ticket_panels[panelId] || legacyPanel(panelId);
      if (!panel) return J(404, { error: 'panel_not_found' });
      if (action === 'image') {
        const storedImage = () => cfg.ticket_panels[panelId]?.bannerImageFile
          || cfg.ticket_appearance?.[panelId]?.bannerImageFile
          || null;
        const imagePrefix = `${guildId}_${panelId}.`;
        const removeImages = keepFilename => {
          if (!fs.existsSync(TICKET_IMAGE_DIR)) return;
          for (const file of fs.readdirSync(TICKET_IMAGE_DIR)) {
            if (file !== keepFilename && file.startsWith(imagePrefix) && /\.(png|jpg|gif|webp)$/i.test(file)) {
              fs.unlinkSync(path.join(TICKET_IMAGE_DIR, file));
            }
          }
        };
        if (req.method === 'GET') {
          const filename = storedImage();
          if (!filename || path.basename(filename) !== filename || !filename.startsWith(imagePrefix)) {
            return J(404, { error: 'image_not_found' });
          }
          const imagePath = path.join(TICKET_IMAGE_DIR, filename);
          if (!fs.existsSync(imagePath)) return J(404, { error: 'image_not_found' });
          const ext = path.extname(filename).toLowerCase();
          const contentType = ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' })[ext];
          if (!contentType) return J(404, { error: 'image_not_found' });
          res.writeHead(200, {
            'Content-Type': contentType,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
            ...cors(ORIGIN)
          });
          return res.end(fs.readFileSync(imagePath));
        }
        if (req.method === 'DELETE') {
          removeImages();
          if (cfg.ticket_panels[panelId]) delete cfg.ticket_panels[panelId].bannerImageFile;
          if (cfg.ticket_appearance?.[panelId]) delete cfg.ticket_appearance[panelId].bannerImageFile;
          persist('configuration');
          return J(200, { ok: true, has: false });
        }
        if (req.method === 'POST') {
          if (!premiumOk(sess.user.id)) return J(403, { error: 'premium' });
          let buf;
          try { buf = await readRaw(req, 8 * 1024 * 1024); } catch (e) {
            if (e.message === 'trop gros') return J(413, { error: 'too_big' });
            throw e;
          }
          const ext = sniffImage(buf);
          if (!ext) return J(400, { error: 'invalid_image' });
          fs.mkdirSync(TICKET_IMAGE_DIR, { recursive: true });
          const filename = `${guildId}_${panelId}.${ext}`;
          fs.writeFileSync(path.join(TICKET_IMAGE_DIR, filename), buf);
          removeImages(filename);
          if (!cfg.ticket_appearance) cfg.ticket_appearance = {};
          cfg.ticket_appearance[panelId] = {
            ...cfg.ticket_appearance[panelId],
            bannerImageFile: filename
          };
          if (!cfg.ticket_panels[panelId]) cfg.ticket_panels[panelId] = panel;
          cfg.ticket_panels[panelId].bannerImageFile = filename;
          persist('configuration');
          return J(200, { ok: true, has: true, filename, ext });
        }
        return J(405, { error: 'method' });
      }
      if (action === 'publish' && req.method === 'POST') {
        const { panel: ready, error } = normalizePanel(panel, panel, guild, true);
        if (error) return J(400, { error: 'invalid', reason: error });
        const channel = guild.channels.cache.get(ready.channelId);
        const messagePayload = require('../handlers/ticket').buildDashboardTicketPublishPayload(ready, guild);
        let message = null;
        if (ready.publishedMessageId && ready.publishedChannelId === channel.id) {
          try { message = await channel.messages.fetch(ready.publishedMessageId); }
          catch (e) { if (e.code !== 10008) throw e; }
        }
        if (!message && ready.legacy) {
          const recent = await channel.messages.fetch({ limit: 100 });
          message = recent.find(item => item.components.some(row =>
            row.components.some(component => component.customId?.startsWith(`ticket_reason_${panelId}_`))
          )) || null;
        }
        if (message) await message.edit(messagePayload);
        else message = await channel.send(messagePayload);
        ready.publishedChannelId = channel.id;
        ready.publishedMessageId = message.id;
        cfg.ticket_panels[panelId] = ready;
        persist('configuration');
        return J(200, { panel: ready });
      }
      if (action) return J(405, { error: 'method' });
      if (req.method === 'PUT') {
        let body;
        try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
        if (!body || typeof body !== 'object' || Array.isArray(body) || !body.panel) return J(400, { error: 'invalid' });
        const result = normalizePanel({ ...body.panel, id: panelId }, panel, guild);
        if (result.error) return J(400, { error: 'invalid', reason: result.error });
        if (result.panel.channelId !== panel.channelId) {
          result.panel.publishedMessageId = null;
          result.panel.publishedChannelId = null;
        }
        if (!body.preserveQuestions) result.panel.questionsVary = false;
        savePanel(result.panel, body.preserveQuestions === true && panel.legacy === true);
        return J(200, { panel: result.panel });
      }
      if (req.method === 'DELETE') {
        if (panel.legacy && !panel.publishedMessageId) return J(400, { error: 'invalid', reason: 'Publie d’abord ce panneau pour pouvoir le supprimer.' });
        if (panel.publishedMessageId && panel.publishedChannelId) {
          const channel = guild.channels.cache.get(panel.publishedChannelId);
          if (channel?.isTextBased()) {
            let message = null;
            try { message = await channel.messages.fetch(panel.publishedMessageId); }
            catch (e) { if (e.code !== 10008) throw e; }
            if (message) await message.delete();
          }
        }
        delete cfg.ticket_panels[panelId];
        const imageFilename = panel.bannerImageFile || cfg.ticket_appearance?.[panelId]?.bannerImageFile;
        if (imageFilename && path.basename(imageFilename) === imageFilename
          && imageFilename.startsWith(`${guildId}_${panelId}.`)
          && /\.(png|jpg|gif|webp)$/i.test(imageFilename)) {
          try { fs.unlinkSync(path.join(TICKET_IMAGE_DIR, imageFilename)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        }
        const formPrefix = `${panelId}_`;
        for (const key of Object.keys(store.ticketForms[guildId])) {
          if (key.startsWith(formPrefix)) delete store.ticketForms[guildId][key];
        }
        delete cfg.ticket_reasons?.[panelId];
        delete cfg.ticket_categories?.[panelId];
        delete cfg.ticket_appearance?.[panelId];
        delete cfg.ticket_claim_enabled?.[panelId];
        persist('configuration');
        persist('ticketForms');
        return J(200, { ok: true });
      }
      return J(405, { error: 'method' });
    } catch (e) {
      console.error('[WebDashboard] panneaux de tickets :', e.message);
      return J(500, { error: 'ticket_panels', reason: e.message });
    }
  }

  /* ---------- Staff : fiches, grades, équipes, organigramme, validations, journal, réglages ---------- */
  const stm = p.match(/^\/api\/guilds\/(\d+)\/staff(\/[\w:%\/-]*)?$/);
  if (stm) {
    if (!sess.guilds.some(g => g.id === stm[1])) return J(403, { error: 'forbidden' });
    const sGuild = client.guilds.cache.get(stm[1]);
    if (!sGuild) return J(404, { error: 'bot_absent' });
    const raw = (code, type, corps, nom) => { res.writeHead(code, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${nom}"`, ...cors(ORIGIN) }); res.end(corps); };
    return require('./staffModule').handle({ client, guild: sGuild, sess, req, url, rest: stm[2] || '', J, raw, readBody });
  }

  /* ---------- Suivi des invitations : vue d'ensemble, classement, arrivées, paliers, bonus, réglages ---------- */
  const invm = p.match(/^\/api\/guilds\/(\d+)\/invites(\/[\w:%\/.-]*)?$/);
  if (invm) {
    if (!sess.guilds.some(g => g.id === invm[1])) return J(403, { error: 'forbidden' });
    const iGuild = client.guilds.cache.get(invm[1]);
    if (!iGuild) return J(404, { error: 'bot_absent' });
    return require('./inviteDashboard').handle({ client, guild: iGuild, sess, req, url, rest: invm[2] || '', J, readBody });
  }

  /* ---------- Absences du staff (mêmes données que la commande /absence) ---------- */
  const am = p.match(/^\/api\/guilds\/(\d+)\/absences(?:\/([\w-]+))?(?:\/(approve|refuse))?$/);
  if (am) {
    if (!sess.guilds.some(g => g.id === am[1])) return J(403, { error: 'forbidden' });
    const aGuild = client.guilds.cache.get(am[1]);
    if (!aGuild) return J(404, { error: 'bot_absent' });
    const abs = require('../commands/absence');
    try {
      if (req.method === 'GET' && !am[2]) return J(200, { absences: abs.listerPourDashboard(aGuild) });
      if (req.method === 'DELETE' && am[2] && !am[3]) {
        const r = abs.annulerDepuisDashboard(client, aGuild, am[2], sess.user.id);
        if (r.error) return J(404, { error: r.error });
        console.log(`[WebDashboard] ${sess.user.username} a supprimé une absence sur ${aGuild.name}`);
        return J(200, { ok: true });
      }
      if (req.method === 'POST' && am[2] && am[3]) {
        const r = await abs.decideDepuisDashboard(client, aGuild, am[2], am[3] === 'approve', sess.user.id);
        if (r.error) return J(404, { error: r.error });
        console.log(`[WebDashboard] ${sess.user.username} a ${am[3] === 'approve' ? 'approuvé' : 'refusé'} une absence sur ${aGuild.name}`);
        return J(200, { ok: true });
      }
      if (req.method === 'POST' && !am[2]) {
        let b;
        try { b = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
        const q = String(b.member || '').trim().slice(0, 60);
        if (!q) return J(400, { error: 'invalid', reason: 'Membre manquant.' });
        let mb = null;
        if (/^\d{17,20}$/.test(q)) mb = aGuild.members.cache.get(q) || await aGuild.members.fetch(q).catch(() => null);
        else {
          const low = q.toLowerCase().replace(/^@/, '');
          mb = aGuild.members.cache.find(x => x.displayName.toLowerCase() === low || x.user.username.toLowerCase() === low)
            || (await aGuild.members.search({ query: low, limit: 1 }).catch(() => null))?.first() || null;
        }
        if (!mb || mb.user.bot) return J(404, { error: 'member_not_found', reason: 'Membre introuvable sur ce serveur.' });
        const r = abs.ajouterDepuisDashboard(aGuild, { userId: mb.id, from: b.from, to: b.to, reason: String(b.reason || '').trim(), decidedBy: sess.user.id });
        if (r.error) {
          const msg = { invalid_date: 'Dates invalides.', end_before_start: 'La fin doit être après le début.', too_long: 'Une absence ne peut pas dépasser 1 an.', overlap: 'Ce membre a déjà une absence sur cette période.' }[r.error] || 'Erreur.';
          return J(400, { error: r.error, reason: msg });
        }
        console.log(`[WebDashboard] ${sess.user.username} a ajouté une absence (${mb.user.username}) sur ${aGuild.name}`);
        return J(200, { ok: true });
      }
      return J(405, { error: 'method' });
    } catch (e) {
      console.error('[WebDashboard] absences :', e.message);
      return J(500, { error: 'absences' });
    }
  }

  /* ---------- Calendriers (Avent, Halloween…) : Communauté › Calendriers ---------- */
  const calm = p.match(/^\/api\/guilds\/(\d+)\/calendars(?:\/(themes)|\/(\d+)(?:\/(publish|stats|preview|open|refresh))?)?$/);
  if (calm) {
    if (!sess.guilds.some(g => g.id === calm[1])) return J(403, { error: 'forbidden' });
    const cGuild = client.guilds.cache.get(calm[1]);
    if (!cGuild) return J(404, { error: 'bot_absent' });
    const cal = require('../commands/calendrier').dashboard;
    const calId = calm[3], act = calm[4];
    try {
      if (calm[2] === 'themes' && req.method === 'GET') {
        return J(200, { themes: Object.entries(cal.THEMES).map(([key, t]) => ({ key, label: t.label, name: t.nom, color: t.couleur, emojis: t.emojis, emoji: t.titre, description: t.description, announce: t.annonce, boxes: t.cases })), types: cal.TYPES_CASE, rewardTypes: cal.TYPES_RECOMPENSE, maxBoxes: cal.MAX_CASES });
      }
      if (!calId) {
        if (req.method === 'GET') return J(200, { calendars: cal.liste(calm[1]) });
        if (req.method === 'POST') {
          let b; try { b = await readBody(req, 400000); } catch { return J(400, { error: 'invalid' }); }
          const r = cal.creer(calm[1], b || {});
          if (r.error) return J(400, { error: r.error, reason: r.reason });
          console.log(`[WebDashboard] ${sess.user.username} a créé le calendrier « ${r.cal.name} » sur ${cGuild.name}`);
          return J(200, { ok: true, calendar: cal.lire(calm[1], r.cal.id) });
        }
        return J(405, { error: 'method' });
      }
      if (!act) {
        if (req.method === 'GET') { const c = cal.lire(calm[1], calId); return c ? J(200, { calendar: c }) : J(404, { error: 'not_found' }); }
        if (req.method === 'PUT') {
          let b; try { b = await readBody(req, 400000); } catch { return J(400, { error: 'invalid' }); }
          const r = cal.modifier(calm[1], calId, b || {});
          if (r.error === 'not_found') return J(404, { error: 'not_found' });
          if (r.error) return J(400, { error: r.error, reason: r.reason });
          await cal.rafraichir(client, calm[1], calId);
          console.log(`[WebDashboard] ${sess.user.username} a modifié le calendrier « ${r.cal.name} » sur ${cGuild.name}`);
          return J(200, { ok: true, calendar: r.cal });
        }
        if (req.method === 'DELETE') {
          if (!cal.supprimer(calm[1], calId)) return J(404, { error: 'not_found' });
          console.log(`[WebDashboard] ${sess.user.username} a supprimé un calendrier sur ${cGuild.name}`);
          return J(200, { ok: true });
        }
        return J(405, { error: 'method' });
      }
      if (act === 'stats' && req.method === 'GET') { const c = cal.lire(calm[1], calId); return c ? J(200, { stats: c.stats }) : J(404, { error: 'not_found' }); }
      if (act === 'preview' && req.method === 'GET') { const a = cal.apercu(calm[1], calId); return a ? J(200, a) : J(404, { error: 'not_found' }); }
      if (act === 'publish' && req.method === 'POST') {
        const r = await cal.publier(client, calm[1], calId);
        if (r.error) return J(r.error === 'not_found' ? 404 : 400, { error: r.error, reason: r.reason });
        console.log(`[WebDashboard] ${sess.user.username} a publié un calendrier sur ${cGuild.name}`);
        return J(200, { ok: true, updated: !!r.updated });
      }
      if (act === 'refresh' && req.method === 'POST') { await cal.rafraichir(client, calm[1], calId); return J(200, { ok: true }); }
      if (act === 'open' && req.method === 'POST') {
        let b = {}; try { b = await readBody(req); } catch { /* corps facultatif */ }
        const r = cal.ouvrirALaMain(calm[1], calId, typeof b?.boxId === 'string' ? b.boxId : null);
        if (r.error) return J(r.error === 'not_found' ? 404 : 400, { error: r.error, reason: r.reason });
        await cal.rafraichir(client, calm[1], calId);
        return J(200, { ok: true, index: r.index + 1 });
      }
      return J(405, { error: 'method' });
    } catch (e) {
      console.error('[WebDashboard] calendriers :', e.message);
      return J(500, { error: 'calendars' });
    }
  }

  /* ---------- Incidents de signalement (/report) : dossiers, réglages, décisions ---------- */
  const rpm = p.match(/^\/api\/guilds\/(\d+)\/reports(?:\/(settings|batch))?$/);
  if (rpm) {
    if (!sess.guilds.some(g => g.id === rpm[1])) return J(403, { error: 'forbidden' });
    const rGuild = client.guilds.cache.get(rpm[1]);
    if (!rGuild) return J(404, { error: 'bot_absent' });
    const rep = require('./reports');
    try {
      if (req.method === 'GET' && !rpm[2]) {
        const cfg = obtenirConfigGuilde(rGuild.id);
        const status = ['open', 'resolved', 'dismissed'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : '';
        const d = rep.dossiers(rGuild, { status, q: (url.searchParams.get('q') || '').slice(0, 80) });
        return J(200, {
          enabled: !!cfg.signalement_enabled,
          channel: cfg.signalement_channel_id || '',
          settings: rep.reglages(rGuild.id),
          stats: d.stats,
          dossiers: d.dossiers
        });
      }
      if (req.method === 'PUT' && rpm[2] === 'settings') {
        let b;
        try { b = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
        const r = rep.majReglages(rGuild.id, b || {});
        if (r.error) return J(400, r);
        console.log(`[WebDashboard] ${sess.user.username} a modifié les réglages de signalement sur ${rGuild.name}`);
        return J(200, r);
      }
      if (req.method === 'POST' && rpm[2] === 'batch') {
        let b;
        try { b = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
        const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 500) : [];
        if (!ids.length) return J(400, { error: 'invalid', reason: 'Aucun signalement sélectionné.' });
        const r = rep.decider(rGuild.id, ids, b.action, { id: sess.user.id, name: sess.user.username });
        if (r.error === 'invalid') return J(400, r);
        if (r.error) return J(404, r);
        require('./reportNotify').notifierSignaleurs(rGuild, b.action, r.decided).catch(() => {});
        return J(200, r);
      }
      return J(405, { error: 'method' });
    } catch (e) {
      console.error('[WebDashboard] reports :', e.message);
      return J(500, { error: 'reports' });
    }
  }

  /* ---------- Modération (À traiter, Infractions, Sanctions, Staff, Surveillance, Conflits) ---------- */
  const modm = p.match(/^\/api\/guilds\/(\d+)\/mod\/(queue|infractions|sanctions|staff|watchlist|conflicts|punish)(?:\/([\w.%-]+))?(?:\/(resolve|dismiss|revoke))?$/);
  if (modm) {
    if (!sess.guilds.some(g => g.id === modm[1])) return J(403, { error: 'forbidden' });
    const mGuild = client.guilds.cache.get(modm[1]);
    if (!mGuild) return J(404, { error: 'bot_absent' });
    let mBody = {};
    if (req.method === 'POST' || req.method === 'PUT') { try { mBody = await readBody(req); } catch { return J(400, { error: 'invalid' }); } }
    try {
      const r = await require('./modApi').handle({ guild: mGuild, user: sess.user, method: req.method, section: modm[2], sub: modm[3], action: modm[4], query: url.searchParams, body: mBody });
      if (r.code === 200 && req.method !== 'GET') console.log(`[WebDashboard] ${sess.user.username} : modération/${modm[2]}${modm[3] ? '/' + modm[3] : ''} (${req.method}) sur ${mGuild.name}`);
      return J(r.code, r.body);
    } catch (e) {
      console.error('[WebDashboard] modération :', e.message);
      return J(500, { error: 'mod' });
    }
  }

  /* ---------- Radar : journal des décisions de protection ---------- */
  const radm = p.match(/^\/api\/guilds\/(\d+)\/radar$/);
  if (radm) {
    if (!sess.guilds.some(g => g.id === radm[1])) return J(403, { error: 'forbidden' });
    if (!client.guilds.cache.has(radm[1])) return J(404, { error: 'bot_absent' });
    if (req.method !== 'GET') return J(405, { error: 'method' });
    return J(200, require('./radarLog').resume(radm[1], url.searchParams.get('range') === '7d' ? '7d' : '24h'));
  }

  /* ---------- Restauration après un nuke : éléments supprimés + restauration manuelle ---------- */
  const nrm = p.match(/^\/api\/guilds\/(\d+)\/nukerestore(\/restore)?$/);
  if (nrm) {
    if (!sess.guilds.some(g => g.id === nrm[1])) return J(403, { error: 'forbidden' });
    const nGuild = client.guilds.cache.get(nrm[1]);
    if (!nGuild) return J(404, { error: 'bot_absent' });
    const nr = require('./nukeRestore');
    if (!nrm[2]) return req.method === 'GET' ? J(200, nr.resume(nGuild)) : J(405, { error: 'method' });
    if (req.method !== 'POST') return J(405, { error: 'method' });
    let body;
    try { body = await readBody(req, 20000); } catch { return J(400, { error: 'invalid' }); }
    const ids = Array.isArray(body?.ids) ? body.ids.map(String).slice(0, 500) : null;
    if (!ids && body?.all !== true) return J(400, { error: 'invalid', reason: 'Indique les éléments à restaurer.' });
    try {
      const result = await nr.restaurer(nGuild, ids);
      console.log(`[WebDashboard] ${sess.user.username} : restauration après nuke sur ${nGuild.name}`);
      return J(200, { ok: true, result });
    } catch (e) {
      if (e.message === 'restauration_en_cours') return J(409, { error: e.message });
      if (e.message === 'permissions_manquantes') return J(403, { error: 'missing_permissions', reason: 'CoreLab a besoin de « Gérer les rôles » et « Gérer les salons ».' });
      console.error('[WebDashboard] restauration après nuke :', e.message);
      return J(500, { error: 'restore' });
    }
  }

  /* ---------- Captcha : création des rôles / publication du panneau ---------- */
  const capm = p.match(/^\/api\/guilds\/(\d+)\/captcha\/(setup-roles|publish)$/);
  if (capm) {
    if (!sess.guilds.some(g => g.id === capm[1])) return J(403, { error: 'forbidden' });
    const cGuild = client.guilds.cache.get(capm[1]);
    if (!cGuild) return J(404, { error: 'bot_absent' });
    if (req.method !== 'POST') return J(405, { error: 'method' });
    try {
      const cm = require('./captchaSetup');
      const r = capm[2] === 'publish' ? await cm.publish(cGuild, sess.user) : await cm.setupRoles(cGuild, sess.user);
      if (r.code === 200) console.log(`[WebDashboard] ${sess.user.username} : captcha/${capm[2]} sur ${cGuild.name}`);
      return J(r.code, r.body);
    } catch (e) {
      console.error('[WebDashboard] captcha :', e.message);
      return J(500, { error: 'captcha' });
    }
  }

  /* ---------- Sanctions : préparation de la quarantaine (rôle + salons en lecture seule) ---------- */
  const qm = p.match(/^\/api\/guilds\/(\d+)\/discipline\/quarantine-setup$/);
  if (qm) {
    if (!sess.guilds.some(g => g.id === qm[1])) return J(403, { error: 'forbidden' });
    const qGuild = client.guilds.cache.get(qm[1]);
    if (!qGuild) return J(404, { error: 'bot_absent' });
    if (req.method !== 'POST') return J(405, { error: 'method' });
    try {
      const r = await require('./discipline').preparerQuarantaine(qGuild, sess.user);
      if (r.code === 200) console.log(`[WebDashboard] ${sess.user.username} : quarantaine préparée sur ${qGuild.name}`);
      return J(r.code, r.body);
    } catch (e) {
      console.error('[WebDashboard] quarantaine :', e.message);
      return J(500, { error: 'quarantine' });
    }
  }

  /* ---------- Images des commandes personnalisées (envoi de fichier) ---------- */
  const ci = p.match(/^\/api\/guilds\/(\d+)\/cmd-image$/);
  if (ci) {
    if (!sess.guilds.some(g => g.id === ci[1])) return J(403, { error: 'forbidden' });
    if (!client.guilds.cache.has(ci[1])) return J(404, { error: 'bot_absent' });
    if (req.method !== 'POST') return J(405, { error: 'method' });
    let buf;
    try { buf = await readRaw(req, 8 * 1024 * 1024); } catch { return J(413, { error: 'too_big', message: 'Image trop lourde (8 Mo maximum).' }); }
    const ext = sniffImage(buf);
    if (!ext) return J(400, { error: 'invalid_image', message: 'Choisis une image PNG, JPG, GIF ou WebP.' });
    const fs = require('fs'), path = require('path');
    const dir = path.join(dossierPersistant('src/data/cmd_images', 'cmd_images'), ci[1]);
    const name = `${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}.${ext}`;
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(path.join(dir, name)) && fs.readdirSync(dir).length >= 100) {
      return J(400, { error: 'quota', message: 'Limite de 100 images atteinte sur ce serveur.' });
    }
    fs.writeFileSync(path.join(dir, name), buf);
    return J(200, { ok: true, name });
  }

  const m = p.match(/^\/api\/guilds\/(\d+)(?:\/(meta)|\/modules\/(\w+)|\/preview\/(welcome|goodbye)|\/card-bg\/(welcome|goodbye)|\/card-banner\/(welcome|goodbye)|\/(activity)|\/honeypot\/(generate|regenerate|refresh)|\/honeypot-media\/(banner|thumbnail)|\/(welcome-logo)|\/(welcome-test))?$/);
  if (!m) return J(404, { error: 'not_found' });
  const [, guildId, isMeta, modId, previewKind, bgKind, bannerKind, isActivity, hpAction, hpMediaKind, isWelcomeLogo, isWelcomeTest] = m;
  if (!sess.guilds.some(g => g.id === guildId)) return J(403, { error: 'forbidden' });
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return J(404, { error: 'bot_absent' });

  /* ---------- Message de bienvenue de TEST : envoyé dans le salon de bienvenue, au nom de l'utilisateur connecté ---------- */
  if (isWelcomeTest) {
    if (req.method !== 'POST') return J(405, { error: 'method' });
    const now = Date.now(), last = welcomeTestBusy.get(sess.user.id) || 0;
    if (now - last < 5000) return J(429, { error: 'busy' });
    welcomeTestBusy.set(sess.user.id, now);
    try {
      const member = await guild.members.fetch(sess.user.id).catch(() => null);
      if (!member) return J(404, { error: 'member_absent' });
      const r = await require('../handlers/welcomeImage').envoyerBienvenueTest(member);
      return r.ok ? J(200, { ok: true, channel: r.channel }) : J(400, { error: r.error, channel: r.channel || null });
    } catch (e) {
      console.error('[WebDashboard] bienvenue de test :', e.message);
      return J(500, { error: 'welcome_test' });
    }
  }

  if (isWelcomeLogo) {
    const fs = require('fs'), path = require('path');
    const dir = dossierPersistant('welcome_logos');
    const EXTS = ['gif', 'png', 'jpg', 'jpeg', 'webp'];
    const find = () => {
      for (const ext of EXTS) {
        const filePath = path.join(dir, `${guildId}.${ext}`);
        if (fs.existsSync(filePath)) return { filePath, ext };
      }
      return null;
    };
    const removeLogo = () => {
      for (const ext of EXTS) {
        const filePath = path.join(dir, `${guildId}.${ext}`);
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      }
    };
    if (req.method === 'GET') {
      const logo = find();
      if (url.searchParams.get('img')) {
        if (!logo) return J(404, { error: 'not_found' });
        const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[logo.ext];
        res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store', ...cors(ORIGIN) });
        return res.end(fs.readFileSync(logo.filePath));
      }
      return J(200, { has: !!logo, ext: logo ? logo.ext : null });
    }
    if (req.method === 'POST') {
      if (!premiumOk(sess.user.id)) return J(403, { error: 'premium' });
      if (url.searchParams.get('remove')) {
        removeLogo();
        return J(200, { ok: true, has: false });
      }
      let buf;
      try { buf = await readRaw(req, 8 * 1024 * 1024); } catch { return J(413, { error: 'too_big' }); }
      const ext = sniffImage(buf);
      if (!ext) return J(400, { error: 'invalid_image' });
      fs.mkdirSync(dir, { recursive: true });
      removeLogo();
      fs.writeFileSync(path.join(dir, `${guildId}.${ext}`), buf);
      console.log(`[WebDashboard] ${sess.user.username} a changé le logo de bienvenue sur ${guild.name}`);
      return J(200, { ok: true, has: true, ext });
    }
    return J(405, { error: 'method' });
  }

  if (hpMediaKind) {
    const member = await guild.members.fetch(sess.user.id).catch(() => null);
    if (!member || (!member.permissions.has(ADMIN) && !member.permissions.has(MANAGE_GUILD))) {
      return J(403, { error: 'forbidden' });
    }
    const cfg = obtenirConfigGuilde(guildId);
    const prefix = `${guildId}_honeypot_${hpMediaKind}.`;
    const mediaFiles = () => fs.existsSync(HONEYPOT_MEDIA_DIR)
      ? fs.readdirSync(HONEYPOT_MEDIA_DIR)
        .filter(file => file.startsWith(prefix) && /\.(png|jpe?g|gif|webp|mp4)$/i.test(file))
        .sort((a, b) => fs.statSync(path.join(HONEYPOT_MEDIA_DIR, b)).mtimeMs - fs.statSync(path.join(HONEYPOT_MEDIA_DIR, a)).mtimeMs)
      : [];
    const imageFiles = () => mediaFiles().filter(file => !/\.mp4$/i.test(file));
    const removeImages = keep => {
      for (const file of mediaFiles()) {
        if (file !== keep) fs.unlinkSync(path.join(HONEYPOT_MEDIA_DIR, file));
      }
    };
    const refreshMessage = async () => {
      if (cfg.honeypot_channel_id) {
        await require('../handlers/protection').dashboardHoneypotAction(guild, cfg, 'refresh', sess.user.username);
      }
    };
    if (req.method === 'GET') {
      const filename = imageFiles()[0] || null;
      return J(200, {
        has: !!filename,
        ext: filename ? path.extname(filename).slice(1).toLowerCase() : null,
        premium: premiumOk(sess.user.id)
      });
    }
    if (req.method === 'POST') {
      if (!premiumOk(sess.user.id)) return J(403, { error: 'premium' });
      try {
        let buf;
        try { buf = await readRaw(req, 8 * 1024 * 1024); } catch (e) {
          if (e.message === 'trop gros') return J(413, { error: 'too_big' });
          throw e;
        }
        const ext = sniffImage(buf);
        if (!ext) return J(400, { error: 'invalid_image' });
        fs.mkdirSync(HONEYPOT_MEDIA_DIR, { recursive: true });
        const filename = `${prefix}${ext}`;
        fs.writeFileSync(path.join(HONEYPOT_MEDIA_DIR, filename), buf);
        removeImages(filename);
        await refreshMessage();
        console.log(`[WebDashboard] ${sess.user.username} a changé l’image HoneyPot (${hpMediaKind}) sur ${guild.name}`);
        return J(200, { ok: true, has: true, ext });
      } catch (e) {
        console.error(`[WebDashboard] image HoneyPot (${hpMediaKind}) :`, e.message);
        return J(500, { error: 'honeypot_media', reason: e.message });
      }
    }
    if (req.method === 'DELETE') {
      try {
        removeImages();
        await refreshMessage();
        return J(200, { ok: true, has: false });
      } catch (e) {
        console.error(`[WebDashboard] retrait image HoneyPot (${hpMediaKind}) :`, e.message);
        return J(500, { error: 'honeypot_media', reason: e.message });
      }
    }
    return J(405, { error: 'method' });
  }

  if (hpAction) {
    if (req.method !== 'POST') return J(405, { error: 'method' });
    const member = await guild.members.fetch(sess.user.id).catch(() => null);
    if (!member || (!member.permissions.has(ADMIN) && !member.permissions.has(MANAGE_GUILD))) {
      return J(403, { error: 'forbidden' });
    }
    try {
      const cfg = obtenirConfigGuilde(guildId);
      const result = await require('../handlers/protection').dashboardHoneypotAction(
        guild, cfg, hpAction, sess.user.username
      );
      return J(200, { ok: true, ...result });
    } catch (e) {
      if (e.code === 'HONEYPOT_EXISTS') return J(409, { error: 'already_exists', channelId: e.channelId });
      if (e.code === 'HONEYPOT_NOT_FOUND') return J(404, { error: 'honeypot_not_found' });
      console.error('[WebDashboard] HoneyPot :', e.message);
      return J(500, { error: 'honeypot', reason: e.message });
    }
  }

  /* ---------- Image de fond des cartes (même dossier que le bouton « 🖼️ Image de fond » du bot) ---------- */
  if (bgKind) {
    const ge = require('./welcomeCard'), fs = require('fs'), path = require('path');
    const removeBg = () => { for (const ext of ge.CARD_BG_EXTS) { const f = path.join(ge.CARD_BG_DIR, `${guildId}_${bgKind}.${ext}`); if (fs.existsSync(f)) { try { fs.unlinkSync(f); } catch { /* ignoré */ } } } };
    if (req.method === 'GET') { const bg = ge.findCardBackground(guildId, bgKind); return J(200, { has: !!bg, ext: bg ? bg.ext : null }); }
    if (req.method === 'POST') {
      if (!premiumOk(sess.user.id)) return J(403, { error: 'premium' });
      if (url.searchParams.get('remove')) { removeBg(); return J(200, { ok: true, has: false }); }
      let buf;
      try { buf = await readRaw(req, 8 * 1024 * 1024); } catch { return J(413, { error: 'too_big' }); }
      const ext = sniffImage(buf);
      if (!ext) return J(400, { error: 'invalid_image' });
      fs.mkdirSync(ge.CARD_BG_DIR, { recursive: true });
      removeBg();
      fs.writeFileSync(path.join(ge.CARD_BG_DIR, `${guildId}_${bgKind}.${ext}`), buf);
      console.log(`[WebDashboard] ${sess.user.username} a changé l'image de fond (${bgKind}) sur ${guild.name}`);
      return J(200, { ok: true, has: true, ext });
    }
    return J(405, { error: 'method' });
  }

  /* ---------- Bannière des messages de bienvenue / d'au revoir (grande image en bas du message) ---------- */
  if (bannerKind) {
    const fs = require('fs'), path = require('path');
    const { dossierPersistant } = require('./persistentPath');
    const dir = dossierPersistant(bannerKind === 'goodbye' ? 'goodbye_images' : 'welcome_images');
    const EXTS = ['gif', 'png', 'jpg', 'jpeg', 'webp'];
    const find = () => { for (const ext of EXTS) { const filePath = path.join(dir, `${guildId}.${ext}`); if (fs.existsSync(filePath)) return { filePath, ext }; } return null; };
    const removeBanner = () => { for (const ext of EXTS) { const f = path.join(dir, `${guildId}.${ext}`); if (fs.existsSync(f)) { try { fs.unlinkSync(f); } catch { /* ignoré */ } } } };
    if (req.method === 'GET') {
      const found = find();
      if (url.searchParams.get('img')) {
        if (!found) return J(404, { error: 'not_found' });
        const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[found.ext];
        res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store', ...cors(ORIGIN) });
        return res.end(fs.readFileSync(found.filePath));
      }
      return J(200, { has: !!found, ext: found ? found.ext : null });
    }
    if (req.method === 'POST') {
      if (!premiumOk(sess.user.id)) return J(403, { error: 'premium' });
      if (url.searchParams.get('remove')) { removeBanner(); return J(200, { ok: true, has: false }); }
      let buf;
      try { buf = await readRaw(req, 8 * 1024 * 1024); } catch { return J(413, { error: 'too_big' }); }
      const ext = sniffImage(buf);
      if (!ext) return J(400, { error: 'invalid_image' });
      fs.mkdirSync(dir, { recursive: true });
      removeBanner();
      fs.writeFileSync(path.join(dir, `${guildId}.${ext}`), buf);
      console.log(`[WebDashboard] ${sess.user.username} a changé la bannière (${bannerKind}) sur ${guild.name}`);
      return J(200, { ok: true, has: true, ext });
    }
    return J(405, { error: 'method' });
  }

  /* ---------- Graphiques d'activité (messages, vocal, arrivées/départs, heures, salons, membres) ---------- */
  // ?days=1|7|14|30|90|365  ou  ?from=AAAA-MM-JJ&to=AAAA-MM-JJ (période personnalisée, 400 jours max)
  if (isActivity) {
    if (req.method !== 'GET') return J(405, { error: 'method' });
    try {
      const stats = require('./activityStats');
      const today = stats.localParts().day;
      const validDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;
      const qFrom = url.searchParams.get('from'), qTo = url.searchParams.get('to');
      let keys;
      if (qFrom) {
        if (!validDay(qFrom) || (qTo && !validDay(qTo))) return J(400, { error: 'range' });
        const to = !qTo || qTo > today ? today : qTo;
        if (qFrom > to) return J(400, { error: 'range' });
        keys = stats.dayKeysRange(qFrom, to);
        if (keys.length > stats.RETENTION_DAYS) keys = keys.slice(-stats.RETENTION_DAYS);
      } else {
        const wanted = Number(url.searchParams.get('days'));
        keys = stats.dayKeysBack([1, 7, 14, 30, 90, 365].includes(wanted) ? wanted : 7);
      }
      const days = keys.length, prevKeys = stats.keysBefore(keys);
      const sum = stats.summarize(guildId, keys), ser = stats.dailySeries(guildId, keys), pser = stats.dailySeries(guildId, prevKeys);
      const topUsers = await Promise.all(sum.topUsers.slice(0, 5).map(async ([id, n]) => {
        const mb = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
        return { name: mb ? mb.displayName : 'Ancien membre', count: n };
      }));
      const since = stats.trackingSince(guildId);
      // Carte des moments : au moins 28 jours pour avoir une moyenne lisible, même si la période choisie est plus courte
      const heatKeys = days >= 28 ? keys : stats.dayKeysRange(stats.shiftDay(keys[keys.length - 1], -27), keys[keys.length - 1]);
      const detailFrom = stats.shiftDay(today, -(stats.RETENTION_DETAIL_DAYS - 1));
      const memberKeys = heatKeys.filter(k => k >= detailFrom);
      const pv = stats.previousPeriod(guildId, keys);
      const out = {
        days, from: keys[0], to: keys[days - 1], tz: stats.TZ, since,
        keys: ser.keys, messages: ser.messages, voice: ser.voice, joins: ser.joins, leaves: ser.leaves,
        hours: sum.hours, peakHour: sum.peakHour,
        totals: { messages: sum.total, avg: Math.round(sum.avg * 10) / 10, activeUsers: sum.activeUsers, activeDays: sum.activeDays, voiceMinutes: Math.round(sum.voiceMinutes), joins: sum.joins, leaves: sum.leaves },
        topChannels: sum.topChannels.slice(0, 5).map(([id, n]) => ({ name: guild.channels.cache.get(id)?.name || 'salon supprimé', count: n })),
        topUsers,
        prev: { messages: pv.total, activeUsers: pv.activeUsers, voiceMinutes: Math.round(pv.voice || 0), joins: pv.joins, leaves: pv.leaves },
        prevSeries: { keys: pser.keys, messages: pser.messages, voice: pser.voice, joins: pser.joins, leaves: pser.leaves },
        heat: {
          from: heatKeys[0], to: heatKeys[heatKeys.length - 1], days: heatKeys.length,
          messages: stats.heatmap(guildId, heatKeys, since, false),
          members: memberKeys.length ? stats.heatmap(guildId, memberKeys, since, true) : null,
          membersDays: memberKeys.length
        }
      };
      if (days === 1) out.hourly = { today: stats.hoursOfDay(guildId, keys[0]), prev: stats.hoursOfDay(guildId, prevKeys[0]) };
      return J(200, out);
    } catch (e) {
      console.error('[WebDashboard] activité :', e.message);
      return J(500, { error: 'activity' });
    }
  }

  /* ---------- Aperçu en direct : rend la carte avec les valeurs du formulaire NON enregistrées ---------- */
  if (previewKind && req.method === 'POST') {
    const now = Date.now(), last = previewBusy.get(sess.user.id) || 0;
    if (last === -1 || now - last < 250) return J(429, { error: 'busy' }); // un seul rendu à la fois par utilisateur
    previewBusy.set(sess.user.id, -1);
    try {
      let body;
      try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
      const mod = MODULES.find(x => x.id === `${previewKind}card`);
      if (!mod) return J(404, { error: 'module' });
      const allowPremium = premiumOk(sess.user.id);
      const saved = obtenirConfigGuilde(guildId)[`${previewKind}_card`] || {};
      const draft = { [`${previewKind}_card`]: JSON.parse(JSON.stringify(saved)) };
      const vctx = { guild, roleProblem: () => null, executor: null, chanIds: new Set(), catIds: new Set() };
      for (const f of mod.fields) {
        if (!(f.key in body) || (f.premium && !allowPremium)) continue; // verrouillé : on garde la valeur enregistrée
        const r = checkField(f, body[f.key], getPath(draft, f.key), vctx);
        if (r.err) continue; // valeur invalide en cours de saisie : on l'ignore pour l'aperçu
        if ((f.emptyDelete && r.value === '') || (f.type === 'bool' && f.delWhen !== undefined && r.value === f.delWhen)) delPath(draft, f.key);
        else setPath(draft, f.key, r.value);
      }
      const { renderWelcomeCard } = require('./welcomeCard');
      const u = sess.user, uid = BigInt(u.id);
      const avatarUrl = u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=256` : `https://cdn.discordapp.com/embed/avatars/${Number((uid >> 22n) % 6n)}.png`;
      const buf = await renderWelcomeCard({
        guildId, kind: previewKind, username: u.username, avatarUrl, serverName: guild.name, memberCount: guild.memberCount,
        card: draft[`${previewKind}_card`] || {},
        createdTs: Number((uid >> 22n) + 1420070400000n), joinedTs: Date.now() - 30 * 86400000
      });
      res.writeHead(200, { 'Content-Type': 'image/png', ...cors(ORIGIN) });
      return res.end(buf);
    } catch (e) {
      console.error('[WebDashboard] aperçu en direct :', e.message);
      return J(500, { error: 'preview' });
    } finally {
      previewBusy.set(sess.user.id, Date.now());
      if (previewBusy.size > 500) for (const [k, v] of previewBusy) if (v !== -1 && Date.now() - v > 60000) previewBusy.delete(k);
    }
  }

  if (previewKind && req.method === 'GET') {
    try {
      const { renderWelcomeCard } = require('./welcomeCard');
      const u = sess.user, uid = BigInt(u.id);
      const avatarUrl = u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=256` : `https://cdn.discordapp.com/embed/avatars/${Number((uid >> 22n) % 6n)}.png`;
      const buf = await renderWelcomeCard({
        guildId, kind: previewKind, username: u.username, avatarUrl, serverName: guild.name, memberCount: guild.memberCount,
        card: obtenirConfigGuilde(guildId)[`${previewKind}_card`] || {},
        createdTs: Number((uid >> 22n) + 1420070400000n), joinedTs: Date.now() - 30 * 86400000
      });
      res.writeHead(200, { 'Content-Type': 'image/png', ...cors(ORIGIN) });
      return res.end(buf);
    } catch (e) {
      console.error('[WebDashboard] aperçu carte :', e.message);
      return J(500, { error: 'preview' });
    }
  }

  if (!isMeta && !modId && req.method === 'GET') {
    const userAccess = await dashboardMemberAccess(client, guildId, sess.user.id);
    const modules = MODULES.filter(mod => !mod.internal && mod.id !== 'stafftools' && canAccessDashboardPage(userAccess, mod.id)).map(mod => {
      const v = readValues(mod, guildId);
      return { id: mod.id, name: mod.name, group: mod.group, desc: mod.desc, enabled: mod.toggle ? !!v[mod.toggle] : null };
    });
    return J(200, {
      id: guild.id, name: guild.name, icon: guild.icon, members: guild.memberCount, channels: guild.channels.cache.size, roles: guild.roles.cache.size,
      access: { manager: userAccess?.manager || false, viewPages: userAccess?.viewPages || [], editPages: userAccess?.editPages || [] },
      modules
    });
  }

  if (isMeta && req.method === 'GET') {
    const { roleProblem } = require('../commands/roleMenu');
    const byName = (a, b) => a.name.localeCompare(b.name);
    return J(200, {
      premium: premiumOk(sess.user.id),
      channels: guild.channels.cache.filter(c => TEXT_CHANNEL_TYPES.includes(c.type)).map(c => ({ id: c.id, name: c.name })).sort(byName),
      categories: guild.channels.cache.filter(c => c.type === CATEGORY_TYPE).map(c => ({ id: c.id, name: c.name })).sort(byName),
      roles: guild.roles.cache.filter(r => r.id !== guild.id).map(r => ({ id: r.id, name: r.name, ok: !roleProblem(guild, r) })).sort(byName),
      emojis: guild.emojis.cache.filter(e => e.available !== false).map(e => ({ id: e.id, name: e.name, animated: !!e.animated })).sort(byName)
    });
  }

  if (modId) {
    const mod = MODULES.find(x => x.id === modId);
    if (!mod) return J(404, { error: 'module' });

    if (req.method === 'GET') {
      return J(200, { module: { id: mod.id, name: mod.name, desc: mod.desc, preview: mod.preview || null, fields: mod.fields.filter(f => !f.hidden).map(publicField) }, values: readValues(mod, guildId), premium: premiumOk(sess.user.id), ...(mod.extra ? mod.extra(guildId, guild) : {}) });
    }

    if (req.method === 'PUT') {
      let body;
      try { body = await readBody(req, 2_000_000); } catch { return J(400, { error: 'invalid' }); }
      const { roleProblem } = require('../commands/roleMenu');
      const executor = await guild.members.fetch(sess.user.id).catch(() => null);
      const vctx = {
        guild, roleProblem, executor,
        chanIds: new Set(guild.channels.cache.filter(c => TEXT_CHANNEL_TYPES.includes(c.type)).map(c => c.id)),
        catIds: new Set(guild.channels.cache.filter(c => c.type === CATEGORY_TYPE).map(c => c.id))
      };
      const allowPremium = premiumOk(sess.user.id);
      const current = readValues(mod, guildId);
      const src = source(mod, guildId);
      const staged = [];
      for (const f of mod.fields) {
        if (!(f.key in body)) continue;
        if (JSON.stringify(body[f.key]) === JSON.stringify(current[f.key])) continue; // inchangé : on n'écrit rien
        if (f.premium && !allowPremium) return J(403, { error: 'premium', field: f.key });
        const r = checkField(f, body[f.key], getPath(src, f.key), vctx);
        if (r.err) return J(400, { error: 'invalid', field: f.key, label: f.label, reason: r.err });
        staged.push([f, r.value]);
      }
      if (mod.check) {
        const next = { ...current };
        for (const [f, v] of staged) next[f.key] = f.type === 'color' ? '#' + v.toString(16).padStart(6, '0') : (v === null ? '' : v);
        const problem = mod.check(next);
        if (problem) return J(400, { error: 'invalid', reason: problem });
      }
      const chgLog = require('./protectionChangeLog');
      const chgBefore = chgLog.snapshotConfig(guildId);
      const prevValues = JSON.parse(JSON.stringify(current));
      const dest = target(mod, guildId);
      for (const [f, v] of staged) {
        if ((f.emptyDelete && v === '') || (f.type === 'bool' && f.delWhen !== undefined && v === f.delWhen)) delPath(dest, f.key);
        else setPath(dest, f.key, v);
        if (f.after) f.after(dest, v);
      }
      if (mod.id === 'automod' && staged.some(([f]) => f.type.startsWith('am'))) AM.syncFlags(dest);
      if (mod.id === 'security' && staged.some(([f]) => f.key === 'security_antinuke')) SEC.syncFlags(dest);
      if (mod.preview) { const ck = `${mod.preview}_card`; if (dest[ck] && !Object.keys(dest[ck]).length) delete dest[ck]; }
      await commit(mod, guildId);
      recordDashboardHistory(guildId, sess.user, 'module', mod.id, prevValues, readValues(mod, guildId));
      // Journal de protection : même message que /protect-settings, avec « (activé sur le site) » / « (désactivé sur le site) » à la fin.
      if (mod.group === 'Protection' || mod.id === 'automod') {
        try {
          const extras = [];
          const nowValues = readValues(mod, guildId);
          const tracked = chgLog.TRACKED;
          for (const [f] of staged) {
            if (f.type !== 'bool' || tracked[f.key]) continue;
            if (!!prevValues[f.key] !== !!nowValues[f.key]) extras.push({ on: !!nowValues[f.key], p: `l'option **${String(f.label).replace(/\*/g, '')}**` });
          }
          if (mod.id === 'automod') {
            const names = new Map((Array.isArray(body.automod_rules) ? body.automod_rules : []).map(r => [r && r.id, r && r.name]));
            const was = new Map((prevValues.automod_rules || []).map(r => [r.id, !!r.enabled]));
            for (const r of (nowValues.automod_rules || [])) {
              if (was.has(r.id) && was.get(r.id) !== !!r.enabled) extras.push({ on: !!r.enabled, p: `la règle d'automodération **${String(r.name || names.get(r.id) || r.id).replace(/\*/g, '')}**` });
            }
            for (const [k, label] of [['automod_smart', 'l\'**Automod intelligent**'], ['automod_links', 'le **Filtre de liens**'], ['automod_newmembers', 'la surveillance des **Nouveaux membres**'], ['automod_ratelimit', 'la **Limite de publication**']]) {
              const a = !!(prevValues[k] && prevValues[k].enabled), b = !!(nowValues[k] && nowValues[k].enabled);
              if (a !== b) extras.push({ on: b, p: label });
            }
          }
          if (mod.id === 'security') {
            const a = !!(prevValues.security_antinuke && prevValues.security_antinuke.enabled), b = !!(nowValues.security_antinuke && nowValues.security_antinuke.enabled);
            if (a !== b) extras.push({ on: b, p: 'l\'**Anti-Nuke** (CoreLab Security)' });
          }
          await chgLog.logDashboardChange(guild, sess.user, chgBefore, extras);
        } catch (e) { console.error('[WebDashboard] journal de protection :', e.message); }
      }
      // Le message d'explication du salon photos cite l'emoji, le seuil et le salon : on le met à jour s'il est publié.
      if (mod.id === 'starboard' && staged.some(([f]) => ['starboard_emoji_raw', 'starboard_threshold', 'starboard_channel_id'].includes(f.key))) {
        try { const c = obtenirConfigGuilde(guildId); if (c.photo_channel_id && c.starboard_notice_message_id) require('../handlers/starboard').publishNotice(guild).catch(() => { }); } catch { /* facultatif */ }
      }
      console.log(`[WebDashboard] ${sess.user.username} a modifié « ${mod.id} » sur ${guild.name} (${staged.length} réglage(s))`);
      return J(200, { ok: true, values: readValues(mod, guildId) });
    }
  }
  return J(405, { error: 'method' });
}