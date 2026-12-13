'use strict';

// Ancien générateur de bannière : remplacé par le style commun à toutes les cartes du bot.
// Ce module ne fait plus que déléguer à core/updateBanner.js (même API).
const { generateUpdateBanner: generer, titreNettoye, deuxLignes } = require('../core/updateBanner');

/**
 * @param {object} data   contenu de update.json
 * @param {string} [nomBot] nom affiché dans le pied de carte (par défaut « CoreLab »)
 * @returns {Buffer} PNG
 */
function generateUpdateBanner(data, nomBot) {
  return generer({ ...data, nom: data?.nom || nomBot });
}

function commandesDetectees(data) {
  const texte = JSON.stringify(data?.modifications ?? data?.changes ?? '') + ' ' + String(data?.intro || '');
  const sans = texte.replace(/https?:\/\/\S+/g, ' ').replace(/\\n/g, ' ');
  return [...new Set((sans.match(/(?<![\w/:.])\/[a-z][\w-]{1,30}(?![\w/-])/gi) || []).map(c => c.toLowerCase()))].slice(0, 3);
}

module.exports = { generateUpdateBanner, titreNettoye, deuxLignes, commandesDetectees };
