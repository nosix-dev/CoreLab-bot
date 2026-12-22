const { REST, Routes } = require('discord.js');
const { loadCommands } = require('./loadCommands');
const { localizeCommandMetadata, commandLanguage } = require('../core/commandLocalizations');

let watching = false;
let lastLanguage = null;

async function registerCommands(client) {
    loadCommands(client);
    const language = commandLanguage();
    const body = localizeCommandMetadata([...client.commands.values()].map(c => c.data.toJSON()), { language });
    const rest = new REST({ version: '10' }).setToken(client.token || process.env.TOKEN2 || process.env.TOKEN);
    const appId = client.application?.id || client.user?.id;
    if (!appId) {
        console.error('❌ Impossible de récupérer l\'ID de l\'application, synchronisation annulée.');
        return;
    }
    // La commande « Entry Point » (type 4, créée par les Activities) doit être conservée, sinon Discord refuse la synchro.
    const existing = await rest.get(Routes.applicationCommands(appId));
    const entryPoints = existing.filter(c => c.type === 4);
    await rest.put(Routes.applicationCommands(appId), { body: [...body, ...require('./contextMenus').definitions(), ...entryPoints] });
    lastLanguage = language;
    console.log(`✅  ${body.length} commandes synchronisées (langue : ${language === 'en' ? 'English' : 'Français'})`);
    watchCommandLanguage(client);
}

// Les descriptions suivent la langue du propriétaire (COMMAND_LANGUAGE ou serveur SUPPORT_GUILD_ID) :
// si elle change (/langue, /settings, dashboard), les commandes sont resynchronisées automatiquement.
function watchCommandLanguage(client) {
    if (watching) return;
    watching = true;
    const timer = setInterval(() => {
        try {
            if (commandLanguage() === lastLanguage) return;
            registerCommands(client).catch(e => console.error('❌ Resynchronisation des commandes (langue) :', e.message));
        } catch (e) { console.error('❌ Surveillance de la langue des commandes :', e.message); }
    }, 30000);
    timer.unref?.();
}

module.exports = { registerCommands };