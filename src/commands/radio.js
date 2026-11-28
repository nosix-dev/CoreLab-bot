// /radio (alias /music radio) — écoute les radios BlockRadio en direct dans ton salon vocal, 24/7.
//   /radio station:<BlockRadio | Block Rap | Block PLT>   lance une station (par défaut BlockRadio)
//   /radio station:Arrêter                                 coupe la radio
// Lancer une radio quand il n'y en a pas : tout le monde (dans un salon vocal).
// Remplacer ou arrêter une radio déjà en cours : réservé aux DJ (Gérer le serveur / Gérer les salons / Déplacer
// des membres, ou un rôle nommé « DJ »), ou à la personne qui l'a lancée pour l'arrêter.
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const R = require('../core/radio');

const CHOIX = [
  { name: '📻 BlockRadio', value: 'blockradio' },
  { name: '🎤 Block Rap', value: 'blockrap' },
  { name: '🇫🇷 Block PLT', value: 'blockplt' }
];

const ephemere = content => ({ content, flags: MessageFlags.Ephemeral });

async function arreterRadio(interaction) {
  const s = R.sessions.get(interaction.guildId);
  if (!s) return interaction.reply(ephemere('Aucune radio n’est en cours sur ce serveur.'));
  if (s.startedBy !== interaction.user.id && !R.estDj(interaction.member)) {
    return interaction.reply(ephemere('Seuls les DJ (ou la personne qui a lancé la radio) peuvent l’arrêter.'));
  }
  R.arreter(interaction.guildId);
  return interaction.reply({ content: '⏹️ Radio arrêtée.' });
}

async function lancerRadio(interaction, key) {
  const voiceChannel = interaction.member?.voice?.channel;
  if (!voiceChannel) return interaction.reply(ephemere('Rejoins d’abord un salon vocal pour écouter la radio.'));

  const actuelle = R.sessions.get(interaction.guildId);
  if (actuelle && !R.estDj(interaction.member)) {
    return interaction.reply(ephemere('Une radio est déjà en cours : seuls les DJ peuvent la remplacer.'));
  }

  await interaction.deferReply();
  const r = await R.demarrer({ guild: interaction.guild, voiceChannel, key, user: interaction.user });
  if (r.erreur) return interaction.editReply({ content: `❌ ${r.erreur}` });

  const msg = await interaction.editReply({ embeds: [R.construireEmbed(r.session)] });
  r.session.message = msg;
  return msg;
}

async function executer(interaction, key) {
  if (!interaction.guild) return interaction.reply(ephemere('Cette commande ne fonctionne que sur un serveur.'));
  if (key === 'stop') return arreterRadio(interaction);
  return lancerRadio(interaction, key);
}

const radio = {
  data: new SlashCommandBuilder()
    .setName('radio')
    .setDescription('📻 Écoute les radios BlockRadio en direct dans ton salon vocal (24/7)')
    .setDMPermission(false)
    .addStringOption(o => o.setName('station').setDescription('Station à écouter (par défaut : BlockRadio)')
      .addChoices(...CHOIX, { name: '⏹️ Arrêter la radio', value: 'stop' })),
  execute: i => executer(i, i.options.getString('station') || 'blockradio')
};

const music = {
  data: new SlashCommandBuilder()
    .setName('music')
    .setDescription('🎵 Musique et radios')
    .setDMPermission(false)
    .addSubcommand(s => s.setName('radio').setDescription('📻 Écoute les radios BlockRadio en direct dans ton salon vocal')
      .addStringOption(o => o.setName('station').setDescription('Station à écouter (par défaut : BlockRadio)').addChoices(...CHOIX)))
    .addSubcommand(s => s.setName('stop').setDescription('⏹️ Arrête la radio en cours')),
  execute: i => executer(i, i.options.getSubcommand() === 'stop' ? 'stop' : (i.options.getString('station') || 'blockradio'))
};

module.exports = { commands: [radio, music] };
