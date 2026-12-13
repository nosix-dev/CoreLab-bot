// ────────────────────────────────────────────────
// Aucune barre colorée sur les embeds et les Containers (Components V2).
// setColor / setAccentColor classiques sont ignorés à l'envoi.
// Seules les couleurs réglables par l'utilisateur sont conservées :
// elles passent par setCustomColor().
// ────────────────────────────────────────────────
const { EmbedBuilder, ContainerBuilder } = require('discord.js');

const CUSTOM = Symbol('corelabCustomColor');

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
        if (!this[CUSTOM]) delete json[key];
        return json;
    };
}

patch(EmbedBuilder, 'color', 'setColor');
patch(ContainerBuilder, 'accent_color', 'setAccentColor');
