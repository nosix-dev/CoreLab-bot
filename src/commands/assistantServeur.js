'use strict';
// /assistant-serveur : choisir un type de serveur, ajuster, puis créer rôles, catégories et salons.
const {
  SlashCommandBuilder, PermissionFlagsBits: P, ContainerBuilder, TextDisplayBuilder, ActionRowBuilder,
  StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
} = require('discord.js');
const builder = require('../core/serverBuilder');

const COULEUR = 0xE8510D;
const texte = t => new TextDisplayBuilder().setContent(t.slice(0, 3900));

function ecran(guild, choix) {
  const box = new ContainerBuilder().setAccentColor(COULEUR)
    .addTextDisplayComponents(texte('## 🧰 Assistant serveur\nChoisis ton type de serveur, ajuste la sélection, puis crée. **Rien n’est supprimé** et ce qui existe déjà est conservé.'));

  box.addActionRowComponents(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId('asrv_type').setPlaceholder('1. Type de serveur')
    .addOptions(builder.listeTypes().map(t => ({ label: t.n, description: t.d, value: t.k, default: t.k === choix.type })))));
  if (!choix.type) return box;

  const p = builder.plan(guild, choix.type);
  const roles = p.roles.filter(r => choix.roles.includes(r.nom));
  const cats = p.categories.filter(c => choix.categories.includes(c.key));
  const marque = x => (x.existe ? `~~${x.nom}~~` : x.nom);
  box.addTextDisplayComponents(texte([
    `**Rôles :** ${roles.map(marque).join(', ') || 'aucun'}`,
    ...cats.map(c => `**${c.nom}**${c.mode === 'staff' ? ' (privé)' : c.mode === 'lecture' ? ' (lecture seule)' : ''}\n${c.salons.map(marque).join(' · ')}`),
    '-# Les noms barrés existent déjà.',
  ].join('\n')));

  box.addActionRowComponents(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId('asrv_cats').setPlaceholder('2. Catégories').setMinValues(0).setMaxValues(p.categories.length)
    .addOptions(p.categories.map(c => ({ label: c.nom, value: c.key, default: choix.categories.includes(c.key) })))));
  box.addActionRowComponents(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId('asrv_roles').setPlaceholder('3. Rôles').setMinValues(0).setMaxValues(p.roles.length)
    .addOptions(p.roles.map(r => ({ label: r.nom, value: r.nom, default: choix.roles.includes(r.nom) })))));
  box.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('asrv_go').setLabel('Créer mon serveur').setStyle(ButtonStyle.Success)
      .setDisabled(!choix.categories.length && !choix.roles.length),
    new ButtonBuilder().setCustomId('asrv_stop').setLabel('Annuler').setStyle(ButtonStyle.Secondary),
  ));
  return box;
}

const simple = t => ({ components: [new ContainerBuilder().setAccentColor(COULEUR).addTextDisplayComponents(texte(t))] });

module.exports = {
  data: new SlashCommandBuilder()
    .setName('assistant-serveur')
    .setDescription('🧰 Crée les rôles, catégories et salons de ton serveur selon son type')
    .setDefaultMemberPermissions(P.ManageGuild)
    .setDMPermission(false),

  async execute(interaction) {
    const { guild } = interaction;
    const non = builder.blocage(guild, interaction.member);
    if (non) return interaction.reply({ content: `❌ ${non}`, flags: MessageFlags.Ephemeral });

    const choix = { type: null, categories: [], roles: [] };
    const reponse = await interaction.reply({
      components: [ecran(guild, choix)], flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2, withResponse: true,
    });
    const collector = reponse.resource.message.createMessageComponentCollector({ time: 10 * 60 * 1000 });

    collector.on('collect', async i => {
      try {
        if (i.customId === 'asrv_stop') {
          collector.stop('fini');
          return await i.update(simple('Assistant annulé. Rien n’a été créé.'));
        }
        if (i.customId === 'asrv_type') {
          choix.type = i.values[0];
          const d = builder.definition(choix.type);
          choix.categories = d.categories.map(c => c.key);
          choix.roles = d.roles.map(r => r.nom);
        } else if (i.customId === 'asrv_cats') choix.categories = i.values;
        else if (i.customId === 'asrv_roles') choix.roles = i.values;
        else if (i.customId === 'asrv_go') {
          const r = builder.lancer(guild, interaction.member, choix);
          if (r.erreur) return await i.reply({ content: `❌ ${r.erreur}`, flags: MessageFlags.Ephemeral });
          collector.stop('fini');
          await i.update(simple('⏳ Création en cours, cela peut prendre une minute…'));
          const s = await r.fin;
          return await interaction.editReply(simple([
            '## ✅ Assistant serveur terminé',
            `**${s.crees.length}** élément(s) créé(s), **${s.ignores.length}** déjà présent(s).`,
            s.erreurs.length ? `⚠️ ${s.erreurs.length} échec(s) :\n${s.erreurs.slice(0, 8).join('\n')}` : '',
          ].filter(Boolean).join('\n')));
        }
        await i.update({ components: [ecran(guild, choix)] });
      } catch (e) {
        console.error('[AssistantServeur]', e.message);
      }
    });
    collector.on('end', (_, raison) => {
      if (raison !== 'fini') interaction.editReply(simple('Assistant expiré. Relance **/assistant-serveur**.')).catch(() => {});
    });
  },
};
