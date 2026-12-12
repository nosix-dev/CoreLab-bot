'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Vote de profil (/social vote-profil) : un membre publie une capture de SON
// profil, les autres votent « j'aime » ou « je passe ». Emojis au choix du staff.
// Components V2, votes persistés dans community_social.json.
// ─────────────────────────────────────────────────────────────────────────
const {
  ContainerBuilder,
  TextDisplayBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const store = require('../core/communityStore');

const COULEUR = 0xE8510D;
const EMOJIS_DEFAUT = { like: '❤️', pass: '❌' };
const MAX_PUBLICATIONS = 500;
const TAILLE_MAX = 8 * 1024 * 1024;
const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const EMOJI_PERSO = /^<a?:\w{2,32}:\d{17,20}>$/;
const EMOJI_UNICODE = /^(\p{Extended_Pictographic}|\p{Regional_Indicator}{2})[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200D\uFE0F]*$/u;

const ephemere = (interaction, content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
const emojiValide = e => EMOJI_PERSO.test(e) || EMOJI_UNICODE.test(e);

function donnees(guildId) {
  const g = store.social(guildId);
  if (!g.votesProfil) g.votesProfil = {};
  if (!g.emojisVote) g.emojisVote = { ...EMOJIS_DEFAUT };
  return g;
}

// Discord limite la hauteur d'une image : une capture de téléphone (très haute)
// s'affiche toute petite. On la coupe en 2 moitiés empilées, chacune bien plus large.
// Les images larges et les GIF (animation) restent entiers.
async function preparerImages(photo, extension) {
  const entiere = [{ attachment: photo.url, name: `profil.${extension}` }];
  if (extension === 'gif') return entiere;
  try {
    const { createCanvas, loadImage } = require('@napi-rs/canvas');
    const reponse = await fetch(photo.url, { signal: AbortSignal.timeout(10000) });
    if (!reponse.ok) return entiere;
    const image = await loadImage(Buffer.from(await reponse.arrayBuffer()));
    if (image.height / image.width < 1.4) return entiere;

    const moitie = Math.ceil(image.height / 2);
    const largeur = Math.min(image.width, 1080);
    const fichiers = [];
    for (let i = 0; i < 2; i++) {
      const hauteurSource = i === 0 ? moitie : image.height - moitie;
      const canvas = createCanvas(largeur, Math.round(hauteurSource * largeur / image.width));
      canvas.getContext('2d').drawImage(image, 0, i * moitie, image.width, hauteurSource, 0, 0, canvas.width, canvas.height);
      fichiers.push({ attachment: await canvas.encode('jpeg', 92), name: `profil-${i + 1}.jpg` });
    }
    return fichiers;
  } catch (e) {
    console.error('[VoteProfil] Découpe impossible :', e.message);
    return entiere;
  }
}

function construire(post) {
  const boutons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('soc_vp_like').setEmoji(post.emojis.like).setLabel(String(post.like.length)).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('soc_vp_pass').setEmoji(post.emojis.pass).setLabel(String(post.pass.length)).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('soc_vp_del').setEmoji('🗑️').setStyle(ButtonStyle.Secondary),
  );
  const texte = [
    '## VOTE 2 PROFIL',
    `-# Profil de <@${post.auteur}>`,
    ...(post.texte ? [post.texte] : []),
    `${post.emojis.like} : j'aime`,
    `${post.emojis.pass} : je passe`,
  ].join('\n');

  // post.fichier : votes publiés avant la 5.5.59.
  const galeries = (post.fichiers || [post.fichier]).map(nom => new MediaGalleryBuilder().addItems(
    new MediaGalleryItemBuilder().setURL(`attachment://${nom}`)));

  return new ContainerBuilder()
    .setAccentColor(COULEUR)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(texte))
    .addMediaGalleryComponents(...galeries)
    .addActionRowComponents(boutons);
}

async function publier(interaction) {
  const photo = interaction.options.getAttachment('photo', true);
  const texte = (interaction.options.getString('texte') || '').replace(/\s+/g, ' ').trim().slice(0, 150);
  const extension = EXTENSIONS[String(photo.contentType || '').split(';')[0]];
  if (!extension) return ephemere(interaction, '❌ Envoie une image (PNG, JPG, WEBP ou GIF).');
  if (photo.size > TAILLE_MAX) return ephemere(interaction, '❌ Image trop lourde (8 Mo maximum).');
  if (/@everyone|@here|<@|discord(\.gg|(app)?\.com\/invite)|https?:\/\//i.test(texte)) {
    return ephemere(interaction, '❌ Texte invalide : pas de lien ni de mention.');
  }

  if (!interaction.deferred && !interaction.replied) await interaction.deferReply();
  const g = donnees(interaction.guild.id);
  const fichiers = await preparerImages(photo, extension);
  const post = {
    auteur: interaction.user.id,
    channelId: interaction.channelId,
    fichiers: fichiers.map(f => f.name),
    texte,
    emojis: { ...g.emojisVote },
    like: [],
    pass: [],
  };
  const message = await interaction.editReply({
    components: [construire(post)],
    files: fichiers,
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });

  g.votesProfil[message.id] = post;
  const ids = Object.keys(g.votesProfil);
  for (const ancien of ids.slice(0, Math.max(0, ids.length - MAX_PUBLICATIONS))) delete g.votesProfil[ancien];
  store.sauverSocial();
}

async function choisirEmojis(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return ephemere(interaction, '❌ Il faut la permission « Gérer le serveur ».');
  }
  const like = interaction.options.getString('jaime', true).trim();
  const pass = interaction.options.getString('passe', true).trim();
  if (!emojiValide(like) || !emojiValide(pass)) {
    return ephemere(interaction, '❌ Mets un seul emoji par case (les emojis personnalisés doivent venir d\'un serveur où est CoreLab).');
  }
  const g = donnees(interaction.guild.id);
  g.emojisVote = { like, pass };
  store.sauverSocial();
  return ephemere(interaction, `✅ Emojis des prochains votes : ${like} j'aime • ${pass} je passe`);
}

async function bouton(interaction, action) {
  const g = donnees(interaction.guild.id);
  const id = interaction.message.id;
  const post = g.votesProfil[id];
  if (!post) return ephemere(interaction, '❌ Ce vote n\'est plus actif.');
  const uid = interaction.user.id;

  if (action === 'del') {
    const staff = interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages);
    if (uid !== post.auteur && !staff) return ephemere(interaction, '❌ Seuls l\'auteur et le staff peuvent supprimer ce vote.');
    await interaction.deferUpdate();
    await interaction.message.delete();
    delete g.votesProfil[id];
    return store.sauverSocial();
  }

  if (uid === post.auteur) return ephemere(interaction, '❌ Tu ne peux pas voter pour ton profil.');
  const autre = action === 'like' ? 'pass' : 'like';
  // Recliquer sur le même bouton retire le vote.
  if (post[action].includes(uid)) post[action] = post[action].filter(x => x !== uid);
  else {
    post[action].push(uid);
    post[autre] = post[autre].filter(x => x !== uid);
  }
  store.sauverSocial();
  return interaction.update({
    components: [construire(post)],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
}

module.exports = { publier, choisirEmojis, bouton, donnees, emojiValide };
