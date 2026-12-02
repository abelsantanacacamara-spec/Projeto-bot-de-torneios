const { createBlueEmbed, createErrorEmbed } = require('../utils/embeds');
const {
    getTournamentById,
    updateTournament,
    deleteTournament,
    isUserBanned,
    isUserBannedInGuild,
    isOwnerOrAuthorized,
    updateRankGlobal,
    updateRankLocal,
    recordMatchResult,
    getLiveRankPanels,
    removeLiveRankPanel,
    getRankGlobal,
    getRankLocal
} = require('../utils/database');
const {
    updateSimulatorPanel,
    startTournament,
    cancelSimulatorTimeout,
    cleanupTournamentChannels,
    createMatchChannel
} = require('../systems/tournament/manager');
const { advanceWinner, getRoundName } = require('../systems/tournament/bracket');
const { getEmojis } = require('../utils/emojis');
const { MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits } = require('discord.js');
const { getGuildLanguage } = require('../utils/lang');
const { t } = require('../utils/i18n');

// Locks em memória por simulador e por partida para evitar cliques duplicados / race conditions
const simulatorLocks = new Map();
const processingMatches = new Set();

// Armazenamento temporário para dados do comando sair-em-massa
const massLeaveData = new Map();

function withSimulatorLock(simulatorId, fn) {
    const prev = simulatorLocks.get(simulatorId) || Promise.resolve();
    const next = prev.then(fn, fn);
    const cleanup = next.finally(() => {
        if (simulatorLocks.get(simulatorId) === cleanup) {
            simulatorLocks.delete(simulatorId);
        }
    });
    simulatorLocks.set(simulatorId, cleanup);
    return next;
}

/**
 * Desabilita os botões de uma mensagem de partida após resultado registrado
 */
async function disableMatchMessageButtons(channel, messageId, fallbackMessage = null) {
    try {
        let msg = fallbackMessage;
        if (channel && messageId) {
            msg = await channel.messages.fetch(messageId).catch(() => fallbackMessage);
        }
        if (!msg || !msg.components || msg.components.length === 0) return;

        const disabledRows = msg.components.map(row => {
            const newRow = new ActionRowBuilder();
            row.components.forEach(comp => {
                if (comp.type === 2) { // Button
                    newRow.addComponents(ButtonBuilder.from(comp).setDisabled(true));
                }
            });
            return newRow;
        }).filter(row => row.components.length > 0);

        if (disabledRows.length > 0) {
            await msg.edit({ components: disabledRows }).catch(() => {});
        }
    } catch (err) {
        console.error('Erro ao desabilitar botões da partida:', err.message);
    }
}

/**
 * Envia uma mensagem de aviso em um canal acessível do servidor antes do bot sair
 */
async function notifyGuildBeforeLeaving(guild, embedOrText) {
    if (!guild) return false;
    try {
        const me = guild.members.me || await guild.members.fetch(guild.client.user.id).catch(() => null);
        if (!me) return false;

        const isSendable = (ch) =>
            ch &&
            ch.type === ChannelType.GuildText &&
            ch.permissionsFor(me)?.has(PermissionFlagsBits.ViewChannel) &&
            ch.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages);

        let targetChannel = isSendable(guild.systemChannel) ? guild.systemChannel : null;
        if (!targetChannel) {
            targetChannel = guild.channels.cache.find(isSendable) || null;
        }
        if (!targetChannel) {
            const fetched = await guild.channels.fetch().catch(() => null);
            if (fetched) {
                targetChannel = fetched.find(isSendable) || null;
            }
        }
        if (!targetChannel) return false;

        const payload = typeof embedOrText === 'string'
            ? { content: embedOrText }
            : { embeds: [embedOrText] };

        await Promise.race([
            targetChannel.send(payload),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout ao enviar aviso')), 4000))
        ]);
        return true;
    } catch (err) {
        return false;
    }
}

async function handleButton(interaction) {
    const lang = await getGuildLanguage(interaction.guildId);
    const customId = interaction.customId;

    // Verificar se é um painel antigo (sem versão)
    if (customId.startsWith('simu_') && !customId.includes('_v2_')) {
        const emojis = getEmojis(interaction.client);
        return interaction.reply({
            embeds: [createErrorEmbed(
                `${emojis.negative} ${t(lang, 'old_panel_warning', { alerta: emojis.alerta })}\n\n${t(lang, 'old_panel_solution')}`,
                interaction.client
            )],
            flags: MessageFlags.Ephemeral
        });
    }

    if (interaction.isStringSelectMenu()) {
        if (customId.startsWith('team_select_v2_')) {
            await handleTeamSelect(interaction);
        }
        return;
    }

    if (customId.startsWith('simu_join_v2_')) {
        await handleJoin(interaction);
    } else if (customId.startsWith('simu_leave_v2_')) {
        await handleLeave(interaction);
    } else if (customId.startsWith('simu_cancel_v2_')) {
        await handleCancel(interaction);
    } else if (customId.startsWith('simu_start_v2_')) {
        await handleStart(interaction);
    } else if (customId.startsWith('team_join_v2_')) {
        await handleTeamJoin(interaction);
    } else if (customId === 'confirm_leave') {
        await handleMassLeaveConfirm(interaction);
    } else if (customId === 'cancel_leave') {
        await handleMassLeaveCancel(interaction);
    } else if (customId.startsWith('match_win1_')) {
        await handleMatchWin(interaction, 1);
    } else if (customId.startsWith('match_win2_')) {
        await handleMatchWin(interaction, 2);
    } else if (customId.startsWith('match_wo_')) {
        await handleWalkover(interaction);
    } else if (customId.startsWith('wo_team1_')) {
        await handleWalkoverSelection(interaction, 1);
    } else if (customId.startsWith('wo_team2_')) {
        await handleWalkoverSelection(interaction, 2);
    } else if (customId.startsWith('wo_cancel_')) {
        const emojis = getEmojis(interaction.client);
        await interaction.update({
            embeds: [createBlueEmbed({
                description: `${emojis.negative} W.O. cancelado.`,
                timestamp: true
            })],
            components: []
        });
    }
}

async function handleTeamSelect(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const lang = await getGuildLanguage(interaction.guildId);
    const customId = interaction.customId;
    const withoutPrefix = customId.replace('team_select_v2_', '');
    const lastUnderscoreIndex = withoutPrefix.lastIndexOf('_');
    const simulatorId = (lastUnderscoreIndex > 0 && /^\d+$/.test(withoutPrefix.substring(lastUnderscoreIndex + 1)))
        ? withoutPrefix.substring(0, lastUnderscoreIndex)
        : withoutPrefix;
    const selectedTeamNumber = parseInt(interaction.values[0].replace('time', ''), 10);

    const playerId = interaction.user.id;
    const emojis = getEmojis(interaction.client);

    if (await isUserBanned(playerId)) {
        return interaction.editReply({
            embeds: [createBlueEmbed({
                title: `${emojis.negative} ${t(lang, 'banned_global_title')}`,
                description: t(lang, 'banned_global_desc'),
                timestamp: true
            })]
        });
    }

    if (await isUserBannedInGuild(playerId, interaction.guildId)) {
        return interaction.editReply({
            embeds: [createErrorEmbed(t(lang, 'banned_local'), interaction.client)]
        });
    }

    await withSimulatorLock(simulatorId, async () => {
        const simulator = await getTournamentById(simulatorId);

        if (!simulator || simulator.state !== 'open') {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'simul_closed'), interaction.client)]
            });
        }

        const currentPlayers = simulator.players || [];
        const teamsData = simulator.teams_data || {};
        const playersPerTeam = simulator.players_per_team || parseInt((simulator.mode || '1v1').charAt(0), 10);

        let currentTeam = null;
        for (const [teamKey, players] of Object.entries(teamsData)) {
            if (Array.isArray(players) && players.includes(playerId)) {
                currentTeam = teamKey;
                break;
            }
        }

        if (!currentTeam && currentPlayers.length >= simulator.max_players) {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'join_full'), interaction.client)]
            });
        }

        if (currentTeam === `time${selectedTeamNumber}`) {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'team_same'), interaction.client)]
            });
        }

        if (!Array.isArray(teamsData[`time${selectedTeamNumber}`])) {
            teamsData[`time${selectedTeamNumber}`] = [];
        }

        const targetTeam = teamsData[`time${selectedTeamNumber}`];
        if (targetTeam.length >= playersPerTeam) {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'team_full'), interaction.client)]
            });
        }

        if (currentTeam) {
            teamsData[currentTeam] = teamsData[currentTeam].filter(id => id !== playerId);
        }

        teamsData[`time${selectedTeamNumber}`].push(playerId);

        const newPlayers = [];
        for (const teamPlayers of Object.values(teamsData)) {
            if (!Array.isArray(teamPlayers)) continue;
            for (const pid of teamPlayers) {
                if (!newPlayers.includes(pid)) {
                    newPlayers.push(pid);
                }
            }
        }

        await updateTournament(simulatorId, {
            teams_data: teamsData,
            players: newPlayers
        });

        const actionText = currentTeam
            ? t(lang, 'switch_team', { team: selectedTeamNumber })
            : t(lang, 'join_team', { team: selectedTeamNumber });

        await interaction.editReply({
            embeds: [createBlueEmbed({
                description: `${emojis.positive} ${actionText}`,
                timestamp: true
            })]
        });

        await updateSimulatorPanel(interaction.client, simulatorId);
    });
}

async function handleTeamJoin(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const parts = interaction.customId.split('_');
    let simulatorId, teamNumber;
    if (parts[2] === 'v2') {
        simulatorId = parts.slice(3, parts.length - 1).join('_');
        teamNumber = parseInt(parts[parts.length - 1], 10);
    } else {
        simulatorId = parts.slice(2, parts.length - 1).join('_');
        teamNumber = parseInt(parts[parts.length - 1], 10);
    }

    const lang = await getGuildLanguage(interaction.guildId);
    const playerId = interaction.user.id;
    const emojis = getEmojis(interaction.client);

    if (await isUserBanned(playerId)) {
        return interaction.editReply({
            embeds: [createBlueEmbed({
                title: `${emojis.negative} ${t(lang, 'banned_global_title')}`,
                description: t(lang, 'banned_global_desc'),
                timestamp: true
            })]
        });
    }

    if (await isUserBannedInGuild(playerId, interaction.guildId)) {
        return interaction.editReply({
            embeds: [createErrorEmbed(t(lang, 'banned_local'), interaction.client)]
        });
    }

    await withSimulatorLock(simulatorId, async () => {
        const simulator = await getTournamentById(simulatorId);

        if (!simulator || simulator.state !== 'open') {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'simul_closed'), interaction.client)]
            });
        }

        const playersPerTeam = simulator.players_per_team || parseInt((simulator.mode || '1v1').charAt(0), 10);
        const teamsData = simulator.teams_data || {};
        if (!Array.isArray(teamsData[`time${teamNumber}`])) {
            teamsData[`time${teamNumber}`] = [];
        }
        const targetTeam = teamsData[`time${teamNumber}`];

        if (targetTeam.length >= playersPerTeam) {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'team_full'), interaction.client)]
            });
        }

        let currentTeam = null;
        for (const [teamKey, teamPlayers] of Object.entries(teamsData)) {
            if (!Array.isArray(teamPlayers)) continue;
            const playerIndex = teamPlayers.indexOf(playerId);
            if (playerIndex !== -1) {
                currentTeam = teamKey;
                teamPlayers.splice(playerIndex, 1);
                break;
            }
        }

        teamsData[`time${teamNumber}`].push(playerId);

        const newPlayers = [];
        for (const teamPlayers of Object.values(teamsData)) {
            if (!Array.isArray(teamPlayers)) continue;
            for (const pid of teamPlayers) {
                if (!newPlayers.includes(pid)) {
                    newPlayers.push(pid);
                }
            }
        }

        await updateTournament(simulatorId, {
            teams_data: teamsData,
            players: newPlayers
        });

        const actionText = currentTeam
            ? t(lang, 'switch_team', { team: teamNumber })
            : t(lang, 'join_team', { team: teamNumber });

        await interaction.editReply({
            embeds: [createBlueEmbed({
                description: `${emojis.positive} ${actionText}`,
                timestamp: true
            })]
        });

        await updateSimulatorPanel(interaction.client, simulatorId);
    });
}

async function handleJoin(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const lang = await getGuildLanguage(interaction.guildId);
    const simulatorId = interaction.customId.replace('simu_join_v2_', '');
    const playerId = interaction.user.id;
    const emojis = getEmojis(interaction.client);

    if (await isUserBanned(playerId)) {
        return interaction.editReply({
            embeds: [createBlueEmbed({
                title: `${emojis.negative} ${t(lang, 'banned_global_title')}`,
                description: t(lang, 'banned_global_desc'),
                timestamp: true
            })]
        });
    }

    if (await isUserBannedInGuild(playerId, interaction.guildId)) {
        return interaction.editReply({
            embeds: [createErrorEmbed(t(lang, 'banned_local'), interaction.client)]
        });
    }

    await withSimulatorLock(simulatorId, async () => {
        const simulator = await getTournamentById(simulatorId);

        if (!simulator || simulator.state !== 'open') {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'simul_closed'), interaction.client)]
            });
        }

        const currentPlayers = simulator.players || [];
        if (currentPlayers.includes(playerId)) {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'join_already'), interaction.client)]
            });
        }

        if (currentPlayers.length >= simulator.max_players) {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'join_full'), interaction.client)]
            });
        }

        const newPlayers = [...currentPlayers, playerId];
        await updateTournament(simulatorId, { players: newPlayers });

        await interaction.editReply({
            embeds: [createBlueEmbed({
                description: `${emojis.positive} ${t(lang, 'join_success')}`,
                timestamp: true
            })]
        });

        await updateSimulatorPanel(interaction.client, simulatorId);
    });
}

async function handleLeave(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const lang = await getGuildLanguage(interaction.guildId);
    const simulatorId = interaction.customId.replace('simu_leave_v2_', '');
    const emojis = getEmojis(interaction.client);

    await withSimulatorLock(simulatorId, async () => {
        const simulator = await getTournamentById(simulatorId);

        if (!simulator || simulator.state !== 'open') {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'simul_closed'), interaction.client)]
            });
        }

        if (!simulator.players.includes(interaction.user.id)) {
            return interaction.editReply({
                embeds: [createErrorEmbed(t(lang, 'leave_not_in'), interaction.client)]
            });
        }

        const newPlayers = simulator.players.filter(id => id !== interaction.user.id);
        const teamsData = simulator.teams_data || {};

        if (simulator.team_selection === 'manual') {
            for (const teamKey of Object.keys(teamsData)) {
                if (Array.isArray(teamsData[teamKey])) {
                    teamsData[teamKey] = teamsData[teamKey].filter(id => id !== interaction.user.id);
                }
            }
        }

        await updateTournament(simulatorId, {
            players: newPlayers,
            teams_data: teamsData
        });

        await interaction.editReply({
            embeds: [createBlueEmbed({
                description: `${emojis.negative} ${t(lang, 'leave_success')}`,
                timestamp: true
            })]
        });

        await updateSimulatorPanel(interaction.client, simulatorId);
    });
}

async function handleCancel(interaction) {
    const emojis = getEmojis(interaction.client);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const simulatorId = interaction.customId.replace('simu_cancel_v2_', '');

    await withSimulatorLock(simulatorId, async () => {
        const simulator = await getTournamentById(simulatorId);

        if (!simulator) {
            return interaction.editReply({
                embeds: [createErrorEmbed('Simulador não encontrado.', interaction.client)]
            });
        }

        const isAuthorized = interaction.user.id === simulator.creator_id || await isOwnerOrAuthorized(interaction.user.id);
        if (!isAuthorized) {
            return interaction.editReply({
                embeds: [createErrorEmbed('Apenas o criador pode cancelar o simulador.', interaction.client)]
            });
        }

        cancelSimulatorTimeout(simulatorId);
        await updateTournament(simulatorId, { state: 'cancelled' });

        await interaction.editReply({
            embeds: [createBlueEmbed({
                description: `${emojis.alerta} Cancelando simulador...`,
                timestamp: true
            })]
        });

        try {
            const mainChannel = interaction.guild.channels.cache.get(simulator.channel_id);
            if (mainChannel && simulator.panel_message_id) {
                try {
                    const panelMessage = await mainChannel.messages.fetch(simulator.panel_message_id).catch(() => null);
                    if (panelMessage) {
                        await panelMessage.edit({
                            embeds: [createBlueEmbed({
                                title: `${emojis.fogo} Simulador ${simulator.mode} – ${simulator.jogo}`,
                                description: `${emojis.raiopixel} **Jogo:** ${simulator.jogo}\n${emojis.pergaminhopixel} **Versão:** ${simulator.versao}\n${emojis.trofeupixel} **Modo:** ${simulator.mode}\n${emojis.presentepixel} **Prêmio:** ${simulator.prize}\n\n${emojis.negative} **Este simulador foi cancelado**`,
                                footer: { text: `${emojis.negative} Simulador cancelado` },
                                timestamp: true
                            })],
                            components: []
                        });
                    }
                } catch (err) {
                    console.error('Erro ao atualizar painel:', err);
                }
            }

            await interaction.editReply({
                embeds: [createBlueEmbed({
                    description: `${emojis.negative} Simulador cancelado com sucesso.`,
                    timestamp: true
                })]
            });

            setTimeout(async () => {
                try {
                    await cleanupTournamentChannels(interaction.guild, simulator, 'Simulador cancelado');
                    await deleteTournament(simulatorId);
                } catch (error) {
                    console.error('Erro ao deletar canais:', error);
                }
            }, 3000);
        } catch (error) {
            console.error('Erro ao cancelar simulador:', error);
            await interaction.editReply({
                embeds: [createErrorEmbed('Erro ao cancelar simulador.', interaction.client)]
            });
        }
    });
}

async function handleStart(interaction) {
    const emojis = getEmojis(interaction.client);
    const simulatorId = interaction.customId.replace('simu_start_v2_', '');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    await withSimulatorLock(simulatorId, async () => {
        const simulator = await getTournamentById(simulatorId);
        if (!simulator) {
            return interaction.editReply({
                embeds: [createErrorEmbed('Simulador não encontrado.', interaction.client)]
            });
        }

        const isAuthorized = interaction.user.id === simulator.creator_id || await isOwnerOrAuthorized(interaction.user.id);
        if (!isAuthorized) {
            return interaction.editReply({
                embeds: [createErrorEmbed('Apenas o criador pode iniciar o simulador.', interaction.client)]
            });
        }

        if (simulator.state !== 'open') {
            return interaction.editReply({
                embeds: [createErrorEmbed('Este simulador não está mais aberto.', interaction.client)]
            });
        }

        if (simulator.players.length < simulator.max_players) {
            return interaction.editReply({
                embeds: [createErrorEmbed('O simulador ainda não está lotado.', interaction.client)]
            });
        }

        await interaction.editReply({
            embeds: [createBlueEmbed({
                description: `${emojis.alerta} Iniciando simulador...`,
                timestamp: true
            })]
        });

        await startTournament(interaction.client, simulatorId);
    });
}

function parseMatchCustomId(customId, prefix) {
    const rest = customId.slice(prefix.length);
    const lastIdx = rest.lastIndexOf('_');
    if (lastIdx === -1) return { simulatorId: rest, matchId: null };
    return {
        simulatorId: rest.slice(0, lastIdx),
        matchId: rest.slice(lastIdx + 1)
    };
}

async function handleMatchWin(interaction, winnerTeamNum) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const emojis = getEmojis(interaction.client);
    const prefix = winnerTeamNum === 1 ? 'match_win1_' : 'match_win2_';
    const { simulatorId, matchId } = parseMatchCustomId(interaction.customId, prefix);
    const lockKey = `${simulatorId}:${matchId}`;

    if (processingMatches.has(lockKey)) {
        return interaction.editReply({
            embeds: [createErrorEmbed('⏳ Esta partida já está sendo processada. Aguarde...', interaction.client)]
        });
    }

    processingMatches.add(lockKey);
    try {
        await withSimulatorLock(simulatorId, async () => {
            const simulator = await getTournamentById(simulatorId);
            if (!simulator) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Simulador não encontrado.', interaction.client)]
                });
            }

            const isAuthorized = interaction.user.id === simulator.creator_id || await isOwnerOrAuthorized(interaction.user.id);
            if (!isAuthorized) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Apenas o criador pode declarar vencedor.', interaction.client)]
                });
            }

            if (simulator.state !== 'running') {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Este torneio já foi finalizado ou cancelado.', interaction.client)]
                });
            }

            if (!simulator.bracket_data || !simulator.bracket_data.matches) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Dados do torneio não encontrados.', interaction.client)]
                });
            }

            const match = simulator.bracket_data.matches.find(m => m.id === matchId);
            if (!match) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Partida não encontrada.', interaction.client)]
                });
            }

            if (match.status === 'completed') {
                await disableMatchMessageButtons(interaction.channel, match.messageId, interaction.message);
                return interaction.editReply({
                    embeds: [createErrorEmbed('⚠️ O resultado desta partida já foi registrado!', interaction.client)]
                });
            }

            const winnerTeam = winnerTeamNum === 1 ? match.team1 : match.team2;
            if (!winnerTeam || !Array.isArray(winnerTeam)) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Time inválido.', interaction.client)]
                });
            }

            const result = advanceWinner(simulator.bracket_data, matchId, winnerTeam);
            if (result.alreadyCompleted) {
                await disableMatchMessageButtons(interaction.channel, match.messageId, interaction.message);
                return interaction.editReply({
                    embeds: [createErrorEmbed('⚠️ O resultado desta partida já foi registrado!', interaction.client)]
                });
            }

            await updateTournament(simulator.id, { bracket_data: result.bracketData });
            simulator.bracket_data = result.bracketData;

            await disableMatchMessageButtons(interaction.channel, match.messageId, interaction.message);

            const winnerMentions = winnerTeam.map(id => `<@${id}>`).join(', ');
            await interaction.editReply({
                embeds: [createBlueEmbed({
                    description: `${emojis.positive} Vencedor registrado: ${winnerMentions}`,
                    timestamp: true
                })]
            });

            await checkRoundComplete(interaction, simulator, result);
        });
    } finally {
        processingMatches.delete(lockKey);
    }
}

async function handleWalkover(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const emojis = getEmojis(interaction.client);
    const { simulatorId, matchId } = parseMatchCustomId(interaction.customId, 'match_wo_');

    const simulator = await getTournamentById(simulatorId);
    if (!simulator) {
        return interaction.editReply({
            embeds: [createErrorEmbed('Simulador não encontrado.', interaction.client)]
        });
    }

    const isAuthorized = interaction.user.id === simulator.creator_id || await isOwnerOrAuthorized(interaction.user.id);
    if (!isAuthorized) {
        return interaction.editReply({
            embeds: [createErrorEmbed('Apenas o criador pode declarar W.O.', interaction.client)]
        });
    }

    if (simulator.state !== 'running') {
        return interaction.editReply({
            embeds: [createErrorEmbed('Este torneio já foi finalizado ou cancelado.', interaction.client)]
        });
    }

    if (!simulator.bracket_data || !simulator.bracket_data.matches) {
        return interaction.editReply({
            embeds: [createErrorEmbed('Dados do torneio não encontrados.', interaction.client)]
        });
    }

    const match = simulator.bracket_data.matches.find(m => m.id === matchId);
    if (!match || !match.team1 || !match.team2) {
        return interaction.editReply({
            embeds: [createErrorEmbed('Partida não encontrada ou times inválidos.', interaction.client)]
        });
    }

    if (match.status === 'completed') {
        await disableMatchMessageButtons(interaction.channel, match.messageId, interaction.message);
        return interaction.editReply({
            embeds: [createErrorEmbed('⚠️ O resultado desta partida já foi registrado!', interaction.client)]
        });
    }

    const team1Mentions = match.team1.map(id => `<@${id}>`).join(', ');
    const team2Mentions = match.team2.map(id => `<@${id}>`).join(', ');

    const woButtons = new ActionRowBuilder()
        .addComponents(
            new ButtonBuilder()
                .setCustomId(`wo_team1_${simulatorId}_${matchId}`)
                .setLabel('Time 1 venceu')
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId(`wo_team2_${simulatorId}_${matchId}`)
                .setLabel('Time 2 venceu')
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId(`wo_cancel_${simulatorId}_${matchId}`)
                .setLabel('Cancelar')
                .setStyle(ButtonStyle.Secondary)
        );

    await interaction.editReply({
        embeds: [createBlueEmbed({
            title: `${emojis.alerta} Declarar W.O.`,
            description: `**Time 1:** ${team1Mentions}\n**Time 2:** ${team2Mentions}\n\n**Quem VENCEU pelo W.O.?**\n(O adversário sumiu/não compareceu)`,
            timestamp: true
        })],
        components: [woButtons]
    });
}

async function handleWalkoverSelection(interaction, winnerTeamNum) {
    // Usar deferUpdate para depois editar a própria mensagem efêmera com editReply
    await interaction.deferUpdate();

    const emojis = getEmojis(interaction.client);
    const prefix = winnerTeamNum === 1 ? 'wo_team1_' : 'wo_team2_';
    const { simulatorId, matchId } = parseMatchCustomId(interaction.customId, prefix);
    const lockKey = `${simulatorId}:${matchId}`;

    if (processingMatches.has(lockKey)) {
        return interaction.editReply({
            embeds: [createErrorEmbed('⏳ Esta partida já está sendo processada. Aguarde...', interaction.client)],
            components: []
        });
    }

    processingMatches.add(lockKey);
    try {
        await withSimulatorLock(simulatorId, async () => {
            const simulator = await getTournamentById(simulatorId);
            if (!simulator) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Simulador não encontrado.', interaction.client)],
                    components: []
                });
            }

            const isAuthorized = interaction.user.id === simulator.creator_id || await isOwnerOrAuthorized(interaction.user.id);
            if (!isAuthorized) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Apenas o criador pode declarar W.O.', interaction.client)],
                    components: []
                });
            }

            if (simulator.state !== 'running') {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Este torneio já foi finalizado ou cancelado.', interaction.client)],
                    components: []
                });
            }

            if (!simulator.bracket_data || !simulator.bracket_data.matches) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Dados do torneio não encontrados.', interaction.client)],
                    components: []
                });
            }

            const match = simulator.bracket_data.matches.find(m => m.id === matchId);
            if (!match || !match.team1 || !match.team2) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Partida não encontrada ou times inválidos.', interaction.client)],
                    components: []
                });
            }

            if (match.status === 'completed') {
                const matchCh = interaction.guild.channels.cache.get(match.channelId) || interaction.channel;
                await disableMatchMessageButtons(matchCh, match.messageId);
                return interaction.editReply({
                    embeds: [createErrorEmbed('⚠️ O resultado desta partida já foi registrado!', interaction.client)],
                    components: []
                });
            }

            const winnerTeam = winnerTeamNum === 1 ? match.team1 : match.team2;
            const loserTeam = winnerTeamNum === 1 ? match.team2 : match.team1;

            if (!winnerTeam || !loserTeam || !Array.isArray(winnerTeam) || !Array.isArray(loserTeam)) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('Time inválido.', interaction.client)],
                    components: []
                });
            }

            const loserMentions = loserTeam.map(id => `<@${id}>`).join(', ');
            const winnerMentions = winnerTeam.map(id => `<@${id}>`).join(', ');

            const result = advanceWinner(simulator.bracket_data, matchId, winnerTeam);
            if (result.alreadyCompleted) {
                return interaction.editReply({
                    embeds: [createErrorEmbed('⚠️ O resultado desta partida já foi registrado!', interaction.client)],
                    components: []
                });
            }

            await updateTournament(simulator.id, { bracket_data: result.bracketData });
            simulator.bracket_data = result.bracketData;

            const matchCh = interaction.guild.channels.cache.get(match.channelId) || interaction.channel;
            await disableMatchMessageButtons(matchCh, match.messageId);

            await interaction.editReply({
                embeds: [createBlueEmbed({
                    title: `${emojis.positive} W.O. Registrado`,
                    description: `**Vencedor:** ${winnerMentions}\n**Não compareceu:** ${loserMentions}`,
                    timestamp: true
                })],
                components: []
            });

            await checkRoundComplete(interaction, simulator, result);
        });
    } finally {
        processingMatches.delete(lockKey);
    }
}

async function checkRoundComplete(interaction, simulator, result) {
    if (result.isFinal) {
        await handleChampion(interaction, simulator, result.champion, result.bracketData);
        return;
    }

    const updatedSimulator = await getTournamentById(simulator.id);
    if (!updatedSimulator) return;

    const bracketData = updatedSimulator.bracket_data;
    if (!bracketData || !Array.isArray(bracketData.matches)) return;

    const pendingMatches = bracketData.matches.filter(m => m.status !== 'completed');
    if (pendingMatches.length === 0) return;

    if (result.isNewRound) {
        const nextRound = result.nextMatch ? result.nextMatch.round : null;
        await deleteRoundChannels(interaction, updatedSimulator, nextRound);

        if (result.nextMatch) {
            await createNextRoundChannels(interaction, updatedSimulator, result.nextMatch.round, bracketData);
        }
    }
}

async function deleteRoundChannels(interaction, simulator, nextRound = null) {
    try {
        const guild = interaction.guild;
        if (!guild) return;

        const { cleanupChannelState } = require('../systems/kaori/assistant');
        const categoryId = simulator.category_id || simulator.categoryId;
        const bracketData = simulator.bracket_data || simulator.bracketData;

        const channelIdsToDelete = new Set();

        if (bracketData && Array.isArray(bracketData.matches)) {
            for (const match of bracketData.matches) {
                if (match.status === 'completed' && match.channelId && (nextRound === null || match.round < nextRound)) {
                    channelIdsToDelete.add(match.channelId);
                }
            }
        }

        // Fallback por nome apenas se não encontrou pelo bracket
        if (channelIdsToDelete.size === 0 && categoryId) {
            const fetchedChannels = await guild.channels.fetch().catch(() => guild.channels.cache);
            for (const [, ch] of fetchedChannels) {
                if (ch && ch.parentId === categoryId) {
                    const lower = ch.name.toLowerCase();
                    if (
                        lower.includes('rodada') ||
                        lower.includes('round') ||
                        lower.includes('ronda') ||
                        lower.includes('oitavas') ||
                        lower.includes('quartas') ||
                        lower.includes('semifinal') ||
                        lower.includes('final') ||
                        lower.includes('轮')
                    ) {
                        channelIdsToDelete.add(ch.id);
                    }
                }
            }
        }

        let deletedCount = 0;
        for (const chId of channelIdsToDelete) {
            cleanupChannelState(chId);
            try {
                const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
                if (ch) {
                    await ch.delete('Rodada finalizada');
                    deletedCount++;
                }
            } catch (err) {
                if (err.code !== 10003) {
                    console.error('Erro ao deletar canal da rodada:', err.message);
                }
            }
        }

        console.log(`✅ ${deletedCount} canais de partida deletados`);
    } catch (error) {
        console.error('Erro ao deletar canais da rodada:', error);
    }
}

async function handleChampion(interaction, simulator, championTeam, bracketData) {
    const guild = interaction.guild;
    const guildId = guild?.id || interaction.guildId || simulator.guild_id;
    const client = interaction.client || guild?.client;

    const championMentions = championTeam.map(id => `<@${id}>`).join(', ');
    const totalParticipants = simulator.players ? simulator.players.length : 0;
    const minParticipantsForPoints = 3;
    const loserIds = (simulator.players || []).filter(id => !championTeam.includes(id));

    const championEmbed = createBlueEmbed({
        title: 'CAMPEÃO DO SIMULADOR',
        description: `Vencedor: ${championMentions}\nPrêmio: ${simulator.prize}${totalParticipants < minParticipantsForPoints ? '\n\n⚠️ Pontos não contabilizados (mínimo 3 participantes)' : ''}`,
        timestamp: true
    });

    if (guild && simulator.channel_id) {
        try {
            const mainChannel = guild.channels.cache.get(simulator.channel_id) ||
                await guild.channels.fetch(simulator.channel_id).catch(() => null);
            if (mainChannel) {
                await mainChannel.send({ embeds: [championEmbed] });
            }
        } catch (err) {
            console.error('Erro ao enviar mensagem de campeão:', err.message);
        }
    }

    if (totalParticipants >= minParticipantsForPoints) {
        for (const playerId of championTeam) {
            await updateRankGlobal(playerId, { wins: 1, points: 1 });
            await updateRankLocal(guildId, playerId, { wins: 1, points: 1 });

            await recordMatchResult(
                simulator.id,
                guildId,
                playerId,
                loserIds,
                simulator.mode,
                simulator.jogo
            );
        }
        console.log(`✅ Rankings e histórico atualizados para ${championTeam.length} jogadores`);
    } else {
        console.log(`⚠️ Simulador com apenas ${totalParticipants} participantes - pontos não contabilizados`);
    }

    if (client) {
        await updateLiveRankPanels(client);
    }

    await updateTournament(simulator.id, {
        state: 'finished',
        bracket_data: bracketData || simulator.bracket_data
    });

    const latestSim = (await getTournamentById(simulator.id)) || simulator;

    setTimeout(async () => {
        try {
            if (guild) {
                await cleanupTournamentChannels(guild, latestSim, 'Simulador finalizado');
            }
            await deleteTournament(simulator.id);
            console.log(`✅ Simulador ${simulator.id} finalizado e canais removidos`);
        } catch (error) {
            console.error('Erro ao finalizar limpeza de canais:', error);
        }
    }, 5000);
}

async function createNextRoundChannels(interaction, simulator, round, bracketData) {
    const guild = interaction.guild;
    const categoryId = simulator.category_id || simulator.categoryId;
    const category = guild.channels.cache.get(categoryId) || await guild.channels.fetch(categoryId).catch(() => null);
    if (!category) {
        console.error('❌ Categoria do torneio não encontrada');
        return;
    }

    const newMatches = bracketData.matches.filter(m => m.round === round && !m.isBye && m.status === 'pending');

    for (const match of newMatches) {
        if (!match.team1 || !match.team2 || !Array.isArray(match.team1) || !Array.isArray(match.team2)) {
            console.log(`⚠️ Pulando partida ${match.id} - times inválidos`);
            continue;
        }
        const roundName = getRoundName(match.round, bracketData.totalRounds);
        const matchNumber = match.id.split('match')[1];
        simulator.bracket_data = bracketData;
        await createMatchChannel(guild, category, simulator, match, `${roundName}-${matchNumber}`);
    }
}

async function updateLiveRankPanels(client) {
    try {
        const panels = await getLiveRankPanels();

        for (const panel of panels) {
            try {
                const guild = client.guilds.cache.get(panel.guildId);
                if (!guild) {
                    await removeLiveRankPanel(panel.guildId, panel.messageId);
                    continue;
                }

                const channel = guild.channels.cache.get(panel.channelId) ||
                    await guild.channels.fetch(panel.channelId).catch(() => null);
                if (!channel) {
                    await removeLiveRankPanel(panel.guildId, panel.messageId);
                    continue;
                }

                const message = await channel.messages.fetch(panel.messageId).catch(() => null);
                if (!message) {
                    await removeLiveRankPanel(panel.guildId, panel.messageId);
                    continue;
                }

                let rankData;
                let rankTitle;

                if (panel.tipo === 'global') {
                    rankData = await getRankGlobal(10);
                    rankTitle = '🏆 Ranking Global de Simuladores 🔵';
                } else {
                    rankData = await getRankLocal(panel.guildId, 10);
                    rankTitle = '🏆 Ranking Local de Simuladores 🔵';
                }

                if (!rankData || rankData.length === 0) {
                    continue;
                }

                const emojis = getEmojis(client);
                const rankDescription = rankData.map((player, index) => {
                    const medal = index === 0 ? emojis.coroapixel : index === 1 ? emojis.trofeupixel : index === 2 ? emojis.fogo : emojis.raiopixel;
                    return `${medal} **#${index + 1}** <@${player.user_id}>\n${emojis.moedapixel} Pontos: ${player.points || 0} | ${emojis.positive} Vitórias: ${player.wins || 0} | ${emojis.negative} Derrotas: ${player.losses || 0}`;
                }).join('\n\n');

                const rankEmbed = createBlueEmbed({
                    title: rankTitle,
                    description: rankDescription || 'Nenhum dado disponível',
                    footer: { text: `${emojis.fogo} AO VIVO - Atualiza automaticamente quando jogadores vencem` },
                    timestamp: true
                });

                await message.edit({ embeds: [rankEmbed] });
            } catch (error) {
                console.error(`Erro ao atualizar painel ${panel.messageId}:`, error.message);
            }
        }
    } catch (error) {
        console.error('Erro ao atualizar painéis ao vivo:', error.message);
    }
}

async function handleMassLeaveConfirm(interaction) {
    const emojis = getEmojis(interaction.client);

    const authorized = await isOwnerOrAuthorized(interaction.user.id);
    if (!authorized) {
        return interaction.update({
            embeds: [createErrorEmbed(`${emojis.negative} Apenas o dono do bot pode usar este comando.`, interaction.client)],
            components: []
        });
    }

    const data = massLeaveData.get(interaction.user.id);
    if (!data || !Array.isArray(data.serversToLeave)) {
        return interaction.update({
            embeds: [createErrorEmbed(`${emojis.negative} Dados da operação não encontrados ou expirados. Execute \`/sair-em-massa\` novamente.`, interaction.client)],
            components: []
        });
    }

    const total = data.serversToLeave.length;

    await interaction.update({
        embeds: [createBlueEmbed({
            title: `${emojis.trofeupixel} Saindo dos servidores...`,
            description: `Processando saída de **${total}** servidor(es)... (0/${total})`,
            timestamp: true
        })],
        components: []
    });

    massLeaveData.delete(interaction.user.id);

    let successCount = 0;
    let failCount = 0;
    const failedServers = [];
    let currentGuildEntry = null;

    const guildsList = [];
    for (const item of data.serversToLeave) {
        if (item.id === interaction.guildId) {
            currentGuildEntry = item;
        } else {
            guildsList.push(item);
        }
    }

    for (let idx = 0; idx < guildsList.length; idx++) {
        const entry = guildsList[idx];
        const guild = interaction.client.guilds.cache.get(entry.id);
        if (!guild) {
            failCount++;
            failedServers.push(`${entry.name} (${entry.id}) - Não encontrado`);
            continue;
        }

        try {
            await notifyGuildBeforeLeaving(
                guild,
                createBlueEmbed({
                    title: `${emojis.alerta} Saindo do Servidor`,
                    description: `O bot está saindo deste servidor pois o número de membros está abaixo do mínimo configurado.`,
                    timestamp: true
                })
            );

            await Promise.race([
                guild.leave(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout ao sair')), 6000))
            ]);
            successCount++;
        } catch (error) {
            failCount++;
            failedServers.push(`${entry.name} (${entry.id})`);
            console.error(`Erro ao sair do servidor ${entry.name}:`, error.message);
        }

        if ((idx + 1) % 5 === 0 && idx + 1 < guildsList.length) {
            await interaction.editReply({
                embeds: [createBlueEmbed({
                    title: `${emojis.trofeupixel} Saindo dos servidores...`,
                    description: `Progresso: **${idx + 1}/${total}** | Removidos: **${successCount}** | Falhas: **${failCount}**`,
                    timestamp: true
                })]
            }).catch(() => {});
        }

        await new Promise(resolve => setTimeout(resolve, 350));
    }

    // Se o próprio servidor atual estiver na lista, avisa e deixa para sair por último depois da resposta
    if (currentGuildEntry) {
        successCount++;
    }

    let failedText = failedServers.join('\n');
    if (failedText.length > 950) {
        failedText = failedText.slice(0, 900) + '\n... (lista truncada)';
    }

    const resultEmbed = createBlueEmbed({
        title: `${emojis.trofeupixel} Operação Concluída`,
        description: `${emojis.positive} **${successCount}** servidor(es) removido(s) com sucesso` +
            (failCount > 0 ? `\n${emojis.negative} **${failCount}** falha(s)` : '') +
            (currentGuildEntry ? `\n${emojis.alerta} O bot sairá deste servidor atual em seguida.` : ''),
        fields: failedServers.length > 0 ? [{
            name: 'Servidores com falha:',
            value: failedText,
            inline: false
        }] : [],
        timestamp: true
    });

    await interaction.editReply({
        embeds: [resultEmbed],
        components: []
    }).catch(async () => {
        await interaction.followUp({
            embeds: [resultEmbed],
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    });

    if (currentGuildEntry) {
        const currentGuild = interaction.client.guilds.cache.get(currentGuildEntry.id);
        if (currentGuild) {
            await notifyGuildBeforeLeaving(
                currentGuild,
                createBlueEmbed({
                    title: `${emojis.alerta} Saindo do Servidor`,
                    description: `O bot está saindo deste servidor pois o número de membros está abaixo do mínimo configurado.`,
                    timestamp: true
                })
            );
            await currentGuild.leave().catch(err => console.error('Erro ao sair do servidor atual:', err.message));
        }
    }
}

async function handleMassLeaveCancel(interaction) {
    const emojis = getEmojis(interaction.client);
    massLeaveData.delete(interaction.user.id);

    await interaction.update({
        embeds: [createErrorEmbed(`${emojis.negative} Operação cancelada.`, interaction.client)],
        components: []
    });
}

module.exports = {
    handleButton,
    checkRoundComplete,
    handleMassLeaveConfirm,
    handleMassLeaveCancel,
    massLeaveData,
    withSimulatorLock,
    disableMatchMessageButtons,
    notifyGuildBeforeLeaving
};
