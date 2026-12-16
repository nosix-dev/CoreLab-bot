'use strict';

const {
    SlashCommandBuilder, EmbedBuilder, AttachmentBuilder, ActionRowBuilder,
    ButtonBuilder, ButtonStyle, MessageFlags,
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

const boutons = userId => new ActionRowBuilder().addComponents(
    [['nourrir', '🪵 Nourrir'], ['caresser', '🤲 Caresser'], ['daily', '📅 Quotidien'], ['cueillir', '🌿 Cueillir']]
        .map(([id, label]) => new ButtonBuilder().setCustomId(`flamme:${id}:${userId}`).setLabel(label)
            .setStyle(id === 'nourrir' ? ButtonStyle.Primary : ButtonStyle.Secondary)));

const fichiers = f => [new AttachmentBuilder(carte(f), { name: 'flamme.png' })];

function annoncer(interaction, f, stade) {
    const id = getGuildConfig(interaction.guildId).flamme_announcement_channel_id;
    const salon = id && interaction.guild.channels.cache.get(String(id));
    if (!stade || !salon?.isTextBased?.()) return;
    salon.send({ content: `🔥 La flamme de ${interaction.user}, **${f.nom}**, devient **${stade.nom}** !`, allowedMentions: { parse: [] } })
        .catch(e => console.error('[Flamme] annonce :', e.message));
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

// La carte accompagne la réponse dès que le membre a une flamme
const avecCarte = (userId, reponse) => {
    const f = F.get(userId);
    return f ? { ...reponse, files: fichiers(f) } : reponse;
};
const prive = (content, userId) => avecCarte(userId, { content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

async function execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const id = interaction.user.id;
    const cible = interaction.options.getUser('membre');
    const repondre = content => interaction.reply(prive(content, id));

    if (sub === 'create') {
        const vise = cible || interaction.user;
        let f = F.get(vise.id);
        let intro = '';
        if (!f && vise.id === id) {
            const nom = interaction.options.getString('prenom');
            const temperament = interaction.options.getString('temperament');
            if (!nom || !temperament) return repondre('🔥 Pour allumer ta flamme : `/flamme créer` avec un **prénom** et un **tempérament**.');
            const r = F.creer(id, nom, temperament);
            if (!r.ok) return repondre(erreur(r));
            f = r.f;
            intro = `🎁 **${f.nom}** s’allume ! Cadeau de départ : ${C.DEPART.pieces} pièces, ${C.DEPART.buches} bûches, ${C.DEPART.cristaux} cristal.`;
        }
        if (!f) return repondre('Ce membre n’a pas encore de flamme.');
        await interaction.deferReply();
        return interaction.editReply({ content: intro, files: fichiers(f), components: vise.id === id ? [boutons(id)] : [] });
    }

    if (sub === 'top') {
        const tri = interaction.options.getString('type') || 'xp';
        const lignes = F.classement(tri).map((l, i) =>
            `**${i + 1}.** <@${l.id}> · ${l.f.nom} · niv. ${F.niveauDe(l.f.xp)}${tri === 'xp' ? '' : ` · ${l.f[tri]}`}`);
        return interaction.reply(avecCarte(id, {
            embeds: [new EmbedBuilder().setTitle('🏆 Classement des flammes').setColor(0xe8510d).setDescription(lignes.join('\n') || '*Aucune flamme.*')],
            allowedMentions: { parse: [] },
        }));
    }

    if (!F.get(id)) return repondre(erreur({ reason: 'missing' }));

    if (sub === 'quetes') {
        const r = F.quetes(id);
        const lignes = r.liste.map(q => `${q.fait >= q.but ? '✅' : '⬜'} ${q.texte} — ${q.fait}/${q.but} (${q.pieces} pièces)`);
        return repondre(`**Quêtes du jour**\n${lignes.join('\n')}${r.gain ? `\n🎉 +${r.gain} pièces` : ''}`);
    }
    if (sub === 'boutique') {
        const article = interaction.options.getString('article');
        if (!article) {
            const lignes = Object.values(C.BOUTIQUE).map(a => `• ${a.nom} — **${a.prix}** pièces`);
            return repondre(`**Boutique** (tu as ${F.get(id).pieces} pièces)\n${lignes.join('\n')}`);
        }
        const r = F.acheter(id, article);
        return repondre(r.ok ? `🛍️ ${r.equipe ? 'Équipé' : 'Acheté'} : ${r.a.nom}.` : erreur(r));
    }
    if (sub === 'inventaire') {
        const f = F.get(id);
        return repondre(`🎒 **${f.pieces}** pièces · **${f.buches}** bûches · **${f.cristaux}** cristaux · **${f.jokers}** jokers\n**Badges :** ${F.badges(f).join(', ') || 'aucun pour l’instant'}`);
    }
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
        return interaction.reply(avecCarte(id, {
            content: `⚔️ ${cible}, ${interaction.user} te défie pour **${mise}** pièces (expire <t:${fin}:R>).`,
            components: [new ActionRowBuilder().addComponents(bouton('duelok', 'Accepter', ButtonStyle.Success), bouton('duelnon', 'Refuser', ButtonStyle.Danger))],
            allowedMentions: { users: [cible.id] },
        }));
    }

    const { texte } = jouer(interaction, sub, interaction.options.getString('lieu'));
    return repondre(texte);
}

const duelsJoues = new Set(); // évite un double paiement sur double clic

async function bouton(interaction) {
    const [, act, proprio, adversaire, mise, fin] = interaction.customId.split(':');
    if (interaction.user.id !== proprio) return interaction.reply(prive('❌ Ce bouton n’est pas pour toi.', interaction.user.id));
    if (act === 'duelnon') return interaction.update({ content: '🚫 Duel refusé.', components: [] });
    if (act === 'duelok') {
        if (Date.now() / 1000 > Number(fin)) return interaction.update({ content: '⌛ Duel expiré.', components: [] });
        if (duelsJoues.has(interaction.message.id)) return interaction.reply(prive('Ce duel est déjà joué.', interaction.user.id));
        const r = F.duel(adversaire, proprio, Number(mise));
        if (!r.ok) return interaction.reply(prive(erreur(r), interaction.user.id));
        duelsJoues.add(interaction.message.id);
        return interaction.update({ content: `⚔️ <@${r.gagnant}> remporte le duel et **${mise}** pièces !`, components: [], allowedMentions: { parse: [] } });
    }
    if (!['nourrir', 'caresser', 'daily', 'cueillir'].includes(act)) return;
    const { texte, r } = jouer(interaction, act);
    if (!r.ok) return interaction.reply(prive(texte, interaction.user.id));
    await interaction.deferUpdate();
    await interaction.editReply({ content: texte, files: fichiers(r.f), attachments: [] });
}

module.exports = { data, execute, bouton };
