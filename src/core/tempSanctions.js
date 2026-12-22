'use strict';
// Lève les bans et mutes temporaires arrivés à échéance. L'échéance est lue dans les données
// enregistrées : rien n'est perdu si le bot redémarre.
const { store, persist } = require('./data');
const { getGuildConfig } = require('./config');

const INTERVALLE = 30000;
let enCours = false;

async function leverBan(guild, uid) {
  // Un membre blacklisté entre-temps doit rester banni
  if (require('../commands/blacklist').estBlacklist(guild.id, uid)) return;
  await guild.bans.remove(uid, 'Fin du bannissement temporaire');
}

async function leverMute(guild, uid) {
  const role = getGuildConfig(guild.id).mute_role;
  if (!role) return;
  const member = await guild.members.fetch(uid);
  await member.roles.remove(String(role), 'Fin du mute temporaire');
}

async function balayer(client) {
  if (enCours) return;
  enCours = true;
  try {
    for (const [cle, lever] of [['tempBans', leverBan], ['tempMutes', leverMute]]) {
      for (const [gid, membres] of Object.entries(store[cle] || {})) {
        const guild = client.guilds.cache.get(gid);
        if (!guild) continue;
        for (const [uid, entree] of Object.entries(membres)) {
          if (!(Date.parse(entree.end_time) <= Date.now())) continue;
          try {
            await lever(guild, uid);
          } catch (e) {
            // 10026 : pas banni, 10007 : membre parti. Sinon on réessaie au prochain passage.
            if (e.code !== 10026 && e.code !== 10007) { console.error(`[${cle}] ${uid} :`, e.message); continue; }
          }
          // La sanction a pu être remplacée pendant l'attente
          if (membres[uid] === entree) { delete membres[uid]; persist(cle); }
        }
      }
    }
  } finally {
    enCours = false;
  }
}

function demarrer(client) {
  const tour = () => balayer(client).catch(e => console.error('[Sanctions temporaires]', e.message));
  tour();
  setInterval(tour, INTERVALLE).unref?.();
}

// Une sanction définitive annule l'échéance temporaire en attente.
function oublier(cle, guildId, uid) {
  if (store[cle]?.[guildId]?.[uid]) { delete store[cle][guildId][uid]; persist(cle); }
}

module.exports = { demarrer, balayer, oublier };
