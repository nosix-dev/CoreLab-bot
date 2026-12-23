'use strict';
const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const cc = require('../handlers/customCommands');

module.exports = {
  data: new SlashCommandBuilder().setName('commande-perso').setDescription('Créer les commandes / propres à ton serveur')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(s => s.setName('creer').setDescription('Créer ou modifier une commande')
      .addStringOption(o => o.setName('nom').setDescription('Nom sans le / (ex : site)').setRequired(true).setMaxLength(32))
      .addStringOption(o => o.setName('reponse').setDescription('Réponse (\\n = saut de ligne, {membre}, {serveur}, {membres})').setRequired(true).setMaxLength(1500))
      .addStringOption(o => o.setName('image').setDescription('Lien https d\'une image').setMaxLength(500))
      .addStringOption(o => o.setName('bouton_texte').setDescription('Texte du bouton').setMaxLength(80))
      .addStringOption(o => o.setName('bouton_lien').setDescription('Lien https du bouton').setMaxLength(500)))
    .addSubcommand(s => s.setName('supprimer').setDescription('Supprimer une commande')
      .addStringOption(o => o.setName('nom').setDescription('Nom de la commande').setRequired(true).setMaxLength(32)))
    .addSubcommand(s => s.setName('liste').setDescription('Voir les commandes du serveur')),
  execute: interaction => cc.gerer(interaction)
};
