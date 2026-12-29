// interactionCreate.js - Gerencia todas as interações (comandos, autocompletes e botões)
const { handleButton, notifyGuildBeforeLeaving } = require('../handlers/buttonHandler');
const { isGuildBanned } = require('../utils/database');
const { createBlueEmbed } = require('../utils/embeds');
const { MessageFlags } = require('discord.js');
const { getEmojis } = require('../utils/emojis');

const lastBucketProbe = new Map();

function handleInteractionError(interaction, error, label, emojis) {
    const ageMs = Date.now() - interaction.createdTimestamp;
    const isRateLimit = error?.name === 'RateLimitError';
    const isExpired = error?.code === 10062;

    if (isRateLimit) {
        const mins = Math.round((error.timeToReset || 0) / 60000);
        console.error(
            `⏳ RateLimitError ao ${label} (latência=${ageMs}ms, rota=${error.route}, reset=${error.timeToReset}ms ~${mins}min, scope=${error.scope}, global=${error.global})`
        );

        // Se o lock local for > 1 min, permite revalidar com a API do Discord no máximo 1x a cada 5 min
        if ((error.timeToReset || 0) > 60000 && error.hash && error.majorParameter !== undefined) {
            const bucketKey = `${error.hash}:${error.majorParameter}`;
            const lastProbe = lastBucketProbe.get(bucketKey) || 0;
            if (Date.now() - lastProbe >= 5 * 60 * 1000) {
                lastBucketProbe.set(bucketKey, Date.now());
                if (interaction.client?.rest?.handlers instanceof Map) {
                    interaction.client.rest.handlers.delete(bucketKey);
                    console.warn(`🔄 Bucket ${bucketKey} limpo para revalidação na próxima interação.`);
                }
            }
        }
        return Promise.resolve();
    }

    console.error(
        `❌ Erro ao ${label} (latência=${ageMs}ms, code=${error?.code}):`,
        error?.message || error?.name || error
    );

    if (isExpired) {
        return Promise.resolve();
    }

    const errorMessage = {
        content: `${emojis.negative} Ocorreu um erro ao processar esta ação.`,
        flags: MessageFlags.Ephemeral
    };

    const sendPromise = (interaction.replied || interaction.deferred)
        ? interaction.followUp(errorMessage)
        : interaction.reply(errorMessage);

    return sendPromise.catch(replyError => {
        if (replyError?.code !== 10062 && replyError?.name !== 'RateLimitError') {
            console.error('Não foi possível responder ao erro:', replyError?.message || replyError?.name || replyError);
        }
    });
}

module.exports = {
    name: 'interactionCreate',
    async execute(interaction) {
        const emojis = getEmojis(interaction.client);

        // Se o servidor estiver banido, recusa, avisa antes e sai imediatamente
        if (interaction.guildId && await isGuildBanned(interaction.guildId)) {
            try {
                if (!interaction.replied && !interaction.deferred && !interaction.isAutocomplete()) {
                    await interaction.reply({
                        content: `${emojis.negative} Este servidor está banido de usar este bot.`,
                        flags: MessageFlags.Ephemeral
                    }).catch(() => {});
                }
                if (interaction.guild) {
                    await notifyGuildBeforeLeaving(
                        interaction.guild,
                        createBlueEmbed({
                            title: `${emojis.negative} Servidor Banido`,
                            description: `Este servidor está banido de usar este bot. O bot sairá automaticamente.`,
                            timestamp: true
                        })
                    );
                    await interaction.guild.leave().catch(() => {});
                }
            } catch (err) {
                console.error('Erro ao tratar servidor banido na interação:', err.message);
            }
            return;
        }

        // Autocomplete
        if (interaction.isAutocomplete()) {
            const command = interaction.client.commands.get(interaction.commandName);
            if (command && typeof command.autocomplete === 'function') {
                try {
                    await command.autocomplete(interaction);
                } catch (err) {
                    console.error(`Erro no autocomplete de ${interaction.commandName}:`, err);
                }
            }
            return;
        }

        // Comandos slash
        if (interaction.isChatInputCommand()) {
            const command = interaction.client.commands.get(interaction.commandName);

            if (!command) {
                console.error(`Comando ${interaction.commandName} não encontrado`);
                return interaction.reply({
                    content: `${emojis.negative} Comando não registrado. Tente novamente mais tarde.`,
                    flags: MessageFlags.Ephemeral
                }).catch(() => {});
            }

            try {
                await command.execute(interaction);
                if (!interaction.replied && !interaction.deferred) {
                    await interaction.reply({
                        content: `${emojis.negative} O comando não respondeu a tempo. Tente novamente.`,
                        flags: MessageFlags.Ephemeral
                    }).catch(() => {});
                }
            } catch (error) {
                await handleInteractionError(interaction, error, `executar comando ${interaction.commandName}`, emojis);
            }
        }
        // Botões e Select Menus
        else if (interaction.isButton() || interaction.isStringSelectMenu()) {
            const type = interaction.isButton() ? 'botão' : 'select menu';

            if (!interaction.customId) {
                console.error('❌ Interação sem customId!');
                return;
            }

            try {
                await handleButton(interaction);
                if (!interaction.replied && !interaction.deferred) {
                    console.log(`⚠️ ${type} não respondeu, enviando fallback - CustomId: ${interaction.customId}`);
                    await interaction.reply({
                        content: `${emojis.negative} A ação não respondeu a tempo. Tente novamente.`,
                        flags: MessageFlags.Ephemeral
                    }).catch(() => {});
                }
            } catch (error) {
                await handleInteractionError(interaction, error, `processar ${type} (${interaction.customId})`, emojis);
            }
        }
    }
};
