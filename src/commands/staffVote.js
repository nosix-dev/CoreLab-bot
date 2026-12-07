const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder
} = require('discord.js');
const crypto = require('crypto');
const { chargerDonnees, sauvegarderDonnees } = require('../core/data');
const { getGuildConfig } = require('../core/config');

const FILE = 'votes_staff.json';
const COLOR = 0xE8510D;
const STAFF_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.BanMembers
];
const votesByGuild = chargerDonnees(FILE, {});
const timers = new Map();

function votesFor(guildId) {
  const key = String(guildId);
  if (!Array.isArray(votesByGuild[key])) votesByGuild[key] = [];
  return votesByGuild[key];
}

function save() {
  return sauvegarderDonnees(FILE, votesByGuild);
}

function isStaff(interaction) {
  return STAFF_PERMISSIONS.some(permission => interaction.memberPermissions?.has(permission));
}

function tally(vote) {
  const result = { pour: 0, contre: 0, abstention: 0 };
  for (const choice of Object.values(vote.ballots || {})) {
    if (Object.hasOwn(result, choice)) result[choice]++;
  }
  return result;
}

function outcome(vote) {
  const counts = tally(vote);
  const total = counts.pour + counts.contre + counts.abstention;
  return total >= vote.minimumVoters && counts.pour > counts.contre ? 'adopted' : 'rejected';
}

function outcomeReason(vote) {
  const counts = tally(vote);
  const total = counts.pour + counts.contre + counts.abstention;
  if (total < vote.minimumVoters) return `Rejeté : minimum de ${vote.minimumVoters} votants non atteint.`;
  if (counts.pour === counts.contre) return 'Rejeté : égalité entre Pour et Contre.';
  if (counts.pour < counts.contre) return 'Rejeté : les votes Contre sont majoritaires.';
  return 'Adopté : les votes Pour sont majoritaires.';
}

function buildEmbed(vote) {
  const counts = tally(vote);
  const total = counts.pour + counts.contre + counts.abstention;
  const closed = vote.status !== 'active';
  const status = closed
    ? vote.status === 'adopted' ? '✅ Vote adopté' : '❌ Vote rejeté'
    : '🗳️ Vote en cours';
  const embed = new EmbedBuilder()
    .setColor(closed ? (vote.status === 'adopted' ? 0x3BA55D : 0xED4245) : COLOR)
    .setTitle(status)
    .setDescription(vote.question)
    .addFields(
      { name: 'Lancé par', value: `<@${vote.authorId}>`, inline: true },
      { name: closed ? 'Clôturé' : 'Clôture', value: closed ? `<t:${Math.floor(vote.closedAt / 1000)}:f>` : `<t:${Math.floor(vote.endsAt / 1000)}:R>`, inline: true },
      { name: 'Minimum requis', value: `${vote.minimumVoters} votants`, inline: true },
      { name: 'Résultat', value: `✅ Pour : **${counts.pour}**\n❌ Contre : **${counts.contre}**\n➖ Abstention : **${counts.abstention}**\nTotal : **${total}**`, inline: false }
    )
    .setFooter({ text: closed
      ? outcomeReason(vote)
      : 'Seuls les membres du staff peuvent voter. Tu peux modifier ton choix avant la clôture.' });
  return embed;
}

function buildComponents(vote, disabled = vote.status !== 'active') {
  const counts = tally(vote);
  const buttons = [
    ['pour', '✅ Pour', ButtonStyle.Success],
    ['contre', '❌ Contre', ButtonStyle.Danger],
    ['abstention', '➖ Abstention', ButtonStyle.Secondary]
  ].map(([choice, label, style]) => new ButtonBuilder()
    .setCustomId(`staffvote:${vote.id}:${choice}`)
    .setLabel(`${label} · ${counts[choice]}`)
    .setStyle(style)
    .setDisabled(disabled));
  return [new ActionRowBuilder().addComponents(buttons)];
}

async function finalize(client, vote) {
  if (vote.status !== 'active') return;
  vote.status = outcome(vote);
  vote.closedAt = Date.now();
  const timer = timers.get(vote.id);
  if (timer) clearTimeout(timer);
  timers.delete(vote.id);
  await save();

  try {
    const channel = await client.channels.fetch(vote.channelId);
    if (!channel?.isTextBased?.() || !channel.messages) {
      console.error(`[StaffVote] Salon de vote ${vote.channelId} inaccessible pour le vote ${vote.id}.`);
      return;
    }
    const message = await channel.messages.fetch(vote.messageId);
    await message.edit({ embeds: [buildEmbed(vote)], components: buildComponents(vote, true) });
  } catch (error) {
    console.error(`[StaffVote] Impossible de mettre à jour le vote ${vote.id} à sa clôture :`, error.message);
  }
}

function schedule(client, vote) {
  if (vote.status !== 'active' || timers.has(vote.id)) return;
  const delay = Math.max(0, vote.endsAt - Date.now());
  const timer = setTimeout(() => {
    finalize(client, vote).catch(error => console.error(`[StaffVote] Clôture ${vote.id} :`, error.message));
  }, delay);
  timer.unref?.();
  timers.set(vote.id, timer);
}

async function restaurer(client) {
  const activeVotes = Object.values(votesByGuild).flatMap(list => Array.isArray(list) ? list : [])
    .filter(vote => vote?.status === 'active' && vote.id && Number.isFinite(vote.endsAt));
  for (const vote of activeVotes) {
    if (vote.endsAt <= Date.now()) await finalize(client, vote);
    else schedule(client, vote);
  }
}

function dashboardData(guildId) {
  const votes = votesFor(guildId);
  const active = votes.filter(vote => vote.status === 'active');
  return {
    stats: {
      active: active.length,
      adopted: votes.filter(vote => vote.status === 'adopted').length,
      rejected: votes.filter(vote => vote.status === 'rejected').length
    },
    votes: active.map(vote => {
      const counts = tally(vote);
      return {
        id: vote.id,
        title: vote.question,
        author: { id: vote.authorId, name: vote.authorName },
        for: counts.pour,
        against: counts.contre,
        abstain: counts.abstention,
        ends: new Date(vote.endsAt).toISOString()
      };
    })
  };
}

const data = new SlashCommandBuilder()
  .setName('vote-staff')
  .setDescription('Lancer un vote privé auprès du staff')
  .setDMPermission(false)
  .addStringOption(option => option
    .setName('sujet')
    .setDescription('La question soumise au vote')
    .setRequired(true)
    .setMaxLength(200));

async function execute(interaction, client) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!interaction.guild) {
    return interaction.reply({ content: '❌ Cette commande fonctionne uniquement sur un serveur.', ...ephemeral });
  }
  if (!isStaff(interaction)) {
    return interaction.reply({ content: '❌ Cette commande est réservée au staff (permissions de modération requises).', ...ephemeral });
  }

  const config = getGuildConfig(interaction.guild.id);
  if (!config.stafftools_enabled) {
    return interaction.reply({ content: '❌ Active le module Staff dans le dashboard avant de lancer un vote.', ...ephemeral });
  }
  const channelId = String(config.stafftools_vote_channel || '');
  if (!channelId) {
    return interaction.reply({ content: '❌ Choisis d’abord le salon privé du vote dans le dashboard.', ...ephemeral });
  }
  const channel = interaction.guild.channels.cache.get(channelId)
    || await interaction.guild.channels.fetch(channelId).catch(() => null);
  if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) || !channel.send) {
    return interaction.reply({ content: '❌ Le salon configuré est introuvable ou ne peut pas recevoir de messages.', ...ephemeral });
  }
  const everyonePermissions = channel.permissionsFor(interaction.guild.roles.everyone);
  if (!everyonePermissions || everyonePermissions.has(PermissionFlagsBits.ViewChannel)) {
    return interaction.reply({ content: '❌ Le salon du vote est visible par @everyone. Rends-le privé avant de lancer un vote.', ...ephemeral });
  }
  const botMember = interaction.guild.members.me || await interaction.guild.members.fetchMe().catch(() => null);
  const botPermissions = botMember && channel.permissionsFor(botMember);
  if (!botPermissions?.has(PermissionFlagsBits.ViewChannel)
    || !botPermissions.has(PermissionFlagsBits.SendMessages)
    || !botPermissions.has(PermissionFlagsBits.EmbedLinks)) {
    return interaction.reply({ content: '❌ Le bot doit pouvoir voir le salon, envoyer des messages et intégrer des liens.', ...ephemeral });
  }

  const durationHours = Number(config.stafftools_vote_hours ?? 24);
  const minimumVoters = Number(config.stafftools_vote_min ?? 3);
  if (![6, 12, 24, 48, 72].includes(durationHours) || !Number.isInteger(minimumVoters) || minimumVoters < 1 || minimumVoters > 50) {
    return interaction.reply({ content: '❌ Les réglages du vote sont invalides. Vérifie le délai et le minimum de votants dans le dashboard.', ...ephemeral });
  }

  const question = interaction.options.getString('sujet', true).trim();
  if (!question) {
    return interaction.reply({ content: '❌ Le sujet du vote ne peut pas être vide.', ...ephemeral });
  }
  const vote = {
    id: crypto.randomBytes(8).toString('hex'),
    question,
    guildId: interaction.guild.id,
    channelId: channel.id,
    authorId: interaction.user.id,
    authorName: interaction.member?.displayName || interaction.user.globalName || interaction.user.username,
    createdAt: Date.now(),
    endsAt: Date.now() + durationHours * 60 * 60 * 1000,
    minimumVoters,
    ballots: {},
    status: 'active'
  };
  let message;
  try {
    message = await channel.send({ embeds: [buildEmbed(vote)], components: buildComponents(vote) });
  } catch (error) {
    console.error(`[StaffVote] Impossible de publier dans ${channel.id} :`, error.message);
    return interaction.reply({ content: '❌ Impossible de publier le vote. Vérifie les permissions du bot dans le salon.', ...ephemeral });
  }
  vote.messageId = message.id;
  votesFor(interaction.guild.id).push(vote);
  await save();
  schedule(client, vote);
  return interaction.reply({
    content: `✅ Vote lancé dans ${channel} et clôturé <t:${Math.floor(vote.endsAt / 1000)}:R>.`,
    ...ephemeral
  });
}

async function routeButton(interaction) {
  const [, id, choice] = interaction.customId.split(':');
  const vote = votesFor(interaction.guildId).find(item => item.id === id);
  if (!vote) {
    return interaction.reply({ content: 'ℹ️ Ce vote n’existe plus.', flags: MessageFlags.Ephemeral });
  }
  if (!isStaff(interaction)) {
    return interaction.reply({ content: '❌ Seuls les membres du staff peuvent voter.', flags: MessageFlags.Ephemeral });
  }
  if (!['pour', 'contre', 'abstention'].includes(choice)) {
    return interaction.reply({ content: '❌ Choix de vote invalide.', flags: MessageFlags.Ephemeral });
  }
  if (vote.status !== 'active' || vote.endsAt <= Date.now()) {
    await interaction.reply({ content: '⌛ Ce vote est terminé.', flags: MessageFlags.Ephemeral });
    return finalize(interaction.client, vote);
  }

  vote.ballots[interaction.user.id] = choice;
  await save();
  return interaction.update({ embeds: [buildEmbed(vote)], components: buildComponents(vote) });
}

module.exports = { data, execute, routeButton, restaurer, dashboardData, tally, outcome, outcomeReason };
