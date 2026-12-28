'use strict';

const {
  SlashCommandBuilder, ContainerBuilder, SectionBuilder, TextDisplayBuilder, ThumbnailBuilder,
  SeparatorBuilder, SeparatorSpacingSize, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ChannelType, MessageFlags,
} = require('discord.js');
const { containerAccent } = require('../core/cardTheme');

// /serveur-infos (rangée sous /stats serveur par mergeCommands) : carte d'identité du serveur.

const V2 = MessageFlags.IsComponentsV2;
const nombre = n => Number(n || 0).toLocaleString('fr-FR');
const texte = t => new TextDisplayBuilder().setContent(t);
const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);

const data = new SlashCommandBuilder()
  .setName('serveur-infos')
  .setDescription('🏠 Afficher les informations du serveur')
  .setDMPermission(false);

async function carte(guild) {
  const g = await guild.fetch().catch(() => guild); // fetch() inclut les compteurs approximatifs
  const total = g.approximateMemberCount ?? g.memberCount;
  const enLigne = g.approximatePresenceCount;
  const salons = await g.channels.fetch().catch(() => g.channels.cache);

  const badge = g.partnered ? ' 🤝' : g.verified ? ' ✅' : g.features.includes('DISCOVERABLE') ? ' 🌐' : '';
  const membres = enLigne == null
    ? `👥 \`${nombre(total)}\``
    : `👥 \`${nombre(total)}\`  🟢 \`${nombre(enLigne)}\`  ⚫ \`${nombre(Math.max(total - enLigne, 0))}\``;
  const entete = `## ${g.name}${badge}\n${membres}\nCréé le <t:${Math.floor(g.createdTimestamp / 1000)}:D>`;

  const c = new ContainerBuilder().setAccentColor(containerAccent(g.id, null) ?? null);
  const icone = g.iconURL({ size: 256 });
  if (icone) {
    c.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(texte(entete))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(icone)));
  } else {
    c.addTextDisplayComponents(texte(entete));
  }

  if (g.description) c.addSeparatorComponents(sep()).addTextDisplayComponents(texte(g.description));

  const details = [
    '### Détails',
    `👑 Propriétaire <@${g.ownerId}> (\`${g.ownerId}\`)`,
    `💎 Niveau **${g.premiumTier}**, **${g.premiumSubscriptionCount || 0}** boosts`,
  ];
  if (g.vanityURLCode) {
    const vanity = await g.fetchVanityData().catch(() => null); // nécessite « Gérer le serveur »
    const usages = vanity ? ` (${nombre(vanity.uses)} utilisations)` : '';
    details.push(`⭐ [${g.vanityURLCode}](https://discord.gg/${g.vanityURLCode})${usages}`);
  }
  details.push(`🆔 \`${g.id}\``);
  c.addSeparatorComponents(sep()).addTextDisplayComponents(texte(details.join('\n')));

  const nbSalons = [...salons.values()].filter(s => s && s.type !== ChannelType.GuildCategory).length;
  const stats = [
    '### Statistiques',
    `🛡️ **${nombre(g.roles.cache.size - 1)}** rôles`,
    `#️⃣ **${nombre(nbSalons)}** salons`,
    `😀 **${nombre(g.emojis.cache.size)}** emojis`,
    `🏷️ **${nombre(g.stickers.cache.size)}** stickers`,
  ];
  if (g.rulesChannelId) stats.push(`✅ <#${g.rulesChannelId}>`);
  c.addSeparatorComponents(sep()).addTextDisplayComponents(texte(stats.join('\n')));

  c.addSeparatorComponents(sep()).addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('srvinfo_features').setLabel(`Fonctionnalités (${g.features.length})`)
      .setEmoji('🧩').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('srvinfo_reglages').setEmoji('🔧').setStyle(ButtonStyle.Secondary),
  ));

  const liens = [
    ['Bannière', g.bannerURL({ size: 4096 })],
    ['Image d’invitation', g.splashURL({ size: 4096 })],
    ['Image de découverte', g.discoverySplashURL({ size: 4096 })],
  ].filter(([, url]) => url).map(([label, url]) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url));

  const components = [c];
  if (liens.length) components.push(new ActionRowBuilder().addComponents(liens));
  return components;
}

async function execute(interaction) {
  if (!interaction.guild) {
    return interaction.reply({ content: '❌ Cette commande fonctionne uniquement sur un serveur.', flags: MessageFlags.Ephemeral });
  }
  await interaction.deferReply({ flags: V2 });
  return interaction.editReply({ components: await carte(interaction.guild), flags: V2, allowedMentions: { parse: [] } });
}

async function routeServerInfoInteraction(interaction) {
  const g = interaction.guild;
  if (!g) return;
  let contenu;

  if (interaction.customId === 'srvinfo_features') {
    const liste = [...g.features].sort()
      .map(f => `• ${f.toLowerCase().replace(/_/g, ' ')}`).join('\n');
    contenu = `### 🧩 Fonctionnalités\n${liste || 'Aucune fonctionnalité particulière.'}`.slice(0, 2000);
  } else {
    const verif = ['Aucune', 'Faible', 'Moyenne', 'Élevée', 'Maximale'][g.verificationLevel] ?? '?';
    const filtre = ['Désactivé', 'Membres sans rôle', 'Tous les membres'][g.explicitContentFilter] ?? '?';
    contenu = [
      '### 🔧 Réglages du serveur',
      `Vérification : **${verif}**`,
      `Filtre de contenu : **${filtre}**`,
      `A2F pour la modération : **${g.mfaLevel ? 'Oui' : 'Non'}**`,
      `Langue : **${g.preferredLocale}**`,
      `Salon AFK : ${g.afkChannelId ? `<#${g.afkChannelId}>` : '**Aucun**'}`,
      `Salon système : ${g.systemChannelId ? `<#${g.systemChannelId}>` : '**Aucun**'}`,
    ].join('\n');
  }

  return interaction.reply({ content: contenu, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

module.exports = { data, execute, routeServerInfoInteraction };
