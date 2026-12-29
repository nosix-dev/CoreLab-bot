'use strict';
// Commandes « / » personnalisées, enregistrées serveur par serveur.
// Source unique (commande et CoreBoard) : cfg.custom_commands_text, une ligne « nom | réponse ».
const {
  PermissionFlagsBits, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  MediaGalleryBuilder, MediaGalleryItemBuilder,
  ContainerBuilder, SectionBuilder, TextDisplayBuilder, ThumbnailBuilder, EmbedBuilder
} = require('discord.js');
const { persist } = require('../core/data');
const { getGuildConfig } = require('../core/config');
const { toCV2Payload } = require('../core/componentsV2');
const { localizeCommandMetadata } = require('../core/commandLocalizations');

const MAX = 25;
const MAX_TEXTE = 12000;
const MAX_BOUTONS = 5;
const NOM_VALIDE = /^[\p{Ll}\p{N}_-]{1,32}$/u;
const signatures = new Map(); // guildId -> dernier état synchronisé
const files = new Map();      // guildId -> synchronisation en cours

const FICHIER = /^up:[0-9a-f]{16}\.(png|jpg|gif|webp)$/;
const imageValide = u => FICHIER.test(u || '') || lienValide(u);
const dossierImages = () => require('../core/persistentPath').dossierPersistant('src/data/cmd_images', 'cmd_images');

function lienValide(u) {
  if (typeof u !== 'string' || u.length > 500 || /\s/.test(u)) return false;
  try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; }
}

// Une ligne : « nom | réponse », ou du JSON {n,r,i,b:[[texte,lien]]} s'il y a une image ou des boutons
function lireLigne(ligne) {
  if (ligne.startsWith('{')) {
    try {
      const o = JSON.parse(ligne);
      const e = Array.isArray(o.e) ? o.e : null; // ancien format d'encadré
      return {
        nom: String(o.n || ''), r: [o.r, e?.[1]].filter(Boolean).join('\\n'), i: imageValide(o.i) ? o.i : '',
        b: (Array.isArray(o.b) ? o.b : []).filter(x => Array.isArray(x) && String(x[0] || '').trim() && lienValide(x[1])).slice(0, MAX_BOUTONS),
        x: o.x === 2 ? 2 : (o.x || e ? 1 : 0), // 1 = Components V2, 2 = embed p: o.p ? 1 : 0,
        c: /^#[0-9a-f]{6}$/i.test(o.c) ? o.c : '', t: String(o.t || e?.[0] || '').slice(0, 200),
        th: imageValide(o.th) ? o.th : '', f: String(o.f || '').slice(0, 300)
      };
    } catch { return null; }
  }
  const k = ligne.indexOf('|');
  return k < 0 ? null : { nom: ligne.slice(0, k), r: ligne.slice(k + 1), i: '', b: [] };
}

function lire(cfg) {
  const liste = new Map();
  for (const brute of String(cfg.custom_commands_text || '').split('\n')) {
    const c = lireLigne(brute.trim());
    if (!c) continue;
    const nom = c.nom.trim().replace(/^\//, '').toLowerCase();
    const r = c.r.trim();
    if (NOM_VALIDE.test(nom) && (r || c.i || c.t) && liste.size < MAX) liste.set(nom, { ...c, nom: undefined, r });
  }
  return liste;
}
const ecrire = liste => [...liste].map(([n, c]) => (c.i || c.b.length || c.x || c.p ? JSON.stringify({ n, ...c }) : `${n} | ${c.r}`)).join('\n');

// Noms déjà pris par les commandes du bot (noms internes et noms affichés)
function reserves(client) {
  const json = [...client.commands.values()].map(c => c.data.toJSON());
  const affiches = localizeCommandMetadata(structuredClone(json), { language: 'fr' });
  return new Set([...json, ...affiches].map(c => c.name));
}

async function faireSync(guild) {
  const cfg = getGuildConfig(guild.id);
  const ids = cfg.custom_command_ids || {};
  const pris = reserves(guild.client);
  const voulues = cfg.custom_commands_enabled ? [...lire(cfg).keys()].filter(n => !pris.has(n)) : [];
  const signature = voulues.join(',');
  if (signatures.get(guild.id) === signature) return;
  if (!voulues.length && !Object.keys(ids).length) return signatures.set(guild.id, signature);

  const existantes = await guild.commands.fetch();
  // On ne supprime que les commandes que ce module a créées
  for (const [nom, id] of Object.entries(ids)) {
    if (voulues.includes(nom) && existantes.has(id)) continue;
    if (existantes.has(id)) await guild.commands.delete(id);
    delete ids[nom];
  }
  for (const nom of voulues) {
    if (ids[nom]) continue;
    const creee = await guild.commands.create({ name: nom, description: `Commande de ${guild.name}`.slice(0, 100) });
    ids[nom] = creee.id;
  }
  cfg.custom_command_ids = ids;
  persist('configuration');
  signatures.set(guild.id, signature);
}

// Une seule synchronisation à la fois par serveur (évite les doublons)
function synchroniser(guild) {
  const suite = (files.get(guild.id) || Promise.resolve()).catch(() => {}).then(() => faireSync(guild));
  files.set(guild.id, suite);
  return suite;
}

async function gerer(interaction) {
  const dire = content => interaction.editReply({ ...toCV2Payload({ content }), allowedMentions: { parse: [] } });
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return dire('❌ Il faut la permission « Gérer le serveur ».');

  const cfg = getGuildConfig(interaction.guild.id);
  const liste = lire(cfg);
  const sub = interaction.options.getSubcommand();
  if (sub === 'liste') {
    const noms = [...liste.keys()].map(n => `\`/${n}\``).join(' · ');
    return dire(`## 🧩 Commandes du serveur (${liste.size}/${MAX})\n${noms || 'Aucune pour le moment.'}${cfg.custom_commands_enabled ? '' : '\n-# Module désactivé.'}`);
  }

  const nom = interaction.options.getString('nom').trim().replace(/^\//, '').toLowerCase();
  if (sub === 'supprimer') {
    if (!liste.delete(nom)) return dire('❌ Cette commande n’existe pas.');
  } else {
    if (!NOM_VALIDE.test(nom)) return dire('❌ Nom invalide : lettres minuscules, chiffres, `-` ou `_`, sans espace.');
    if (reserves(interaction.client).has(nom)) return dire('❌ Ce nom est déjà utilisé par une commande du bot.');
    if (!liste.has(nom) && liste.size >= MAX) return dire(`❌ Limite de ${MAX} commandes atteinte.`);
    const o = interaction.options;
    const image = o.getString('image'), texteBouton = o.getString('bouton_texte'), lienBouton = o.getString('bouton_lien');
    if (image && !lienValide(image)) return dire('❌ Le lien de l’image doit commencer par `https://`.');
    if (!texteBouton !== !lienBouton) return dire('❌ Un bouton a besoin d’un texte **et** d’un lien.');
    if (lienBouton && !lienValide(lienBouton)) return dire('❌ Le lien du bouton doit commencer par `https://`.');
    const avant = liste.get(nom); // image et boutons déjà réglés conservés
    liste.set(nom, {
      ...avant,
      r: o.getString('reponse').replace(/\r?\n/g, '\\n').trim(),
      i: image || avant?.i || '',
      b: texteBouton ? [[texteBouton.trim(), lienBouton]] : (avant?.b || [])
    });
  }
  const texte = ecrire(liste);
  if (texte.length > MAX_TEXTE) return dire('❌ Trop de texte au total. Raccourcis ou supprime une commande.');
  cfg.custom_commands_text = texte;
  if (sub === 'creer') cfg.custom_commands_enabled = true;
  persist('configuration');
  try { await synchroniser(interaction.guild); }
  catch (e) {
    console.error('[CommandesPerso]', e.message);
    return dire('⚠️ Enregistré, mais Discord a refusé la mise à jour. Vérifie que le bot a été invité avec `applications.commands`.');
  }
  return dire(sub === 'creer' ? `✅ La commande \`/${nom}\` est prête.` : `✅ La commande \`/${nom}\` est supprimée.`);
}

async function executer(interaction) {
  const cfg = getGuildConfig(interaction.guildId);
  const nom = Object.keys(cfg.custom_command_ids || {}).find(n => cfg.custom_command_ids[n] === interaction.commandId);
  if (!nom) return;
  const cmd = cfg.custom_commands_enabled && lire(cfg).get(nom);
  if (!cmd) return interaction.reply(toCV2Payload({ content: '❌ Cette commande n’existe plus.', ephemeral: true }));
  await interaction.reply(construire(cmd, interaction));
}

function construire(source, interaction) {
  // « up:fichier » : image envoyée depuis le dashboard, jointe au message
  const files = [];
  const adresse = v => {
    if (!FICHIER.test(v || '')) return v;
    const name = v.slice(3);
    const chemin = require('path').join(dossierImages(), String(interaction.guild.id).replace(/\D/g, ''), name);
    if (!require('fs').existsSync(chemin)) return '';
    if (!files.some(f => f.name === name)) files.push({ attachment: chemin, name });
    return `attachment://${name}`;
  };
  const cmd = { ...source, i: adresse(source.i), th: adresse(source.th) };
  if (!cmd.x) cmd.th = '';
  if (!cmd.x && files.length > (cmd.i ? 1 : 0)) files.splice(0, files.length, ...files.filter(f => cmd.i.endsWith(f.name)));
  const remplir = t => String(t || '').replaceAll('\\n', '\n')
    .replaceAll('{membre}', `<@${interaction.user.id}>`)
    .replaceAll('{serveur}', interaction.guild.name)
    .replaceAll('{membres}', String(interaction.guild.memberCount));
  const texte = contenu => new TextDisplayBuilder().setContent(contenu.slice(0, 3500));
  const content = remplir(cmd.r);
  const titre = cmd.x && cmd.t ? `## ${remplir(cmd.t)}` : '';
  const corps = [titre, content].filter(Boolean).join('\n');
  const image = cmd.i && new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(cmd.i));
  const rangee = cmd.b.length && new ActionRowBuilder().addComponents(cmd.b.map(([label, url]) =>
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(String(label).slice(0, 80)).setURL(url)));
  // Rôles écrits dans la réponse par un responsable du serveur ; jamais @everyone
  const roles = [...new Set([...String(cmd.r).matchAll(/<@&(\d{17,20})>/g)].map(m => m[1]))]
    .filter(id => id !== interaction.guild.id).slice(0, 20);
  const commun = { files, allowedMentions: { users: [interaction.user.id], roles } };
  if (cmd.x === 2) {
    const embed = new EmbedBuilder().setCustomColor(cmd.c ? parseInt(cmd.c.slice(1), 16) : undefined);
    if (cmd.t) embed.setTitle(remplir(cmd.t).slice(0, 256));
    if (content) embed.setDescription(content.slice(0, 4096));
    if (cmd.th) embed.setThumbnail(cmd.th);
    if (cmd.i) embed.setImage(cmd.i);
    if (cmd.f) embed.setFooter({ text: remplir(cmd.f).slice(0, 2048) });
    return {
      ...commun, embeds: [embed], content: roles.map(id => `<@&${id}>`).join(' ') || undefined, components: rangee ? [rangee] : [],
      flags: cmd.p ? MessageFlags.Ephemeral : 0,
      [Symbol.for('embedClassique')]: true // pas de conversion en Components V2
    };
  }
  let components;
  if (cmd.x) {
    const boite = new ContainerBuilder().setCustomColor(cmd.c ? parseInt(cmd.c.slice(1), 16) : undefined);
    if (corps && cmd.th) boite.addSectionComponents(new SectionBuilder().addTextDisplayComponents(texte(corps))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(cmd.th)));
    else if (corps) boite.addTextDisplayComponents(texte(corps));
    if (image) boite.addMediaGalleryComponents(image);
    if (rangee) boite.addActionRowComponents(rangee);
    if (cmd.f) boite.addTextDisplayComponents(texte(`-# ${remplir(cmd.f)}`));
    components = [boite];
  } else {
    components = [content && texte(content), image, rangee].filter(Boolean);
  }
  return {
    components,
    flags: MessageFlags.IsComponentsV2 | (cmd.p ? MessageFlags.Ephemeral : 0),
    ...commun
  };
}

function registerCustomCommands(client) {
  client.on('interactionCreate', i => {
    if (!i.isChatInputCommand() || !i.guildId) return;
    executer(i).catch(e => console.error('[CommandesPerso]', e.message));
  });
  // Prend en compte les changements faits depuis le CoreBoard
  const passe = async () => {
    for (const guild of client.guilds.cache.values()) {
      await synchroniser(guild).catch(e => console.error('[CommandesPerso]', guild.id, e.message));
    }
  };
  client.once('clientReady', () => { setTimeout(passe, 20000); setInterval(passe, 30000); });
}

module.exports = { registerCustomCommands, gerer, executer, synchroniser, lire, construire };
