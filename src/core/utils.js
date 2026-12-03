const {
  EmbedBuilder
} = require('discord.js');
const {
  obtenirConfigGuilde
} = require('./config');
async function envoyerLog(guilde, embed, categorie = null) {
  if (!guilde) return;
  const config = obtenirConfigGuilde(guilde.id);
  if (categorie && config[categorie] === false) return; // type de log désactivé
  const idSalonLog = config.log_channel_id;
  if (!idSalonLog) return;
  const salon = guilde.channels.cache.get(idSalonLog);
  if (salon?.isTextBased?.()) {
    try {
      // Envoi du log en message Components V2 (retombe sur l'embed classique en cas d'erreur)
      const emb = embed instanceof EmbedBuilder ? embed : new EmbedBuilder(embed);
      const { toCV2Payload } = require('./componentsV2');
      await salon.send(toCV2Payload({ embeds: [emb] }));
    } catch (erreur) {
      console.error('Erreur log:', erreur.message);
    }
  }
}
function tronquer(texte, longueurMax = 1000) {
  if (texte == null) return '';
  if (texte.length > longueurMax) return texte.slice(0, longueurMax - 3) + '...';
  return texte;
}
module.exports = {
  // exports français d'origine
  envoyerLog,
  tronquer,
  // alias anglais — pour compatibilité avec antiScam.js et moderation.js
  sendLog: envoyerLog,
  truncate: tronquer
};