// index.js - Arquivo principal do bot Discord de torneios (Multi-Bot)
require('dotenv').config();
const express = require('express');
const app = express();
const path = require('path');
const fs = require('fs');
const cookieParser = require('cookie-parser');
const session = require('express-session');
const FileStore = require('session-file-store')(session);

// Handlers globais para nunca perder erros silenciosamente nos logs do Render
process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ [UnhandledRejection]', reason);
});

process.on('uncaughtException', (err) => {
    console.error('❌ [UncaughtException]', err);
});

// ==========================================
// 1. CONFIGURAÇÃO EXPRESS (ORDEM CRÍTICA)
// ==========================================
const PORT = process.env.PORT || process.env.VCAP_APP_PORT || 8080;

const sessionPath = path.join(__dirname, 'data', 'sessions');
if (!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, { recursive: true });

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());
app.use(cookieParser());
app.set('trust proxy', 1);
app.use(session({
    store: new FileStore({ path: sessionPath, logFn: () => {} }),
    secret: process.env.SESSION_SECRET || 'simulator-bot-secret-key-2024',
    resave: false,
    saveUninitialized: false,
    cookie: {
        secure: process.env.NODE_ENV === 'production',
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 7 * 24 * 60 * 60 * 1000
    }
}));

// ==========================================
// 2. FUNÇÃO DEPLOY DE COMANDOS (SEM DUPLICAÇÃO)
// ==========================================
let deployingInProgress = false;

async function deployCommands(force = false) {
    if (deployingInProgress) return;

    const pendingClients = clients.filter(c => c.isReady() && (c.botConfig.applicationId || c.application?.id) && (force || !c.commandsRegistered));
    if (pendingClients.length === 0) return;

    deployingInProgress = true;
    try {
        console.log('🔄 Iniciando deploy automático de comandos...');
        const { REST, Routes } = require('discord.js');

        const commands = [];
        const commandsPath = path.join(__dirname, 'commands');
        const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));

        for (const file of commandFiles) {
            const command = require(path.join(commandsPath, file));
            if ('data' in command && 'execute' in command) {
                commands.push(command.data.toJSON());
            }
        }

        console.log(`🚀 Registrando ${commands.length} comandos na API do Discord...`);

        for (const client of pendingClients) {
            const appId = client.botConfig.applicationId || client.application?.id;
            if (appId && client.isReady()) {
                const rest = new REST({ timeout: 15000 }).setToken(client.botConfig.token);
                try {
                    await rest.put(
                        Routes.applicationCommands(appId),
                        { body: commands }
                    );
                    client.commandsRegistered = true;
                    console.log(`✅ [${client.botConfig.name}] Comandos registrados: ${commands.length}`);
                } catch (error) {
                    console.error(`❌ [${client.botConfig.name}] Erro ao registrar comandos:`, error.message);
                }
            }
        }
    } catch (error) {
        console.error('❌ Erro no deploy de comandos:', error);
    } finally {
        deployingInProgress = false;
    }
}

function isAdminHttpAuthorized(req) {
    const secret = process.env.ADMIN_SECRET || process.env.DEPLOY_SECRET;
    if (!secret) return false;
    const provided = req.headers['x-admin-secret'] || req.query.secret;
    return provided === secret;
}

// Endpoint para debug de variáveis de ambiente (sem expor valores sensíveis publicamente)
app.get('/debug-env', (req, res) => {
    const authorized = isAdminHttpAuthorized(req);
    const envVars = {
        BOT_TOKEN_1: process.env.BOT_TOKEN_1 ? '✅ Definido' : '❌ Não definido',
        BOT_TOKEN: process.env.BOT_TOKEN ? '✅ Definido' : '❌ Não definido',
        BOT_TOKEN_2: process.env.BOT_TOKEN_2 ? '✅ Definido' : '❌ Não definido',
        BOT_TOKEN_3: process.env.BOT_TOKEN_3 ? '✅ Definido' : '❌ Não definido',
        BOT_TOKEN_4: process.env.BOT_TOKEN_4 ? '✅ Definido' : '❌ Não definido',
        BOT_TOKEN_5: process.env.BOT_TOKEN_5 ? '✅ Definido' : '❌ Não definido',
        APPLICATION_ID_1: process.env.APPLICATION_ID_1 ? '✅ Definido' : '❌ Não definido',
        APPLICATION_ID: process.env.APPLICATION_ID ? '✅ Definido' : '❌ Não definido',
        OWNER_ID: process.env.OWNER_ID ? '✅ Definido' : '❌ Não definido',
        OWNER_ID_2: process.env.OWNER_ID_2 ? '✅ Definido' : '❌ Não definido'
    };

    res.json({
        timestamp: new Date().toISOString(),
        authorized,
        environment: envVars,
        botConfigs: botConfigs.map(config => ({
            name: config.name,
            hasToken: !!config.token,
            hasApplicationId: !!config.applicationId
        }))
    });
});

// Endpoint para deploy manual de comandos (protegido se ADMIN_SECRET/DEPLOY_SECRET estiver definido)
app.get('/deploy-commands', async (req, res) => {
    if ((process.env.ADMIN_SECRET || process.env.DEPLOY_SECRET) && !isAdminHttpAuthorized(req)) {
        return res.status(403).json({ success: false, error: 'Não autorizado' });
    }
    try {
        console.log('🚀 Deploy manual de comandos solicitado via HTTP...');
        await deployCommands(true);
        res.json({
            success: true,
            message: 'Deploy de comandos executado com sucesso!',
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        console.error('❌ Erro no deploy manual:', error);
        res.status(500).json({
            success: false,
            error: error.message,
            timestamp: new Date().toISOString()
        });
    }
});

// Endpoints de Health Check (Prioridade Máxima para Render / UptimeRobot)
app.get('/ping', (req, res) => res.status(200).send('pong'));
app.get('/health', (req, res) => {
    const botStatuses = clients.map(c => ({
        name: c.botConfig.name,
        ready: c.isReady(),
        wsStatus: c.ws?.status ?? null,
        ping: c.ws?.ping ?? null,
        guilds: c.guilds?.cache?.size ?? 0
    }));
    res.status(200).json({
        status: 'ok',
        uptime: formatUptime(process.uptime()),
        bots: botStatuses,
        timestamp: new Date().toISOString()
    });
});

// ==========================================
// 3. INICIALIZAÇÃO DO SERVIDOR HTTP
// ==========================================
app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌐 Servidor web rodando em 0.0.0.0:${PORT}`);
});

// ==========================================
// 4. CARREGAMENTO DOS CLIENTES DISCORD
// ==========================================
const { Client, GatewayIntentBits, Collection } = require('discord.js');
const { initDatabase } = require('./utils/database');

const botConfigs = [];
const token1 = process.env.BOT_TOKEN_1 || process.env.BOT_TOKEN;
if (token1) botConfigs.push({ name: 'Bot 1', token: token1, applicationId: process.env.APPLICATION_ID_1 || process.env.APPLICATION_ID || null });
if (process.env.BOT_TOKEN_2) botConfigs.push({ name: 'Bot 2', token: process.env.BOT_TOKEN_2, applicationId: process.env.APPLICATION_ID_2 || null });
if (process.env.BOT_TOKEN_3) botConfigs.push({ name: 'Bot 3', token: process.env.BOT_TOKEN_3, applicationId: process.env.APPLICATION_ID_3 || null });
if (process.env.BOT_TOKEN_4) botConfigs.push({ name: 'Bot 4', token: process.env.BOT_TOKEN_4, applicationId: process.env.APPLICATION_ID_4 || null });
if (process.env.BOT_TOKEN_5) botConfigs.push({ name: 'Bot 5', token: process.env.BOT_TOKEN_5, applicationId: process.env.APPLICATION_ID_5 || null });

console.log(`📦 Configurações de bots criadas: ${botConfigs.length}`);

const clients = [];

function createClient(config) {
    const client = new Client({
        intents: [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildMessages,
            GatewayIntentBits.MessageContent
        ],
        rest: {
            timeout: 15000,
            retries: 1,
            rejectOnRateLimit: (info) => {
                // Interações expiram em 3s no Discord: nunca esperar > 2.5s em fila de rate limit
                if (info.route && info.route.includes('/interactions/')) {
                    return info.timeToReset > 2500;
                }
                // Evita que qualquer rate limit longo (ex: 1h no IP compartilhado do Render) trave a fila do REST
                return info.timeToReset > 20000;
            }
        }
    });
    client.botConfig = config;
    client.commands = new Collection();
    client.disconnectedSince = null;
    client.reconnectingAttempt = false;
    client.rateLimitedUntil = null;

    const { loadCommands } = require('./handlers/commandHandler');
    loadCommands(client);

    // Logs detalhados de Gateway / REST para diagnosticar qualquer queda ou rate-limit no Render
    client.on('error', (err) => {
        console.error(`❌ [${config.name}] Client error:`, err);
    });
    client.on('warn', (info) => {
        console.warn(`⚠️ [${config.name}] Client warn:`, info);
    });
    client.on('shardError', (err, shardId) => {
        console.error(`❌ [${config.name}] Shard ${shardId} error:`, err);
    });
    client.on('shardDisconnect', (event, shardId) => {
        console.warn(`🔌 [${config.name}] Shard ${shardId} desconectada (code=${event?.code}, reason=${event?.reason || 'N/A'})`);
        if (!client.disconnectedSince) {
            client.disconnectedSince = Date.now();
        }
    });
    client.on('shardReconnecting', (shardId) => {
        console.log(`🔄 [${config.name}] Shard ${shardId} reconectando...`);
    });
    client.on('shardResume', (shardId, replayedEvents) => {
        console.log(`✅ [${config.name}] Shard ${shardId} reconectada (${replayedEvents} eventos)`);
        client.disconnectedSince = null;
        client.rateLimitedUntil = null;
    });
    client.on('invalidated', () => {
        console.error(`🚨 [${config.name}] Sessão invalidada pelo Discord! Tentando reconectar...`);
        client.disconnectedSince = Date.now();
    });
    client.rest.on('rateLimited', (info) => {
        console.warn(`⏳ [${config.name}] REST Rate Limited: route=${info.route}, timeToReset=${info.timeToReset}ms, global=${info.global}`);
        if (info.route?.includes('/gateway/bot') && info.timeToReset > 15000) {
            client.rateLimitedUntil = Date.now() + info.timeToReset + 5000;
        }
    });
    client.rest.on('restDebug', (info) => {
        if (typeof info === 'string' && /429|global|waiting|retry|cloudflare|abort|timeout/i.test(info)) {
            console.warn(`🔍 [${config.name}] REST Debug: ${info}`);
            if (info.includes('/gateway/bot')) {
                const match = info.match(/Retry After\s*:\s*(\d+)ms/i);
                if (match) {
                    const retryMs = parseInt(match[1], 10);
                    if (retryMs > 15000) {
                        client.rateLimitedUntil = Date.now() + retryMs + 5000;
                        const mins = Math.ceil(retryMs / 60000);
                        console.warn(`⏸️ [${config.name}] Cooldown de /gateway/bot detectado (~${mins} min). Watchdog aguardará sem spammar login.`);
                    }
                }
            }
        }
    });

    // Evento Ready
    const readyEvent = require('./events/ready');
    client.once('clientReady', async () => {
        client.disconnectedSince = null;
        if (!client.botConfig.applicationId && client.application) {
            client.botConfig.applicationId = client.application.id;
        }
        try {
            await readyEvent.execute(client);
        } catch (error) {
            console.error(`Erro Ready ${config.name}:`, error);
        }
        if (!client.commandsRegistered) {
            setTimeout(() => {
                deployCommands(false);
            }, 3000);
        }
    });

    // Evento InteractionCreate
    const interactionHandler = require('./events/interactionCreate');
    client.on('interactionCreate', async (interaction) => {
        try {
            await interactionHandler.execute(interaction);
        } catch (err) {
            console.error(`❌ [${config.name}] Erro não tratado no interactionCreate:`, err);
        }
    });

    // Evento GuildCreate (banimento de servidores e boas-vindas)
    const guildCreateHandler = require('./events/guildCreate');
    client.on('guildCreate', async (guild) => {
        try {
            await guildCreateHandler.execute(guild);
        } catch (err) {
            console.error(`❌ [${config.name}] Erro no guildCreate:`, err);
        }
    });

    // Evento GuildDelete
    const guildDeleteHandler = require('./events/guildDelete');
    client.on('guildDelete', async (guild) => {
        try {
            await guildDeleteHandler.execute(guild);
        } catch (err) {
            console.error(`❌ [${config.name}] Erro no guildDelete:`, err);
        }
    });

    // Evento MessageCreate (Kaori)
    const messageCreateHandler = require('./events/messageCreate');
    client.on('messageCreate', async (message) => {
        try {
            await messageCreateHandler.execute(message);
        } catch (err) {
            console.error(`❌ [${config.name}] Erro no messageCreate:`, err);
        }
    });

    // Evento MessageDelete (limpeza de painéis de rank ao vivo)
    const messageDeleteHandler = require('./events/messageDelete');
    client.on('messageDelete', async (message) => {
        try {
            await messageDeleteHandler.execute(message);
        } catch (err) {
            console.error(`❌ [${config.name}] Erro no messageDelete:`, err);
        }
    });

    return client;
}

for (const config of botConfigs) {
    clients.push(createClient(config));
}

// Watchdog do Gateway: evita que o bot fique zumbi (HTTP /ping 200 mas Discord offline/travado)
setInterval(async () => {
    for (const client of clients) {
        try {
            const isHealthy = client.isReady() && client.ws?.status === 0;
            if (isHealthy) {
                client.disconnectedSince = null;
                client.rateLimitedUntil = null;
                continue;
            }

            // Se o Discord aplicou cooldown no /gateway/bot, aguarda o tempo exato sem martelar login nem reiniciar
            if (client.rateLimitedUntil) {
                if (Date.now() < client.rateLimitedUntil) {
                    continue;
                }
                client.rateLimitedUntil = null;
                if (!client.reconnectingAttempt) {
                    client.reconnectingAttempt = true;
                    console.log(`🔄 [${client.botConfig.name}] Cooldown de /gateway/bot finalizado. Tentando login limpo...`);
                    try {
                        client.destroy();
                        await client.login(client.botConfig.token);
                        client.disconnectedSince = null;
                        console.log(`✅ [${client.botConfig.name}] Login pós-cooldown concluído!`);
                    } catch (err) {
                        console.error(`❌ [${client.botConfig.name}] Erro no login pós-cooldown:`, err.message);
                    } finally {
                        client.reconnectingAttempt = false;
                    }
                }
                continue;
            }

            if (!client.disconnectedSince) {
                client.disconnectedSince = Date.now();
                continue;
            }

            const downMs = Date.now() - client.disconnectedSince;
            if (downMs >= 3 * 60 * 1000 && !client.reconnectingAttempt) {
                client.reconnectingAttempt = true;
                console.warn(`⚠️ [${client.botConfig.name}] Gateway fora há ${Math.round(downMs / 1000)}s (wsStatus=${client.ws?.status}). Tentando reconexão...`);
                try {
                    client.destroy();
                    await client.login(client.botConfig.token);
                    client.disconnectedSince = null;
                    console.log(`✅ [${client.botConfig.name}] Reconexão bem-sucedida pelo watchdog!`);
                } catch (reloginErr) {
                    console.error(`❌ [${client.botConfig.name}] Falha ao reconectar:`, reloginErr.message);
                    if (reloginErr.timeToReset && reloginErr.timeToReset > 15000) {
                        client.rateLimitedUntil = Date.now() + reloginErr.timeToReset + 5000;
                    } else if (downMs >= 6 * 60 * 1000 && !client.rateLimitedUntil) {
                        console.error(`🚨 [${client.botConfig.name}] Gateway irrecuperável há >6 min. Reiniciando processo para o Render subir limpo...`);
                        process.exit(1);
                    }
                } finally {
                    client.reconnectingAttempt = false;
                }
            }
        } catch (err) {
            console.error('Erro no watchdog do Gateway:', err.message);
        }
    }
}, 60 * 1000);

// ==========================================
// 5. ROTAS DO DASHBOARD (COM CACHE ANTI-429)
// ==========================================
function formatUptime(seconds) {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    return `${d > 0 ? d + 'd ' : ''}${h > 0 ? h + 'h ' : ''}${m > 0 ? m + 'm ' : ''}${s}s`;
}

let dashboardCache = { data: null, expiresAt: 0 };
let dashboardInFlight = null;

async function buildDashboardData() {
    const now = Date.now();
    if (dashboardCache.data && now < dashboardCache.expiresAt) {
        dashboardCache.data.stats.uptime = formatUptime(process.uptime());
        return dashboardCache.data;
    }

    if (dashboardInFlight) {
        return dashboardInFlight;
    }

    dashboardInFlight = (async () => {
        const readyClients = clients.filter(c => c.isReady());
        if (readyClients.length === 0) {
            return null;
        }

        const primaryClient = readyClients[0];
        const { getRankGlobal, countActiveTournaments, getTopServers } = require('./utils/database');
        const activeSimulators = await countActiveTournaments();
        const topPlayers = await getRankGlobal(10);

        // Usa apenas cache local para nunca gerar tempestade de requests REST no dashboard
        const rankGlobalWithNames = topPlayers.map((player) => {
            let username = 'Jogador Desconhecido';
            for (const client of readyClients) {
                const cached = client.users.cache.get(player.user_id);
                if (cached) {
                    username = cached.displayName || cached.username;
                    break;
                }
            }
            return { id: player.user_id, username, wins: player.wins || 0, points: player.points || 0 };
        });

        const topServersData = await getTopServers(10);
        const topServers = [];
        for (const server of topServersData) {
            if (topServers.length >= 3) break;
            for (const client of readyClients) {
                const guild = client.guilds.cache.get(server.guildId);
                if (guild) {
                    const inviteUrl = guild.vanityURLCode ? `https://discord.gg/${guild.vanityURLCode}` : null;
                    topServers.push({
                        name: guild.name,
                        icon: guild.iconURL(),
                        memberCount: guild.memberCount,
                        simulatorsCreated: server.simulatorsCreated,
                        inviteUrl
                    });
                    break;
                }
            }
        }

        let totalGuilds = 0;
        let totalUsers = 0;
        const allGuilds = [];
        for (const client of readyClients) {
            totalGuilds += client.guilds.cache.size;
            totalUsers += client.guilds.cache.reduce((acc, guild) => acc + (guild.memberCount || 0), 0);
            client.guilds.cache.forEach(g => allGuilds.push({ name: g.name, memberCount: g.memberCount || 0, icon: g.iconURL() }));
        }

        allGuilds.sort((a, b) => b.memberCount - a.memberCount);

        const data = {
            bot: {
                username: primaryClient.user.username,
                avatar: primaryClient.user.displayAvatarURL(),
                tag: primaryClient.user.tag
            },
            stats: {
                totalGuilds,
                totalUsers,
                totalCommands: primaryClient.commands.size,
                totalPlayers: topPlayers.length,
                activeSimulators,
                uptime: formatUptime(process.uptime()),
                totalBots: clients.length,
                onlineBots: readyClients.length
            },
            ready: true,
            rankGlobal: rankGlobalWithNames,
            topServers,
            guilds: allGuilds,
            bots: readyClients.map(c => ({
                username: c.user.username,
                avatar: c.user.displayAvatarURL(),
                tag: c.user.tag,
                guilds: c.guilds.cache.size
            }))
        };

        dashboardCache = { data, expiresAt: Date.now() + 60 * 1000 };
        return data;
    })().finally(() => {
        dashboardInFlight = null;
    });

    return dashboardInFlight;
}

app.get('/', async (req, res) => {
    try {
        const data = await buildDashboardData();
        if (!data) {
            return res.render('dashboard', {
                bot: null, stats: null, ready: false, bots: [], rankGlobal: [], topServers: [], guilds: []
            });
        }
        res.render('dashboard', data);
    } catch (error) {
        console.error('Erro ao carregar dashboard:', error);
        res.status(500).send('Erro ao carregar dashboard');
    }
});

app.get('/api/stats', async (req, res) => {
    try {
        const data = await buildDashboardData();
        if (!data) {
            return res.json({ ready: false, stats: null });
        }
        res.json({ ready: true, stats: data.stats });
    } catch (error) {
        res.status(500).json({ ready: false, error: 'Erro ao obter estatísticas' });
    }
});

app.get('/loja', async (req, res) => {
    try {
        const { getShopCatalog, getTopPlayersByCoins, getPlayer } = require('./utils/database');
        const catalog = getShopCatalog();
        const topBuyers = await getTopPlayersByCoins(5);
        const readyClients = clients.filter(c => c.isReady());
        const primaryClient = readyClients.length > 0 ? readyClients[0] : null;
        let user = null;
        if (req.session && req.session.user) {
            const playerData = await getPlayer(req.session.user.id);
            user = { ...req.session.user, coins: playerData?.coins || 0 };
        }
        res.render('loja', {
            catalog,
            topBuyers,
            user,
            bot: primaryClient ? { username: primaryClient.user.username, avatar: primaryClient.user.displayAvatarURL(), tag: primaryClient.user.tag } : null,
            ready: readyClients.length > 0
        });
    } catch (error) {
        console.error('Erro ao carregar loja:', error);
        res.status(500).send('Erro ao carregar loja');
    }
});

// ==========================================
// 6. BANCO DE DADOS E LOGIN DOS BOTS
// ==========================================
async function start() {
    try {
        await initDatabase();

        const loginPromises = clients.map(client =>
            client.login(client.botConfig.token)
                .then(() => {
                    console.log(`✅ [${client.botConfig.name}] Login concluído.`);
                })
                .catch(err => {
                    console.error(`❌ [${client.botConfig.name}] Falha no login:`, err.message);
                    if (err.timeToReset && err.timeToReset > 15000) {
                        client.rateLimitedUntil = Date.now() + err.timeToReset + 5000;
                    }
                })
        );

        await Promise.allSettled(loginPromises);

        // Executa o deploy de comandos UMA ÚNICA VEZ após os bots conectarem
        setTimeout(() => {
            deployCommands(false);
        }, 5000);
    } catch (error) {
        console.error('Erro na inicialização:', error);
    }
}

setTimeout(start, 500);
module.exports = { clients };
