// desbugar.js - Comando para limpar simulador travado
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { getTournamentById, deleteTournament, getAllTournaments, isOwnerOrAuthorized } = require('../utils/database');
const { createErrorEmbed, createSuccessEmbed } = require('../utils/embeds');
const { cleanupTournamentChannels, cancelSimulatorTimeout } = require('../systems/tournament/manager');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('desbugar')
        .setDescription('Remove/limpa um simulador travado')
        .addStringOption(option =>
            option.setName('id')
                .setDescription('ID do simulador (opcional, usa o canal atual se não informado)')
                .setRequired(false)),

    async execute(interaction) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const simulatorId = interaction.options.getString('id')?.trim();
        let tournament;

        if (simulatorId) {
            tournament = await getTournamentById(simulatorId);
        } else {
            const allTs = await getAllTournaments();
            tournament = allTs.find(t =>
                t.channel_id === interaction.channelId ||
                t.channelId === interaction.channelId ||
                (t.category_id && t.category_id === interaction.channel?.parentId) ||
                (t.categoryId && t.categoryId === interaction.channel?.parentId)
            );
        }

        if (!tournament) {
            return interaction.editReply({
                embeds: [createErrorEmbed('Simulador não encontrado.', interaction.client)]
            });
        }

        const creatorId = tournament.creator_id || tournament.creatorId;
        const authorized = interaction.user.id === creatorId || await isOwnerOrAuthorized(interaction.user.id);
        if (!authorized) {
            return interaction.editReply({
                embeds: [createErrorEmbed('Apenas o criador do simulador ou o dono do bot pode desbugá-lo.', interaction.client)]
            });
        }

        try {
            cancelSimulatorTimeout(tournament.id);
            await cleanupTournamentChannels(interaction.guild, tournament, 'Simulador desbugado');
            await deleteTournament(tournament.id);

            await interaction.editReply({
                embeds: [createSuccessEmbed(`Simulador \`${tournament.id}\` desbugado e limpo com sucesso!`, interaction.client)]
            });
        } catch (error) {
            console.error('Erro ao desbugar simulador:', error);
            await interaction.editReply({
                embeds: [createErrorEmbed('Erro ao desbugar simulador.', interaction.client)]
            });
        }
    }
};
