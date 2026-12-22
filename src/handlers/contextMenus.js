'use strict';
// Commandes du clic droit : Avertir, Voir les sanctions (membre) et Signaler le message.
const {
  ApplicationCommandType, PermissionFlagsBits, ModalBuilder, TextInputBuilder, TextInputStyle,
  ActionRowBuilder, EmbedBuilder, MessageFlags
} = require('discord.js');
const { store } = require('../core/data');
const { commandLanguage } = require('../core/commandLocalizations');

const MENUS = {
  warn: { fr: 'Avertir', en: 'Warn', type: ApplicationCommandType.User, admin: true, path: 'mod/warn' },
  history: { fr: 'Voir les sanctions', en: 'View sanctions', type: ApplicationCommandType.User, admin: true, path: 'mod/warn-infos' },
  report: { fr: 'Signaler le message', en: 'Report message', type: ApplicationCommandType.Message, admin: false, path: 'report' }
};
const eph = { flags: MessageFlags.Ephemeral };

function definitions() {
  const lang = commandLanguage() === 'en' ? 'en' : 'fr';
  return Object.values(MENUS).map(m => ({
    name: m[lang],
    type: m.type,
    default_member_permissions: m.admin ? String(PermissionFlagsBits.Administrator) : null,
    dm_permission: false
  }));
}

function modal(id, title) {
  const input = new TextInputBuilder().setCustomId('raison').setLabel('Raison').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(800);
  return new ModalBuilder().setCustomId(id).setTitle(title).addComponents(new ActionRowBuilder().addComponents(input));
}

function historique(guild, user) {
  const date = t => `<t:${Math.floor(t / 1000)}:d>`;
  const warns = (store.warns[user.id] || []).filter(w => w.guild_id === guild.id)
    .map((w, i) => `\`${i + 1}\` ${String(w.reason).slice(0, 150)} (${date(Date.parse(w.date))})`);
  const sanctions = require('../core/sanctionsLog').lister(guild.id).filter(e => e.member?.id === user.id).slice(-10).reverse()
    .map(e => `**${e.type}**${e.revoked ? ' (levée)' : ''} : ${String(e.reason).slice(0, 150)} (${date(e.ts)})`);
  return new EmbedBuilder().setColor(0xE8510D).setTitle(`Sanctions de ${user.username}`)
    .addFields(
      { name: `Avertissements (${warns.length})`, value: warns.slice(-10).join('\n').slice(0, 1024) || 'Aucun' },
      { name: '10 dernières sanctions', value: sanctions.join('\n').slice(0, 1024) || 'Aucune' }
    );
}

function autorise(interaction, menu) {
  if (!interaction.inGuild()) return false;
  if (menu.admin && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return false;
  return require('../core/commandCustomization').isPathAllowed(interaction, menu.path);
}

const refus = i => i.reply({ content: '❌ Cette commande est désactivée ou tu n’y as pas accès.', ...eph });

// Retourne true si l'interaction concerne un menu contextuel.
async function router(interaction) {
  if (interaction.isUserContextMenuCommand?.() || interaction.isMessageContextMenuCommand?.()) {
    const key = Object.keys(MENUS).find(k => [MENUS[k].fr, MENUS[k].en].includes(interaction.commandName));
    if (!key) return false;
    if (!autorise(interaction, MENUS[key])) await refus(interaction);
    else if (key === 'history') await interaction.reply({ embeds: [historique(interaction.guild, interaction.targetUser)], ...eph });
    else if (key === 'warn') await interaction.showModal(modal(`ctx:warn:${interaction.targetUser.id}`, 'Avertir un membre'));
    else {
      const msg = interaction.targetMessage;
      await interaction.showModal(modal(`ctx:report:${msg.author.id}:${msg.id}`, 'Signaler un message'));
    }
    return true;
  }
  if (!interaction.isModalSubmit() || !interaction.customId.startsWith('ctx:')) return false;
  const [, key, uid, messageId] = interaction.customId.split(':');
  if (!autorise(interaction, MENUS[key])) { await refus(interaction); return true; }
  const raison = interaction.fields.getTextInputValue('raison').trim();
  if (key === 'warn') {
    await interaction.deferReply(eph);
    const member = await interaction.guild.members.fetch(uid).catch(() => null);
    if (!member) await interaction.editReply('❌ Membre introuvable.');
    else {
      const total = await require('../commands/moderation').appliquerWarn(interaction.guild, member, interaction.user, raison);
      await interaction.editReply(`✅ ${member} averti (${total} avertissement(s)).`);
    }
  } else {
    const membre = await interaction.client.users.fetch(uid);
    const lien = `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}/${messageId}`;
    await require('../commands/protect').signaler(interaction, membre, `${raison}\nMessage : ${lien}`);
  }
  return true;
}

module.exports = { definitions, router };
