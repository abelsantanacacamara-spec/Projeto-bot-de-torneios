const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { getTournamentById, updateTournament, getRunningTournamentByGuild, isOwnerOrAuthorized } = require('../utils/database');
const { createErrorEmbed, createBlueEmbed } = require('../utils/embeds');
const { getEmojis } = require('../utils/emojis');
const { updateSimulatorPanel } = require('../systems/tournament/manager');
const { getGuildLanguage } = require('../utils/lang');
const { t } = require('../utils/i18n');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('alterar-jogador')
        .setDescription('Substitui um jogador por outro em um torneio em andamento')
        .addUserOption(option =>
            option.setName('jogador_sair')
                .setDescription('Jogador que será removido do torneio')
                .setRequired(true))
        .addUserOption(option =>
            option.setName('jogador_entrar')
                .setDescription('Jogador que entrará no lugar')
                .setRequired(true))
        .addStringOption(option =>
            option.setName('torneio_id')
                .setDescription('ID do torneio (opcional - usa o torneio ativo do servidor)')
                .setRequired(false)),
    
    async execute(interaction) {
        const lang = await getGuildLanguage(interaction.guildId);
        const emojis = getEmojis(interaction.client);
        const jogadorSair = interaction.options.getUser('jogador_sair');
        const jogadorEntrar = interaction.options.getUser('jogador_entrar');
        const torneioId = interaction.options.getString('torneio_id');

        if (jogadorSair.id === jogadorEntrar.id) {
            return interaction.reply({
                embeds: [createErrorEmbed(`${emojis.negative} ${t(lang, 'different_players_required')}`)],
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply();

        try {
            let simulator = null;

            if (torneioId) {
                simulator = await getTournamentById(torneioId);
            } else {
                simulator = await getRunningTournamentByGuild(interaction.guildId);
            }

            if (!simulator) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} ${t(lang, 'no_running_tournament')}`)]
                });
            }

            const isAuthorized = interaction.user.id === simulator.creator_id || await isOwnerOrAuthorized(interaction.user.id);
            if (!isAuthorized) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} ${t(lang, 'only_creator_alter')}`)]
                });
            }

            if (!simulator.players.includes(jogadorSair.id)) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} ${t(lang, 'player_not_in_tournament', { player: jogadorSair.toString() })}`)]
                });
            }

            if (simulator.players.includes(jogadorEntrar.id)) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} ${t(lang, 'substitute_already_in_tournament', { player: jogadorEntrar.toString() })}`)]
                });
            }

            const bracketData = simulator.bracket_data;
            if (!bracketData || !bracketData.matches) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} ${t(lang, 'no_bracket_generated')}`)]
                });
            }

            let substituicaoFeita = false;
            let matchEncontrada = null;
            let timeEncontrado = null;

            for (const match of bracketData.matches) {
                if (match.status === 'completed') continue;

                const indexTeam1 = Array.isArray(match.team1) ? match.team1.indexOf(jogadorSair.id) : -1;
                if (indexTeam1 !== -1) {
                    match.team1[indexTeam1] = jogadorEntrar.id;
                    substituicaoFeita = true;
                    matchEncontrada = match;
                    timeEncontrado = 'Time 1';
                    break;
                }

                const indexTeam2 = Array.isArray(match.team2) ? match.team2.indexOf(jogadorSair.id) : -1;
                if (indexTeam2 !== -1) {
                    match.team2[indexTeam2] = jogadorEntrar.id;
                    substituicaoFeita = true;
                    matchEncontrada = match;
                    timeEncontrado = 'Time 2';
                    break;
                }
            }

            if (!substituicaoFeita) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} ${t(lang, 'player_not_in_pending_matches', { player: jogadorSair.toString() })}`)]
                });
            }

            const newPlayers = simulator.players.map(id => id === jogadorSair.id ? jogadorEntrar.id : id);

            let teamsData = simulator.teams_data || {};
            if (simulator.team_selection === 'manual' && teamsData) {
                for (const teamKey of Object.keys(teamsData)) {
                    const index = teamsData[teamKey].indexOf(jogadorSair.id);
                    if (index !== -1) {
                        teamsData[teamKey][index] = jogadorEntrar.id;
                    }
                }
            }

            await updateTournament(simulator.id, {
                players: newPlayers,
                bracket_data: bracketData,
                teams_data: teamsData
            });

            const matchChannelId = matchEncontrada ? (matchEncontrada.channelId || matchEncontrada.channel_id) : null;
            if (matchChannelId) {
                try {
                    const matchChannel = interaction.guild.channels.cache.get(matchChannelId);
                    if (matchChannel) {
                        await matchChannel.permissionOverwrites.delete(jogadorSair.id).catch(() => {});

                        await matchChannel.permissionOverwrites.edit(jogadorEntrar.id, {
                            ViewChannel: true,
                            SendMessages: true
                        });

                        await matchChannel.send({
                            embeds: [createBlueEmbed({
                                title: `${emojis.alerta} ${t(lang, 'player_substitution_title')}`,
                                description: t(lang, 'player_substitution_desc', { removed: jogadorSair.toString(), added: jogadorEntrar.toString() }),
                                timestamp: true
                            })]
                        });

                        const messages = await matchChannel.messages.fetch({ limit: 20 });
                        const matchMessage = messages.find(m =>
                            m.author.bot &&
                            m.embeds.length > 0 &&
                            (m.embeds[0].title?.toLowerCase().includes('partida') || m.embeds[0].title?.toLowerCase().includes('match')) &&
                            m.components.length > 0
                        );

                        if (matchMessage) {
                            const team1Mentions = matchEncontrada.team1.map(id => `<@${id}>`).join(', ');
                            const team2Mentions = matchEncontrada.team2.map(id => `<@${id}>`).join(', ');

                            const updatedMatchEmbed = createBlueEmbed({
                                title: `${emojis.raiopixel} ${t(lang, 'match_title')}`,
                                fields: [
                                    { name: t(lang, 'match_team1'), value: team1Mentions, inline: true },
                                    { name: t(lang, 'match_vs'), value: emojis.raiopixel, inline: true },
                                    { name: t(lang, 'match_team2'), value: team2Mentions, inline: true }
                                ],
                                description: t(lang, 'match_description'),
                                timestamp: true
                            });

                            await matchMessage.edit({
                                embeds: [updatedMatchEmbed],
                                components: matchMessage.components
                            });
                        }
                    }
                } catch (error) {
                    console.error('Erro ao atualizar canal da partida:', error);
                }
            }

            await updateSimulatorPanel(interaction.client, simulator.id);

            const roundName = getRoundName(matchEncontrada.round, bracketData.totalRounds);

            await interaction.editReply({
                embeds: [createBlueEmbed({
                    title: `${emojis.positive} ${t(lang, 'player_substituted_title')}`,
                    description: t(lang, 'player_substituted_desc', { removed: jogadorSair.toString(), added: jogadorEntrar.toString(), match: `${roundName} - ${matchEncontrada.id}`, team: timeEncontrado }),
                    footer: { text: t(lang, 'tournament_footer', { game: simulator.jogo, mode: simulator.mode }) },
                    timestamp: true
                })]
            });

        } catch (error) {
            console.error('Erro ao alterar jogador:', error);
            await interaction.editReply({
                embeds: [createErrorEmbed(`${emojis.negative} ${t(lang, 'error_substitute_player')}`)]
            });
        }
    }
};

function getRoundName(round, totalRounds) {
    if (round === totalRounds) return 'Final';
    if (round === totalRounds - 1) return 'Semifinal';
    if (round === totalRounds - 2) return 'Quartas de Final';
    if (round === totalRounds - 3) return 'Oitavas de Final';
    return `Rodada ${round}`;
}
