// database.js - Database Manager com JSON como principal e PostgreSQL opcional
const path = require('path');
const fs = require('fs');
const { readJSON, writeJSON } = require('./jsonDB');

let pool = null;
let usePostgres = false;

const DATA_DIR = path.join(__dirname, '..', 'data');
const JSON_FILES = {
    config: path.join(DATA_DIR, 'config.json'),
    simuladores: path.join(DATA_DIR, 'simuladores.json'),
    bans: path.join(DATA_DIR, 'bans.json'),
    servers_banidos: path.join(DATA_DIR, 'servers_banidos.json'),
    rank_global: path.join(DATA_DIR, 'rank_global.json'),
    rank_local_dir: path.join(DATA_DIR, 'rank_local'),
    tournaments: path.join(DATA_DIR, 'tournaments.json'),
    players: path.join(DATA_DIR, 'players.json'),
    match_history: path.join(DATA_DIR, 'match_history.json'),
    shop_catalog: path.join(DATA_DIR, 'shop_catalog.json'),
    live_rank_panels: path.join(DATA_DIR, 'live_rank_panels.json'),
    server_stats: path.join(DATA_DIR, 'server_stats.json')
};

function normalizeTournament(t) {
    if (!t || typeof t !== 'object') return t;
    const guildId = t.guild_id || t.guildId || null;
    const channelId = t.channel_id || t.channelId || null;
    const creatorId = t.creator_id || t.creatorId || null;
    const categoryId = t.category_id || t.categoryId || null;
    const panelMessageId = t.panel_message_id || t.panelMessageId || null;
    const bracketData = t.bracket_data !== undefined ? t.bracket_data : (t.bracketData !== undefined ? t.bracketData : null);
    const teamsData = t.teams_data || t.teamsData || {};
    const teamSelection = t.team_selection || t.teamSelection || 'aleatorio';
    const startMode = t.start_mode || t.startMode || 'automatico';
    const playersPerTeam = t.players_per_team || t.playersPerTeam || parseInt((t.mode || '1v1').charAt(0)) || 1;
    const maxPlayers = t.max_players || t.maxPlayers || 2;
    const totalTeams = t.total_teams || t.totalTeams || Math.floor(maxPlayers / playersPerTeam) || 1;
    const modoJogo = t.modo_jogo || t.modoJogo || t.modo || '';

    return {
        ...t,
        guild_id: guildId,
        guildId,
        channel_id: channelId,
        channelId,
        creator_id: creatorId,
        creatorId,
        category_id: categoryId,
        categoryId,
        panel_message_id: panelMessageId,
        panelMessageId,
        bracket_data: bracketData,
        bracketData,
        teams_data: teamsData,
        teamsData,
        team_selection: teamSelection,
        teamSelection,
        start_mode: startMode,
        startMode,
        players_per_team: playersPerTeam,
        playersPerTeam,
        max_players: maxPlayers,
        maxPlayers,
        total_teams: totalTeams,
        totalTeams,
        modo_jogo: modoJogo,
        modoJogo,
        players: Array.isArray(t.players) ? t.players : []
    };
}

async function tryConnectPostgres() {
    return false;
}

function initJsonDatabase() {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(JSON_FILES.rank_local_dir)) fs.mkdirSync(JSON_FILES.rank_local_dir, { recursive: true });

    readJSON(JSON_FILES.config, {});
    readJSON(JSON_FILES.simuladores, {});
    readJSON(JSON_FILES.bans, { global: [], local: {} });
    readJSON(JSON_FILES.servers_banidos, []);
    readJSON(JSON_FILES.rank_global, {});
    readJSON(JSON_FILES.tournaments, {});
    readJSON(JSON_FILES.players, {});
    readJSON(JSON_FILES.match_history, []);
    readJSON(JSON_FILES.live_rank_panels, []);
    readJSON(JSON_FILES.server_stats, {});
}

async function initDatabase() {
    initJsonDatabase();
    usePostgres = await tryConnectPostgres();
    console.log(`✅ Sistema de banco de dados inicializado (Principal: JSON, Postgres: ${usePostgres ? 'Ativo' : 'Inativo'}).`);
}

async function readConfig(key, defaultValue = {}) {
    if (usePostgres) {
        try {
            const client = await pool.connect();
            const res = await client.query('SELECT value FROM config WHERE key = $1', [key]);
            client.release();
            if (res.rows.length > 0) return res.rows[0].value;
        } catch (e) {}
    }
    const data = readJSON(JSON_FILES.config, {});
    if (key === undefined) return data;
    return data[key] !== undefined ? data[key] : defaultValue;
}

async function writeConfig(key, value) {
    const data = readJSON(JSON_FILES.config, {});
    if (typeof key === 'object' && key !== null && value === undefined) {
        writeJSON(JSON_FILES.config, key);
        return;
    }
    data[key] = value;
    writeJSON(JSON_FILES.config, data);

    if (usePostgres) {
        try {
            const client = await pool.connect();
            await client.query(
                'INSERT INTO config (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
                [key, value]
            );
            client.release();
        } catch (e) {}
    }
}

async function getSimulador(userId) {
    const data = readJSON(JSON_FILES.simuladores, {});
    return data[userId] || null;
}

async function saveSimulador(userId, data) {
    const simuladores = readJSON(JSON_FILES.simuladores, {});
    simuladores[userId] = data;
    writeJSON(JSON_FILES.simuladores, simuladores);
}

async function updateRankGlobal(userId, stats) {
    const { wins = 0, losses = 0, draws = 0, points = 0 } = stats;
    const rank = readJSON(JSON_FILES.rank_global, {});
    if (!rank[userId]) rank[userId] = { wins: 0, losses: 0, draws: 0, points: 0 };
    rank[userId].wins += wins;
    rank[userId].losses += losses;
    rank[userId].draws += draws;
    rank[userId].points += points;
    writeJSON(JSON_FILES.rank_global, rank);
}

async function updateRankLocal(guildId, userId, stats) {
    if (!guildId) return;
    const { wins = 0, losses = 0, draws = 0, points = 0 } = stats;
    const filePath = path.join(JSON_FILES.rank_local_dir, `${guildId}.json`);
    const rank = readJSON(filePath, {});
    if (!rank[userId]) rank[userId] = { wins: 0, losses: 0, draws: 0, points: 0 };
    rank[userId].wins += wins;
    rank[userId].losses += losses;
    rank[userId].draws += draws;
    rank[userId].points += points;
    writeJSON(filePath, rank);
}

async function getRankGlobal(limit = 10) {
    try {
        const rank = readJSON(JSON_FILES.rank_global, {});
        return Object.entries(rank)
            .map(([user_id, d]) => ({ user_id, ...d }))
            .sort((a, b) => (b.points || 0) - (a.points || 0))
            .slice(0, limit);
    } catch (error) {
        console.error('Erro ao buscar rank global:', error);
        return [];
    }
}

async function getRankLocal(guildId, limit = 10) {
    try {
        const filePath = path.join(JSON_FILES.rank_local_dir, `${guildId}.json`);
        const rank = readJSON(filePath, {});
        return Object.entries(rank)
            .map(([user_id, d]) => ({ user_id, ...d }))
            .sort((a, b) => (b.points || 0) - (a.points || 0))
            .slice(0, limit);
    } catch (error) {
        console.error(`Erro ao buscar rank local para guild ${guildId}:`, error);
        return [];
    }
}

async function isUserBanned(userId) {
    const bans = readJSON(JSON_FILES.bans, { global: [], local: {} });
    return (bans.global || []).some(b => b.userId === userId);
}

async function isUserBannedInGuild(userId, guildId) {
    const bans = readJSON(JSON_FILES.bans, { global: [], local: {} });
    return ((bans.local && bans.local[guildId]) || []).some(b => b.userId === userId);
}

async function banUser(userId, reason = 'N/A') {
    const bans = readJSON(JSON_FILES.bans, { global: [], local: {} });
    if (!Array.isArray(bans.global)) bans.global = [];
    if (!bans.global.find(b => b.userId === userId)) {
        bans.global.push({ userId, reason, bannedAt: new Date().toISOString() });
        writeJSON(JSON_FILES.bans, bans);
    }
}

async function unbanUser(userId) {
    const bans = readJSON(JSON_FILES.bans, { global: [], local: {} });
    bans.global = (bans.global || []).filter(b => b.userId !== userId);
    writeJSON(JSON_FILES.bans, bans);
}

async function banUserInGuild(userId, guildId, reason = 'N/A') {
    const bans = readJSON(JSON_FILES.bans, { global: [], local: {} });
    if (!bans.local || typeof bans.local !== 'object') bans.local = {};
    if (!bans.local[guildId]) bans.local[guildId] = [];
    if (!bans.local[guildId].find(b => b.userId === userId)) {
        bans.local[guildId].push({ userId, reason, bannedAt: new Date().toISOString() });
        writeJSON(JSON_FILES.bans, bans);
    }
}

async function unbanUserInGuild(userId, guildId) {
    const bans = readJSON(JSON_FILES.bans, { global: [], local: {} });
    if (!bans.local) bans.local = {};
    bans.local[guildId] = (bans.local[guildId] || []).filter(b => b.userId !== userId);
    writeJSON(JSON_FILES.bans, bans);
}

async function isGuildBanned(guildId) {
    if (!guildId) return false;
    const normalizedId = String(guildId).trim();
    const servers = readJSON(JSON_FILES.servers_banidos, []);
    if (!Array.isArray(servers)) return false;
    return servers.some(s => (typeof s === 'string' ? s === normalizedId : String(s.guildId).trim() === normalizedId));
}

async function banServer(guildId, reason = 'Não especificado') {
    const normalizedId = String(guildId).trim();
    let servers = readJSON(JSON_FILES.servers_banidos, []);
    if (!Array.isArray(servers)) servers = [];
    const exists = servers.some(s => (typeof s === 'string' ? s === normalizedId : String(s.guildId).trim() === normalizedId));
    if (!exists) {
        servers.push({ guildId: normalizedId, reason, bannedAt: new Date().toISOString() });
        writeJSON(JSON_FILES.servers_banidos, servers);
    }
}

async function unbanServer(guildId) {
    const normalizedId = String(guildId).trim();
    let servers = readJSON(JSON_FILES.servers_banidos, []);
    if (!Array.isArray(servers)) servers = [];
    servers = servers.filter(s => (typeof s === 'string' ? s !== normalizedId : String(s.guildId).trim() !== normalizedId));
    writeJSON(JSON_FILES.servers_banidos, servers);
}

async function createTournament(data) {
    const ts = readJSON(JSON_FILES.tournaments, {});
    ts[data.id] = normalizeTournament(data);
    writeJSON(JSON_FILES.tournaments, ts);
}

async function getTournamentById(id) {
    try {
        const ts = readJSON(JSON_FILES.tournaments, {});
        return ts[id] ? normalizeTournament(ts[id]) : null;
    } catch (error) {
        console.error(`Erro ao buscar torneio ${id}:`, error);
        return null;
    }
}

async function updateTournament(id, update) {
    try {
        const ts = readJSON(JSON_FILES.tournaments, {});
        if (ts[id]) {
            const cleanUpdate = {};
            for (const [k, v] of Object.entries(update || {})) {
                if (v !== undefined) cleanUpdate[k] = v;
            }
            ts[id] = normalizeTournament({ ...ts[id], ...cleanUpdate });
            writeJSON(JSON_FILES.tournaments, ts);
            return true;
        }
        return false;
    } catch (error) {
        console.error(`Erro ao atualizar torneio ${id}:`, error);
        return false;
    }
}

async function deleteTournament(id) {
    const ts = readJSON(JSON_FILES.tournaments, {});
    if (ts[id]) {
        delete ts[id];
        writeJSON(JSON_FILES.tournaments, ts);
    }
}

async function getAllTournaments() {
    const ts = readJSON(JSON_FILES.tournaments, {});
    return Object.values(ts).map(normalizeTournament);
}

async function getOpenTournamentByChannel(channelId) {
    const ts = await getAllTournaments();
    return ts.find(t => (t.channel_id === channelId || t.channelId === channelId) && t.state === 'open') || null;
}

async function getRunningTournamentByGuild(guildId) {
    const ts = await getAllTournaments();
    return ts.find(t => (t.guild_id === guildId || t.guildId === guildId) && t.state === 'running') || null;
}

async function countActiveTournaments() {
    const ts = await getAllTournaments();
    return ts.filter(t => t.state === 'open' || t.state === 'running').length;
}

async function getTopServers(limit = 3) {
    const stats = readJSON(JSON_FILES.server_stats, {});
    return Object.entries(stats)
        .map(([guildId, count]) => ({ guildId, simulatorsCreated: count }))
        .sort((a, b) => b.simulatorsCreated - a.simulatorsCreated)
        .slice(0, limit);
}

async function incrementServerSimulators(guildId) {
    const stats = readJSON(JSON_FILES.server_stats, {});
    stats[guildId] = (stats[guildId] || 0) + 1;
    writeJSON(JSON_FILES.server_stats, stats);
}

function ensurePlayerShape(ps, userId) {
    if (!ps[userId]) {
        ps[userId] = {
            coins: 0,
            totalWins: 0,
            totalLosses: 0,
            bannersOwned: [],
            titlesOwned: [],
            rolesOwned: [],
            equippedBanner: null,
            equippedTitle: null
        };
    } else {
        ps[userId].coins = ps[userId].coins || 0;
        ps[userId].totalWins = ps[userId].totalWins || 0;
        ps[userId].totalLosses = ps[userId].totalLosses || 0;
        if (!Array.isArray(ps[userId].bannersOwned)) ps[userId].bannersOwned = [];
        if (!Array.isArray(ps[userId].titlesOwned)) ps[userId].titlesOwned = [];
        if (!Array.isArray(ps[userId].rolesOwned)) ps[userId].rolesOwned = [];
    }
    return ps[userId];
}

async function getPlayer(userId) {
    const ps = readJSON(JSON_FILES.players, {});
    return ps[userId] || null;
}

async function updatePlayer(userId, data) {
    const ps = readJSON(JSON_FILES.players, {});
    ensurePlayerShape(ps, userId);
    ps[userId] = { ...ps[userId], ...data };
    writeJSON(JSON_FILES.players, ps);
    return ps[userId];
}

async function addCoins(userId, amount) {
    if (!userId || !amount || amount <= 0) return false;
    const ps = readJSON(JSON_FILES.players, {});
    const player = ensurePlayerShape(ps, userId);
    player.coins += amount;
    writeJSON(JSON_FILES.players, ps);
    return true;
}

async function removeCoins(userId, amount) {
    if (!userId || typeof amount !== 'number' || amount < 0) return false;
    const ps = readJSON(JSON_FILES.players, {});
    const player = ensurePlayerShape(ps, userId);
    if (player.coins < amount) return false;
    player.coins -= amount;
    writeJSON(JSON_FILES.players, ps);
    return true;
}

async function addItemToInventory(userId, itemType, itemId) {
    const ps = readJSON(JSON_FILES.players, {});
    const player = ensurePlayerShape(ps, userId);
    if (itemType === 'banner' && !player.bannersOwned.includes(itemId)) {
        player.bannersOwned.push(itemId);
    } else if (itemType === 'title' && !player.titlesOwned.includes(itemId)) {
        player.titlesOwned.push(itemId);
    } else if (itemType === 'role' && !player.rolesOwned.includes(itemId)) {
        player.rolesOwned.push(itemId);
    }
    writeJSON(JSON_FILES.players, ps);
    return true;
}

async function equipItem(userId, tipo, itemId) {
    const ps = readJSON(JSON_FILES.players, {});
    const player = ensurePlayerShape(ps, userId);
    if (tipo === 'banner') {
        if (!player.bannersOwned.includes(itemId)) return false;
        player.equippedBanner = itemId;
    } else if (tipo === 'title') {
        if (!player.titlesOwned.includes(itemId)) return false;
        player.equippedTitle = itemId;
    } else {
        return false;
    }
    writeJSON(JSON_FILES.players, ps);
    return true;
}

async function getTopPlayersByCoins(limit = 5) {
    const ps = readJSON(JSON_FILES.players, {});
    return Object.entries(ps)
        .map(([userId, data]) => ({ userId, ...(data || {}) }))
        .sort((a, b) => (b.coins || 0) - (a.coins || 0))
        .slice(0, limit);
}

async function addMatchHistory(match) {
    const hist = readJSON(JSON_FILES.match_history, []);
    hist.push(match);
    // Mantém histórico enxuto para não crescer indefinidamente no plano free
    if (hist.length > 2000) {
        hist.splice(0, hist.length - 2000);
    }
    writeJSON(JSON_FILES.match_history, hist);
}

async function recordMatchResult(simulatorId, guildId, winnerId, loserIds = [], mode = '', jogo = '') {
    try {
        const hist = readJSON(JSON_FILES.match_history, []);
        const alreadyRecorded = hist.some(h => h.simulatorId === simulatorId && h.winnerId === winnerId);
        if (alreadyRecorded) {
            return false;
        }

        const ps = readJSON(JSON_FILES.players, {});
        const winner = ensurePlayerShape(ps, winnerId);
        winner.totalWins = (winner.totalWins || 0) + 1;
        winner.coins = (winner.coins || 0) + 10;

        for (const loserId of loserIds) {
            if (!loserId || loserId === winnerId) continue;
            const loser = ensurePlayerShape(ps, loserId);
            loser.totalLosses = (loser.totalLosses || 0) + 1;
            if (guildId) {
                await updateRankLocal(guildId, loserId, { losses: 1 });
            }
            await updateRankGlobal(loserId, { losses: 1 });
        }

        writeJSON(JSON_FILES.players, ps);

        await addMatchHistory({
            simulatorId,
            guildId,
            winnerId,
            loserIds,
            mode,
            jogo,
            recordedAt: new Date().toISOString()
        });

        return true;
    } catch (error) {
        console.error('Erro em recordMatchResult:', error);
        return false;
    }
}

function getShopCatalog() {
    return readJSON(JSON_FILES.shop_catalog, { banners: [], titles: [], roles: [] });
}

async function getLiveRankPanels() {
    const panels = readJSON(JSON_FILES.live_rank_panels, []);
    return Array.isArray(panels) ? panels : [];
}

async function saveLiveRankPanel(panel) {
    const panels = await getLiveRankPanels();
    panels.push({ id: panel.id || panel.messageId, ...panel });
    writeJSON(JSON_FILES.live_rank_panels, panels);
}

async function addLiveRankPanel(guildId, channelId, messageId, tipo) {
    const panels = await getLiveRankPanels();
    const exists = panels.some(p => p.guildId === guildId && p.messageId === messageId);
    if (!exists) {
        panels.push({
            id: messageId,
            guildId,
            channelId,
            messageId,
            tipo,
            createdAt: new Date().toISOString()
        });
        writeJSON(JSON_FILES.live_rank_panels, panels);
    }
}

async function countLiveRankPanelsByGuild(guildId) {
    const panels = await getLiveRankPanelsByGuild(guildId);
    return panels.length;
}

async function getLiveRankPanelsByGuild(guildId) {
    const panels = await getLiveRankPanels();
    return panels.filter(p => p.guildId === guildId);
}

async function removeLiveRankPanel(guildIdOrPanelId, messageId) {
    let panels = await getLiveRankPanels();
    const initialLength = panels.length;
    if (messageId !== undefined) {
        panels = panels.filter(p => !(p.guildId === guildIdOrPanelId && (p.messageId === messageId || p.id === messageId)));
    } else {
        panels = panels.filter(p => p.id !== guildIdOrPanelId && p.messageId !== guildIdOrPanelId);
    }
    if (panels.length !== initialLength) {
        writeJSON(JSON_FILES.live_rank_panels, panels);
    }
}

async function setBotNote(note) {
    await writeConfig('bot_note', note);
}

async function getBotNote() {
    return await readConfig('bot_note', '');
}

async function addOwnerHelper(userId) {
    const helpers = await readConfig('owner_helpers', []);
    if (!helpers.includes(userId)) {
        helpers.push(userId);
        await writeConfig('owner_helpers', helpers);
    }
    return helpers;
}

function isBotOwner(userId) {
    if (!userId) return false;
    const owner1 = process.env.OWNER_ID;
    const owner2 = process.env.OWNER_ID_2;
    if (owner1 && userId === owner1) return true;
    if (owner2 && userId === owner2) return true;
    return false;
}

async function isOwnerOrAuthorized(userId) {
    if (!userId) return false;
    if (isBotOwner(userId)) return true;
    const helpers = await readConfig('owner_helpers', []);
    return Array.isArray(helpers) && helpers.includes(userId);
}

module.exports = {
    initDatabase,
    readConfig,
    writeConfig,
    getSimulador,
    saveSimulador,
    updateRankGlobal,
    updateRankLocal,
    getRankGlobal,
    getRankLocal,
    isUserBanned,
    isUserBannedInGuild,
    banUser,
    unbanUser,
    banUserInGuild,
    unbanUserInGuild,
    isGuildBanned,
    createTournament,
    getTournamentById,
    updateTournament,
    deleteTournament,
    getAllTournaments,
    getOpenTournamentByChannel,
    getRunningTournamentByGuild,
    countActiveTournaments,
    getTopServers,
    incrementServerSimulators,
    getPlayer,
    updatePlayer,
    addCoins,
    removeCoins,
    addItemToInventory,
    equipItem,
    getTopPlayersByCoins,
    addMatchHistory,
    recordMatchResult,
    getShopCatalog,
    getLiveRankPanels,
    saveLiveRankPanel,
    addLiveRankPanel,
    countLiveRankPanelsByGuild,
    banServer,
    unbanServer,
    setBotNote,
    getBotNote,
    getLiveRankPanelsByGuild,
    removeLiveRankPanel,
    addOwnerHelper,
    isBotOwner,
    isOwnerOrAuthorized
};
