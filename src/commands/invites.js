'use strict';

// ─────────────────────────────────────────────────────────────────────────
// /invites — suivi des invitations
//
//   Pour tout le monde :
//     /invites leaderboard [page]     classement des meilleurs invitants
//     /invites stats [membre]         invitations d'un membre (présents, partis, faux, bonus, rang, prochain palier)
//     /invites who [membre]           qui a invité ce membre, avec quelle invitation, quand
//     /invites members [membre]       les derniers membres invités par quelqu'un
//     /invites tiers                  les récompenses par palier
//
//   Réservé à « Gérer le serveur » :
//     /invites settings [...]         activer le suivi, salon d'annonces, âge minimum des comptes, retrait des rôles
//     /invites tier-add               ajouter un palier (rôle offert à partir de N invitations)
//     /invites tier-remove            retirer un palier
//     /invites bonus                  ajouter / retirer des invitations bonus à un membre
//     /invites reset                  remettre à zéro un membre ou tout le serveur
//
// Les noms sont directement en anglais : c'est ce que Discord affiche (voir commandLocalizations.js).
// La détection de l'invitation utilisée est dans handlers/inviteTracker.js, le stockage dans core/inviteStore.js.
// ─────────────────────────────────────────────────────────────────────────

const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    ContainerBuilder,
    TextDisplayBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    MessageFlags,
} = require('discord.js');
const store = require('../core/inviteStore');
const tracker = require('../handlers/inviteTracker');

const COULEUR = 0xE8510D; // accent orange CoreLab
const V2 = MessageFlags.IsComponentsV2;
const EPHEMERE = MessageFlags.Ephemeral;
const PAR_PAGE = 10;
const ADMIN = new Set(['settings', 'tier-add', 'tier-remove', 'bonus', 'reset']);
const fmt = n => new Intl.NumberFormat('fr-FR').format(n);
const pl = (n, mot) => `${fmt(n)} ${mot}${Math.abs(n) > 1 ? 's' : ''}`;
const horodatage = (ms, style = 'F') => `<t:${Math.floor(ms / 1000)}:${style}>`;

function roleProblem(guild, role, executor) {
    try { return require('./roleMenu').roleProblem(guild, role, executor); } catch { return null; }
}

// ── Rendu ───────────────────────────────────────────────────────────────
const txt = s => new TextDisplayBuilder().setContent(String(s).slice(0, 3900));
const sep = (divider = true) => new SeparatorBuilder().setDivider(divider).setSpacing(SeparatorSpacingSize.Small);

function carte(titre, corps, pied) {
    const c = new ContainerBuilder().setAccentColor(COULEUR);
    c.addTextDisplayComponents(txt(`## ${titre}`));
    c.addSeparatorComponents(sep());
    c.addTextDisplayComponents(txt(corps));
    if (pied) {
        c.addSeparatorComponents(sep(false));
        c.addTextDisplayComponents(txt(`-# ${pied}`));
    }
    return { components: [c], allowedMentions: { parse: [] } };
}

/** Mention si la personne est sur le serveur, sinon son nom (ou son identifiant). */
async function etiquette(guild, id) {
    if (!id) return '*inconnu*';
    const membre = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
    if (membre) return `<@${id}>`;
    const user = await guild.client.users.fetch(id).catch(() => null);
    return user ? `**${user.username}** *(parti)*` : `\`${id}\``;
}

const resume = st => `✅ ${fmt(st.presents)} présent${st.presents > 1 ? 's' : ''} · 🚪 ${fmt(st.partis)} parti${st.partis > 1 ? 's' : ''} · 🚫 ${fmt(st.faux)} non compté${st.faux > 1 ? 's' : ''}${st.bonus ? ` · ➕ ${fmt(st.bonus)} bonus` : ''}`;

// ── Définition ──────────────────────────────────────────────────────────
const data = new SlashCommandBuilder()
    .setName('invites')
    .setDescription('📨 Suivi des invitations : qui a invité qui, classement et récompenses')
    .setDMPermission(false)
    .addSubcommand(s => s.setName('leaderboard').setDescription('🏆 Classement des meilleurs invitants')
        .addIntegerOption(o => o.setName('page').setDescription('Page à afficher').setMinValue(1)))
    .addSubcommand(s => s.setName('stats').setDescription("📊 Voir les invitations d'un membre")
        .addUserOption(o => o.setName('membre').setDescription('Membre à consulter (par défaut : toi)')))
    .addSubcommand(s => s.setName('who').setDescription('🔎 Voir qui a invité un membre')
        .addUserOption(o => o.setName('membre').setDescription('Membre à consulter (par défaut : toi)')))
    .addSubcommand(s => s.setName('members').setDescription("👥 Voir les membres invités par quelqu'un")
        .addUserOption(o => o.setName('membre').setDescription('Invitant à consulter (par défaut : toi)')))
    .addSubcommand(s => s.setName('tiers').setDescription("🎁 Voir les récompenses par palier d'invitations"))
    .addSubcommand(s => s.setName('settings').setDescription('⚙️ Activer le suivi des invitations et régler ses options')
        .addBooleanOption(o => o.setName('actif').setDescription('Activer ou désactiver le suivi des invitations'))
        .addChannelOption(o => o.setName('salon').setDescription("Salon des annonces d'arrivée et de paliers")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
        .addBooleanOption(o => o.setName('annonces').setDescription('Activer ou désactiver les annonces'))
        .addIntegerOption(o => o.setName('age-minimum').setDescription("Âge minimum d'un compte pour compter (en jours, 0 = aucun)")
            .setMinValue(0).setMaxValue(365))
        .addBooleanOption(o => o.setName('retirer-roles').setDescription("Retirer le rôle d'un palier si le total repasse en dessous")))
    .addSubcommand(s => s.setName('tier-add').setDescription("➕ Ajouter un palier : un rôle offert à partir de N invitations")
        .addIntegerOption(o => o.setName('invitations').setDescription("Nombre d'invitations à atteindre").setRequired(true).setMinValue(1).setMaxValue(100000))
        .addRoleOption(o => o.setName('role').setDescription('Rôle offert').setRequired(true)))
    .addSubcommand(s => s.setName('tier-remove').setDescription('➖ Retirer un palier de récompense')
        .addRoleOption(o => o.setName('role').setDescription('Rôle du palier à retirer').setRequired(true)))
    .addSubcommand(s => s.setName('bonus').setDescription('🎯 Ajouter ou retirer des invitations bonus à un membre')
        .addUserOption(o => o.setName('membre').setDescription('Membre concerné').setRequired(true))
        .addIntegerOption(o => o.setName('nombre').setDescription('Nombre à ajouter (négatif pour retirer)').setRequired(true).setMinValue(-10000).setMaxValue(10000)))
    .addSubcommand(s => s.setName('reset').setDescription("🗑️ Remettre à zéro les invitations d'un membre ou de tout le serveur")
        .addBooleanOption(o => o.setName('confirmer').setDescription('Mets True pour confirmer (action irréversible)').setRequired(true))
        .addUserOption(o => o.setName('membre').setDescription('Membre à remettre à zéro (vide = tout le serveur)')));

// ── Sous-commandes ──────────────────────────────────────────────────────
async function leaderboard(interaction, guild) {
    const total = store.nombreInvitants(guild.id);
    if (!total) return carte('🏆 Classement des invitations', "Personne n'a encore invité de membre depuis l'activation du suivi.");
    const pages = Math.ceil(total / PAR_PAGE);
    const page = Math.min(Math.max(interaction.options.getInteger('page') || 1, 1), pages);
    const lignes = store.top(guild.id, PAR_PAGE, (page - 1) * PAR_PAGE);
    const noms = await Promise.all(lignes.map(l => etiquette(guild, l.userId)));
    const medailles = ['🥇', '🥈', '🥉'];
    const corps = lignes.map((l, i) => {
        const rang = (page - 1) * PAR_PAGE + i + 1;
        const marque = rang <= 3 ? medailles[rang - 1] : `\`${rang}.\``;
        return `${marque} ${noms[i]} — **${pl(l.total, 'invitation')}**\n-# ✅ ${fmt(l.presents)} · 🚪 ${fmt(l.partis)} · 🚫 ${fmt(l.faux)}${l.bonus ? ` · ➕ ${fmt(l.bonus)}` : ''}`;
    }).join('\n');
    return carte('🏆 Classement des invitations', corps,
        `Page ${page}/${pages} · ✅ présents · 🚪 partis · 🚫 non comptés · ➕ bonus${pages > 1 ? ' · /invites leaderboard page:N' : ''}`);
}

async function stats(interaction, guild) {
    const user = interaction.options.getUser('membre') || interaction.user;
    if (user.bot) return carte('📊 Invitations', '❌ Les bots ne sont pas comptés.');
    const st = store.stats(guild.id, user.id);
    const lignes = [`**${pl(st.total, 'invitation')}**`, resume(st)];
    if (st.total > 0) lignes.push(`Rang : **#${store.rang(guild.id, st.total)}** sur ${fmt(store.nombreInvitants(guild.id))}`);
    const suivant = store.paliersTries(guild.id).find(p => p.invites > st.total);
    if (suivant) lignes.push(`Prochain palier : <@&${suivant.roleId}> à **${pl(suivant.invites, 'invitation')}** (encore ${fmt(suivant.invites - st.total)})`);
    const arr = store.arrivee(guild.id, user.id);
    if (arr?.inviter_id) lignes.push(`Invité par <@${arr.inviter_id}>`);
    else if (arr?.kind === 'vanity') lignes.push("Arrivé via l'URL personnalisée du serveur");
    return carte(`📊 Invitations de ${user.displayName || user.username}`, lignes.join('\n'),
        'Le total = membres invités encore présents + bonus.');
}

async function who(interaction, guild) {
    const user = interaction.options.getUser('membre') || interaction.user;
    if (user.bot) return carte('🔎 Qui a invité ?', "❌ Impossible de savoir qui a ajouté un bot.");
    const arr = store.arrivee(guild.id, user.id);
    if (!arr) {
        return carte('🔎 Qui a invité ?', `Aucune trace de l'arrivée de <@${user.id}> : il a probablement rejoint avant l'activation du suivi.`);
    }
    let l;
    if (arr.kind === 'invite' && arr.inviter_id) {
        l = `<@${user.id}> a été invité par ${await etiquette(guild, arr.inviter_id)} avec l'invitation \`${arr.code}\`.`;
    } else if (arr.kind === 'vanity') {
        l = `<@${user.id}> est arrivé via l'**URL personnalisée** du serveur.`;
    } else {
        l = `<@${user.id}> est arrivé, mais je n'ai pas pu déterminer qui l'a invité.`;
    }
    l += `\nArrivée : ${horodatage(arr.joined_at)} (${horodatage(arr.joined_at, 'R')})`;
    if (arr.rejoins > 0) l += `\nRevenu ${pl(arr.rejoins, 'fois')} sur le serveur.`;
    if (arr.left_at) l += `\n🚪 A quitté le serveur ${horodatage(arr.left_at, 'R')}.`;
    if (arr.fake) l += '\n🚫 Arrivée non comptée (compte trop récent, départ très rapide ou auto-invitation).';
    return carte('🔎 Qui a invité ?', l);
}

async function members(interaction, guild) {
    const user = interaction.options.getUser('membre') || interaction.user;
    const { lignes, total } = store.invites(guild.id, user.id, 20);
    if (!total) return carte(`👥 Invités par ${user.displayName || user.username}`, "Aucun membre invité pour l'instant.");
    const noms = await Promise.all(lignes.map(l => etiquette(guild, l.user_id)));
    const corps = lignes.map((l, i) => {
        const etat = l.fake ? '🚫' : (l.left_at ? '🚪' : '✅');
        return `${etat} ${noms[i]} — ${horodatage(l.joined_at, 'R')}`;
    }).join('\n') + (total > lignes.length ? `\n*… et ${fmt(total - lignes.length)} autre(s) plus ancien(s)*` : '');
    return carte(`👥 Invités par ${user.displayName || user.username}`, corps, '✅ présent · 🚪 parti · 🚫 non compté');
}

async function tiers(interaction, guild) {
    const c = store.cfg(guild.id);
    const paliers = store.paliersTries(guild.id);
    if (!paliers.length) {
        return carte('🎁 Récompenses par palier', "Aucun palier n'est configuré. Un gestionnaire du serveur peut en ajouter avec `/invites tier-add`.");
    }
    const corps = paliers.map(p => `**${pl(p.invites, 'invitation')}** → <@&${p.roleId}>`).join('\n');
    return carte('🎁 Récompenses par palier', corps,
        c?.removeOnDrop ? 'Le rôle est retiré si ton total repasse sous le palier.' : 'Une fois obtenu, le rôle est conservé.');
}

async function settings(interaction, guild) {
    const o = interaction.options;
    const c = store.cfg(guild.id, true);
    const notes = [];
    const actif = o.getBoolean('actif');
    const salon = o.getChannel('salon');
    const annonces = o.getBoolean('annonces');
    const age = o.getInteger('age-minimum');
    const retirer = o.getBoolean('retirer-roles');
    let modifie = false;

    if (salon) {
        const perms = salon.permissionsFor(guild.members.me);
        if (!perms?.has(PermissionFlagsBits.ViewChannel) || !perms.has(PermissionFlagsBits.SendMessages)) {
            notes.push(`⚠️ Je ne peux pas écrire dans <#${salon.id}> : donne-moi « Voir le salon » et « Envoyer des messages ».`);
        }
        c.channelId = salon.id;
        if (annonces === null) c.announce = true; // choisir un salon = vouloir des annonces
        modifie = true;
    }
    if (annonces !== null) {
        c.announce = annonces;
        if (annonces && !c.channelId) notes.push("⚠️ Choisis aussi un salon avec l'option `salon`, sinon rien ne sera annoncé.");
        modifie = true;
    }
    if (age !== null) { c.minAccountDays = age; modifie = true; }
    if (retirer !== null) { c.removeOnDrop = retirer; modifie = true; }
    if (actif !== null) { c.enabled = actif; modifie = true; }
    if (modifie) store.sauverCfg();

    if (actif !== null) {
        if (actif) {
            const ok = await tracker.rafraichir(guild);
            if (!ok) notes.push("⚠️ Je ne peux pas lire les invitations du serveur : il me faut la permission **Gérer le serveur**. Sans elle, personne ne sera attribué.");
            else notes.push("✅ Suivi activé. Seules les arrivées **à partir de maintenant** sont attribuées.");
        } else {
            tracker.oublier(guild.id);
            notes.push('⏸️ Suivi désactivé (les données déjà enregistrées sont conservées).');
        }
    } else if (c.enabled && !tracker.peutSuivre(guild)) {
        notes.push("⚠️ Il me manque la permission **Gérer le serveur** : je ne peux pas lire les invitations.");
    }

    const lignes = [
        `Suivi : ${c.enabled ? '✅ activé' : '❌ désactivé'}`,
        `Annonces : ${c.announce && c.channelId ? `✅ dans <#${c.channelId}>` : '❌ désactivées'}${c.channelId && !c.announce ? ` *(salon prévu : <#${c.channelId}>)*` : ''}`,
        `Âge minimum d'un compte : ${c.minAccountDays > 0 ? pl(c.minAccountDays, 'jour') : 'aucun'}`,
        `Retrait du rôle si le total baisse : ${c.removeOnDrop ? 'oui' : 'non'}`,
        `Paliers : ${c.tiers.length} *(voir \`/invites tiers\`)*`,
    ];
    if (!c.enabled) lignes.push('\nPour commencer : `/invites settings actif:True`');
    if (notes.length) lignes.push('', ...notes);
    return carte('⚙️ Suivi des invitations', lignes.join('\n'),
        'Un compte récent, un départ en moins de 3 min ou une auto-invitation ne comptent pas.');
}

async function tierAdd(interaction, guild) {
    const invitations = interaction.options.getInteger('invitations', true);
    const roleOpt = interaction.options.getRole('role', true);
    const role = guild.roles.cache.get(roleOpt.id) || roleOpt;
    const probleme = roleProblem(guild, role, interaction.member);
    if (probleme) return carte('❌ Palier impossible', `Ce rôle ne peut pas servir de récompense : ${probleme}.`);

    const c = store.cfg(guild.id, true);
    const existant = c.tiers.find(t => t.roleId === role.id);
    if (existant) existant.invites = invitations;
    else if (c.tiers.length >= store.MAX_PALIERS) return carte('❌ Palier impossible', `Maximum ${store.MAX_PALIERS} paliers.`);
    else c.tiers.push({ invites: invitations, roleId: role.id });
    store.sauverCfg();

    let suite = '';
    if (c.enabled) {
        suite = '\nLes membres qui ont déjà atteint ce palier reçoivent le rôle dans les prochaines minutes.';
        tracker.appliquerATous(guild).catch(e => console.error('[Invitations] application des paliers :', e.message));
    } else {
        suite = "\n⚠️ Le suivi est désactivé : active-le avec `/invites settings actif:True`.";
    }
    return carte(existant ? '✅ Palier modifié' : '✅ Palier ajouté', `<@&${role.id}> est offert à partir de **${pl(invitations, 'invitation')}**.${suite}`);
}

async function tierRemove(interaction, guild) {
    const role = interaction.options.getRole('role', true);
    const c = store.cfg(guild.id);
    if (!c?.tiers.some(t => t.roleId === role.id)) return carte('❌ Palier introuvable', `<@&${role.id}> n'est pas un palier de récompense.`);
    c.tiers = c.tiers.filter(t => t.roleId !== role.id);
    store.sauverCfg();
    return carte('✅ Palier retiré', `<@&${role.id}> n'est plus une récompense. Les membres qui l'ont déjà le gardent.`);
}

async function bonus(interaction, guild) {
    const user = interaction.options.getUser('membre', true);
    const nombre = interaction.options.getInteger('nombre', true);
    if (user.bot) return carte('❌ Bonus impossible', 'Les bots ne sont pas comptés.');
    if (nombre === 0) return carte('❌ Bonus impossible', 'Indique un nombre différent de 0.');
    const nouveau = store.ajouterBonus(guild.id, user.id, nombre);
    const st = store.stats(guild.id, user.id);
    const obtenus = await tracker.appliquerRecompenses(guild, user.id).catch(() => []);
    const lignes = [
        `${nombre > 0 ? '➕' : '➖'} **${pl(Math.abs(nombre), 'invitation')}** bonus ${nombre > 0 ? 'ajoutée' : 'retirée'}${Math.abs(nombre) > 1 ? 's' : ''} pour <@${user.id}>.`,
        `Bonus total : **${fmt(nouveau)}** · Total d'invitations : **${fmt(st.total)}**`,
    ];
    for (const p of obtenus) lignes.push(`🏆 Palier atteint : <@&${p.roleId}> donné.`);
    return carte('🎯 Invitations bonus', lignes.join('\n'));
}

async function reset(interaction, guild) {
    if (!interaction.options.getBoolean('confirmer', true)) {
        return carte('↩️ Annulé', "Rien n'a été effacé. Relance la commande avec `confirmer:True` pour valider.");
    }
    const user = interaction.options.getUser('membre');
    store.reinitialiser(guild.id, user?.id || null);
    return carte('🗑️ Remise à zéro effectuée', user
        ? `Les invitations de <@${user.id}> (membres attribués + bonus) ont été effacées.`
        : "Toutes les données d'invitations du serveur ont été effacées. Les rôles déjà donnés ne sont pas retirés.");
}

const SOUS_COMMANDES = { leaderboard, stats, who, members, tiers, settings, 'tier-add': tierAdd, 'tier-remove': tierRemove, bonus, reset };

// ── Exécution ───────────────────────────────────────────────────────────
async function execute(interaction) {
    const guild = interaction.guild;
    const refus = content => interaction.reply({ content, flags: EPHEMERE });
    if (!guild) return refus('❌ Cette commande fonctionne uniquement dans un serveur.');
    const sub = interaction.options.getSubcommand();
    const admin = ADMIN.has(sub);

    if (admin && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        return refus('❌ Réservé aux personnes ayant la permission « Gérer le serveur ».');
    }
    if (!admin && !store.cfg(guild.id)?.enabled) {
        return refus("📨 Le suivi des invitations n'est pas activé sur ce serveur. Un gestionnaire peut l'activer avec `/invites settings actif:True`.");
    }

    await interaction.deferReply({ flags: admin ? V2 | EPHEMERE : V2 });
    try {
        await interaction.editReply(await SOUS_COMMANDES[sub](interaction, guild));
    } catch (e) {
        console.error(`[Invitations] /invites ${sub} :`, e);
        await interaction.editReply(carte('❌ Erreur', "Une erreur est survenue, réessaie dans un instant.")).catch(() => { });
    }
}

module.exports = { commands: [{ data, execute }] };
