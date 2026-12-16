// ────────────────────────────────────────────────
// Accessibilité IA — handlers
//  • 🎙️ Messages vocaux : transcription (et traduction si ≠ français) postée en réponse, sans notification.
//  • 🖼️ Images : un membre réagit avec 🖼️ sous un message contenant une image → description pour malvoyants.
// Réglages par serveur : cfg.ai_media = { voice: bool, images: bool }  (désactivé par défaut, /accessibilite)
// ────────────────────────────────────────────────
const { MessageFlags, PermissionFlagsBits } = require('discord.js');
const { getGuildConfig } = require('../core/config');
const AM = require('../core/aiMedia');

const IS_VOICE_FLAG = 1 << 13; // MessageFlags.IsVoiceMessage
const EMOJI_IMAGE = '🖼';       // comparé sans le sélecteur de variante U+FE0F
const USER_COOLDOWN_MS = 15000;
const DEJA_TRAITE_MAX = 500;

const dernierParUser = new Map();  // userId -> timestamp
const dejaTraite = new Set();      // messages déjà décrits / transcrits
const suivi = { actif: false, vocal: 0, reaction: 0 }; // affiché par /accessibilite

function reglages(guildId) {
  const cfg = getGuildConfig(guildId) || {};
  const m = cfg.ai_media || {};
  return { voice: !!m.voice, images: !!m.images };
}

function marquer(id) {
  if (dejaTraite.size >= DEJA_TRAITE_MAX) dejaTraite.delete(dejaTraite.values().next().value);
  dejaTraite.add(id);
}

function peutRepondre(channel) {
  const me = channel?.guild?.members?.me;
  if (!me || !channel.permissionsFor) return false;
  const p = channel.permissionsFor(me);
  return !!p?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]);
}

async function repondre(message, contenu) {
  return message.reply({
    content: contenu,
    allowedMentions: { parse: [], repliedUser: false },
    flags: MessageFlags.SuppressNotifications
  }).catch(() => null);
}

async function traiterVocal(message) {
  if (!message.guild || message.author?.bot) return;
  const isVoice = message.flags?.has?.(IS_VOICE_FLAG) || (Number(message.flags?.bitfield) & IS_VOICE_FLAG) !== 0;
  if (!isVoice) return;
  suivi.vocal = Date.now();
  if (!reglages(message.guild.id).voice) return;
  if (!peutRepondre(message.channel)) return;
  const audio = message.attachments.find(a => String(a.contentType || '').startsWith('audio/'));
  if (!audio) return;
  if (dejaTraite.has(message.id)) return;
  marquer(message.id);

  const texte = await AM.transcrireVocal(audio, { guildId: message.guild.id });
  if (!texte) return; // fail-open : pas de transcription, pas de message d'erreur
  await repondre(message, `🎙️ **Transcription (IA)**\n>>> ${texte}\n-# Générée automatiquement, peut contenir des erreurs.`);
}

async function traiterReaction(reaction, user) {
  try {
    if (user.bot) return;
    if (reaction.partial) await reaction.fetch().catch(() => null);
    const nom = String(reaction.emoji?.name || '').replace(/\uFE0F/g, '');
    if (nom !== EMOJI_IMAGE) return;
    suivi.reaction = Date.now();
    let message = reaction.message;
    if (message.partial) message = await message.fetch().catch(() => null);
    if (!message?.guild) return;
    if (!reglages(message.guild.id).images) {
      console.warn('[AiMedia] réaction 🖼️ : option images désactivée');
      const aImage = [...message.attachments.values()].some(x => String(x.contentType || '').startsWith('image/'));
      if (aImage && peutRepondre(message.channel) && !dejaTraite.has(`off:${message.id}`)) {
        marquer(`off:${message.id}`);
        await repondre(message, '🖼️ La description d’images est désactivée. Un responsable du serveur peut l’activer avec `/accessibilite vocaux:True images:True`.');
      }
      return;
    }
    if (!peutRepondre(message.channel)) return console.warn('[AiMedia] réaction 🖼️ ignorée : permissions manquantes dans le salon');
    if (dejaTraite.has(`img:${message.id}`)) return;

    const imgs = [...message.attachments.values()].filter(a => String(a.contentType || '').startsWith('image/'));
    if (!imgs.length) return console.warn('[AiMedia] réaction 🖼️ ignorée : aucune image jointe au message');

    const maintenant = Date.now();
    if (maintenant - (dernierParUser.get(user.id) || 0) < USER_COOLDOWN_MS) return;
    dernierParUser.set(user.id, maintenant);
    if (dernierParUser.size > 1000) dernierParUser.delete(dernierParUser.keys().next().value);
    marquer(`img:${message.id}`);

    const texte = await AM.decrireImages(imgs, { guildId: message.guild.id });
    if (!texte) {
      dejaTraite.delete(`img:${message.id}`);
      await repondre(message, `❌ Impossible de décrire cette image : ${AM.derniereErreur() || 'format ou taille non pris en charge'}.`);
      return;
    }
    await repondre(message, `🖼️ **Description de l'image (IA)**\n>>> ${texte}\n-# Générée automatiquement, peut contenir des erreurs.`);
  } catch (e) {
    console.error('[AiMedia] réaction :', e.message);
  }
}

function registerAiMediaHandler(client) {
  suivi.actif = true;
  client.on('messageCreate', async message => {
    try { await traiterVocal(message); } catch (e) { console.error('[AiMedia] message :', e.message); }
  });
  client.on('messageReactionAdd', (reaction, user) => { traiterReaction(reaction, user); });
  console.log('✅ Accessibilité IA (transcription vocale / description d\'images) initialisée.');
}

module.exports = { registerAiMediaHandler, reglages, peutRepondre, suivi };
