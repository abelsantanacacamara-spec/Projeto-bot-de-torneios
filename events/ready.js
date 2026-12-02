// ready.js - Evento disparado quando o bot está online
const { getBotNote, isGuildBanned, getAllTournaments, deleteTournament } = require('../utils/database');
const { getEmojis } = require('../utils/emojis');
const { createBlueEmbed } = require('../utils/embeds');
const { notifyGuildBeforeLeaving } = require('../handlers/buttonHandler');
const { cleanupTournamentChannels } = require('../systems/tournament/manager');

module.exports = {
    name: 'clientReady',
    once: true,
    async execute(client) {
        const botName = client.botConfig ? client.botConfig.name : 'Bot';

        if (client.application && client.application.id) {
            global.DISCORD_CLIENT_ID = client.application.id;
            console.log(`✅ [${botName}] Application ID obtido: ${client.application.id}`);
        }

        console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
        console.log(`✅ [${botName}] Online como ${client.user.tag}`);
        console.log(`📊 [${botName}] Servidores: ${client.guilds.cache.size}`);
        console.log(`👥 [${botName}] Usuários: ${client.users.cache.size}`);
        console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);

        const savedNote = await getBotNote();
        const activityName = savedNote || 'Torneios | /setup';

        client.user.setPresence({
            activities: [{ name: activityName, type: savedNote ? 4 : 0 }],
            status: 'dnd'
        });

        if (savedNote) {
            console.log(`📝 Nota carregada do banco: "${savedNote}"`);
        }

        // Verifica se o bot está em algum servidor banido (ex: banido enquanto offline)
        const emojis = getEmojis(client);
        for (const [, guild] of client.guilds.cache) {
            try {
                if (await isGuildBanned(guild.id)) {
                    console.log(`⚠️ [${botName}] Servidor banido detectado no startup: ${guild.name} (${guild.id}). Avisando e saindo...`);
                    await notifyGuildBeforeLeaving(
                        guild,
                        createBlueEmbed({
                            title: `${emojis.negative} Servidor Banido`,
                            description: `Este servidor está banido de usar este bot. O bot sairá automaticamente.`,
                            timestamp: true
                        })
                    );
                    await guild.leave().catch(() => {});
                }
            } catch (err) {
                console.error(`Erro ao verificar banimento do servidor ${guild.id}:`, err.message);
            }
        }

        // Limpa torneios marcados como finished/cancelled que ficaram pendentes após reinício
        try {
            const allTournaments = await getAllTournaments();
            for (const t of allTournaments) {
                if (t.state === 'finished' || t.state === 'cancelled') {
                    const guild = client.guilds.cache.get(t.guild_id);
                    if (guild) {
                        await cleanupTournamentChannels(guild, t, 'Limpeza pós-reinício');
                    }
                    await deleteTournament(t.id);
                    console.log(`🧹 [${botName}] Torneio residual limpo: ${t.id}`);
                }
            }
        } catch (err) {
            console.error(`Erro na limpeza pós-reinício [${botName}]:`, err.message);
        }
    }
};
