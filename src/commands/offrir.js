// ─────────────────────────────────────────────────────────────────────────
// /offrir donner | annuler — gère les abonnements offerts à un utilisateur via son ID.
// Réservée au seul créateur du bot (ID_PROPRIETAIRE_BOT).
// ⚠️ La description ne doit pas contenir « Premium » avec un P majuscule (voir index.js).
// ─────────────────────────────────────────────────────────────────────────
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const premium = require('../core/premium');
const { ID_PROPRIETAIRE_BOT } = require('../core/constants');

const NOMS = { premium: '⭐ Premium Standard', perso: '🎨 Premium Pro', total: '💎 Premium Ultra' };
const CHOIX = Object.entries(NOMS).map(([value, name]) => ({ name, value }));

const data = new SlashCommandBuilder()
  .setName('offrir')
  .setDescription('🎁 Gérer les abonnements offerts (créateur du bot uniquement)')
  // Cachée aux membres : seuls les administrateurs du serveur support la voient
  .setDefaultMemberPermissions(0)
  .addSubcommand(s => s.setName('donner').setDescription('🎁 Offrir un abonnement à quelqu’un')
    .addStringOption(o => o.setName('id').setDescription('ID Discord de la personne').setRequired(true))
    .addIntegerOption(o => o.setName('duree').setDescription('Nombre de mois ou d’années').setRequired(true).setMinValue(1).setMaxValue(100))
    .addStringOption(o => o.setName('unite').setDescription('Mois ou années').setRequired(true)
      .addChoices({ name: 'mois', value: 'mois' }, { name: 'année(s)', value: 'an' }))
    .addStringOption(o => o.setName('type').setDescription('Offre (par défaut : Standard)').addChoices(...CHOIX)))
  .addSubcommand(s => s.setName('annuler').setDescription('🚫 Annuler un abonnement offert')
    .addStringOption(o => o.setName('id').setDescription('ID Discord de la personne').setRequired(true))
    .addStringOption(o => o.setName('type').setDescription('Offre à annuler (par défaut : toutes)').addChoices(...CHOIX)));

async function execute(interaction, client) {
  const repondre = content => interaction.editReply({ content, allowedMentions: { parse: [] } });
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (interaction.user.id !== ID_PROPRIETAIRE_BOT) {
    return repondre('❌ Cette commande est réservée au créateur du bot.');
  }

  const id = interaction.options.getString('id').trim();

  if (interaction.options.getSubcommand() === 'annuler') {
    if (!/^\d{17,20}$/.test(id)) return repondre('❌ ID invalide.');
    const retires = premium.annulerAbonnement(id, interaction.options.getString('type'));
    if (!retires.length) return repondre(`ℹ️ <@${id}> n’a aucun abonnement offert actif pour ce choix.`);
    return repondre(`✅ Annulé pour <@${id}> : ${retires.map(t => `**${NOMS[t]}**`).join(', ')}.\n-# Un abonnement acheté sur Discord reste actif.`);
  }

  const duree = interaction.options.getInteger('duree');
  const unite = interaction.options.getString('unite');
  const type = interaction.options.getString('type') || 'premium';

  const cible = /^\d{17,20}$/.test(id) ? await client.users.fetch(id).catch(() => null) : null;
  if (!cible) return repondre('❌ ID invalide : aucun utilisateur trouvé.');
  if (cible.bot) return repondre('❌ Impossible d’offrir un abonnement à un bot.');

  const { fin, numero } = premium.offrirAbonnement(id, type, unite === 'an' ? duree * 12 : duree);
  const periode = unite === 'an' ? `${duree} an${duree > 1 ? 's' : ''}` : `${duree} mois`;
  const ts = Math.floor(fin.getTime() / 1000);

  // Même présentation que l'annonce de vote (src/core/topggVotes.js)
  const blocs = [
    { type: 10, content: `## Cadeau - ${client.user.username}` },
    { type: 14 },
    { type: 10, content: `🎉 Félicitations <@${id}> ! Tu as reçu **${periode}** de **${NOMS[type]}** offerts` },
    { type: 14 },
    { type: 10, content: `**Offert le :** <t:${Math.floor(Date.now() / 1000)}:F>\n**Actif jusqu’au :** <t:${ts}:F>` },
    { type: 14 },
    { type: 10, content: `-# C’est son **${numero}${numero === 1 ? 'er' : 'ème'}** cadeau` },
    { type: 1, components: [{ type: 2, style: 2, label: 'Voir mes avantages', emoji: { id: '1587234696952287385', name: 'LOGO' }, custom_id: 'prem_gift' }] }
  ];
  const envoye = await cible.send({ flags: MessageFlags.IsComponentsV2, components: [{ type: 17, components: blocs }], allowedMentions: { parse: [] } })
    .then(() => true).catch(() => false);

  return repondre(
    `✅ **${periode}** de **${NOMS[type]}** offerts à <@${id}> (jusqu’au <t:${ts}:D>).\n` +
    (envoye ? '📨 La personne a reçu un message privé.' : '⚠️ Ses messages privés sont fermés : l’abonnement est bien activé, mais préviens-la toi-même.')
  );
}

// serveurSupportUniquement : enregistrée sur le serveur support, pas en global (voir register.js)
module.exports = { data, execute, serveurSupportUniquement: true };