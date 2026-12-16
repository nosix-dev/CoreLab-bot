'use strict';

const {
    SlashCommandBuilder, AttachmentBuilder, ActionRowBuilder,
    ButtonBuilder, ButtonStyle, MessageFlags,
    ContainerBuilder, TextDisplayBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
} = require('discord.js');
const F = require('../core/flamme');
const { carte } = require('../core/flammeImage');
const { FLAMME: C } = require('../core/flammeConstants');
const { getGuildConfig } = require('../core/config');

const choix = obj => Object.entries(obj).map(([value, v]) => ({ name: v.nom, value }));
const membre = s => s.addUserOption(o => o.setName('membre').setDescription('Membre').setRequired(true));

const data = new SlashCommandBuilder()
    .setName('flamme')
    .setDescription('Ta flamme, à nourrir et faire grandir')
    .setDMPermission(false)
    .addSubcommand(s => s.setName('create').setDescription('Créer ou voir ta flamme')
        .addStringOption(o => o.setName('prenom').setDescription('Prénom (première fois)').setMaxLength(C.NOM_MAX))
        .addStringOption(o => o.setName('temperament').setDescription('Tempérament (première fois)')
            .addChoices(...C.TEMPERAMENTS.map(v => ({ name: v, value: v }))))
        .addUserOption(o => o.setName('membre').setDescription('Voir la flamme d’un membre')))
    .addSubcommand(s => s.setName('voir').setDescription('Voir ta flamme et jouer avec les boutons')
        .addUserOption(o => o.setName('membre').setDescription('Voir la flamme d’un membre')))
    .addSubcommand(s => s.setName('nourrir').setDescription('Donner une bûche à ta flamme'))
    .addSubcommand(s => s.setName('caresser').setDescription('Remonter son humeur'))
    .addSubcommand(s => s.setName('daily').setDescription('Récompense quotidienne et série'))
    .addSubcommand(s => s.setName('coffre').setDescription('Ouvrir le coffre du jour'))
    .addSubcommand(s => s.setName('quetes').setDescription('Tes 3 quêtes du jour'))
    .addSubcommand(s => s.setName('foyer').setDescription('Une surprise toutes les heures'))
    .addSubcommand(s => s.setName('cueillir').setDescription('Ramasser des bûches toutes les 3 heures'))
    .addSubcommand(s => s.setName('boutique').setDescription('Voir la boutique ou acheter')
        .addStringOption(o => o.setName('article').setDescription('Article à acheter ou équiper').addChoices(...choix(C.BOUTIQUE))))
    .addSubcommand(s => s.setName('inventaire').setDescription('Ton inventaire et tes badges'))
    .addSubcommand(s => s.setName('cristal').setDescription('Utiliser un cristal (XP ×2)'))
    .addSubcommand(s => s.setName('expedition').setDescription('Partir en expédition ou récupérer le butin')
        .addStringOption(o => o.setName('lieu').setDescription('Destination').addChoices(...choix(C.LIEUX))))
    .addSubcommand(s => s.setName('voie').setDescription(`Choisir une voie (niveau ${C.VOIE_NIVEAU})`)
        .addStringOption(o => o.setName('voie').setDescription('Choix définitif').setRequired(true).addChoices(...choix(C.VOIES))))
    .addSubcommand(s => s.setName('renommer').setDescription('Changer le prénom de ta flamme')
        .addStringOption(o => o.setName('prenom').setDescription('Nouveau prénom').setRequired(true).setMaxLength(C.NOM_MAX)))
    .addSubcommand(s => membre(s.setName('offrir').setDescription('Offrir des bûches'))
        .addIntegerOption(o => o.setName('buches').setDescription('Quantité').setMinValue(1).setRequired(true)))
    .addSubcommand(s => membre(s.setName('souffle').setDescription('Aider la flamme d’un ami (1 fois par jour)')))
    .addSubcommand(s => membre(s.setName('duel').setDescription('Défier une flamme'))
        .addIntegerOption(o => o.setName('mise').setDescription('Pièces en jeu').setMinValue(1).setMaxValue(C.DUEL_MAX).setRequired(true)))
    .addSubcommand(s => s.setName('top').setDescription('Classement des flammes')
        .addStringOption(o => o.setName('type').setDescription('Classement')
            .addChoices({ name: 'Expérience', value: 'xp' }, { name: 'Duels', value: 'duelsGagnes' }, { name: 'Série', value: 'serie' })));

const duree = ms => {
    const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    return h ? `${h} h ${m} min` : m ? `${m} min` : `${s} s`;
};
const ERREURS = {
    missing: 'Il faut une flamme (la tienne et celle du membre visé). Allume la tienne avec `/flamme créer`.',
    limit: 'Limite du jour atteinte.', daily: 'Déjà fait aujourd’hui, reviens demain.',
    buches: 'Pas assez de bûches.', pieces: 'Pas assez de pièces.', cristaux: 'Tu n’as pas de cristal.',
    boost: 'Un cristal est déjà actif.', lieu: 'Choisis une destination.', niveau: `Il faut le niveau ${C.VOIE_NIVEAU}.`,
    voie: 'Tu as déjà choisi ta voie.', invalid: 'Valeur invalide.',
};
const erreur = r => r.reason === 'cooldown' ? `⏳ Reviens dans **${duree(r.reste)}**.` : `❌ ${ERREURS[r.reason] || ERREURS.invalid}`;

const fichiers = f => [new AttachmentBuilder(carte(f), { name: 'flamme.png' })];

function annoncer(interaction, f, stade) {
    const id = getGuildConfig(interaction.guildId).flamme_announcement_channel_id;
    const salon = id && interaction.guild.channels.cache.get(String(id));
    if (!stade || !salon?.isTextBased?.()) return;
    salon.send({ content: `🔥 La flamme de ${interaction.user}, **${f.nom}**, devient **${stade.nom}** !`, allowedMentions: { parse: [] } })
        .catch(e => console.error('[Flamme] annonce :', e.message));
}

const bouton_ = (act, userId, label, style = ButtonStyle.Secondary, arg) => new ButtonBuilder()
    .setCustomId(`flamme:${act}:${userId}${arg ? `:${arg}` : ''}`).setLabel(label).setStyle(style);

// Discord limite à 5 boutons par ligne : on remplit chaque ligne à l'horizontale
function lignes(boutons) {
    const r = [];
    for (let i = 0; i < boutons.length; i += 5) r.push(new ActionRowBuilder().addComponents(boutons.slice(i, i + 5)));
    return r;
}

const PANNEAU = [
    ['nourrir', 'Nourrir'], ['daily', 'Quotidien'], ['coffre', 'Coffre'], ['caresser', 'Caresser'], ['expedition', 'Expédition'],
    ['cueillir', 'Cueillir'], ['foyer', 'Foyer'], ['quetes', 'Quêtes'], ['boutique', 'Boutique'], ['inventaire', 'Inventaire'],
    ['talents', 'Talents'], ['equiper', 'Équiper'],
];

// Toutes les réponses de /flamme : texte, carte et boutons dans un même bloc (Components V2)
function v2(userId, message, { rangees = [], secret = false, mentions = { parse: [] } } = {}) {
    const conteneur = new ContainerBuilder().setAccentColor(0xe8510d);
    if (message) conteneur.addTextDisplayComponents(new TextDisplayBuilder().setContent(message));
    const f = userId && F.get(userId);
    if (f) {
        conteneur.addMediaGalleryComponents(new MediaGalleryBuilder()
            .addItems(new MediaGalleryItemBuilder().setURL('attachment://flamme.png')));
    }
    if (rangees.length) conteneur.addActionRowComponents(...rangees);
    return {
        components: [conteneur], files: f ? fichiers(f) : [], allowedMentions: mentions,
        flags: MessageFlags.IsComponentsV2 | (secret ? MessageFlags.Ephemeral : 0),
    };
}

// Même bloc pour modifier un message existant
const majV2 = (userId, message, options) => ({ ...v2(userId, message, options), content: null, embeds: [], attachments: [] });

// Le panneau de /flamme voir et /flamme créer (userId : propriétaire des boutons)
function panneau(userId, f, proprietaire, message = '', avecBoutons = true) {
    const titre = `### ${avecBoutons ? 'Ta flamme' : 'Flamme'} — ${f.nom}${message ? `\n${message}` : ''}`;
    const rangees = avecBoutons ? lignes(PANNEAU.map(([act, label]) =>
        bouton_(act, userId, label, act === 'nourrir' ? ButtonStyle.Primary : ButtonStyle.Secondary))) : [];
    return v2(proprietaire, titre, { rangees });
}

const texteQuetes = id => {
    const r = F.quetes(id);
    const l = r.liste.map(q => `${q.fait >= q.but ? '✅' : '⬜'} ${q.texte} — ${q.fait}/${q.but} (${q.pieces} pièces)`);
    return `**Quêtes du jour**\n${l.join('\n')}${r.gain ? `\n🎉 +${r.gain} pièces` : ''}`;
};
const texteBoutique = id => `**Boutique** (tu as ${F.get(id).pieces} pièces)\n${Object.values(C.BOUTIQUE).map(a => `• ${a.nom} — **${a.prix}** pièces`).join('\n')}`;
const texteInventaire = id => {
    const f = F.get(id);
    return `🎒 **${f.pieces}** pièces · **${f.buches}** bûches · **${f.cristaux}** cristaux · **${f.jokers}** jokers\n**Badges :** ${F.badges(f).join(', ') || 'aucun pour l’instant'}`;
};

// Menus ouverts par les boutons (visibles seulement par le joueur)
function menu(act, id) {
    const f = F.get(id);
    if (act === 'quetes') return { content: texteQuetes(id) };
    if (act === 'inventaire') return { content: texteInventaire(id) };
    if (act === 'boutique') {
        return { content: texteBoutique(id), components: lignes(Object.entries(C.BOUTIQUE)
            .map(([cle, a]) => bouton_('acheter', id, a.nom.slice(0, 80), ButtonStyle.Secondary, cle))) };
    }
    if (act === 'expedition') {
        return { content: '🧭 Choisis une destination.', components: lignes(Object.entries(C.LIEUX)
            .map(([cle, l]) => bouton_('partir', id, `${l.nom} (${l.heures} h)`, ButtonStyle.Secondary, cle))) };
    }
    if (act === 'talents') {
        if (f.voie) return { content: `Ta voie : **${C.VOIES[f.voie].nom}** (${C.VOIES[f.voie].desc}).` };
        if (F.niveauDe(f.xp) < C.VOIE_NIVEAU) return { content: `Les talents se débloquent au niveau ${C.VOIE_NIVEAU}.` };
        return { content: `Choisis ta voie (choix **définitif**).\n${Object.values(C.VOIES).map(v => `• **${v.nom}** : ${v.desc}`).join('\n')}`,
            components: lignes(Object.entries(C.VOIES).map(([cle, v]) => bouton_('talent', id, v.nom, ButtonStyle.Secondary, cle))) };
    }
    if (act === 'equiper') {
        if (!f.decors.length) return { content: 'Tu n’as pas encore de décor. Achète-en un dans la boutique.' };
        return { content: 'Choisis le décor à équiper.', components: lignes(f.decors
            .map(cle => bouton_('porter', id, C.BOUTIQUE[cle].nom, f.decor === cle ? ButtonStyle.Success : ButtonStyle.Secondary, cle))) };
    }
}

// Actions simples : utilisées par les commandes et les boutons de la carte
function jouer(interaction, nom, option) {
    const id = interaction.user.id;
    const fn = {
        nourrir: F.nourrir, caresser: F.caresser, daily: F.daily, coffre: F.coffre, foyer: F.foyer,
        cueillir: F.cueillir, cristal: F.utiliserCristal, expedition: u => F.expedition(u, option),
    }[nom];
    const r = fn(id);
    if (!r.ok) return { texte: erreur(r), r };
    const gains = [
        r.xp && `+${r.xp} XP`, r.pieces && `+${r.pieces} pièces`, r.buches && `+${r.buches} bûches`,
        r.cristaux && `+${r.cristaux} cristal`, r.retour && `+${r.retour.buches} bûches`,
    ].filter(Boolean).join(' · ');
    let texte = {
        nourrir: `🪵 **${r.f.nom}** dévore la bûche.`, caresser: `🤲 **${r.f.nom}** est ravie.`,
        daily: `📅 Série : **${r.f.serie} jour(s)**.${r.jokersUtilises ? ' Un joker a sauvé ta série.' : ''}`,
        coffre: '🧰 Coffre ouvert.', foyer: '🏕️ Surprise au foyer.', cueillir: '🌿 Cueillette terminée.',
        cristal: '💠 La prochaine bûche donnera le double d’XP.',
        expedition: r.depart ? `🧭 Départ pour **${r.depart.nom}**, retour dans ${r.depart.heures} h.` : `🎒 Retour de **${r.retour?.nom}**.`,
    }[nom];
    if (r.crepite) texte += ' Ça crépite ! XP ×4.';
    if (r.doree) texte += ` Une braise dorée jaillit (+${r.doree} pièces).`;
    if (gains) texte += `\n${gains}`;
    annoncer(interaction, r.f, r.evolution);
    return { texte, r };
}

const prive = (content, userId) => v2(userId, content, { secret: true });

async function execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const id = interaction.user.id;
    const cible = interaction.options.getUser('membre');
    const repondre = content => interaction.reply(prive(content, id));

    if (sub === 'create' || sub === 'voir') {
        const vise = cible || interaction.user;
        let f = F.get(vise.id);
        let intro = '';
        if (!f && vise.id === id) {
            const nom = sub === 'create' && interaction.options.getString('prenom');
            const temperament = sub === 'create' && interaction.options.getString('temperament');
            if (!nom || !temperament) return repondre('🔥 Pour allumer ta flamme : `/flamme créer` avec un **prénom** et un **tempérament**.');
            const r = F.creer(id, nom, temperament);
            if (!r.ok) return repondre(erreur(r));
            f = r.f;
            intro = `🎁 **${f.nom}** s’allume ! Cadeau de départ : ${C.DEPART.pieces} pièces, ${C.DEPART.buches} bûches, ${C.DEPART.cristaux} cristal.`;
        }
        if (!f) return repondre('Ce membre n’a pas encore de flamme.');
        await interaction.deferReply();
        return interaction.editReply(panneau(id, f, vise.id, intro, vise.id === id));
    }

    if (sub === 'top') {
        const tri = interaction.options.getString('type') || 'xp';
        const lignes = F.classement(tri).map((l, i) =>
            `**${i + 1}.** <@${l.id}> · ${l.f.nom} · niv. ${F.niveauDe(l.f.xp)}${tri === 'xp' ? '' : ` · ${l.f[tri]}`}`);
        return interaction.reply(v2(id, `### 🏆 Classement des flammes\n${lignes.join('\n') || '*Aucune flamme.*'}`));
    }

    if (!F.get(id)) return repondre(erreur({ reason: 'missing' }));

    if (sub === 'quetes') return repondre(texteQuetes(id));
    if (sub === 'boutique') {
        const article = interaction.options.getString('article');
        if (!article) return repondre(texteBoutique(id));
        const r = F.acheter(id, article);
        return repondre(r.ok ? `🛍️ ${r.equipe ? 'Équipé' : 'Acheté'} : ${r.a.nom}.` : erreur(r));
    }
    if (sub === 'inventaire') return repondre(texteInventaire(id));
    if (sub === 'voie') {
        const r = F.choisirVoie(id, interaction.options.getString('voie'));
        return repondre(r.ok ? `Voie choisie : **${C.VOIES[r.f.voie].nom}** (${C.VOIES[r.f.voie].desc}).` : erreur(r));
    }
    if (sub === 'renommer') {
        const r = F.renommer(id, interaction.options.getString('prenom'));
        return repondre(r.ok ? `Ta flamme s’appelle maintenant **${r.f.nom}**.` : erreur(r));
    }
    if (cible && (cible.bot || cible.id === id)) return repondre('❌ Choisis un autre membre.');
    if (sub === 'offrir') {
        const r = F.offrir(id, cible.id, interaction.options.getInteger('buches'));
        return repondre(r.ok ? `🎁 Bûches offertes à ${cible}.` : erreur(r));
    }
    if (sub === 'souffle') {
        const r = F.souffle(id, cible.id);
        return repondre(r.ok ? `💨 Tu as ravivé la flamme de ${cible}.` : erreur(r));
    }
    if (sub === 'duel') {
        if (getGuildConfig(interaction.guildId).flamme_duels_enabled === false) return repondre('❌ Les duels sont désactivés ici.');
        if (!F.get(cible.id)) return repondre(erreur({ reason: 'missing' }));
        const mise = interaction.options.getInteger('mise');
        const fin = Math.floor(Date.now() / 1000) + 300;
        const bouton = (act, label, style) => new ButtonBuilder().setCustomId(`flamme:${act}:${cible.id}:${id}:${mise}:${fin}`).setLabel(label).setStyle(style);
        return interaction.reply(v2(id, `⚔️ ${cible}, ${interaction.user} te défie pour **${mise}** pièces (expire <t:${fin}:R>).`, {
            rangees: lignes([bouton('duelok', 'Accepter', ButtonStyle.Success), bouton('duelnon', 'Refuser', ButtonStyle.Danger)]),
            mentions: { users: [cible.id] },
        }));
    }

    const { texte } = jouer(interaction, sub, interaction.options.getString('lieu'));
    return repondre(texte);
}

const duelsJoues = new Set(); // évite un double paiement sur double clic

async function bouton(interaction) {
    const [, act, proprio, adversaire, mise, fin] = interaction.customId.split(':');
    if (interaction.user.id !== proprio) return interaction.reply(prive('❌ Ce bouton n’est pas pour toi.', interaction.user.id));
    if (act === 'duelnon') return interaction.update(majV2(adversaire, '🚫 Duel refusé.'));
    if (act === 'duelok') {
        if (Date.now() / 1000 > Number(fin)) return interaction.update(majV2(adversaire, '⌛ Duel expiré.'));
        if (duelsJoues.has(interaction.message.id)) return interaction.reply(prive('Ce duel est déjà joué.', interaction.user.id));
        const r = F.duel(adversaire, proprio, Number(mise));
        if (!r.ok) return interaction.reply(prive(erreur(r), interaction.user.id));
        duelsJoues.add(interaction.message.id);
        return interaction.update(majV2(adversaire, `⚔️ <@${r.gagnant}> remporte le duel et **${mise}** pièces !`));
    }
    const id = interaction.user.id;
    const arg = adversaire; // 3e partie de l'identifiant pour les menus
    if (!F.get(id)) return interaction.reply(prive(erreur({ reason: 'missing' })));

    // Choix faits dans un menu
    if (['acheter', 'porter', 'talent'].includes(act)) {
        const r = act === 'talent' ? F.choisirVoie(id, arg) : F.acheter(id, arg);
        const content = !r.ok ? erreur(r) : act === 'talent' ? `Voie choisie : **${C.VOIES[r.f.voie].nom}**.`
            : `🛍️ ${r.equipe ? 'Équipé' : 'Acheté'} : ${r.a.nom}.`;
        return interaction.update(majV2(id, content));
    }
    if (act === 'partir') {
        const { texte } = jouer(interaction, 'expedition', arg);
        return interaction.update(majV2(id, texte));
    }
    // Expédition en cours : le bouton récupère le butin ou indique le temps restant
    if (['quetes', 'boutique', 'inventaire', 'talents', 'equiper'].includes(act) || (act === 'expedition' && !F.get(id).expedition)) {
        const m = menu(act, id);
        return interaction.reply(v2(id, m.content, { rangees: m.components, secret: true }));
    }
    if (!['nourrir', 'caresser', 'daily', 'cueillir', 'coffre', 'foyer', 'expedition'].includes(act)) return;
    const { texte, r } = jouer(interaction, act);
    if (!r.ok) return interaction.reply(prive(texte, id));
    await interaction.deferUpdate();
    await interaction.editReply({ ...panneau(id, r.f, id, texte), content: null, embeds: [], attachments: [] });
}

module.exports = { data, execute, bouton };
