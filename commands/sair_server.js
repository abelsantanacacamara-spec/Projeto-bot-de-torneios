// sair_server.js - Comando para o dono do bot sair de um servidor
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { isOwnerOrAuthorized } = require('../utils/database');
const { createErrorEmbed, createSuccessEmbed, createBlueEmbed } = require('../utils/embeds');
const { getEmojis } = require('../utils/emojis');
const { notifyGuildBeforeLeaving } = require('../handlers/buttonHandler');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('sair_server')
        .setDescription('[DONO] Faz o bot sair de um servidor')
        .addStringOption(option =>
            option.setName('server_id')
                .setDescription('ID do servidor')
                .setRequired(true)),

    async execute(interaction) {
        const emojis = getEmojis(interaction.client);

        if (!(await isOwnerOrAuthorized(interaction.user.id))) {
            return interaction.reply({
                embeds: [createErrorEmbed(`${emojis.negative} Apenas o dono do bot pode usar este comando.`, interaction.client)],
                flags: MessageFlags.Ephemeral
            });
        }

        const serverId = interaction.options.getString('server_id').trim();
        if (!/^\d{17,20}$/.test(serverId)) {
            return interaction.reply({
                embeds: [createErrorEmbed(`${emojis.negative} ID de servidor inválido.`, interaction.client)],
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        try {
            const guild = interaction.client.guilds.cache.get(serverId) ||
                await interaction.client.guilds.fetch(serverId).catch(() => null);

            if (!guild) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} Servidor não encontrado.`, interaction.client)]
                });
            }

            const guildName = guild.name;

            // Envia a mensagem de aviso ANTES de sair do servidor
            const notified = await notifyGuildBeforeLeaving(
                guild,
                createBlueEmbed({
                    title: `${emojis.alerta} Saindo do Servidor`,
                    description: `O administrador solicitou que o bot saia deste servidor. Até logo!`,
                    timestamp: true
                })
            );

            // Se o comando foi usado no próprio servidor alvo, responde antes de sair
            if (interaction.guildId === serverId) {
                await interaction.editReply({
                    embeds: [createSuccessEmbed(
                        `${emojis.positive} Saindo do servidor: ${guildName} (${serverId})${notified ? ' (aviso enviado antes de sair)' : ''}`,
                        interaction.client
                    )]
                });
                await guild.leave();
                return;
            }

            await guild.leave();

            await interaction.editReply({
                embeds: [createSuccessEmbed(
                    `${emojis.positive} Bot saiu do servidor: ${guildName} (${serverId})${notified ? ' após enviar aviso.' : '.'}`,
                    interaction.client
                )]
            });
        } catch (error) {
            console.error('Erro ao sair do servidor:', error);
            await interaction.editReply({
                embeds: [createErrorEmbed(`${emojis.negative} Erro ao sair do servidor.`, interaction.client)]
            }).catch(() => {});
        }
    }
};
