'use strict';
// Anniversaires : annonce du jour, rôle pendant la journée, liste des prochains.
// Les dates (JJ/MM/AAAA) sont globales ; l'annonce se règle serveur par serveur.
const { MessageFlags, PermissionFlagsBits } = require('discord.js');
const { store, persist } = require('../core/data');
const { getGuildConfig } = require('../core/config');
const { toCV2Payload } = require('../core/componentsV2');

const HEURE_ANNONCE = 9; // heure de Paris
const MESSAGE_DEFAUT = '🎂 Joyeux anniversaire {membre} ! Toute l’équipe de **{serveur}** te souhaite une super journée. 🎉';

function maintenant() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { jour: +p.day, mois: +p.month, annee: +p.year, heure: +p.hour, cle: `${p.year}-${p.month}-${p.day}` };
}
const bissextile = a => (a % 4 === 0 && a % 100 !== 0) || a % 400 === 0;

// Le 29/02 est fêté le 28/02 les années non bissextiles.
function estAujourdhui(date, n) {
  const [j, m] = String(date).split('/').map(Number);
  if (j === n.jour && m === n.mois) return true;
  return j === 29 && m === 2 && n.jour === 28 && n.mois === 2 && !bissextile(n.annee);
}

const repondre = (i, content) => i.reply(toCV2Payload({ content, ephemeral: true }));

function enregistrer(interaction) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(interaction.options.getString('date').trim());
  if (!m) return repondre(interaction, '❌ Format attendu : JJ/MM/AAAA.');
  const jour = +m[1], mois = +m[2];
  let annee = +m[3];
  if (annee < 100) annee += annee <= 30 ? 2000 : 1900;
  const d = new Date(annee, mois - 1, jour);
  if (d.getFullYear() !== annee || d.getMonth() !== mois - 1 || d.getDate() !== jour || d > new Date()) {
    return repondre(interaction, '❌ Cette date n’existe pas ou est dans le futur.');
  }
  const texte = `${String(jour).padStart(2, '0')}/${String(mois).padStart(2, '0')}`;
  store.birthdays[interaction.user.id] = `${texte}/${annee}`;
  persist('birthdays');
  return repondre(interaction, `🎂 C’est noté : ton anniversaire est le **${texte}**. L’année n’est jamais affichée.`);
}

function retirer(interaction) {
  if (!store.birthdays[interaction.user.id]) return repondre(interaction, 'ℹ️ Tu n’as pas de date enregistrée.');
  delete store.birthdays[interaction.user.id];
  persist('birthdays');
  return repondre(interaction, '✅ Ta date d’anniversaire est supprimée.');
}

async function lister(interaction) {
  await interaction.deferReply();
  const n = maintenant();
  const ids = Object.keys(store.birthdays);
  const membres = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const lot = await interaction.guild.members.fetch({ user: ids.slice(i, i + 100) }).catch(() => null);
    if (lot) for (const [id, m] of lot) membres.set(id, m);
  }
  const aujourdhui = Date.UTC(n.annee, n.mois - 1, n.jour);
  const prochains = [...membres.keys()].map(id => {
    const [j, m] = store.birthdays[id].split('/').map(Number);
    const le = a => Date.UTC(a, m - 1, j === 29 && m === 2 && !bissextile(a) ? 28 : j);
    let t = le(n.annee);
    if (t < aujourdhui) t = le(n.annee + 1);
    return { id, t, date: store.birthdays[id].slice(0, 5) };
  }).sort((a, b) => a.t - b.t).slice(0, 10);
  const lignes = prochains.map(p => {
    const dans = Math.round((p.t - aujourdhui) / 86400000);
    return `**${p.date}** — <@${p.id}> · ${dans === 0 ? 'aujourd’hui 🎉' : `dans ${dans} j`}`;
  });
  await interaction.editReply({
    ...toCV2Payload({ content: `## 🎂 Prochains anniversaires\n${lignes.join('\n') || 'Aucune date enregistrée. Ajoute la tienne avec la sous-commande de définition.'}` }),
    allowedMentions: { parse: [] }
  });
}

async function configurer(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return repondre(interaction, '❌ Il faut la permission « Gérer le serveur ».');
  }
  const cfg = getGuildConfig(interaction.guild.id);
  const o = interaction.options;
  const salon = o.getChannel('salon'), role = o.getRole('role'), message = o.getString('message'), stop = o.getBoolean('desactiver');
  if (role) {
    if (role.managed || role.id === interaction.guild.id || role.permissions.has(PermissionFlagsBits.Administrator) || role.permissions.has(PermissionFlagsBits.ManageGuild)) {
      return repondre(interaction, '❌ Choisis un rôle décoratif, sans permission de gestion.');
    }
    if (!role.editable) return repondre(interaction, '❌ Place mon rôle au-dessus de ce rôle, et donne-moi « Gérer les rôles ».');
    if (interaction.guild.ownerId !== interaction.user.id && role.position >= interaction.member.roles.highest.position) {
      return repondre(interaction, '❌ Ce rôle est au-dessus du tien.');
    }
    cfg.birthday_role_id = role.id;
  }
  if (salon) {
    const p = salon.permissionsFor(interaction.guild.members.me);
    if (!p?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) return repondre(interaction, '❌ Je ne peux pas écrire dans ce salon.');
    cfg.birthday_channel_id = salon.id;
    cfg.birthday_enabled = true;
  }
  if (message) cfg.birthday_message = message.slice(0, 500);
  if (stop !== null) cfg.birthday_enabled = !stop;
  persist('configuration');
  await repondre(interaction, [
    '## 🎂 Anniversaires',
    `État : **${cfg.birthday_enabled ? 'activé' : 'désactivé'}**`,
    `Salon : ${cfg.birthday_channel_id ? `<#${cfg.birthday_channel_id}>` : 'à choisir'}`,
    `Rôle du jour : ${cfg.birthday_role_id ? `<@&${cfg.birthday_role_id}>` : 'aucun'}`,
    `-# Annonce à partir de ${HEURE_ANNONCE} h (heure de Paris). Message : {membre} et {serveur} sont remplacés.`
  ].join('\n'));
}

async function traiterServeur(guild, n) {
  const cfg = getGuildConfig(guild.id);
  const porteurs = cfg.birthday_role_holders || [];
  if (!cfg.birthday_enabled && !porteurs.length) return;
  let change = false;

  // Retrait du rôle quand la journée est passée (ou module désactivé)
  const restent = [];
  for (const p of porteurs) {
    if (cfg.birthday_enabled && p.jour === n.cle) { restent.push(p); continue; }
    try {
      const m = await guild.members.fetch(p.id);
      await m.roles.remove(p.role, 'Anniversaire terminé');
      change = true;
    } catch (e) {
      if (e.code === 10007 || e.code === 10011) change = true; // membre parti / rôle supprimé
      else restent.push(p);
    }
  }
  cfg.birthday_role_holders = restent;

  const salon = cfg.birthday_enabled && n.heure >= HEURE_ANNONCE && guild.channels.cache.get(cfg.birthday_channel_id);
  if (salon?.isTextBased()) {
    if (cfg.birthday_announced?.jour !== n.cle) cfg.birthday_announced = { jour: n.cle, ids: [] };
    for (const [id, date] of Object.entries(store.birthdays)) {
      if (!estAujourdhui(date, n) || cfg.birthday_announced.ids.includes(id)) continue;
      const membre = await guild.members.fetch(id).catch(() => null);
      if (!membre) continue;
      const texte = (cfg.birthday_message || MESSAGE_DEFAUT).replaceAll('{membre}', `<@${id}>`).replaceAll('{serveur}', guild.name);
      const envoye = await salon.send({ ...toCV2Payload({ content: texte }), allowedMentions: { users: [id] } }).catch(e => console.error('[Anniversaires]', e.message));
      if (!envoye) continue;
      cfg.birthday_announced.ids.push(id);
      change = true;
      if (cfg.birthday_role_id && await membre.roles.add(cfg.birthday_role_id, 'Anniversaire').then(() => true, () => false)) {
        cfg.birthday_role_holders.push({ id, role: cfg.birthday_role_id, jour: n.cle });
      }
    }
  }
  if (change) persist('configuration');
}

function registerBirthdays(client) {
  let enCours = false;
  const passe = async () => {
    if (enCours) return;
    enCours = true;
    const n = maintenant();
    for (const guild of client.guilds.cache.values()) {
      await traiterServeur(guild, n).catch(e => console.error('[Anniversaires]', guild.id, e.message));
    }
    enCours = false;
  };
  client.once('clientReady', () => { setTimeout(passe, 15000); setInterval(passe, 10 * 60 * 1000); });
}

module.exports = { registerBirthdays, enregistrer, retirer, lister, configurer, traiterServeur, maintenant, estAujourdhui };
