'use strict';
// /assistant-serveur : choisir un type de serveur, ajuster, puis créer rôles, catégories et salons.
const {
  SlashCommandBuilder, PermissionFlagsBits: P, ContainerBuilder, TextDisplayBuilder, ActionRowBuilder,
  StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
} = require('discord.js');
const builder = require('../core/serverBuilder');
const ia = require('../core/serverBuilderAI');

const COULEUR = 0xE8510D;
const texte = t => new TextDisplayBuilder().setContent(t.slice(0, 3900));

function ecran(guild, choix) {
  const box = new ContainerBuilder().setAccentColor(COULEUR)
    .addTextDisplayComponents(texte('## 🧰 Assistant serveur\nChoisis ton type de serveur, ajuste la sélection, puis crée. S’il y a déjà des salons ou des rôles, je te demanderai **avant** de supprimer quoi que ce soit.'));

  if (choix.def) box.addTextDisplayComponents(texte(`### Voici ce que je propose : ${choix.def.nom}`));
  else box.addActionRowComponents(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId('asrv_type').setPlaceholder('1. Type de serveur')
    .addOptions(builder.listeTypes().map(t => ({ label: t.n, description: t.d, value: t.k, default: t.k === choix.type })))));
  const cible = choix.def || choix.type;
  if (!cible) return box;

  const p = builder.plan(guild, cible);
  const roles = p.roles.filter(r => choix.roles.includes(r.nom));
  const cats = p.categories.filter(c => choix.categories.includes(c.key));
  const marque = x => (x.existe ? `~~${x.nom}~~` : x.nom);
  box.addTextDisplayComponents(texte([
    `**Rôles :** ${roles.map(marque).join(', ') || 'aucun'}`,
    ...cats.map(c => `**${c.nom}**${c.mode === 'staff' ? ' (privé)' : c.mode === 'lecture' ? ' (lecture seule)' : ''}\n${c.salons.map(marque).join(' · ')}`),
    '-# Les noms barrés existent déjà.',
  ].join('\n')));

  if (p.categories.length) box.addActionRowComponents(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId('asrv_cats').setPlaceholder('2. Catégories').setMinValues(0).setMaxValues(p.categories.length)
    .addOptions(p.categories.map(c => ({ label: c.nom, value: c.key, default: choix.categories.includes(c.key) })))));
  if (p.roles.length) box.addActionRowComponents(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId('asrv_roles').setPlaceholder('3. Rôles').setMinValues(0).setMaxValues(p.roles.length)
    .addOptions(p.roles.map(r => ({ label: r.nom, value: r.nom, default: choix.roles.includes(r.nom) })))));
  box.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('asrv_go').setLabel('Créer mon serveur').setStyle(ButtonStyle.Success)
      .setDisabled(!choix.categories.length && !choix.roles.length),
    new ButtonBuilder().setCustomId('asrv_stop').setLabel('Annuler').setStyle(ButtonStyle.Secondary),
  ));
  return box;
}

function question(titre, detail, cle) {
  return new ContainerBuilder().setAccentColor(COULEUR)
    .addTextDisplayComponents(texte(`## ${titre}\n${detail}\n-# Suppression définitive. Le salon actuel, les logs de protection et tes propres rôles sont conservés.`))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`asrv_del:${cle}:oui`).setLabel('Oui, supprimer').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`asrv_del:${cle}:non`).setLabel('Non, garder').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('asrv_stop').setLabel('Annuler').setStyle(ButtonStyle.Secondary),
    ));
}

const apercu = liste => {
  const noms = liste.slice(0, 25).map(x => x.name).join(', ');
  return liste.length > 25 ? `${noms}… (+${liste.length - 25})` : noms;
};

const simple = t => ({ components: [new ContainerBuilder().setAccentColor(COULEUR).addTextDisplayComponents(texte(t))] });

module.exports = {
  data: new SlashCommandBuilder()
    .setName('assistant-serveur')
    .setDescription('🧰 Crée les rôles, catégories et salons de ton serveur selon son type')
    .setDefaultMemberPermissions(P.ManageGuild)
    .setDMPermission(false)
    .addStringOption(o => o.setName('demande').setMaxLength(6000)
      .setDescription('Décris ton serveur ou ce qu’il faut ajouter, l’IA s’occupe du plan')),

  async execute(interaction) {
    const { guild } = interaction;
    const non = builder.blocage(guild, interaction.member);
    if (non) return interaction.reply({ content: `❌ ${non}`, flags: MessageFlags.Ephemeral });

    const choix = { type: null, categories: [], roles: [] };
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const afficher = contenu => interaction.editReply({ ...contenu, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
    const demande = interaction.options.getString('demande');
    if (demande) {
      const r = await ia.generer(guild, demande);
      if (r.erreur) return afficher(simple(`❌ ${r.erreur}`));
      choix.def = r.def;
      choix.categories = r.def.categories.map(c => c.key);
      choix.roles = r.def.roles.map(x => x.nom);
    }
    const message = await afficher({ components: [ecran(guild, choix)] });
    const collector = message.createMessageComponentCollector({ time: 10 * 60 * 1000 });

    const garder = [interaction.channel?.isThread() ? interaction.channel.parentId : interaction.channelId];
    let attente = []; // questions oui/non restantes
    const supprimer = { salons: false, roles: false };

    const poser = () => {
      const ex = builder.existant(guild, interaction.member, garder);
      return attente[0] === 'salons'
        ? question('🗑️ Supprimer les salons et catégories existants ?', `**${ex.salons.length}** salon(s), **${ex.categories.length}** catégorie(s)\n${apercu([...ex.categories, ...ex.salons])}`, 'salons')
        : question('🗑️ Supprimer les rôles existants ?', `**${ex.roles.length}** rôle(s)\n${apercu(ex.roles)}`, 'roles');
    };

    const construireTout = async i => {
      const r = builder.lancer(guild, interaction.member, { ...choix, type: choix.def || choix.type, supprimer, garder });
      if (r.erreur) return i.reply({ content: `❌ ${r.erreur}`, flags: MessageFlags.Ephemeral });
      collector.stop('fini');
      await i.update(simple('⏳ Je construis ton serveur…'));
      const suivre = setInterval(() => {
        const j = r.suivi;
        if (j.running) afficher(simple(`## ⏳ Je construis ton serveur\n${j.fait} sur ${j.total}${j.encours ? `\n**${j.encours}**` : ''}`)).catch(() => {});
      }, 3000);
      const s = await r.fin.finally(() => clearInterval(suivre));
      return interaction.editReply(simple([
        '## ✅ Assistant serveur terminé',
        `**${s.supprimes.length}** supprimé(s), **${s.crees.length}** créé(s), **${s.ignores.length}** déjà présent(s).`,
        s.erreurs.length ? `⚠️ ${s.erreurs.length} échec(s) :\n${s.erreurs.slice(0, 8).join('\n')}` : '',
      ].filter(Boolean).join('\n'))).catch(() => {});
    };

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
          const ex = builder.existant(guild, interaction.member, garder);
          attente = builder.peutSupprimer(guild, interaction.member)
            ? [ex.salons.length + ex.categories.length && 'salons', ex.roles.length && 'roles'].filter(Boolean) : [];
          if (!attente.length) return await construireTout(i);
          return await i.update({ components: [poser()] });
        } else if (i.customId.startsWith('asrv_del:')) {
          const [, cle, reponse] = i.customId.split(':');
          if (attente[0] !== cle) return await i.deferUpdate();
          supprimer[cle] = reponse === 'oui';
          attente.shift();
          if (!attente.length) return await construireTout(i);
          return await i.update({ components: [poser()] });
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
