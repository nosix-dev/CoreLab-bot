const { createWorker } = require('tesseract.js');
const axios = require('axios');
const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { getGuildConfig } = require('../core/config');
const { store, persist } = require('../core/data');
const { sendLog } = require('../core/utils');
const { sendProtectionEmbed } = require('../core/protectionLog');
const { scanContentForPhishing } = require('../core/phishing');
const { toCV2Payload } = require('../core/componentsV2');
const { scanMessageWithAi } = require('../core/aiScam');

// Alerte postée dans le salon (supprimée au bout de 8 s)
async function alerteScam(message, texte) {
    const embed = new EmbedBuilder().setTitle('⚠️ Message supprimé').setDescription(texte).setColor(0xff0000);
    const payload = toCV2Payload({ embeds: [embed], content: `${message.author}`, allowedMentions: { users: [message.author.id] } });
    return message.channel.send(payload).then(m => setTimeout(() => m.delete().catch(() => {}), 8000));
}

// Mots-clés typiques des images d'arnaque (nitro gratuit, giveaway crypto, etc.)
const SCAM_KEYWORDS = [
    'nitro', 'free nitro', 'discord nitro', 'giveaway', 'airdrop',
    'claim', 'claim now', 'connect wallet', 'connect your wallet',
    'steam gift', 'free gift', 'you won', 'you have won',
    'verify your account', 'verify your account', 'limited offer',
    // Fausses images « Trump / Elon Musk » : jetons et promesses de gain
    '$trump', 'trump coin', 'trump token', 'official trump', 'melania coin', '$melania', '$elon',
    'double your', 'send btc', 'send eth', 'send sol', 'send usdt', 'wallet address',
    'free crypto', 'free bitcoin',
    'promo code', 'bonus code', 'welcome bonus', 'guaranteed profit',
];
const SCAM_THRESHOLD = 2; // nombre minimum de mots-clés trouvés pour agir

// Noms et vocabulaire crypto qui servent d'appât. Seuls, ils ne déclenchent rien (une capture d'actu crypto
// reste autorisée) ; avec UN mot-clé d'arnaque ci-dessus, l'image est supprimée (ex. « Trump » + « airdrop »).
const SCAM_CONTEXTE = [
    'trump', 'donald trump', 'melania', 'elon', 'musk', 'elon musk', 'tesla', 'spacex', 'mrbeast', 'mr beast',
    'binance', 'coinbase', 'vitalik', 'bitcoin', 'btc', 'ethereum', 'eth', 'usdt', 'solana', 'dogecoin', 'doge',
    'crypto', 'wallet', 'token', 'tokens', 'coin', 'coins', 'memecoin', 'meme coin',
];
// Mot entier uniquement (« eth » ne doit pas matcher « method », « coin » ne doit pas matcher « coincidence »)
const CONTEXTE_RE = SCAM_CONTEXTE.map(k => ({ k, re: new RegExp(`(?<![a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`) }));

// Seuils du filtre IA (score 0-100)
const AI_DELETE_THRESHOLD = 85; // supprime + sanction
const AI_REVIEW_THRESHOLD = 60; // alerte le staff sans supprimer

// ─────────────────────────────────────────────────────────────────────────
// OCR optimisé (5.5.55) — c'était la tâche la plus lourde du bot en CPU.
//  • langue « eng » seule (tous les mots-clés sont en anglais) : ~2× plus rapide que « fra+eng »
//  • image réduite à 1600 px max avant analyse (captures de téléphone = 4× moins de pixels)
//  • cache par empreinte de l'image : une même image d'arnaque postée en boucle n'est lue qu'une fois
//  • file d'attente : 1 seule analyse à la fois, 25 images en attente max (sinon ignorée)
//  • limites : 3 images par message, 4 images / minute / membre, staff ignoré,
//    images trop petites (< 120 px) ou trop lourdes (> 8 Mo) ignorées
//  • le worker Tesseract est libéré après 15 min sans image (≈ 100 Mo de RAM rendus)
// ─────────────────────────────────────────────────────────────────────────
const crypto = require('crypto');

const OCR_LANGUE = 'eng';
const OCR_MAX_COTE = 1600;               // px, côté le plus long après réduction
const OCR_MIN_COTE = 120;                // px, en dessous : emoji / sticker, ignoré
const OCR_MAX_OCTETS = 8 * 1024 * 1024;  // 8 Mo
const OCR_IMAGES_PAR_MESSAGE = 3;
const OCR_IMAGES_PAR_MINUTE = 4;         // par membre
const OCR_FILE_MAX = 25;
const OCR_CACHE_MAX = 500;
const OCR_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const OCR_INACTIVITE_MS = 15 * 60 * 1000;

let worker = null;
let workerReady = null;
let minuteurInactivite = null;

// IMPORTANT : tesseract.js jette une exception NON catchable (throw brut dans
// le handler du MessagePort du worker thread, pas une rejection de Promise)
// quand une image ne peut pas être lue et qu'aucun `errorHandler` n'est fourni
// à createWorker(). C'est ce qui provoquait le crash "Exception non gérée" —
// le try/catch autour de w.recognize() ne pouvait jamais l'intercepter.
// En fournissant errorHandler, on transforme ça en simple log.
async function getWorker() {
    if (!workerReady) {
        workerReady = createWorker(OCR_LANGUE, undefined, {
            errorHandler: (err) => {
                console.error('Erreur interne Tesseract (worker) :', err);
            },
        }).then(w => { worker = w; return w; })
          .catch(e => { workerReady = null; throw e; });
    }
    return workerReady;
}

// Libère le worker après une période sans image (il sera recréé au besoin)
function planifierLiberation() {
    if (minuteurInactivite) clearTimeout(minuteurInactivite);
    minuteurInactivite = setTimeout(async () => {
        minuteurInactivite = null;
        if (enCours || file.length) return planifierLiberation();
        const w = worker;
        worker = null; workerReady = null;
        if (w) await w.terminate().catch(() => {});
    }, OCR_INACTIVITE_MS);
    if (minuteurInactivite.unref) minuteurInactivite.unref();
}

// Télécharge l'image nous-mêmes en Buffer plutôt que de laisser Tesseract
// gérer l'URL : ça évite les flux tronqués/timeouts côté CDN Discord qui
// provoquaient "Unknown format: no pix returned" / "truncated file".
async function downloadImageBuffer(url) {
    const res = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 15000,
        maxContentLength: OCR_MAX_OCTETS,
    });
    return Buffer.from(res.data);
}

// Réduit l'image si elle est trop grande (le temps d'OCR suit le nombre de pixels)
async function reduireImage(buffer) {
    try {
        const { createCanvas, loadImage } = require('@napi-rs/canvas');
        const img = await loadImage(buffer);
        const cote = Math.max(img.width, img.height);
        if (cote <= OCR_MAX_COTE) return buffer;
        const ratio = OCR_MAX_COTE / cote;
        const w = Math.max(1, Math.round(img.width * ratio));
        const h = Math.max(1, Math.round(img.height * ratio));
        const canvas = createCanvas(w, h);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h); // fond blanc pour les PNG transparents
        ctx.drawImage(img, 0, 0, w, h);
        return canvas.toBuffer('image/jpeg', 92);
    } catch {
        return buffer; // format non lu par canvas : Tesseract essaiera tel quel
    }
}

// ── Cache des résultats (empreinte SHA-1 de l'image → texte) ──
const cacheOcr = new Map();
function lireCache(cle) {
    const e = cacheOcr.get(cle);
    if (!e) return null;
    if (e.exp < Date.now()) { cacheOcr.delete(cle); return null; }
    cacheOcr.delete(cle); cacheOcr.set(cle, e);
    return e.texte;
}
function ecrireCache(cle, texte) {
    cacheOcr.set(cle, { texte, exp: Date.now() + OCR_CACHE_TTL_MS });
    while (cacheOcr.size > OCR_CACHE_MAX) cacheOcr.delete(cacheOcr.keys().next().value);
}

// ── File d'attente : une seule analyse à la fois ──
const file = [];
let enCours = false;
let alerteSaturation = 0;

function ajouterALaFile(tache) {
    if (file.length >= OCR_FILE_MAX) {
        if (Date.now() - alerteSaturation > 60000) {
            alerteSaturation = Date.now();
            console.warn(`[AntiScam] File OCR saturée (${OCR_FILE_MAX} images) : images ignorées temporairement`);
        }
        return Promise.resolve(null);
    }
    return new Promise((resolve, reject) => {
        file.push({ tache, resolve, reject });
        traiterFile();
    });
}

async function traiterFile() {
    if (enCours) return;
    const suivant = file.shift();
    if (!suivant) { planifierLiberation(); return; }
    enCours = true;
    try {
        suivant.resolve(await suivant.tache());
    } catch (e) {
        suivant.reject(e);
    } finally {
        enCours = false;
        setImmediate(traiterFile);
    }
}

// ── Limite par membre ──
const quotaMembres = new Map(); // userId → [timestamps]
function quotaDisponible(userId) {
    const now = Date.now();
    const liste = (quotaMembres.get(userId) || []).filter(t => now - t < 60000);
    if (liste.length >= OCR_IMAGES_PAR_MINUTE) { quotaMembres.set(userId, liste); return false; }
    liste.push(now);
    quotaMembres.set(userId, liste);
    return true;
}
const nettoyageQuota = setInterval(() => {
    const now = Date.now();
    for (const [id, l] of quotaMembres) if (!l.some(t => now - t < 60000)) quotaMembres.delete(id);
}, 5 * 60 * 1000);
if (nettoyageQuota.unref) nettoyageQuota.unref();

/** Renvoie le texte de l'image en minuscules, ou null si l'analyse a été ignorée. */
async function ocrImageText(url) {
    const brut = await downloadImageBuffer(url);
    const cle = crypto.createHash('sha1').update(brut).digest('hex');
    const enCache = lireCache(cle);
    if (enCache !== null) return enCache;

    const texte = await ajouterALaFile(async () => {
        const deja = lireCache(cle); // une copie identique a pu être analysée entre-temps
        if (deja !== null) return deja;
        const image = await reduireImage(brut);
        const w = await getWorker();
        const { data } = await w.recognize(image);
        const t = (data.text || '').toLowerCase();
        ecrireCache(cle, t);
        return t;
    });
    return texte;
}

function estStaff(message) {
    const p = message.member?.permissions;
    return !!(p && (p.has(PermissionFlagsBits.ManageMessages) || p.has(PermissionFlagsBits.Administrator)))
        || message.guild.ownerId === message.author.id;
}

function imageAnalysable(a) {
    if (!a.contentType?.startsWith('image/')) return false;
    if (a.size && a.size > OCR_MAX_OCTETS) return false;
    if (a.width && a.height && Math.max(a.width, a.height) < OCR_MIN_COTE) return false;
    return true;
}

async function logAndStrike(message, type, detail) {
    try { require('../core/threatCounter').inc('threats_blocked'); } catch { /* compteur du site */ }
    const uid = String(message.author.id);
    if (!store.infractions[uid]) store.infractions[uid] = [];
    store.infractions[uid].push({
        type,
        detail,
        guild_id: message.guild.id,
        date: new Date().toISOString(),
    });
    persist('infractions');

    // Strike : un avertissement du serveur, pris en compte par les paliers de sanctions du dashboard
    try {
        if (!store.warns[uid]) store.warns[uid] = [];
        store.warns[uid].push({
            reason: `Anti-arnaque : ${type}`,
            moderator: message.client.user.id,
            date: new Date().toISOString(),
            guild_id: message.guild.id,
        });
        persist('warns');
        require('../core/discipline').apresStrike(message.guild, uid, { reason: `Anti-arnaque : ${type}` }).catch(() => {});
    } catch (e) { console.error('[AntiScam] strike :', e.message); }

    const embed = new EmbedBuilder()
        .setTitle(`🚨 ${type}`)
        .setColor(0xff0000)
        .addFields(
            { name: 'Membre', value: `${message.author} (${message.author.id})`, inline: true },
            { name: 'Salon', value: `${message.channel}`, inline: true },
            { name: 'Détail', value: detail.slice(0, 1000), inline: false },
        )
        .setTimestamp();
    if (!(await sendProtectionEmbed(message.guild, embed))) await sendLog(message.guild, embed);
}

// ── Filtre anti-phishing (liens) ─────────────────────────────
async function handlePhishingCheck(message) {
    if (message.author.bot || !message.guild) return false;
    const cfg = getGuildConfig(message.guild.id);
    if (!cfg.anti_phishing) return false;

    const badUrl = scanContentForPhishing(message.content);
    if (!badUrl) return false;

    const me = message.guild.members.me;
    if (message.deletable && me?.permissions.has(PermissionFlagsBits.ManageMessages)) {
        await message.delete().catch(() => {});
    }

    await alerteScam(message, 'Ton message contenait un lien suspect (phishing / IP logger) et a été supprimé.');

    await logAndStrike(message, 'Lien de phishing / IP logger', badUrl);
    return true;
}

// ── Filtre anti-arnaque image (OCR) ─────────────────────────────
async function handleScamImageCheck(message) {
    if (message.author.bot || !message.guild) return false;
    if (!message.attachments.size) return false;

    const cfg = getGuildConfig(message.guild.id);
    if (!cfg.anti_scam_image) return false;

    const images = [...message.attachments.values()].filter(imageAnalysable).slice(0, OCR_IMAGES_PAR_MESSAGE);
    if (!images.length) return false;
    if (estStaff(message)) return false;

    for (const img of images) {
        if (!quotaDisponible(message.author.id)) break;
        let text;
        try {
            text = await ocrImageText(img.url);
        } catch (e) {
            console.error('Erreur OCR anti-arnaque :', e.message);
            continue;
        }
        if (!text) continue; // analyse ignorée (file saturée) ou image sans texte

        const hits = SCAM_KEYWORDS.filter(k => text.includes(k));
        const contexte = CONTEXTE_RE.filter(c => c.re.test(text)).map(c => c.k);
        const linkInText = scanContentForPhishing(text);

        if (hits.length >= SCAM_THRESHOLD || (hits.length >= 1 && contexte.length >= 1) || linkInText) {
            const me = message.guild.members.me;
            if (message.deletable && me?.permissions.has(PermissionFlagsBits.ManageMessages)) {
                await message.delete().catch(() => {});
            }

            await alerteScam(message, 'Ton image ressemble à une arnaque (nitro / giveaway / crypto) et a été supprimée.');

            await logAndStrike(
                message,
                'Image d\'arnaque détectée (OCR)',
                `Mots-clés : ${hits.join(', ') || 'aucun'}${contexte.length ? ` | Contexte : ${contexte.join(', ')}` : ''}${linkInText ? ` | Lien : ${linkInText}` : ''}`
            );
            return true;
        }
    }
    return false;
}

// ── Filtre anti-arnaque IA (Gemini) ─────────────────────────────
async function handleAiScamCheck(message) {
    if (message.author.bot || !message.guild) return false;

    const cfg = getGuildConfig(message.guild.id);
    if (!cfg.anti_scam_ai) return false;

    const res = await scanMessageWithAi(message);
    if (!res || res.score < AI_REVIEW_THRESHOLD) return false;

    const extrait = (message.content || '(image)').slice(0, 300);
    const detail = `Score IA : ${res.score}/100 | Type : ${res.categorie}` +
        `${res.crossPosts >= 2 ? ` | Posté dans ${res.crossPosts} salons` : ''}\n` +
        `Raison : ${res.raison || 'n/a'}\nMessage : ${extrait}`;

    if (res.score >= AI_DELETE_THRESHOLD) {
        const me = message.guild.members.me;
        if (message.deletable && me?.permissions.has(PermissionFlagsBits.ManageMessages)) {
            await message.delete().catch(() => {});
        }
        await alerteScam(message, 'Ton message ressemble à une arnaque (détection IA) et a été supprimé.');
        await logAndStrike(message, 'Arnaque détectée (IA)', detail);
        return true;
    }

    // Zone de doute : on ne supprime pas, on prévient le staff
    const embed = new EmbedBuilder()
        .setTitle('🤔 Message suspect (IA)')
        .setColor(0xffa500)
        .addFields(
            { name: 'Membre', value: `${message.author} (${message.author.id})`, inline: true },
            { name: 'Salon', value: `${message.channel}`, inline: true },
            { name: 'Lien', value: message.url, inline: false },
            { name: 'Analyse', value: detail.slice(0, 1000), inline: false },
        )
        .setTimestamp();
    if (!(await sendProtectionEmbed(message.guild, embed))) await sendLog(message.guild, embed);
    return false;
}

// ────────────────────────────────────────────────
// ENREGISTREMENT — même schéma que registerLogHandlers / registerWelcomeHandler
// IMPORTANT : ce listener doit être attaché AVANT celui de logs.js si tu veux
// éviter de logger un message qui va être supprimé (optionnel, cosmétique).
// ────────────────────────────────────────────────
function registerAntiScamHandler(client) {
    client.on('messageCreate', async message => {
        try {
            if (await handlePhishingCheck(message)) return;
            if (await handleScamImageCheck(message)) return;
            await handleAiScamCheck(message);
        } catch (e) {
            console.error('Erreur handler AntiScam :', e);
        }
    });
    console.log('✅ Anti-phishing / Anti-arnaque image (OCR) / Anti-arnaque IA initialisé.');
}

module.exports = {
    handlePhishingCheck,
    handleScamImageCheck,
    handleAiScamCheck,
    registerAntiScamHandler,
    ocrImageText,
};