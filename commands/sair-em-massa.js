// sair-em-massa.js - Comando para o dono do bot sair de servidores com menos de X membros
const { SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { isOwnerOrAuthorized } = require('../utils/database');
const { createErrorEmbed, createBlueEmbed } = require('../utils/embeds');
const { getEmojis } = require('../utils/emojis');
const { massLeaveData } = require('../handlers/buttonHandler');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('sair-em-massa')
        .setDescription('[DONO] Faz o bot sair de servidores com menos de X membros')
        .addIntegerOption(option =>
            option.setName('minimo_membros')
                .setDescription('Número mínimo de membros para permanecer no servidor')
                .setRequired(true)
                .setMinValue(1)),

    async execute(interaction) {
        const emojis = getEmojis(interaction.client);

        if (!(await isOwnerOrAuthorized(interaction.user.id))) {
            return interaction.reply({
                embeds: [createErrorEmbed(`${emojis.negative} Apenas o dono do bot pode usar este comando.`, interaction.client)],
                flags: MessageFlags.Ephemeral
            });
        }

        const minimoMembros = interaction.options.getInteger('minimo_membros');

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        try {
            const guilds = interaction.client.guilds.cache;

            const serversToLeave = guilds
                .filter(guild => guild.available !== false && typeof guild.memberCount === 'number' && guild.memberCount < minimoMembros)
                .map(guild => ({
                    id: guild.id,
                    name: guild.name,
                    memberCount: guild.memberCount
                }));

            if (serversToLeave.length === 0) {
                return interaction.editReply({
                    embeds: [createBlueEmbed({
                        title: `${emojis.positive} Sucesso`,
                        description: `${emojis.positive} Não há servidores com menos de ${minimoMembros} membros para sair.`
                    })]
                });
            }

            massLeaveData.set(interaction.user.id, {
                serversToLeave,
                minimoMembros
            });

            // Trunca a lista para nunca ultrapassar o limite de 4096 caracteres do embed
            const maxDisplay = 20;
            const visibleServers = serversToLeave.slice(0, maxDisplay);
            let serverList = visibleServers
                .map(g => `• ${g.name} (${g.memberCount} membros) - ID: \`${g.id}\``)
                .join('\n');

            if (serversToLeave.length > maxDisplay) {
                serverList += `\n\n*... e mais ${serversToLeave.length - maxDisplay} servidor(es).*`;
            }

            if (serverList.length > 3500) {
                serverList = serverList.slice(0, 3450) + '\n... (lista resumida)';
            }

            const confirmEmbed = createBlueEmbed({
                title: `${emojis.trofeupixel} Confirmar Saída em Massa`,
                description: `Encontrados **${serversToLeave.length}** servidor(es) com menos de ${minimoMembros} membros:\n\n${serverList}\n\n**Deseja continuar?**`,
                timestamp: true
            });

            const row = new ActionRowBuilder()
                .addComponents(
                    new ButtonBuilder()
                        .setCustomId('confirm_leave')
                        .setLabel('Confirmar Saída')
                        .setStyle(ButtonStyle.Primary),
                    new ButtonBuilder()
                        .setCustomId('cancel_leave')
                        .setLabel('Cancelar')
                        .setStyle(ButtonStyle.Secondary)
                );

            await interaction.editReply({
                embeds: [confirmEmbed],
                components: [row]
            });

            setTimeout(() => {
                massLeaveData.delete(interaction.user.id);
            }, 300000);
        } catch (error) {
            console.error('Erro no comando sair-em-massa:', error);
            await interaction.editReply({
                embeds: [createErrorEmbed(`${emojis.negative} Erro ao processar o comando.`, interaction.client)]
            }).catch(() => {});
        }
    }
};
