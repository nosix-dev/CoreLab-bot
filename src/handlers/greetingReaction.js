'use strict';

// Réagit avec l'émoji Corix quand un message contient une salutation.
const EMOJI = 'a:corix:1584714669669486612';

const MOTS = [
  'coucou', 'cc', 'salut', 'slt', 'bonjour', 'bjr', 'bonsoir', 'bsr',
  'hello', 'hey', 'yo', 'wesh', 'kikou',
];

// Accepte les lettres répétées (« coucouuu », « saluuut »), mais uniquement en mot entier.
const motif = MOTS.map(mot => [...mot].map(l => `${l}+`).join('')).join('|');
const SALUTATION = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${motif})(?![\\p{L}\\p{N}_])`, 'iu');

function contientSalutation(texte) {
  // On ignore les liens, le code et les noms d'émojis personnalisés.
  const propre = String(texte || '').replace(/```[\s\S]*?```|`[^`]*`|https?:\/\/\S+|<a?:\w+:\d+>/g, ' ');
  return SALUTATION.test(propre);
}

function registerGreetingReaction(client) {
  client.on('messageCreate', async message => {
    if (!message.guild || message.author.bot) return;
    if (!contientSalutation(message.content)) return;
    try {
      await message.react(EMOJI);
    } catch (e) {
      console.error('[Salutations] Réaction impossible :', e.message);
    }
  });
}

module.exports = { registerGreetingReaction, contientSalutation };
