const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { getGuildConfig } = require('../core/config');
const { persist } = require('../core/data');

const accessibilite = {
  data: new SlashCommandBuilder()
    .setName('accessibilite')
    .setDescription("♿ Transcription IA des messages vocaux et description IA des images")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addBooleanOption(o => o.setName('vocaux').setDescription('Transcrire automatiquement les messages vocaux'))
    .addBooleanOption(o => o.setName('images').setDescription("Décrire une image quand quelqu'un réagit avec 🖼️")),
  execute: async interaction => {
    if (!interaction.guild) {
      return interaction.reply({ content: '❌ Cette commande doit être utilisée dans un serveur.', flags: MessageFlags.Ephemeral });
    }
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: '❌ Il faut la permission **Gérer le serveur**.', flags: MessageFlags.Ephemeral });
    }
    const cfg = getGuildConfig(interaction.guild.id);
    cfg.ai_media = cfg.ai_media || { voice: false, images: false };
    const vocaux = interaction.options.getBoolean('vocaux');
    const images = interaction.options.getBoolean('images');
    let modifie = false;
    if (vocaux !== null) { cfg.ai_media.voice = vocaux; modifie = true; }
    if (images !== null) { cfg.ai_media.images = images; modifie = true; }
    if (modifie) persist('config');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { suivi, peutRepondre } = require('../handlers/aiMedia');
    const erreur = await require('../core/aiMedia').tester();
    const vu = t => (t ? `<t:${Math.floor(t / 1000)}:R>` : 'jamais depuis le démarrage');
    const etat = b => (b ? '🟢 activé' : '🔴 désactivé');
    const lignes = [
      '♿ **Accessibilité IA**',
      `🎙️ Messages vocaux transcrits : ${etat(cfg.ai_media.voice)}`,
      `🖼️ Description d'images (réaction 🖼️) : ${etat(cfg.ai_media.images)}`,
      '',
      '🔧 **Diagnostic**',
      `Écoute des vocaux et réactions : ${suivi.actif ? '✅' : '❌ non démarrée (index.js pas à jour)'}`,
      `Droits dans ce salon (voir, écrire, historique) : ${peutRepondre(interaction.channel) ? '✅' : '❌'}`,
      `Test de Gemini : ${erreur ? `❌ ${erreur}` : '✅'}`,
      `Dernier vocal reçu : ${vu(suivi.vocal)}`,
      `Dernière réaction 🖼️ reçue : ${vu(suivi.reaction)}`,
      ''
    ];
    if (!process.env.GEMINI_API_KEY) lignes.push("⚠️ La clé `GEMINI_API_KEY` n'est pas définie sur le bot : rien ne sera posté.");
    if (cfg.ai_media.voice || cfg.ai_media.images) {
      lignes.push(
        '🔒 **Vie privée** : l\'audio et les images sont envoyés à Google (Gemini) pour être analysés, puis oubliés par le bot (rien n\'est stocké).',
        'Pense à l\'indiquer dans ton règlement. Les vocaux de plus de 2 minutes et les gros fichiers sont ignorés.'
      );
    }
    return interaction.editReply({ content: lignes.join('\n') });
  }
};

module.exports = { commands: [accessibilite] };
