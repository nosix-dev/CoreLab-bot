'use strict';
// Commandes « / » personnalisées, enregistrées serveur par serveur.
// Source unique (commande et CoreBoard) : cfg.custom_commands_text, une ligne « nom | réponse ».
const { PermissionFlagsBits, MessageFlags } = require('discord.js');
const { persist } = require('../core/data');
const { getGuildConfig } = require('../core/config');
const { toCV2Payload } = require('../core/componentsV2');
const { localizeCommandMetadata } = require('../core/commandLocalizations');

const MAX = 25;
const MAX_TEXTE = 4000;
const NOM_VALIDE = /^[\p{Ll}\p{N}_-]{1,32}$/u;
const signatures = new Map(); // guildId -> dernier état synchronisé
const files = new Map();      // guildId -> synchronisation en cours

function lire(cfg) {
  const liste = new Map();
  for (const ligne of String(cfg.custom_commands_text || '').split('\n')) {
    const i = ligne.indexOf('|');
    if (i < 0) continue;
    const nom = ligne.slice(0, i).trim().replace(/^\//, '').toLowerCase();
    const reponse = ligne.slice(i + 1).trim();
    if (NOM_VALIDE.test(nom) && reponse && liste.size < MAX) liste.set(nom, reponse);
  }
  return liste;
}
const ecrire = liste => [...liste].map(([n, r]) => `${n} | ${r}`).join('\n');

// Noms déjà pris par les commandes du bot (noms internes et noms affichés)
function reserves(client) {
  const json = [...client.commands.values()].map(c => c.data.toJSON());
  const affiches = localizeCommandMetadata(structuredClone(json), { language: 'fr' });
  return new Set([...json, ...affiches].map(c => c.name));
}

async function faireSync(guild) {
  const cfg = getGuildConfig(guild.id);
  const ids = cfg.custom_command_ids || {};
  const pris = reserves(guild.client);
  const voulues = cfg.custom_commands_enabled ? [...lire(cfg).keys()].filter(n => !pris.has(n)) : [];
  const signature = voulues.join(',');
  if (signatures.get(guild.id) === signature) return;
  if (!voulues.length && !Object.keys(ids).length) return signatures.set(guild.id, signature);

  const existantes = await guild.commands.fetch();
  // On ne supprime que les commandes que ce module a créées
  for (const [nom, id] of Object.entries(ids)) {
    if (voulues.includes(nom) && existantes.has(id)) continue;
    if (existantes.has(id)) await guild.commands.delete(id);
    delete ids[nom];
  }
  for (const nom of voulues) {
    if (ids[nom]) continue;
    const creee = await guild.commands.create({ name: nom, description: `Commande de ${guild.name}`.slice(0, 100) });
    ids[nom] = creee.id;
  }
  cfg.custom_command_ids = ids;
  persist('configuration');
  signatures.set(guild.id, signature);
}

// Une seule synchronisation à la fois par serveur (évite les doublons)
function synchroniser(guild) {
  const suite = (files.get(guild.id) || Promise.resolve()).catch(() => {}).then(() => faireSync(guild));
  files.set(guild.id, suite);
  return suite;
}

async function gerer(interaction) {
  const dire = content => interaction.editReply({ ...toCV2Payload({ content }), allowedMentions: { parse: [] } });
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return dire('❌ Il faut la permission « Gérer le serveur ».');

  const cfg = getGuildConfig(interaction.guild.id);
  const liste = lire(cfg);
  const sub = interaction.options.getSubcommand();
  if (sub === 'liste') {
    const noms = [...liste.keys()].map(n => `\`/${n}\``).join(' · ');
    return dire(`## 🧩 Commandes du serveur (${liste.size}/${MAX})\n${noms || 'Aucune pour le moment.'}${cfg.custom_commands_enabled ? '' : '\n-# Module désactivé.'}`);
  }

  const nom = interaction.options.getString('nom').trim().replace(/^\//, '').toLowerCase();
  if (sub === 'supprimer') {
    if (!liste.delete(nom)) return dire('❌ Cette commande n’existe pas.');
  } else {
    if (!NOM_VALIDE.test(nom)) return dire('❌ Nom invalide : lettres minuscules, chiffres, `-` ou `_`, sans espace.');
    if (reserves(interaction.client).has(nom)) return dire('❌ Ce nom est déjà utilisé par une commande du bot.');
    if (!liste.has(nom) && liste.size >= MAX) return dire(`❌ Limite de ${MAX} commandes atteinte.`);
    liste.set(nom, interaction.options.getString('reponse').replace(/\r?\n/g, '\\n').trim());
  }
  const texte = ecrire(liste);
  if (texte.length > MAX_TEXTE) return dire('❌ Trop de texte au total. Raccourcis ou supprime une commande.');
  cfg.custom_commands_text = texte;
  if (sub === 'creer') cfg.custom_commands_enabled = true;
  persist('configuration');
  try { await synchroniser(interaction.guild); }
  catch (e) {
    console.error('[CommandesPerso]', e.message);
    return dire('⚠️ Enregistré, mais Discord a refusé la mise à jour. Vérifie que le bot a été invité avec `applications.commands`.');
  }
  return dire(sub === 'creer' ? `✅ La commande \`/${nom}\` est prête.` : `✅ La commande \`/${nom}\` est supprimée.`);
}

async function executer(interaction) {
  const cfg = getGuildConfig(interaction.guildId);
  const nom = Object.keys(cfg.custom_command_ids || {}).find(n => cfg.custom_command_ids[n] === interaction.commandId);
  if (!nom) return;
  const reponse = cfg.custom_commands_enabled && lire(cfg).get(nom);
  if (!reponse) return interaction.reply(toCV2Payload({ content: '❌ Cette commande n’existe plus.', ephemeral: true }));
  const content = reponse.replaceAll('\\n', '\n')
    .replaceAll('{membre}', `<@${interaction.user.id}>`)
    .replaceAll('{serveur}', interaction.guild.name)
    .replaceAll('{membres}', String(interaction.guild.memberCount));
  await interaction.reply({ ...toCV2Payload({ content }), allowedMentions: { users: [interaction.user.id] } });
}

function registerCustomCommands(client) {
  client.on('interactionCreate', i => {
    if (!i.isChatInputCommand() || !i.guildId) return;
    executer(i).catch(e => console.error('[CommandesPerso]', e.message));
  });
  // Prend en compte les changements faits depuis le CoreBoard
  const passe = async () => {
    for (const guild of client.guilds.cache.values()) {
      await synchroniser(guild).catch(e => console.error('[CommandesPerso]', guild.id, e.message));
    }
  };
  client.once('clientReady', () => { setTimeout(passe, 20000); setInterval(passe, 30000); });
}

module.exports = { registerCustomCommands, gerer, executer, synchroniser, lire };
