const fs = require('fs');
const path = require('path');
const { dossierPersistant, fichierPersistant } = require('../core/persistentPath');
const {
    AttachmentBuilder,
    MessageFlags,
    ContainerBuilder,
    TextDisplayBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    SectionBuilder,
    ThumbnailBuilder,
    PermissionFlagsBits,
} = require('discord.js');
const { getGuildConfig } = require('../core/config');
const { buildLinkButtonsSections } = require('../core/linkButtons');
const { renderWelcomeCard, guildHumanBotCount } = require('../core/welcomeCard');
const { renderLayersForMember } = require('../core/layerCard');

const SUPPORTED_IMAGE_EXTENSIONS = ['gif', 'png', 'jpg', 'jpeg', 'webp'];

// Cherche le fichier d'image de bienvenue quelle que soit son extension
// (le gif doit garder son extension .gif pour s'animer dans l'embed)
function findWelcomeImageFile(guildId) {
    const dir = dossierPersistant('welcome_images');
    for (const ext of SUPPORTED_IMAGE_EXTENSIONS) {
        const filePath = path.join(dir, `${guildId}.${ext}`);
        if (fs.existsSync(filePath)) return { filePath, ext };
    }
    return null;
}

function findWelcomeLogoFile(guildId) {
    const dir = dossierPersistant('welcome_logos');
    for (const ext of SUPPORTED_IMAGE_EXTENSIONS) {
        const filePath = path.join(dir, `${guildId}.${ext}`);
        if (fs.existsSync(filePath)) return { filePath, ext };
    }
    return null;
}

function getWelcomeImagePath(guildId) {
    const found = findWelcomeImageFile(guildId);
    return found ? found.filePath : path.join(dossierPersistant('welcome_images'), `${guildId}.png`);
}

// Remplace {membre}, {serveur}, {nombre_membres} (anciennes variables) ainsi que
// {user.mention}, {user.name}, {user.id}, {user.joined_at}, {server.name},
// {server.member_count} (nouvelles variables) dans un texte personnalisé.
// mentionAsName=true pour le titre : Discord n'affiche JAMAIS un ping cliquable
// dans un titre d'embed (seulement le texte brut <@id>), donc on y met le pseudo.
function applyPlaceholders(text, member, { mentionAsName = false } = {}) {
    if (!text) return text;
    const membreTexte = mentionAsName ? member.user.username : member.user.toString();
    const joinedAt = member.joinedTimestamp ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:D>` : 'inconnu';
    const createdAt = member.user.createdTimestamp ? `<t:${Math.floor(member.user.createdTimestamp / 1000)}:D>` : 'inconnu';
    return text
        .replace(/\{membre\}/g, membreTexte)
        .replace(/\{serveur\}/g, member.guild.name)
        .replace(/\{nombre_membres\}/g, String(member.guild.memberCount))
        .replace(/\{user\.mention\}/g, membreTexte)
        .replace(/\{user\.name\}/g, member.user.username)
        .replace(/\{user\.id\}/g, member.user.id)
        .replace(/\{user\.joined_at\}/g, joinedAt)
        .replace(/\{user\.created_at\}/g, createdAt)
        .replace(/\{server\.name\}/g, member.guild.name)
        .replace(/\{server\.member_count\}/g, String(member.guild.memberCount))
        .replace(/\{rules\}/g, salonRef(member.guild, getGuildConfig(member.guild.id).welcome_rules_channel_id) || 'le règlement')
        .replace(/\{roles\}/g, salonRef(member.guild, getGuildConfig(member.guild.id).welcome_roles_channel_id) || 'les rôles');
}

// Mention cliquable d'un salon configuré (salon des règles / des rôles), ou '' s'il n'existe plus.
function salonRef(guild, id) {
    return id && guild.channels.cache.has(String(id)) ? `<#${id}>` : '';
}

// Construit le message de bienvenue en Components V2, façon "serveur pro" :
//   [Container à bande de couleur]
//     ├─ # Titre
//     ├─ séparateur
//     ├─ Section : message (salutation + premiers pas) | logo personnalisé ou avatar à droite
//     ├─ séparateur
//     ├─ lignes "description ........ [Bouton lien]" (une par bouton configuré)
//     ├─ séparateur
//     └─ grande image/bannière en bas (media gallery)
// includeImage=false permet de reconstruire sans image si l'envoi échoue (payload trop lourd).
function buildWelcomeContainer(member, { includeImage = true, cardBuffer = null } = {}) {
    const cfg = getGuildConfig(member.guild.id);
    const appearance = cfg.welcome_appearance || {};
    // Style « classique » (Premium) : on ignore l'image de bannière et on garde la carte générée
    const found = includeImage && appearance.cardStyle !== 'classique' && appearance.showBanner !== false ? findWelcomeImageFile(member.guild.id) : null;
    const logo = includeImage ? findWelcomeLogoFile(member.guild.id) : null;

    const title = applyPlaceholders(appearance.title, member, { mentionAsName: true }) || `Bienvenue sur ${member.guild.name} !`;
    const rulesRef = salonRef(member.guild, cfg.welcome_rules_channel_id);
    const rolesRef = salonRef(member.guild, cfg.welcome_roles_channel_id);
    const description = applyPlaceholders(appearance.description, member) ||
        `Salut ${member.toString()}, bienvenue sur **${member.guild.name}** !\n` +
        (appearance.showMemberCount === false ? '' : `Tu es notre **membre n°${member.guild.memberCount}**.\n`) +
        `\n📌 **Premiers pas :**\n` +
        `• Lis le règlement${rulesRef ? ` dans ${rulesRef}` : ''}\n` +
        `• Choisis tes rôles${rolesRef ? ` dans ${rolesRef}` : ''}\n` +
        `• Présente-toi à la communauté`;

    const container = new ContainerBuilder().setCustomColor(appearance.color);
    const separator = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);

    // Bannière personnalisée du serveur : tout en haut du message, au-dessus du titre
    const attachments = [];
    if (logo) {
        attachments.push(new AttachmentBuilder(logo.filePath, { name: `welcome-logo.${logo.ext}` }));
    }
    if (found) {
        const bannerName = `welcome.${found.ext}`;
        attachments.push(new AttachmentBuilder(found.filePath, { name: bannerName }));
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(`attachment://${bannerName}`)
            )
        );
        container.addSeparatorComponents(separator());
    }

    // Titre
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`));
    container.addSeparatorComponents(separator());

    // Message + logo personnalisé (ou avatar du membre) à droite
    if (logo || appearance.showAvatar !== false) {
        container.addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(new TextDisplayBuilder().setContent(description))
                .setThumbnailAccessory(
                    new ThumbnailBuilder().setURL(
                        logo ? `attachment://welcome-logo.${logo.ext}` : member.displayAvatarURL({ extension: 'png', size: 256 })
                    )
                )
        );
    } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(description));
    }

    // Boutons : une ligne par bouton avec description, le reste en rangée classique
    const { sections, rows } = buildLinkButtonsSections(appearance.buttons);
    if (sections.length || rows.length) {
        container.addSeparatorComponents(separator());
        for (const section of sections) container.addSectionComponents(section);
        for (const row of rows) container.addActionRowComponents(row);
    }

    // Carte générée par le bot : affichée sous la bannière personnalisée (si elle existe) ou seule sinon
    if (cardBuffer) {
        // l'extension .gif est indispensable pour que Discord anime l'image
        const ext = cardBuffer.subarray(0, 3).toString() === 'GIF' ? 'gif' : 'png';
        const fileName = `welcome_${Date.now().toString(36)}.${ext}`;
        attachments.push(new AttachmentBuilder(cardBuffer, { name: fileName }));
        container.addSeparatorComponents(separator());
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(`attachment://${fileName}`)
            )
        );
    }

    // Pied de message (petite ligne grisée tout en bas)
    const footer = applyPlaceholders(appearance.footer, member, { mentionAsName: true });
    if (footer && footer.trim()) {
        container.addSeparatorComponents(separator());
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${footer.trim().replace(/\s*\n+\s*/g, ' ').slice(0, 200)}`));
    }

    return { container, attachments };
}

// ────────────────────────────────────────────────
// MP de bienvenue avec bouton d'invitation du bot
// Activé par défaut (réglage « MP de bienvenue » dans /settings panneau → Bienvenue).
// - file d'attente espacée pour ne pas spammer l'API lors d'un raid / d'un afflux de membres
// - 1 seul MP par personne et par 24 h, même si elle rejoint plusieurs serveurs avec CoreLab
// ────────────────────────────────────────────────
const MP_MESSAGE_DEFAUT = 'Bienvenue sur le serveur, profite bien !';
const MP_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MP_DELAI_ENTRE_ENVOIS_MS = 1500;
const mpDernierEnvoi = new Map();
let mpFile = Promise.resolve();

function lienInvitationBot(client) {
    return require('../core/supportJoin').lienInvitationBot(client.user.id);
}

const MP_COULEUR = 0x3D3D3D; // RGB 61, 61, 61
const MP_BANNIERE = path.join(__dirname, '..', 'assets', 'banniere-bienvenue.png');

function buildMpBienvenue(member) {
    const cfg = getGuildConfig(member.guild.id);
    const perso = (cfg.welcome_dm_message || '').trim();
    const message = perso && perso !== MP_MESSAGE_DEFAUT ? applyPlaceholders(perso, member, { mentionAsName: true }) : '';
    const { SUPPORT_INVITE_URL } = require('../core/supportJoin');
    const separator = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
    const texte = t => new TextDisplayBuilder().setContent(t);

    const container = new ContainerBuilder().setCustomColor(MP_COULEUR);
    const files = [];
    if (fs.existsSync(MP_BANNIERE)) {
        files.push(new AttachmentBuilder(MP_BANNIERE, { name: 'bienvenue-mp.png' }));
        container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('attachment://bienvenue-mp.png')));
    }

    container.addTextDisplayComponents(texte(`### Te voilà, ${member.toString()} !${message ? `\n${message}` : ''}`));
    container.addTextDisplayComponents(texte('Envie de **CoreLab** sur ton propre serveur ? Trois étapes et il est protégé :'));
    container.addSeparatorComponents(separator());
    container.addTextDisplayComponents(texte(
        '🛡️ **1.** Ajoute CoreLab à ton serveur\n' +
        '⚙️ **2.** Ouvre `/protect` et active les protections voulues\n' +
        `🎫 **3.** Bloqué ou une idée ? Demande-nous sur le [serveur support](<${SUPPORT_INVITE_URL}>)`
    ));

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`mpbv_traduire:${member.guild.memberCount}`).setEmoji('🌐').setLabel('Translate').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setEmoji('➕').setLabel('Ajouter CoreLab').setStyle(ButtonStyle.Link).setURL(lienInvitationBot(member.client)),
    );
    const site = (process.env.DASHBOARD_URL || '').trim();
    if (/^https?:\/\//i.test(site)) {
        row.addComponents(new ButtonBuilder().setEmoji('🔗').setLabel('Site web').setStyle(ButtonStyle.Link).setURL(site));
    }
    container.addActionRowComponents(row);
    container.addTextDisplayComponents(texte(`-# Tu es le membre n°${member.guild.memberCount} de ${member.guild.name}`));

    return { components: [container], files, flags: MessageFlags.IsComponentsV2 };
}

// Bouton « Translate » du MP : version anglaise, visible seulement par la personne
async function repondreTraductionMp(interaction) {
    const { SUPPORT_INVITE_URL } = require('../core/supportJoin');
    await interaction.reply({
        content:
            `**You're in!** You are member #${interaction.customId.split(':')[1]}.\n` +
            'Want **CoreLab** on your own server? Three steps and it is protected:\n' +
            '🛡️ **1.** Add CoreLab to your server\n' +
            '⚙️ **2.** Open `/protect` and switch on the protections you want\n' +
            `🎫 **3.** Stuck or got an idea? Ask us on the [support server](<${SUPPORT_INVITE_URL}>)`,
        flags: MessageFlags.Ephemeral,
    });
}

function programmerMpBienvenue(member) {
    const cfg = getGuildConfig(member.guild.id);
    if (cfg.welcome_dm_enabled === false) return;
    const dernier = mpDernierEnvoi.get(member.id);
    if (dernier && Date.now() - dernier < MP_COOLDOWN_MS) return;
    mpDernierEnvoi.set(member.id, Date.now());

    mpFile = mpFile.then(async () => {
        try {
            // Le membre a pu être expulsé entre-temps (protection anti-alt, etc.)
            if (!member.guild.members.cache.has(member.id)) return;
            await member.send(buildMpBienvenue(member));
        } catch (e) {
            // MP fermés (50007) ou autre : on ignore silencieusement
            if (e?.code !== 50007) console.error('MP de bienvenue non envoyé :', e.message);
        }
        await new Promise(r => setTimeout(r, MP_DELAI_ENTRE_ENVOIS_MS));
    }).catch(() => { });
}

function registerWelcomeImageHandler(client) {
    client.on('interactionCreate', async i => {
        if (!i.isButton() || !i.customId.startsWith('mpbv_traduire:')) return;
        await repondreTraductionMp(i).catch(e => console.error('Traduction du MP de bienvenue :', e.message));
    });

    client.on('guildMemberAdd', async member => {
        try {
            if (member.user.bot) return;
            programmerMpBienvenue(member);
            const cfg = getGuildConfig(member.guild.id);
            if (cfg.welcome_enabled === false) return;
            const channelId = cfg.welcome_channel_id;
            if (!channelId) return;
            const channel = member.guild.channels.cache.get(String(channelId));
            if (!channel?.isTextBased?.()) return;

            // Génère la carte détaillée du bas uniquement si elle est activée.
            // Image personnalisée créée dans l'éditeur à calques du dashboard (prioritaire)
            let cardBuffer = await renderLayersForMember(cfg, 'welcome', member);
            if (!cardBuffer && cfg.welcome_appearance?.showCard !== false) {
                const hasBanner = !!findWelcomeImageFile(member.guild.id) && cfg.welcome_appearance?.cardStyle !== 'classique';
                const hb = await guildHumanBotCount(member.guild);
                cardBuffer = await renderWelcomeCard({
                    guildId: member.guild.id,
                    kind: 'welcome',
                    username: member.displayName || member.user.username,
                    avatarUrl: member.displayAvatarURL({ extension: 'png', size: 256 }),
                    serverName: member.guild.name,
                    memberCount: cfg.welcome_appearance?.showMemberCount === false ? undefined : member.guild.memberCount,
                    card: hasBanner ? { ...(cfg.welcome_card || {}), hideAvatar: true } : cfg.welcome_card,
                    createdTs: member.user.createdTimestamp,
                    joinedTs: member.joinedTimestamp || Date.now(),
                    humanCount: hb?.humans,
                    botCount: hb?.bots
                }).catch(e => { console.error('Carte de bienvenue impossible :', e.message); return null; });
            }
            const { container, attachments } = buildWelcomeContainer(member, { cardBuffer });
            try {
                await channel.send({
                    components: [container],
                    files: attachments,
                    flags: MessageFlags.IsComponentsV2,
                });
            } catch (sendError) {
                if (attachments.length) {
                    console.error('Erreur d\'envoi avec image de bienvenue (probablement trop lourde), envoi sans image :', sendError.message);
                    const { container: fallbackContainer } = buildWelcomeContainer(member, { includeImage: false });
                    await channel.send({ components: [fallbackContainer], flags: MessageFlags.IsComponentsV2 });
                } else {
                    throw sendError;
                }
            }
        } catch (e) {
            console.error('Erreur lors de la génération de l\'embed de bienvenue :', e.message);
        }
    });

    console.log('✅ Système d\'embed de bienvenue personnalisé initialisé.');
}

// Envoie un message de bienvenue de TEST (réglages enregistrés) pour le membre donné, dans le salon de bienvenue.
// Utilisé par le bouton « Envoyer un message de test » du dashboard. Ignore l'interrupteur « bienvenue activée ».
async function envoyerBienvenueTest(member) {
    const cfg = getGuildConfig(member.guild.id);
    const channelId = cfg.welcome_channel_id;
    if (!channelId) return { ok: false, error: 'no_channel' };
    const channel = member.guild.channels.cache.get(String(channelId));
    if (!channel?.isTextBased?.()) return { ok: false, error: 'bad_channel' };
    const me = member.guild.members.me;
    if (!me || !channel.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages)) return { ok: false, error: 'no_permission', channel: channel.name };

    // Image personnalisée créée dans l'éditeur à calques du dashboard (prioritaire)
    let cardBuffer = await renderLayersForMember(cfg, 'welcome', member);
    if (!cardBuffer && cfg.welcome_appearance?.showCard !== false) {
        const hasBanner = !!findWelcomeImageFile(member.guild.id) && cfg.welcome_appearance?.cardStyle !== 'classique';
        const hb = await guildHumanBotCount(member.guild);
        cardBuffer = await renderWelcomeCard({
            guildId: member.guild.id,
            kind: 'welcome',
            username: member.displayName || member.user.username,
            avatarUrl: member.displayAvatarURL({ extension: 'png', size: 256 }),
            serverName: member.guild.name,
            memberCount: cfg.welcome_appearance?.showMemberCount === false ? undefined : member.guild.memberCount,
            card: hasBanner ? { ...(cfg.welcome_card || {}), hideAvatar: true } : cfg.welcome_card,
            createdTs: member.user.createdTimestamp,
            joinedTs: member.joinedTimestamp || Date.now(),
            humanCount: hb?.humans,
            botCount: hb?.bots
        }).catch(e => { console.error('Carte de bienvenue (test) impossible :', e.message); return null; });
    }
    const { container, attachments } = buildWelcomeContainer(member, { cardBuffer });
    try {
        await channel.send({ components: [container], files: attachments, flags: MessageFlags.IsComponentsV2 });
    } catch (sendError) {
        if (!attachments.length) throw sendError;
        const { container: fallback } = buildWelcomeContainer(member, { includeImage: false });
        await channel.send({ components: [fallback], flags: MessageFlags.IsComponentsV2 });
    }
    return { ok: true, channel: channel.name };
}

module.exports = { registerWelcomeImageHandler, buildWelcomeContainer, getWelcomeImagePath, findWelcomeImageFile, applyPlaceholders, envoyerBienvenueTest };