'use strict';
// Vocaux temporaires : rejoindre le salon « ➕ Créer ton vocal » crée un salon perso,
// supprimé dès qu'il est vide. Panneau de contrôle dans le chat du salon vocal.
const {
  ChannelType, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');
const { persist } = require('../core/data');
const { getGuildConfig } = require('../core/config');
const { toCV2Payload } = require('../core/componentsV2');

const NOM_HUB = '➕ Créer ton vocal';
const NOM_DEFAUT = '🔊 Salon de {pseudo}';
const delais = new Map();     // userId -> dernière création
const renommages = new Map(); // channelId -> dates (Discord : 2 renommages / 10 min)
const hubsEnCours = new Set();

const salons = cfg => (cfg.tempvoice_channels ||= {});

async function assurerHub(guild) {
  const cfg = getGuildConfig(guild.id);
  if (!cfg.tempvoice_enabled || hubsEnCours.has(guild.id)) return null;
  const existant = guild.channels.cache.get(cfg.tempvoice_hub_id);
  if (existant) return existant;
  if (!guild.members.me?.permissions.has([PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers])) return null;
  hubsEnCours.add(guild.id);
  try {
    const hub = await guild.channels.create({
      name: NOM_HUB, type: ChannelType.GuildVoice,
      parent: guild.channels.cache.get(cfg.tempvoice_category_id)?.id, reason: 'Vocaux temporaires'
    });
    cfg.tempvoice_hub_id = hub.id;
    persist('configuration');
    return hub;
  } finally { hubsEnCours.delete(guild.id); }
}

function panneau(ownerId) {
  const b = (id, label, emoji) => new ButtonBuilder().setCustomId(`tvoc:${id}`).setLabel(label).setEmoji(emoji).setStyle(ButtonStyle.Secondary);
  return {
    ...toCV2Payload({
      content: `## 🔊 Ton salon vocal\n<@${ownerId}>, règle-le avec les boutons ci-dessous. Il sera supprimé quand il sera vide.`,
      components: [new ActionRowBuilder().addComponents(
        b('nom', 'Renommer', '✏️'), b('verrou', 'Verrouiller / ouvrir', '🔒'), b('limite', 'Limite', '👥'), b('reprendre', 'Reprendre', '👑')
      )]
    }),
    allowedMentions: { users: [ownerId] }
  };
}

async function creer(state) {
  const { guild, member } = state;
  const cfg = getGuildConfig(guild.id);
  const liste = salons(cfg);
  const deja = Object.keys(liste).find(id => liste[id] === member.id && guild.channels.cache.has(id));
  if (deja) return member.voice.setChannel(deja).catch(() => {});
  if (Date.now() - (delais.get(member.id) || 0) < 10000) return member.voice.disconnect('Créations trop rapprochées').catch(() => {});
  delais.set(member.id, Date.now());

  const parent = guild.channels.cache.get(cfg.tempvoice_category_id) || state.channel?.parent || null;
  const salon = await guild.channels.create({
    name: (cfg.tempvoice_name || NOM_DEFAUT).replaceAll('{pseudo}', member.displayName).slice(0, 100),
    type: ChannelType.GuildVoice, parent: parent?.id,
    userLimit: Math.min(99, Math.max(0, Number(cfg.tempvoice_limit) || 0)),
    reason: `Vocal temporaire de ${member.user.tag}`
  });
  liste[salon.id] = member.id;
  persist('configuration');
  await salon.permissionOverwrites.edit(member.id, { ViewChannel: true, Connect: true }).catch(() => {});
  try { await member.voice.setChannel(salon); }
  catch { return supprimer(salon); }
  await salon.send(panneau(member.id)).catch(() => {});
}

async function supprimer(salon) {
  const cfg = getGuildConfig(salon.guild.id);
  try { await salon.delete('Vocal temporaire vide'); }
  catch (e) { if (e.code !== 10003) return console.error('[VocalTemp] suppression :', e.message); }
  delete salons(cfg)[salon.id];
  renommages.delete(salon.id);
  persist('configuration');
}

// Nettoyage après redémarrage + création du salon d'entrée s'il manque
async function passe(client) {
  for (const guild of client.guilds.cache.values()) {
    try {
      const cfg = getGuildConfig(guild.id);
      for (const id of Object.keys(cfg.tempvoice_channels || {})) {
        const salon = guild.channels.cache.get(id);
        if (!salon) { delete cfg.tempvoice_channels[id]; persist('configuration'); }
        else if (!salon.members.size && Date.now() - salon.createdTimestamp > 15000) await supprimer(salon);
      }
      await assurerHub(guild);
    } catch (e) { console.error('[VocalTemp]', guild.id, e.message); }
  }
}

const repondre = (i, content) => i.reply(toCV2Payload({ content, ephemeral: true }));

async function controler(interaction) {
  const [, action, etape] = interaction.customId.split(':');
  const cfg = getGuildConfig(interaction.guild.id);
  const salon = interaction.channel;
  const owner = salons(cfg)[salon.id];
  if (!owner) return repondre(interaction, '❌ Ce salon n’est plus un vocal temporaire.');
  const id = interaction.user.id;

  if (action === 'reprendre') {
    if (owner === id) return repondre(interaction, 'ℹ️ Ce salon est déjà à toi.');
    if (salon.members.has(owner)) return repondre(interaction, '❌ Le propriétaire est encore là.');
    if (!salon.members.has(id)) return repondre(interaction, '❌ Rejoins d’abord le salon.');
    salons(cfg)[salon.id] = id;
    persist('configuration');
    return repondre(interaction, '👑 Le salon est maintenant à toi.');
  }
  if (owner !== id && !interaction.memberPermissions.has(PermissionFlagsBits.ManageChannels)) {
    return repondre(interaction, '❌ Seul le propriétaire du salon peut faire ça.');
  }

  if (action === 'verrou') {
    await interaction.deferReply({ flags: 64 });
    const everyone = interaction.guild.id;
    const ferme = salon.permissionOverwrites.cache.get(everyone)?.deny.has(PermissionFlagsBits.Connect);
    try {
      if (ferme) {
        if (salon.parent) await salon.lockPermissions();
        else await salon.permissionOverwrites.edit(everyone, { Connect: null });
      } else {
        const roles = salon.permissionOverwrites.cache.filter(o => o.type === 0 && o.allow.has(PermissionFlagsBits.Connect));
        for (const rid of new Set([everyone, ...roles.keys()])) await salon.permissionOverwrites.edit(rid, { Connect: false });
      }
      await salon.permissionOverwrites.edit(owner, { ViewChannel: true, Connect: true });
    } catch {
      return interaction.editReply(toCV2Payload({ content: '❌ Impossible : il me manque la permission « Gérer les rôles » sur ce salon.' }));
    }
    return interaction.editReply(toCV2Payload({ content: ferme ? '🔓 Salon ouvert.' : '🔒 Salon verrouillé.' }));
  }

  if (!etape) {
    const nom = action === 'nom';
    const champ = new TextInputBuilder().setCustomId('valeur').setStyle(TextInputStyle.Short).setRequired(true)
      .setLabel(nom ? 'Nouveau nom' : 'Nombre de places (0 = illimité)').setMaxLength(nom ? 90 : 2);
    return interaction.showModal(new ModalBuilder().setCustomId(`tvoc:${action}:ok`)
      .setTitle(nom ? 'Renommer le salon' : 'Limite de places')
      .addComponents(new ActionRowBuilder().addComponents(champ)));
  }

  const valeur = interaction.fields.getTextInputValue('valeur').trim();
  if (action === 'limite') {
    if (!/^\d{1,2}$/.test(valeur)) return repondre(interaction, '❌ Entre un nombre de 0 à 99.');
    await interaction.deferReply({ flags: 64 });
    await salon.setUserLimit(Number(valeur));
    return interaction.editReply(toCV2Payload({ content: `👥 Limite : **${Number(valeur) || 'illimitée'}**.` }));
  }
  if (!valeur) return repondre(interaction, '❌ Nom vide.');
  const recents = (renommages.get(salon.id) || []).filter(t => Date.now() - t < 600000);
  if (recents.length >= 2) return repondre(interaction, '⏳ Discord limite à 2 renommages toutes les 10 minutes.');
  renommages.set(salon.id, [...recents, Date.now()]);
  await interaction.deferReply({ flags: 64 });
  await salon.setName(valeur);
  return interaction.editReply(toCV2Payload({ content: '✏️ Salon renommé.' }));
}

function registerTempVoice(client) {
  client.on('voiceStateUpdate', async (avant, apres) => {
    if (avant.channelId === apres.channelId) return;
    try {
      const cfg = getGuildConfig(apres.guild.id);
      if (cfg.tempvoice_enabled && apres.channelId && apres.channelId === cfg.tempvoice_hub_id && !apres.member.user.bot) await creer(apres);
      if (avant.channel && cfg.tempvoice_channels?.[avant.channelId] && !avant.channel.members.size) await supprimer(avant.channel);
    } catch (e) { console.error('[VocalTemp]', e.message); }
  });
  client.on('interactionCreate', async i => {
    if (!(i.isButton() || i.isModalSubmit()) || !i.customId.startsWith('tvoc:')) return;
    await controler(i).catch(e => console.error('[VocalTemp] bouton :', e.message));
  });
  client.once('clientReady', () => { setTimeout(() => passe(client), 10000); setInterval(() => passe(client), 60000); });
}

module.exports = { registerTempVoice, assurerHub, creer, supprimer, controler, panneau, passe };
