'use strict';

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { getVoiceConnection } = require('@discordjs/voice');
const radio = require('../core/radioPlayer');

const CHOICES = [
  { name: '📻 FIP', value: 'fip' },
  { name: "🎤 Mouv'", value: 'mouv' },
  { name: '🇫🇷 France Inter', value: 'franceinter' },
  { name: '⏹️ Arrêter la radio', value: 'stop' }
];

const addStationOption = o => o
  .setName('station')
  .setDescription('Station à écouter dans ton salon vocal')
  .setRequired(true)
  .addChoices(...CHOICES);

// /radio
const radioData = new SlashCommandBuilder()
  .setName('radio')
  .setDescription("📻 Écouter FIP, Mouv' ou France Inter en direct dans ton salon vocal")
  .setDMPermission(false)
  .addStringOption(addStationOption);

// /music radio
const musicData = new SlashCommandBuilder()
  .setName('music')
  .setDescription('🎵 Musique dans ton salon vocal')
  .setDMPermission(false)
  .addSubcommand(sub => sub
    .setName('radio')
    .setDescription("📻 Écouter FIP, Mouv' ou France Inter en direct dans ton salon vocal")
    .addStringOption(addStationOption));

/** DJ = gestion du serveur, rôle « DJ » (par nom) ou rôle défini dans la config (dj_role_id). */
function isDj(member) {
  if (!member) return false;
  if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
  let djRoleId = null;
  try { djRoleId = require('../core/config').obtenirConfigGuilde(member.guild.id).dj_role_id || null; } catch { /* optionnel */ }
  return member.roles.cache.some(r => r.id === djRoleId || r.name.toLowerCase() === 'dj');
}

/** Une musique est déjà en cours si une radio tourne, ou si le bot est en vocal pour autre chose (file /play, etc.). */
function somethingPlaying(client, guildId) {
  if (radio.getRadio(guildId)) return true;
  const q = client.musicQueues?.get?.(guildId);
  if (q && (q.current || q.nowPlaying || q.length || q.tracks?.length || q.songs?.length)) return true;
  return !!getVoiceConnection(guildId);
}

async function run(interaction, stationKey) {
  const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral });
  const guild = interaction.guild;
  if (!guild) return reply('❌ Cette commande fonctionne uniquement sur un serveur.');

  const member = interaction.member;

  if (stationKey === 'stop') {
    if (!radio.getRadio(guild.id)) return reply('ℹ️ Aucune radio n\'est en cours.');
    if (!isDj(member) && member.voice?.channelId !== radio.getRadio(guild.id).channelId) {
      return reply('❌ Rejoins le salon vocal de la radio pour l\'arrêter.');
    }
    radio.stopRadio(guild.id);
    return interaction.reply({ content: '⏹️ Radio arrêtée.' });
  }

  const voiceChannel = member.voice?.channel;
  if (!voiceChannel) return reply('❌ Rejoins d\'abord un salon vocal.');

  const me = guild.members.me;
  const perms = voiceChannel.permissionsFor(me);
  if (!perms?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    return reply(`❌ Je n'ai pas la permission de me connecter / parler dans ${voiceChannel}.`);
  }

  if (somethingPlaying(interaction.client, guild.id) && !isDj(member)) {
    return reply('🔒 Une musique est déjà en cours : seuls les **DJ** peuvent la remplacer par une radio.');
  }

  await interaction.deferReply();
  const res = await radio.startRadio({ guild, voiceChannel, textChannel: interaction.channel, stationKey });
  if (!res.ok) return interaction.editReply(`❌ ${res.error}`);

  return interaction.editReply(`${res.station.emoji} **${res.station.label}** démarre dans ${voiceChannel}.`);
}

module.exports = [
  { data: radioData, execute: interaction => run(interaction, interaction.options.getString('station', true)) },
  { data: musicData, execute: interaction => run(interaction, interaction.options.getString('station', true)) }
];
