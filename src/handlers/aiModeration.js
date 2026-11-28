// src/handlers/aiModeration.js : modération IA contextuelle (harcèlement, insultes déguisées…).
// Réglages : page « Automodération » du dashboard → « Automod intelligent »
//   - enabled  : même interrupteur que l'Anti-arnaque IA (/protect-settings → Anti-arnaque IA)
//   - level    : low / medium / high  (sévérité : seuils de score)
//   - cats     : toxicity (insultes), harassment (harcèlement, menaces, discrimination), nsfw
//   - channel  : salon où arrivent les alertes (sinon salon des logs de protection)
//   - action   : alert (défaut, ne supprime rien) / delete / warn / timeout / kick / ban
// Un membre signalé 3 fois en 30 min par l'IA (zone de doute) est traité comme un cas avéré : le harcèlement
// se voit dans la durée, pas dans un seul message.

const { PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const { obtenirConfigGuilde } = require('../core/config');
const AM = require('../core/automodStore');
const AI = require('../core/aiMod');
const { sendLog } = require('../core/utils');
const { sendProtectionEmbed } = require('../core/protectionLog');

// Seuils de score (0-100) selon la sévérité choisie
const SEUILS = {
  low:    { agir: 92, alerte: 80 },
  medium: { agir: 85, alerte: 65 },
  high:   { agir: 75, alerte: 55 }
};
const REPETITIONS = 3; // signalements « doute » avant escalade

async function envoyerAlerte(message, smart, embed) {
  const id = smart.channel;
  const ch = id ? message.guild.channels.cache.get(String(id)) : null;
  if (ch?.isTextBased?.() && ch.send) {
    if (await ch.send({ embeds: [embed] }).then(() => true).catch(() => false)) return;
  }
  if (!(await sendProtectionEmbed(message.guild, embed))) await sendLog(message.guild, embed);
}

function construireEmbed({ message, res, titre, couleur, action, repete }) {
  const extrait = String(message.content || '—').slice(0, 700);
  const embed = new EmbedBuilder()
    .setTitle(titre)
    .setColor(couleur)
    .addFields(
      { name: 'Membre', value: `${message.author} (${message.author.id})`, inline: true },
      { name: 'Salon', value: `${message.channel}`, inline: true },
      { name: 'Analyse IA', value: `**${AI.LIBELLE[res.categorie] || res.categorie}** · score ${res.score}/100${res.cible ? `\nPersonne visée : ${res.cible}` : ''}${repete ? `\n⚠️ Signalé ${repete} fois en 30 min` : ''}`, inline: false },
      { name: 'Raison', value: (res.raison || 'n/a').slice(0, 500), inline: false },
      { name: 'Message', value: extrait, inline: false },
      { name: 'Lien', value: message.url, inline: false }
    )
    .setTimestamp();
  if (action) embed.addFields({ name: 'Action', value: action, inline: false });
  return embed;
}

async function traiter(message) {
  if (!message.guild || !message.member || message.author.bot || message.webhookId) return;
  const cfg = obtenirConfigGuilde(message.guild.id);
  const smart = AM.read('amsmart', cfg);
  if (!smart.enabled || (!smart.cats.toxicity && !smart.cats.harassment && !smart.cats.nsfw)) return;

  // La conversation est mémorisée même pour le staff : elle sert de contexte aux messages suivants
  const staff = message.member.permissions.has(PermissionFlagsBits.Administrator) || message.member.permissions.has(PermissionFlagsBits.ManageMessages);
  const ignore = staff && cfg.automod_apply_staff !== true;
  const analyse = !ignore && !!message.content;

  AI.pushContext(message);
  if (!analyse) return;

  const res = await AI.scanContextWithAi(message);
  if (!res || res.categorie === 'legitime') return;
  const groupe = AI.GROUPE[res.categorie];
  if (!groupe || !smart.cats[groupe]) return;

  const seuils = SEUILS[smart.level] || SEUILS.medium;
  let enDoute = res.score >= seuils.alerte && res.score < seuils.agir;
  let avere = res.score >= seuils.agir;
  let repete = 0;

  if (enDoute) {
    repete = AI.addSuspect(message.guild.id, message.author.id);
    if (repete >= REPETITIONS) { avere = true; enDoute = false; }
  }
  if (!avere && !enDoute) return;

  const nomCat = AI.LIBELLE[res.categorie] || res.categorie;

  if (avere) {
    AI.resetSuspect(message.guild.id, message.author.id);
    let actionTxt = 'alerte seule (aucune suppression)';
    if (smart.action !== 'alert') {
      try {
        const { appliquer } = require('./automodRules');
        const supprime = await appliquer(message, cfg, {
          id: 'ai_mod', name: `Modération IA (${nomCat})`, action: smart.action, heat: 2, timeoutMin: 10, noLog: true
        });
        actionTxt = `${smart.action}${supprime ? ' · message supprimé' : ''}`;
      } catch (e) {
        console.error('[Modération IA] action :', e.message);
        actionTxt = `échec de l'action (${smart.action})`;
      }
    }
    await envoyerAlerte(message, smart, construireEmbed({
      message, res, titre: `🧠 Modération IA — ${nomCat}`, couleur: 0xE8510D, action: actionTxt, repete
    }));
    return;
  }

  // Zone de doute : on prévient le staff sans rien supprimer
  await envoyerAlerte(message, smart, construireEmbed({
    message, res, titre: '🤔 Message à vérifier (modération IA)', couleur: 0xFFA500, action: 'aucune (à vérifier par le staff)', repete
  }));
}

function registerAiModerationHandler(client) {
  client.on('messageCreate', message => {
    traiter(message).catch(e => console.error('[Modération IA] :', e.message));
  });
  console.log('✅ Modération IA contextuelle initialisée.');
}

module.exports = { registerAiModerationHandler };
