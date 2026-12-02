// simulador2v2.js - Comando para criar simulador 2v2
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { readConfig, isUserBanned, isUserBannedInGuild, isOwnerOrAuthorized } = require('../utils/database');
const { createErrorEmbed, createSuccessEmbed, createRedEmbed } = require('../utils/embeds');
const { createSimulator } = require('../systems/tournament/manager');
const { getEmojis } = require('../utils/emojis');
const { getGuildLanguage } = require('../utils/lang');
const { t } = require('../utils/i18n');
const path = require('path');

const VALID_QUANTITIES = [4, 8, 16, 32, 64]; // Divisível por 2

module.exports = {
    data: new SlashCommandBuilder()
        .setName('simulador2v2')
        .setDescription('Cria um simulador 2v2')
        .addStringOption(option =>
            option.setName('jogo')
                .setDescription('Nome do jogo')
                .setRequired(true))
        .addStringOption(option =>
            option.setName('versao')
                .setDescription('Versão do jogo')
                .setRequired(true))
        .addStringOption(option =>
            option.setName('modo_mapa')
                .setDescription('Modo/Mapa de jogo')
                .setRequired(true))
        .addIntegerOption(option =>
            option.setName('jogadores')
                .setDescription('Quantidade total de jogadores (4, 8, 16, 32 ou 64)')
                .setRequired(true)
                .addChoices(
                    { name: '4 jogadores (2 times)', value: 4 },
                    { name: '8 jogadores (4 times)', value: 8 },
                    { name: '16 jogadores (8 times)', value: 16 },
                    { name: '32 jogadores (16 times)', value: 32 },
                    { name: '64 jogadores (32 times)', value: 64 }
                ))
        .addStringOption(option =>
            option.setName('escolha_times')
                .setDescription('Como os times serão formados')
                .setRequired(true)
                .addChoices(
                    { name: 'Aleatório (bot distribui)', value: 'aleatorio' },
                    { name: 'Manual (jogadores escolhem)', value: 'manual' }
                ))
        .addStringOption(option =>
            option.setName('start')
                .setDescription('Quando o simulador deve iniciar')
                .setRequired(true)
                .addChoices(
                    { name: 'Automático (inicia quando lotar)', value: 'automatico' },
                    { name: 'Manual (botão para iniciar)', value: 'manual' }
                ))
        .addStringOption(option =>
            option.setName('premio')
                .setDescription('Prêmio do torneio (opcional)')
                .setRequired(false)),

    async execute(interaction) {
        const lang = await getGuildLanguage(interaction.guildId);
        const jogo = interaction.options.getString('jogo');
        const versao = interaction.options.getString('versao');
        const modo = interaction.options.getString('modo_mapa');
        const jogadores = interaction.options.getInteger('jogadores');
        const escolhaTimes = interaction.options.getString('escolha_times');
        const startMode = interaction.options.getString('start');
        const premio = interaction.options.getString('premio') || t(lang, 'no_prize');

        const emojis = getEmojis(interaction.client);

        if (await isUserBanned(interaction.user.id)) {
            return interaction.reply({
                embeds: [createRedEmbed({
                    title: `${emojis.negative} ${t(lang, 'banned_global_title')}`,
                    description: t(lang, 'banned_global_desc'),
                    timestamp: true
                })],
                flags: MessageFlags.Ephemeral
            });
        }

        if (await isUserBannedInGuild(interaction.user.id, interaction.guildId)) {
            return interaction.reply({
                embeds: [createErrorEmbed(t(lang, 'banned_local'), interaction.client)],
                flags: MessageFlags.Ephemeral
            });
        }

        if (!VALID_QUANTITIES.includes(jogadores)) {
            return interaction.reply({
                embeds: [createErrorEmbed(
                    `${emojis.negative} ${t(lang, 'invalid_quantity_2v2', { quantities: VALID_QUANTITIES.join(', ') })}`
                )],
                flags: MessageFlags.Ephemeral
            });
        }

        // Busca configuração sempre com a chave 'guild_config'
        let config = await readConfig('guild_config', {});
        if (!config || typeof config !== 'object') {
            config = {};
        }
        const guildConfig = config[interaction.guildId] || {};
        const simuCreatorRole = guildConfig.simuCreatorRole;

        console.log(`🔍 Verificando cargo para guild ${interaction.guildId}: ${simuCreatorRole || 'não configurado'}`);

        if (!guildConfig || !simuCreatorRole) {
            return interaction.reply({
                embeds: [createErrorEmbed(
                    `${emojis.negative} ${t(lang, 'no_simu_role_configured')}`
                )],
                flags: MessageFlags.Ephemeral
            });
        }

        const hasRole = interaction.member.roles.cache.has(simuCreatorRole);
        if (!hasRole && !(await isOwnerOrAuthorized(interaction.user.id))) {
            return interaction.reply({
                embeds: [createErrorEmbed(`${emojis.negative} ${t(lang, 'no_permission_create_simu')}`)],
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply();

        try {
            await createSimulator(interaction.client, interaction.guild, interaction.user, {
                mode: '2v2',
                jogo,
                versao,
                modo,
                maxPlayers: jogadores,
                teamSelection: escolhaTimes,
                startMode: startMode,
                prize: premio,
                channel: interaction.channel
            });

            // Remove a resposta do defer já que o painel é a confirmação
            await interaction.deleteReply().catch(() => {});
        } catch (error) {
            console.error('Erro ao criar simulador:', error);
            const msg = error.message && error.message.includes('permissão')
                ? error.message
                : t(lang, 'error_create_simulator');
            await interaction.editReply({
                embeds: [createErrorEmbed(`${emojis.negative} ${msg}`)]
            }).catch(() => {});
        }
    }
};