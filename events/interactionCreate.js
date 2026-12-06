// interactionCreate.js - Gerencia todas as interações (comandos, autocompletes e botões)
const { handleButton, notifyGuildBeforeLeaving } = require('../handlers/buttonHandler');
const { isGuildBanned } = require('../utils/database');
const { createBlueEmbed } = require('../utils/embeds');
const { MessageFlags } = require('discord.js');
const { getEmojis } = require('../utils/emojis');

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
                const ageMs = Date.now() - interaction.createdTimestamp;
                console.error(`Erro ao executar comando ${interaction.commandName} (latência=${ageMs}ms, code=${error.code}):`, error.message || error);

                if (error.code === 10062) {
                    return;
                }

                try {
                    const errorMessage = {
                        content: `${emojis.negative} Ocorreu um erro ao executar este comando.`,
                        flags: MessageFlags.Ephemeral
                    };

                    if (interaction.replied || interaction.deferred) {
                        await interaction.followUp(errorMessage);
                    } else {
                        await interaction.reply(errorMessage);
                    }
                } catch (replyError) {
                    if (replyError.code !== 10062) {
                        console.error('Não foi possível responder ao erro:', replyError.message);
                    }
                }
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
                const ageMs = Date.now() - interaction.createdTimestamp;
                console.error(`❌ Erro ao processar ${type} (${interaction.customId}) (latência=${ageMs}ms, code=${error.code}):`, error.message || error);

                if (error.code === 10062) {
                    return;
                }

                try {
                    const errorMessage = {
                        content: `${emojis.negative} Ocorreu um erro ao processar esta ação.`,
                        flags: MessageFlags.Ephemeral
                    };

                    if (interaction.replied || interaction.deferred) {
                        await interaction.followUp(errorMessage);
                    } else {
                        await interaction.reply(errorMessage);
                    }
                } catch (replyError) {
                    if (replyError.code !== 10062) {
                        console.error('Não foi possível responder ao erro:', replyError.message);
                    }
                }
            }
        }
    }
};
