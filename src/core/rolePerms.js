'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Gestion des rôles — partie commune à la commande /role modifier
// et à la page « Rôles » du dashboard (dashRoles.js).
//   - liste des permissions (libellés FR, groupes, permissions sensibles)
//   - lecture / écriture des couleurs
//   - contrôles de sécurité : hiérarchie des rôles, permissions que l'on a le droit d'accorder
// ─────────────────────────────────────────────────────────────────────────

const { PermissionFlagsBits } = require('discord.js');

const GROUPS = [
  { id: 'serveur', label: 'Serveur', emoji: '🏠' },
  { id: 'membres', label: 'Membres', emoji: '👥' },
  { id: 'texte', label: 'Salons textuels', emoji: '💬' },
  { id: 'vocal', label: 'Salons vocaux', emoji: '🔊' },
  { id: 'avance', label: 'Avancé', emoji: '⚙️' }
];

// [clé discord.js, libellé, groupe, sensible]
const RAW = [
  ['ViewChannel', 'Voir les salons', 'serveur'],
  ['ManageChannels', 'Gérer les salons', 'serveur', true],
  ['ManageRoles', 'Gérer les rôles', 'serveur', true],
  ['CreateGuildExpressions', 'Créer des expressions', 'serveur'],
  ['ManageGuildExpressions', 'Gérer les expressions', 'serveur'],
  ['ViewAuditLog', 'Voir les logs du serveur', 'serveur'],
  ['ViewGuildInsights', 'Voir les analyses du serveur', 'serveur'],
  ['ManageWebhooks', 'Gérer les webhooks', 'serveur', true],
  ['ManageGuild', 'Gérer le serveur', 'serveur', true],

  ['CreateInstantInvite', 'Créer une invitation', 'membres'],
  ['ChangeNickname', 'Changer de pseudo', 'membres'],
  ['ManageNicknames', 'Gérer les pseudos', 'membres'],
  ['KickMembers', 'Expulser des membres', 'membres', true],
  ['BanMembers', 'Bannir des membres', 'membres', true],
  ['ModerateMembers', 'Exclure temporairement des membres', 'membres', true],

  ['SendMessages', 'Envoyer des messages', 'texte'],
  ['SendMessagesInThreads', 'Envoyer des messages dans les fils', 'texte'],
  ['CreatePublicThreads', 'Créer des fils publics', 'texte'],
  ['CreatePrivateThreads', 'Créer des fils privés', 'texte'],
  ['EmbedLinks', 'Intégrer des liens', 'texte'],
  ['AttachFiles', 'Joindre des fichiers', 'texte'],
  ['AddReactions', 'Ajouter des réactions', 'texte'],
  ['UseExternalEmojis', 'Utiliser des émojis externes', 'texte'],
  ['UseExternalStickers', 'Utiliser des stickers externes', 'texte'],
  ['MentionEveryone', 'Mentionner @everyone, @here et tous les rôles', 'texte', true],
  ['ManageMessages', 'Gérer les messages', 'texte', true],
  ['ManageThreads', 'Gérer les fils', 'texte'],
  ['ReadMessageHistory', 'Voir les anciens messages', 'texte'],
  ['SendTTSMessages', 'Envoyer des messages TTS', 'texte'],
  ['UseApplicationCommands', 'Utiliser les commandes d’application', 'texte'],
  ['SendVoiceMessages', 'Envoyer des messages vocaux', 'texte'],
  ['SendPolls', 'Créer des sondages', 'texte'],
  ['UseExternalApps', 'Utiliser des applications externes', 'texte'],

  ['Connect', 'Se connecter', 'vocal'],
  ['Speak', 'Parler', 'vocal'],
  ['Stream', 'Partager son écran / vidéo', 'vocal'],
  ['UseEmbeddedActivities', 'Utiliser les activités', 'vocal'],
  ['UseSoundboard', 'Utiliser la planche de sons', 'vocal'],
  ['UseExternalSounds', 'Utiliser des sons externes', 'vocal'],
  ['UseVAD', 'Utiliser la détection de la voix', 'vocal'],
  ['PrioritySpeaker', 'Voix prioritaire', 'vocal'],
  ['MuteMembers', 'Rendre muet des membres', 'vocal'],
  ['DeafenMembers', 'Mettre en sourdine des membres', 'vocal'],
  ['MoveMembers', 'Déplacer des membres', 'vocal'],
  ['RequestToSpeak', 'Demander à parler', 'vocal'],

  ['CreateEvents', 'Créer des événements', 'avance'],
  ['ManageEvents', 'Gérer les événements', 'avance'],
  ['ViewCreatorMonetizationAnalytics', 'Voir les analyses de monétisation', 'avance'],
  ['Administrator', 'Administrateur', 'avance', true]
];

// Certaines clés n'existent pas selon la version de discord.js : on les ignore.
const PERMS = RAW
  .filter(([key]) => PermissionFlagsBits[key] !== undefined)
  .map(([key, label, group, danger]) => ({
    key, label, group, danger: !!danger, bit: PermissionFlagsBits[key]
  }));

const BY_KEY = new Map(PERMS.map(p => [p.key, p]));
const inGroup = id => PERMS.filter(p => p.group === id);

// ── Couleurs ─────────────────────────────────────────────────────────────
/** « #E8510D », « e8510d », « #f50 », « aucune » → entier (0 = aucune couleur) ; null si invalide. */
function parseColor(input) {
  const s = String(input ?? '').trim().toLowerCase();
  if (!s || ['aucune', 'aucun', 'none', 'defaut', 'défaut', 'default', '0'].includes(s)) return 0;
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/.exec(s);
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
  return parseInt(hex, 16);
}
const hexOf = n => (n ? '#' + Number(n).toString(16).padStart(6, '0').toUpperCase() : '');

// ── Permissions ──────────────────────────────────────────────────────────
const bitsToKeys = bits => PERMS.filter(p => (bits & p.bit) === p.bit).map(p => p.key);

/** Permissions que `actor` n'a pas le droit d'ajouter (ou que le bot ne peut pas accorder). */
function ungrantable(guild, actor, oldBits, newBits) {
  const added = newBits & ~oldBits;
  const me = guild.members.me;
  const owner = guild.ownerId === actor.id;
  const refusedActor = [], refusedBot = [];
  for (const p of PERMS) {
    if ((added & p.bit) !== p.bit) continue;
    if (!owner && !actor.permissions.has(p.bit)) refusedActor.push(p.label);
    else if (me && !me.permissions.has(p.bit)) refusedBot.push(p.label);
  }
  return { refusedActor, refusedBot };
}

/**
 * Peut-on modifier (ou supprimer) ce rôle ? Renvoie un message d'erreur ou null.
 * `actor` = GuildMember qui fait la demande.
 */
function roleEditError(guild, actor, role, { remove = false } = {}) {
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) return 'CoreLab n’a pas la permission « Gérer les rôles ».';
  if (!actor) return 'Impossible de te retrouver sur le serveur.';
  if (!actor.permissions.has(PermissionFlagsBits.ManageRoles)) return 'Il te faut la permission « Gérer les rôles ».';
  if (role.id === guild.id) return remove ? '@everyone ne peut pas être supprimé.' : null;
  if (role.managed) return 'Ce rôle est géré par un bot ou une intégration.';
  if (!role.editable) return 'Ce rôle est au-dessus (ou au même niveau) que le rôle de CoreLab : monte le rôle de CoreLab dans la liste.';
  if (guild.ownerId !== actor.id && role.position >= actor.roles.highest.position) {
    return 'Ce rôle est au-dessus (ou au même niveau) que ton rôle le plus haut.';
  }
  return null;
}

/** Erreur si l'on tente d'accorder des permissions interdites ; sinon null. */
function grantError(guild, actor, oldBits, newBits) {
  const { refusedActor, refusedBot } = ungrantable(guild, actor, oldBits, newBits);
  if (refusedActor.length) return `Tu ne peux pas accorder une permission que tu n’as pas toi-même : ${refusedActor.join(', ')}.`;
  if (refusedBot.length) return `CoreLab ne possède pas ces permissions, il ne peut pas les accorder : ${refusedBot.join(', ')}.`;
  return null;
}

module.exports = { GROUPS, PERMS, BY_KEY, inGroup, parseColor, hexOf, bitsToKeys, ungrantable, roleEditError, grantError };
