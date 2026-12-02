// manager.js - Gerenciador principal de torneios (simuladores)
const { createBlueEmbed } = require('../../utils/embeds');
const { getEmojis } = require('../../utils/emojis');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, StringSelectMenuBuilder } = require('discord.js');
const { generateBracket, advanceWinner, getRoundName } = require('./bracket');
const { t } = require('../../utils/i18n');
const {
    createTournament,
    getTournamentById,
    updateTournament,
    deleteTournament,
    updateRankGlobal,
    updateRankLocal,
    incrementServerSimulators
} = require('../../utils/database');

const simulatorTimeouts = new Map();
const TIMEOUT_DURATION = 6 * 60 * 1000;

/**
 * Monta os componentes (botões / menus) do painel do simulador
 */
function buildPanelComponents(simulatorId, totalTeams, teamSelection, startMode, isFull, lang) {
    const components = [];

    if (isFull && startMode === 'manual') {
        const controlButtons = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId(`simu_start_v2_${simulatorId}`)
                    .setLabel('Começar Simulador')
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId(`simu_cancel_v2_${simulatorId}`)
                    .setLabel(t(lang, 'button_cancel'))
                    .setStyle(ButtonStyle.Secondary)
            );
        components.push(controlButtons);
        return components;
    }

    if (isFull) {
        return components;
    }

    if (teamSelection === 'manual') {
        const teamOptions = [];
        for (let i = 1; i <= totalTeams; i++) {
            teamOptions.push({
                label: t(lang, 'team_name', { num: i }),
                value: `time${i}`
            });
        }

        const MAX_OPTIONS = 25;
        const chunks = [];
        for (let i = 0; i < teamOptions.length; i += MAX_OPTIONS) {
            chunks.push(teamOptions.slice(i, i + MAX_OPTIONS));
        }

        const maxMenus = Math.min(chunks.length, 4);
        for (let i = 0; i < maxMenus; i++) {
            const chunk = chunks[i];
            const startNum = i * MAX_OPTIONS + 1;
            const endNum = Math.min((i + 1) * MAX_OPTIONS, totalTeams);

            const selectMenu = new StringSelectMenuBuilder()
                .setCustomId(`team_select_v2_${simulatorId}_${i}`)
                .setPlaceholder(t(lang, 'select_team_placeholder', { range: `${startNum}-${endNum}` }))
                .addOptions(chunk);

            components.push(new ActionRowBuilder().addComponents(selectMenu));
        }

        const controlButtons = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId(`simu_leave_v2_${simulatorId}`)
                    .setLabel(t(lang, 'button_leave'))
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId(`simu_cancel_v2_${simulatorId}`)
                    .setLabel(t(lang, 'button_cancel'))
                    .setStyle(ButtonStyle.Secondary)
            );
        components.push(controlButtons);
    } else {
        const buttons = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId(`simu_join_v2_${simulatorId}`)
                    .setLabel(t(lang, 'button_join'))
                    .setStyle(ButtonStyle.Primary),
                new ButtonBuilder()
                    .setCustomId(`simu_leave_v2_${simulatorId}`)
                    .setLabel(t(lang, 'button_leave'))
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId(`simu_cancel_v2_${simulatorId}`)
                    .setLabel(t(lang, 'button_cancel'))
                    .setStyle(ButtonStyle.Secondary)
            );
        components.push(buttons);
    }

    return components;
}

/**
 * Remove com segurança todos os canais e categoria de um torneio
 */
async function cleanupTournamentChannels(guild, simulator, reason = 'Simulador finalizado') {
    if (!guild || !simulator) return;
    const { cleanupChannelState } = require('../kaori/assistant');

    const categoryId = simulator.category_id || simulator.categoryId;
    const bracketData = simulator.bracket_data || simulator.bracketData;
    const channelIdsToDelete = new Set();

    // Coleta canais registrados no bracket
    if (bracketData && Array.isArray(bracketData.matches)) {
        for (const match of bracketData.matches) {
            if (match && match.channelId) {
                channelIdsToDelete.add(match.channelId);
            }
            if (match && match.channel_id) {
                channelIdsToDelete.add(match.channel_id);
            }
        }
    }

    // Busca canais atualizados da guild (não depende apenas do cache)
    const fetchedChannels = await guild.channels.fetch().catch(() => guild.channels.cache);
    if (categoryId && fetchedChannels) {
        for (const [, ch] of fetchedChannels) {
            if (ch && ch.parentId === categoryId) {
                channelIdsToDelete.add(ch.id);
            }
        }
    }

    // Fallback para cache caso fetch parcial
    if (categoryId) {
        const cachedCategory = guild.channels.cache.get(categoryId);
        if (cachedCategory && cachedCategory.children?.cache) {
            for (const [, ch] of cachedCategory.children.cache) {
                channelIdsToDelete.add(ch.id);
            }
        }
    }

    for (const chId of channelIdsToDelete) {
        cleanupChannelState(chId);
        try {
            const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
            if (ch) {
                await ch.delete(reason);
            }
        } catch (err) {
            if (err.code !== 10003) {
                console.error(`Erro ao deletar canal ${chId}:`, err.message);
            }
        }
    }

    if (categoryId) {
        try {
            const category = guild.channels.cache.get(categoryId) || await guild.channels.fetch(categoryId).catch(() => null);
            if (category) {
                await category.delete(reason);
            }
        } catch (err) {
            if (err.code !== 10003) {
                console.error(`Erro ao deletar categoria ${categoryId}:`, err.message);
            }
        }
    }
}

/**
 * Cria um novo simulador
 * @param {Object} client - Cliente do Discord
 * @param {Object} guild - Guild do Discord
 * @param {Object} creator - Criador do simulador
 * @param {Object} options - Opções do simulador
 * @returns {Promise<Object>} Dados do simulador criado
 */
async function createSimulator(client, guild, creator, options) {
    const { mode, jogo, versao, modo, maxPlayers, teamSelection = 'aleatorio', startMode = 'automatico', prize = 'Nenhum', channel } = options;

    const emojis = getEmojis(client);
    const { getGuildLanguage } = require('../../utils/lang');
    const lang = await getGuildLanguage(guild.id);

    const botMember = guild.members.me || await guild.members.fetch(client.user.id).catch(() => null);
    if (botMember) {
        const channelPerms = channel.permissionsFor(botMember);
        if (!channelPerms?.has(PermissionFlagsBits.ViewChannel) ||
            !channelPerms?.has(PermissionFlagsBits.SendMessages) ||
            !channelPerms?.has(PermissionFlagsBits.EmbedLinks)) {
            throw new Error('Sem permissão de Enviar Mensagens / Incorporar Links neste canal.');
        }
        if (!botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
            throw new Error('O bot precisa da permissão Gerenciar Canais para criar salas de partida.');
        }
    }

    const simulatorId = `sim-${guild.id}-${Date.now()}`;

    const playersPerTeam = parseInt(mode.charAt(0));
    const totalTeams = maxPlayers / playersPerTeam;

    const teamsData = {};
    if (teamSelection === 'manual') {
        for (let i = 1; i <= totalTeams; i++) {
            teamsData[`time${i}`] = [];
        }
    }

    const simulator = {
        id: simulatorId,
        guild_id: guild.id,
        channel_id: channel.id,
        creator_id: creator.id,
        mode,
        jogo,
        versao,
        modo_jogo: modo,
        max_players: maxPlayers,
        team_selection: teamSelection,
        start_mode: startMode,
        players_per_team: playersPerTeam,
        total_teams: totalTeams,
        teams_data: teamsData,
        prize,
        players: [],
        bracket_data: null,
        state: 'open',
        panel_message_id: null,
        category_id: null,
        language: lang
    };

    await createTournament({
        ...simulator,
        modoJogo: modo,
        teamSelection,
        startMode,
        playersPerTeam,
        totalTeams,
        teamsData
    });

    const selectionText = teamSelection === 'manual'
        ? `${emojis.joiapixel} ${t(lang, 'selection_manual')}`
        : `${emojis.joiapixel} ${t(lang, 'selection_auto')}`;

    let panelDescription;
    if (teamSelection === 'manual') {
        let teamsText = '';
        for (let i = 1; i <= totalTeams; i++) {
            teamsText += `\n${t(lang, 'panel_team_line', { num: i, count: 0, max: playersPerTeam, players: t(lang, 'panel_no_players') })}`;
        }
        panelDescription = `${emojis.raiopixel} **${t(lang, 'panel_game')}:** ${jogo}\n${emojis.pergaminhopixel} **${t(lang, 'panel_version')}:** ${versao}\n${emojis.joiapixel} **${t(lang, 'panel_mode')}:** ${modo}\n${selectionText}\n${emojis.presentepixel} **${t(lang, 'panel_prize')}:** ${prize}\n\n${t(lang, 'panel_players', { count: 0, max: maxPlayers })}${teamsText}`;
    } else {
        panelDescription = `${emojis.raiopixel} **${t(lang, 'panel_game')}:** ${jogo}\n${emojis.pergaminhopixel} **${t(lang, 'panel_version')}:** ${versao}\n${emojis.joiapixel} **${t(lang, 'panel_mode')}:** ${modo}\n${selectionText}\n${emojis.presentepixel} **${t(lang, 'panel_prize')}:** ${prize}\n\n${t(lang, 'panel_players', { count: 0, max: maxPlayers })}\n${t(lang, 'panel_no_players')}`;
    }

    const panelEmbed = createBlueEmbed({
        title: `${emojis.fogo} ${t(lang, 'panel_title', { mode, game: jogo })}`,
        description: panelDescription,
        footer: { text: t(lang, 'panel_waiting') },
        timestamp: true
    });

    const guildImage = guild.bannerURL({ size: 256 }) || guild.iconURL({ size: 256 });
    if (guildImage) {
        panelEmbed.setThumbnail(guildImage);
    }

    const components = buildPanelComponents(simulatorId, totalTeams, teamSelection, startMode, false, lang);

    try {
        const panelMessage = await channel.send({
            embeds: [panelEmbed],
            components: components
        });

        await updateTournament(simulatorId, { panel_message_id: panelMessage.id });
    } catch (error) {
        console.error('❌ Erro ao enviar painel:', error);
        await deleteTournament(simulatorId).catch(() => {});
        throw error;
    }

    console.log(`✅ Simulador ${mode} criado: ${simulatorId}`);

    if (simulatorTimeouts.has(simulatorId)) {
        clearTimeout(simulatorTimeouts.get(simulatorId));
    }

    const timeoutId = setTimeout(() => {
        cancelSimulatorIfNotFull(client, simulatorId);
    }, TIMEOUT_DURATION);

    simulatorTimeouts.set(simulatorId, timeoutId);

    return {
        id: simulatorId,
        guildId: guild.id,
        channelId: channel.id,
        creatorId: creator.id,
        mode,
        jogo,
        versao,
        maxPlayers,
        players: [],
        prize,
        state: 'open',
        panelMessageId: null,
        categoryId: null,
        bracketData: null
    };
}

/**
 * Cancela simulador se não estiver cheio
 */
async function cancelSimulatorIfNotFull(client, simulatorId) {
    if (simulatorTimeouts.has(simulatorId)) {
        clearTimeout(simulatorTimeouts.get(simulatorId));
        simulatorTimeouts.delete(simulatorId);
    }

    const simulator = await getTournamentById(simulatorId);
    if (!simulator || simulator.state !== 'open') return;
    if (simulator.players.length >= simulator.max_players) return;

    console.log(`⏱️ Cancelando simulador por timeout: ${simulatorId}`);
    const emojis = getEmojis(client);

    await updateTournament(simulatorId, { state: 'cancelled' });

    try {
        const guild = client.guilds.cache.get(simulator.guild_id);
        if (!guild) {
            await deleteTournament(simulatorId);
            return;
        }

        const channel = guild.channels.cache.get(simulator.channel_id);
        if (channel && simulator.panel_message_id) {
            try {
                if (channel.permissionsFor(guild.members.me)?.has('ViewChannel')) {
                    const panelMessage = await channel.messages.fetch(simulator.panel_message_id)
                        .catch(err => (err.code === 10008 ? null : Promise.reject(err)));

                    if (panelMessage) {
                        const cancelledEmbed = createBlueEmbed({
                            title: `${emojis.fogo} ${t(simulator.language || 'pt', 'panel_title', { mode: simulator.mode, game: simulator.jogo })}`,
                            description: `${emojis.raiopixel} **${t(simulator.language || 'pt', 'panel_game')}:** ${simulator.jogo}\n${emojis.pergaminhopixel} **${t(simulator.language || 'pt', 'panel_version')}:** ${simulator.versao}\n${emojis.trofeupixel} **${t(simulator.language || 'pt', 'panel_mode')}:** ${simulator.mode}\n${emojis.presentepixel} **${t(simulator.language || 'pt', 'panel_prize')}:** ${simulator.prize}\n\n${emojis.negative} **${t(simulator.language || 'pt', 'simulator_cancelled_auto')}**\n${emojis.alerta} ${t(simulator.language || 'pt', 'simulator_timeout_reason')}`,
                            footer: { text: t(simulator.language || 'pt', 'simulator_cancelled_timeout') },
                            timestamp: true
                        });

                        await panelMessage.edit({
                            embeds: [cancelledEmbed],
                            components: []
                        });
                    }
                }
            } catch (error) {
                console.error('Erro ao atualizar painel:', error);
            }
        }

        await cleanupTournamentChannels(guild, simulator, 'Limpeza de simulador cancelado');
        await deleteTournament(simulatorId);
    } catch (error) {
        console.error('Erro ao cancelar simulador:', error);
    }
}

/**
 * Atualiza o painel do simulador
 */
async function updateSimulatorPanel(client, simulatorId) {
    const simulator = await getTournamentById(simulatorId);
    if (!simulator) return;

    const emojis = getEmojis(client);

    const guildId = simulator.guildId || simulator.guild_id;
    const channelId = simulator.channelId || simulator.channel_id;
    const panelMessageId = simulator.panelMessageId || simulator.panel_message_id;
    const maxPlayers = simulator.maxPlayers || simulator.max_players;
    const playersPerTeam = simulator.playersPerTeam || simulator.players_per_team || parseInt((simulator.mode || '1v1').charAt(0));
    const totalTeams = simulator.totalTeams || simulator.total_teams || Math.floor((maxPlayers || 2) / playersPerTeam) || 1;
    const players = simulator.players || [];

    const teamsData = simulator.teams_data || simulator.teamsData || {};
    const teamSelection = simulator.teamSelection || simulator.team_selection || 'aleatorio';
    const startMode = simulator.startMode || simulator.start_mode || 'automatico';
    const lang = simulator.language || simulator.guildLanguage || 'pt';

    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;

    const channel = guild.channels.cache.get(channelId);
    if (!channel || !panelMessageId) return;

    try {
        const message = await channel.messages.fetch(panelMessageId).catch(() => null);
        if (!message) return;

        const selectionText = teamSelection === 'manual'
            ? `${emojis.joiapixel} ${t(lang, 'selection_manual')}`
            : `${emojis.joiapixel} ${t(lang, 'selection_auto')}`;

        let panelDescription;
        if (teamSelection === 'manual') {
            let teamsText = '';
            for (let i = 1; i <= totalTeams; i++) {
                const teamPlayers = teamsData[`time${i}`] || [];
                const playerMentions = teamPlayers.length > 0
                    ? teamPlayers.map(id => `<@${id}>`).join(', ')
                    : t(lang, 'panel_no_players');
                teamsText += `\n${t(lang, 'team_name', { num: i })} (${teamPlayers.length}/${playersPerTeam}): ${playerMentions}`;
            }
            panelDescription = `${emojis.raiopixel} ${t(lang, 'panel_game')}: ${simulator.jogo}\n${emojis.pergaminhopixel} ${t(lang, 'panel_version')}: ${simulator.versao}\n${emojis.joiapixel} ${t(lang, 'panel_mode')}: ${simulator.modoJogo || simulator.mode}\n${selectionText}\n${emojis.presentepixel} ${t(lang, 'panel_prize')}: ${simulator.prize}\n\n${t(lang, 'panel_players', { count: players.length, max: maxPlayers })}${teamsText}`;
        } else {
            const playersText = players.length > 0
                ? players.map(id => `<@${id}>`).join('\n')
                : t(lang, 'panel_no_players');
            panelDescription = `${emojis.raiopixel} ${t(lang, 'panel_game')}: ${simulator.jogo}\n${emojis.pergaminhopixel} ${t(lang, 'panel_version')}: ${simulator.versao}\n${emojis.joiapixel} ${t(lang, 'panel_mode')}: ${simulator.modoJogo || simulator.mode}\n${selectionText}\n${emojis.presentepixel} ${t(lang, 'panel_prize')}: ${simulator.prize}\n\n${t(lang, 'panel_players', { count: players.length, max: maxPlayers })}\n${playersText}`;
        }

        const updatedEmbed = createBlueEmbed({
            title: `${emojis.fogo} ${t(lang, 'panel_title', { mode: simulator.mode, game: simulator.jogo })}`,
            description: panelDescription,
            footer: { text: players.length >= maxPlayers ? t(lang, 'panel_full') : t(lang, 'panel_waiting') },
            timestamp: true
        });

        const guildImage = guild.bannerURL({ size: 256 }) || guild.iconURL({ size: 256 });
        if (guildImage) {
            updatedEmbed.setThumbnail(guildImage);
        }

        const isFull = players.length >= maxPlayers;
        const newComponents = buildPanelComponents(simulatorId, totalTeams, teamSelection, startMode, isFull, lang);

        await message.edit({
            embeds: [updatedEmbed],
            components: newComponents
        });

        if (isFull && simulator.state === 'open' && startMode === 'automatico') {
            await startTournament(client, simulatorId);
        }
    } catch (error) {
        console.error('Erro ao atualizar painel:', error);
    }
}

/**
 * Inicia o torneio
 */
async function startTournament(client, simulatorId) {
    if (simulatorTimeouts.has(simulatorId)) {
        clearTimeout(simulatorTimeouts.get(simulatorId));
        simulatorTimeouts.delete(simulatorId);
    }

    const simulator = await getTournamentById(simulatorId);
    if (!simulator || simulator.state !== 'open') {
        return;
    }

    const emojis = getEmojis(client);
    const lang = simulator.language || 'pt';
    const teamSelection = simulator.team_selection || 'automatico';

    const guild = client.guilds.cache.get(simulator.guild_id);
    if (!guild) {
        console.error(`❌ Guild não encontrada: ${simulator.guild_id}`);
        return;
    }

    const channel = guild.channels.cache.get(simulator.channel_id);
    if (!channel) {
        console.error(`❌ Canal não encontrado: ${simulator.channel_id}`);
        return;
    }

    if (teamSelection === 'manual') {
        const teamsData = simulator.teams_data || {};
        const playersPerTeam = simulator.players_per_team || parseInt(simulator.mode.charAt(0));
        const totalTeams = simulator.total_teams || (simulator.max_players / playersPerTeam);

        for (let i = 1; i <= totalTeams; i++) {
            const teamPlayers = teamsData[`time${i}`] || [];
            if (teamPlayers.length !== playersPerTeam) {
                try {
                    await channel.send({
                        embeds: [createBlueEmbed({
                            title: `${emojis.negative} Erro ao iniciar torneio`,
                            description: `O Time ${i} está incompleto! (${teamPlayers.length}/${playersPerTeam} jogadores)\n\nO torneio manual só pode ser iniciado com todos os times cheios.`,
                            timestamp: true
                        })]
                    });
                } catch (e) { console.error(e); }
                return;
            }
        }
    }

    if (!simulator.counted_in_stats) {
        await incrementServerSimulators(simulator.guild_id);
        await updateTournament(simulatorId, { counted_in_stats: true });
    }

    const bracketOptions = {
        teamSelection: simulator.team_selection || 'automatico',
        teamsData: simulator.teams_data || {}
    };
    const bracketData = generateBracket(simulator.players, simulator.mode, bracketOptions);

    const categoryPermissions = [
        {
            id: guild.id,
            deny: [PermissionFlagsBits.ViewChannel]
        },
        {
            id: client.user.id,
            allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ManageChannels,
                PermissionFlagsBits.ManageMessages,
                PermissionFlagsBits.EmbedLinks,
                PermissionFlagsBits.ReadMessageHistory
            ]
        }
    ];

    if (simulator.creator_id) {
        categoryPermissions.push({
            id: simulator.creator_id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
        });
    }

    const category = await guild.channels.create({
        name: `${t(lang, 'tournament_category', { game: simulator.jogo })}`.substring(0, 100),
        type: ChannelType.GuildCategory,
        permissionOverwrites: categoryPermissions
    });

    await updateTournament(simulatorId, {
        state: 'running',
        bracket_data: bracketData,
        category_id: category.id
    });

    simulator.state = 'running';
    simulator.bracket_data = bracketData;
    simulator.category_id = category.id;

    await channel.send({
        embeds: [createBlueEmbed({
            title: `${emojis.fogo} ${t(lang, 'tournament_started')}`,
            description: t(lang, 'tournament_bracket_generating'),
            timestamp: true
        })]
    });

    const firstRoundMatches = simulator.bracket_data.matches.filter(m => m.round === 1 && !m.isBye && m.status === 'pending');
    for (const match of firstRoundMatches) {
        if (!match.team1 || !match.team2) continue;
        const matchNumber = match.id.split('match')[1];
        await createMatchChannel(guild, category, simulator, match, `${t(lang, 'round_channel', { round: 1, number: matchNumber })}`);
    }

    await channel.send({
        embeds: [createBlueEmbed({
            title: `${emojis.positive} ${t(lang, 'channels_created')}`,
            description: t(lang, 'channels_first_round'),
            timestamp: true
        })]
    });
}

/**
 * Cria canal de partida
 */
async function createMatchChannel(guild, category, simulator, match, channelName) {
    const { startInactivityTimer } = require('../kaori/assistant');
    const lang = simulator.language || 'pt';

    if (!match.team1 || !match.team2 || !Array.isArray(match.team1) || !Array.isArray(match.team2)) {
        console.error(`❌ Erro ao criar canal - times inválidos para partida ${match.id}`);
        return null;
    }

    const team1Mentions = match.team1.map(id => `<@${id}>`).join(', ');
    const team2Mentions = match.team2.map(id => `<@${id}>`).join(', ');

    const permissionOverwrites = [
        {
            id: guild.id,
            deny: [PermissionFlagsBits.ViewChannel]
        },
        {
            id: guild.client.user.id,
            allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ManageChannels,
                PermissionFlagsBits.ManageMessages,
                PermissionFlagsBits.EmbedLinks,
                PermissionFlagsBits.ReadMessageHistory
            ]
        }
    ];

    if (simulator.creator_id) {
        permissionOverwrites.push({
            id: simulator.creator_id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
        });
    }

    const addedPlayerIds = new Set();
    if (simulator.creator_id) addedPlayerIds.add(simulator.creator_id);
    addedPlayerIds.add(guild.client.user.id);

    for (const playerId of [...match.team1, ...match.team2]) {
        if (playerId && !addedPlayerIds.has(playerId)) {
            addedPlayerIds.add(playerId);
            permissionOverwrites.push({
                id: playerId,
                allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
            });
        }
    }

    const matchChannel = await guild.channels.create({
        name: channelName.substring(0, 100),
        type: ChannelType.GuildText,
        parent: category.id,
        permissionOverwrites: permissionOverwrites
    });

    match.channelId = matchChannel.id;

    const matchEmojis = getEmojis(guild.client);
    const matchEmbed = createBlueEmbed({
        title: `${matchEmojis.raiopixel} ${t(lang, 'match_title')}`,
        fields: [
            { name: t(lang, 'match_team1'), value: team1Mentions, inline: true },
            { name: t(lang, 'match_vs'), value: matchEmojis.raiopixel, inline: true },
            { name: t(lang, 'match_team2'), value: team2Mentions, inline: true }
        ],
        description: t(lang, 'match_description'),
        timestamp: true
    });

    const matchButtons = new ActionRowBuilder()
        .addComponents(
            new ButtonBuilder()
                .setCustomId(`match_win1_${simulator.id}_${match.id}`)
                .setLabel(t(lang, 'button_team1_wins'))
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId(`match_win2_${simulator.id}_${match.id}`)
                .setLabel(t(lang, 'button_team2_wins'))
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId(`match_wo_${simulator.id}_${match.id}`)
                .setLabel(t(lang, 'button_wo'))
                .setStyle(ButtonStyle.Secondary)
        );

    const matchMessage = await matchChannel.send({
        embeds: [matchEmbed],
        components: [matchButtons]
    });

    match.messageId = matchMessage.id;
    await updateTournament(simulator.id, { bracket_data: simulator.bracket_data });

    startInactivityTimer(matchChannel.id, matchChannel, match, simulator.creator_id);
    return matchChannel;
}

/**
 * Atualiza rankings
 */
async function updateRankings(guildId, memberCount, playerId, points) {
    await updateRankLocal(guildId, playerId, {
        wins: 1,
        points: 1
    });

    await updateRankGlobal(playerId, {
        wins: 1,
        points: 1
    });
}

/**
 * Cancela o timer de timeout de um simulador
 */
function cancelSimulatorTimeout(simulatorId) {
    if (simulatorTimeouts.has(simulatorId)) {
        clearTimeout(simulatorTimeouts.get(simulatorId));
        simulatorTimeouts.delete(simulatorId);
        return true;
    }
    return false;
}

module.exports = {
    createSimulator,
    updateSimulatorPanel,
    startTournament,
    createMatchChannel,
    updateRankings,
    advanceWinner,
    getRoundName,
    cancelSimulatorTimeout,
    cleanupTournamentChannels
};
