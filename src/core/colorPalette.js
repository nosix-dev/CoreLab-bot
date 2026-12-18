const discord = require('discord.js');
const {
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    LabelBuilder,
    TextInputBuilder,
    TextInputStyle,
} = require('discord.js');

// ────────────────────────────────────────────────
// Palette de couleurs "carrés" pour les modals de personnalisation
// (remplace la saisie hexadécimale manuelle par un choix visuel)
// Utilisée par : bienvenue/au revoir (commands/extended.js),
// ticket (handlers/interactions.js), règlement (core/reglement.js)
// ────────────────────────────────────────────────
const PALETTE_COULEURS_APPARENCE = [
    { emoji: '🟧', label: 'Orange CoreLab (Défaut)', value: 'E8510D' },
    { emoji: '⬜', label: 'Blanc', value: 'FFFFFF' },
    { emoji: '🔷', label: 'Turquoise', value: '8FC3C8' },
    { emoji: '🟥', label: 'Rouge', value: 'FF0000' },
    { emoji: '🟨', label: 'Jaune', value: 'FFFF00' },
    { emoji: '🟦', label: 'Bleu', value: '0000FF' },
    { emoji: '🟪', label: 'Violet', value: '800080' },
    { emoji: '🟫', label: 'Marron', value: '8B4513' },
    { emoji: '⬛', label: 'Noir', value: '000000' },
    { emoji: '💗', label: 'Rose', value: 'FF69B4' },
    { emoji: '🩵', label: 'Cyan', value: '00FFFF' },
    { emoji: '🔶', label: 'Corail', value: 'FF7F50' },
    { emoji: '💛', label: 'Or', value: 'FFD700' },
    { emoji: '🩶', label: 'Gris', value: '808080' },
    { emoji: '🟣', label: 'Indigo', value: '4B0082' },
];

function hexToColorInt(hex) {
    if (!hex) return null;
    const clean = String(hex).replace('#', '').trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
    return parseInt(clean, 16);
}

// ────────────────────────────────────────────────
// Sélecteur de couleur NATIF de Discord (composant modal type 28, "Color Picker").
// discord.js (14.x) ne l'expose pas encore : on le sérialise nous-mêmes.
// Le composant est encore en preview côté Discord : si l'API le refuse, on
// bascule automatiquement sur l'ancien système (carrés + champ hex) pendant
// 30 min (voir installColorPickerFallback). Désactivable avec COLOR_PICKER=off.
// ────────────────────────────────────────────────
const COLOR_PICKER_TYPE = 28;
const COULEUR_DEFAUT = 0xE8510D;
const state = { disabledUntil: 0 };

function pickerActif() {
    if (String(process.env.COLOR_PICKER || '').toLowerCase() === 'off') return false;
    return Date.now() >= state.disabledUntil;
}

function colorToHex(n) {
    return Number(n).toString(16).padStart(6, '0').toUpperCase();
}

class ColorPickerLabelBuilder extends LabelBuilder {
    constructor({ customId, label, description, defaultColor, required = false }) {
        super();
        this.setLabel(String(label).slice(0, 45));
        if (description) this.setDescription(String(description).slice(0, 100));
        this._picker = { type: COLOR_PICKER_TYPE, custom_id: customId, required: !!required };
        if (Number.isInteger(defaultColor) && defaultColor >= 0 && defaultColor <= 0xFFFFFF) this._picker.default = defaultColor;
    }
    toJSON() {
        const out = { type: 18, label: this.data.label, component: this._picker };
        if (this.data.description) out.description = this.data.description;
        return out;
    }
}

// Un label "choisir une couleur" (picker natif, ou champ hex si le picker est coupé)
function buildColorLabel({ customId, label, description, current, required = false }) {
    const def = Number.isInteger(current) ? current : COULEUR_DEFAUT;
    if (pickerActif()) return new ColorPickerLabelBuilder({ customId, label, description, defaultColor: def, required });
    return legacyHexLabel({ customId, label, description, def });
}

function legacyHexLabel({ customId, label, description, def }) {
    const input = new TextInputBuilder().setCustomId(customId).setStyle(TextInputStyle.Short)
        .setRequired(false).setMaxLength(7).setPlaceholder('Ex: E8510D');
    if (Number.isInteger(def)) input.setValue(colorToHex(def));
    const l = new LabelBuilder().setLabel(String(label).slice(0, 45)).setTextInputComponent(input);
    if (description) l.setDescription(String(description).slice(0, 100));
    return l;
}

// ────────────────────────────────────────────────
// Retourne { couleurLabel, couleurHexLabel, couleurLabels }.
// À ajouter au modal avec modal.addLabelComponents(...couleurLabels).
// (couleurHexLabel est null avec le picker : il intègre déjà la saisie hex.)
// ────────────────────────────────────────────────
function buildCouleurLabelComponents(couleurActuelleInt) {
    if (pickerActif()) {
        const couleurLabel = new ColorPickerLabelBuilder({
            customId: 'couleur_picker',
            label: 'Couleur',
            description: 'Choisis une couleur ou saisis un code hex',
            defaultColor: Number.isInteger(couleurActuelleInt) ? couleurActuelleInt : COULEUR_DEFAUT,
        });
        return { couleurLabel, couleurHexLabel: null, couleurLabels: [couleurLabel] };
    }
    const { couleurLabel, couleurHexLabel } = buildLegacyCouleurLabels(couleurActuelleInt);
    return { couleurLabel, couleurHexLabel, couleurLabels: [couleurLabel, couleurHexLabel] };
}

function buildLegacyCouleurLabels(couleurActuelleInt) {
    const couleurActuelle = couleurActuelleInt !== undefined && couleurActuelleInt !== null
        ? colorToHex(couleurActuelleInt)
        : 'E8510D';

    const couleurSelect = new StringSelectMenuBuilder()
        .setCustomId('couleur')
        .setRequired(false)
        .setMinValues(0)
        .setMaxValues(1)
        .addOptions(
            PALETTE_COULEURS_APPARENCE.map(c => new StringSelectMenuOptionBuilder()
                .setEmoji(c.emoji)
                .setLabel(c.label)
                .setValue(c.value)
                .setDefault(c.value === couleurActuelle)
            )
        );
    const couleurLabel = new LabelBuilder()
        .setLabel('Couleur')
        .setDescription('Choisis un carré, ou précise un hex ci-dessous')
        .setStringSelectMenuComponent(couleurSelect);

    const couleurHexInput = new TextInputBuilder()
        .setCustomId('couleur_hex')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(7)
        .setPlaceholder('Ex: 000000 (laisse vide pour utiliser le carré ci-dessus)');
    const couleurHexLabel = new LabelBuilder()
        .setLabel('Couleur personnalisée (hex, prioritaire)')
        .setTextInputComponent(couleurHexInput);

    return { couleurLabel, couleurHexLabel };
}

// ────────────────────────────────────────────────
// Lecture d'un champ couleur (picker natif OU champ texte hex de repli).
//   undefined : champ absent / vide   null : valeur invalide   number : couleur
// ────────────────────────────────────────────────
function lireCouleurChamp(fields, id) {
    let f;
    try { f = fields.getField(id); } catch (_) { return undefined; }
    let v = f?.value;
    if (v === undefined || v === null) v = Array.isArray(f?.values) ? f.values[0] : undefined;
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v === 'number') return Number.isInteger(v) && v >= 0 && v <= 0xFFFFFF ? v : null;
    const s = String(v).trim();
    if (!s) return undefined;
    if (/^\d+$/.test(s) && Number(s) <= 0xFFFFFF && !/^[0-9a-fA-F]{6}$/.test(s)) return Number(s);
    return hexToColorInt(s);
}

// ────────────────────────────────────────────────
// À utiliser dans le handler de soumission du modal (modalSubmit.fields).
// Retourne :
//   - undefined si rien n'a été choisi (ne pas changer la couleur existante)
//   - null si une valeur invalide a été saisie
//   - un entier (0x......) si une couleur valide a été choisie
// ────────────────────────────────────────────────
function resoudreCouleurDepuisModal(modalSubmit) {
    const f = modalSubmit.fields;
    const picker = lireCouleurChamp(f, 'couleur_picker');
    if (picker !== undefined) return picker;
    let couleurHexSaisie = '';
    try { couleurHexSaisie = f.getTextInputValue('couleur_hex').trim(); } catch (_) { /* champ absent */ }
    let couleurSwatch;
    try { couleurSwatch = f.getStringSelectValues('couleur')[0]; } catch (_) { couleurSwatch = undefined; }
    const couleurHex = couleurHexSaisie || couleurSwatch;
    if (!couleurHex) return undefined;
    return hexToColorInt(couleurHex);
}

// ────────────────────────────────────────────────
// Repli automatique : si Discord refuse un modal contenant un color picker
// (composant encore en preview), on le ré-envoie avec des champs classiques.
// À appeler une fois au démarrage.
// ────────────────────────────────────────────────
function modalVersLegacy(json) {
    const components = [];
    for (const c of json.components || []) {
        if (c?.component?.type !== COLOR_PICKER_TYPE) { components.push(c); continue; }
        const cp = c.component;
        if (cp.custom_id === 'couleur_picker') {
            const { couleurLabel, couleurHexLabel } = buildLegacyCouleurLabels(cp.default);
            components.push(couleurLabel.toJSON(), couleurHexLabel.toJSON());
        } else {
            components.push(legacyHexLabel({ customId: cp.custom_id, label: c.label, description: c.description, def: cp.default }).toJSON());
        }
    }
    return { ...json, components };
}

function installColorPickerFallback() {
    for (const cls of Object.values(discord)) {
        const proto = typeof cls === 'function' ? cls.prototype : null;
        if (!proto || !Object.prototype.hasOwnProperty.call(proto, 'showModal') || proto.showModal.__colorFallback) continue;
        const orig = proto.showModal;
        const wrapped = async function (modal, options) {
            try {
                return await orig.call(this, modal, options);
            } catch (err) {
                let json;
                try { json = typeof modal?.toJSON === 'function' ? modal.toJSON() : modal; } catch (_) { throw err; }
                const aPicker = (json?.components || []).some(c => c?.component?.type === COLOR_PICKER_TYPE);
                if (!aPicker || !(err?.status === 400 || err?.code === 50035)) throw err;
                state.disabledUntil = Date.now() + 30 * 60 * 1000;
                console.warn('[colorPicker] Discord a refusé le color picker, repli sur les champs classiques pendant 30 min :', err.message);
                return orig.call(this, modalVersLegacy(json), options);
            }
        };
        wrapped.__colorFallback = true;
        proto.showModal = wrapped;
    }
}

module.exports = {
    PALETTE_COULEURS_APPARENCE,
    COULEUR_DEFAUT,
    hexToColorInt,
    colorToHex,
    pickerActif,
    buildColorLabel,
    buildCouleurLabelComponents,
    lireCouleurChamp,
    resoudreCouleurDepuisModal,
    installColorPickerFallback,
};
