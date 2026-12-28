// ────────────────────────────────────────────────
// Barre #393A41 par défaut sur les embeds et les Containers (Components V2).
// setColor / setAccentColor classiques sont remplacés à l'envoi.
// Seules les couleurs réglables par l'utilisateur sont conservées :
// elles passent par setCustomColor().
// ────────────────────────────────────────────────
const { EmbedBuilder, ContainerBuilder } = require('discord.js');

const CUSTOM = Symbol('corelabCustomColor');
// Ancien orange par défaut : enregistré automatiquement par le dashboard, donc ignoré.
const ANCIEN_DEFAUT = 0xE8510D;
const DEFAUT = 0x393A41;

function patch(Builder, key, setter) {
    if (!Builder || Builder.prototype.setCustomColor) return;
    const original = Builder.prototype.toJSON;

    Builder.prototype.setCustomColor = function (color) {
        const valide = color !== undefined && color !== null;
        if (valide) this[setter](color);
        this[CUSTOM] = valide;
        return this;
    };

    Builder.prototype.toJSON = function (...args) {
        const json = { ...original.apply(this, args) };
        if (!this[CUSTOM] || json[key] === ANCIEN_DEFAUT) json[key] = DEFAUT;
        return json;
    };
}

patch(EmbedBuilder, 'color', 'setColor');
patch(ContainerBuilder, 'accent_color', 'setAccentColor');
