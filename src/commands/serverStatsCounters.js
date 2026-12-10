'use strict';

// Ancien doublon de src/core/serverStatsCounters.js : on réexporte le module
// central pour qu'il n'existe qu'une seule logique (compteur « En ligne » sans GuildPresences).
module.exports = require('../core/serverStatsCounters');
