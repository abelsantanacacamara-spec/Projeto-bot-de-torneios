// servidores.js - Comando para o dono listar servidores
const { SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits } = require('discord.js');
const { isOwnerOrAuthorized } = require('../utils/database');
const { createBlueEmbed, createErrorEmbed } = require('../utils/embeds');
const { getEmojis } = require('../utils/emojis');

const serverNavigation = new Map();

module.exports = {
    data: new SlashCommandBuilder()
        .setName('servidores')
        .setDescription('[DONO] Lista todos os servidores do bot')
        .addStringOption(option =>
            option.setName('ordem')
                .setDescription('Ordenar servidores por')
                .addChoices(
                    { name: 'Mais membros', value: 'mais_membros' },
                    { name: 'Menos membros', value: 'menos_membros' }
                )),

    async execute(interaction) {
        const emojis = getEmojis(interaction.client);

        if (!(await isOwnerOrAuthorized(interaction.user.id))) {
            return interaction.reply({
                embeds: [createErrorEmbed(`${emojis.negative} Apenas o dono do bot pode usar este comando.`, interaction.client)],
                flags: MessageFlags.Ephemeral
            });
        }

        const ordem = interaction.options.getString('ordem');

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        try {
            const guilds = interaction.client.guilds.cache;

            if (guilds.size === 0) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} O bot não está em nenhum servidor.`, interaction.client)]
                });
            }

            // Monta lista sem fazer requests para TODOS os servidores de uma vez (evita timeout e rate-limit)
            const guildsList = [];
            for (const [, guild] of guilds) {
                guildsList.push({
                    name: guild.name,
                    id: guild.id,
                    memberCount: guild.memberCount || 0,
                    invite: null
                });
            }

            if (ordem === 'mais_membros') {
                guildsList.sort((a, b) => b.memberCount - a.memberCount);
            } else if (ordem === 'menos_membros') {
                guildsList.sort((a, b) => a.memberCount - b.memberCount);
            }

            const navigationId = `${interaction.user.id}_${Date.now()}`;
            serverNavigation.set(navigationId, {
                client: interaction.client,
                guilds: guildsList,
                currentPage: 0,
                totalPages: Math.ceil(guildsList.length / 5),
                userId: interaction.user.id,
                collector: null
            });

            await displayPage(interaction, navigationId, 0, emojis);
        } catch (error) {
            console.error('Erro no comando servidores:', error);
            await interaction.editReply({
                embeds: [createErrorEmbed(`${emojis.negative} Erro ao listar servidores.`, interaction.client)]
            }).catch(() => {});
        }
    }
};

async function resolveGuildInvite(client, guildEntry) {
    if (guildEntry.invite !== null) return guildEntry.invite;

    const guild = client.guilds.cache.get(guildEntry.id);
    if (!guild) {
        guildEntry.invite = 'Servidor indisponível';
        return guildEntry.invite;
    }

    try {
        const me = guild.members.me || await guild.members.fetch(client.user.id).catch(() => null);
        if (me && me.permissions.has(PermissionFlagsBits.ManageGuild)) {
            const existingInvites = await Promise.race([
                guild.invites.fetch(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000))
            ]).catch(() => null);

            const reusable = existingInvites?.find(inv => inv.maxAge === 0) || existingInvites?.first();
            if (reusable) {
                guildEntry.invite = reusable.url;
                return guildEntry.invite;
            }
        }

        const channel = guild.channels.cache.find(ch =>
            ch.type === ChannelType.GuildText &&
            me &&
            ch.permissionsFor(me)?.has(PermissionFlagsBits.CreateInstantInvite)
        );

        if (channel) {
            const invite = await Promise.race([
                channel.createInvite({ maxAge: 0, maxUses: 0 }),
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000))
            ]);
            guildEntry.invite = invite.url;
            return guildEntry.invite;
        }
    } catch (_) {}

    guildEntry.invite = 'Sem permissão para convite';
    return guildEntry.invite;
}

async function displayPage(interaction, navigationId, pageNumber, emojis) {
    const navigation = serverNavigation.get(navigationId);

    if (!navigation || navigation.userId !== interaction.user.id) {
        const payload = {
            embeds: [createErrorEmbed('Sessão de navegação expirada.', interaction.client)],
            components: []
        };
        if (interaction.replied || interaction.deferred) {
            return interaction.editReply(payload);
        }
        return interaction.update(payload).catch(() => {});
    }

    const { guilds, totalPages, client } = navigation;
    const safePage = Math.max(0, Math.min(pageNumber, totalPages - 1));
    navigation.currentPage = safePage;

    const startIndex = safePage * 5;
    const endIndex = Math.min(startIndex + 5, guilds.length);
    const pageGuilds = guilds.slice(startIndex, endIndex);

    // Resolve convites apenas dos 5 servidores exibidos nesta página
    await Promise.allSettled(pageGuilds.map(g => resolveGuildInvite(client, g)));

    const fields = pageGuilds.map(g => {
        const inviteLine = g.invite && g.invite.startsWith('http')
            ? `${emojis.presentepixel} [Convite](${g.invite})`
            : `${emojis.presentepixel} ${g.invite}`;
        return {
            name: `${g.name} (${g.memberCount} membros)`,
            value: `${emojis.pergaminhopixel} ID: \`${g.id}\`\n${inviteLine}`,
            inline: false
        };
    });

    const row = new ActionRowBuilder();
    if (safePage > 0) {
        row.addComponents(
            new ButtonBuilder()
                .setCustomId(`prev_${navigationId}`)
                .setLabel('◀ Anterior')
                .setStyle(ButtonStyle.Secondary)
        );
    }
    if (safePage < totalPages - 1) {
        row.addComponents(
            new ButtonBuilder()
                .setCustomId(`next_${navigationId}`)
                .setLabel('Próximo ▶')
                .setStyle(ButtonStyle.Secondary)
        );
    }

    const embed = createBlueEmbed({
        title: `${emojis.trofeupixel} Servidores do Bot (${guilds.length} total)`,
        description: `Página ${safePage + 1} de ${totalPages}`,
        fields,
        timestamp: true
    });

    const payload = {
        embeds: [embed],
        components: row.components.length > 0 ? [row] : []
    };

    const replyMessage = await interaction.editReply(payload);

    if (!navigation.collector && replyMessage && typeof replyMessage.createMessageComponentCollector === 'function') {
        const filter = i => i.user.id === navigation.userId && (
            i.customId === `prev_${navigationId}` ||
            i.customId === `next_${navigationId}`
        );

        navigation.collector = replyMessage.createMessageComponentCollector({
            filter,
            time: 300000
        });

        navigation.collector.on('collect', async i => {
            try {
                await i.deferUpdate();
                const action = i.customId.startsWith('prev_') ? 'prev' : 'next';
                const nextPage = action === 'prev'
                    ? Math.max(0, navigation.currentPage - 1)
                    : Math.min(navigation.totalPages - 1, navigation.currentPage + 1);
                await displayPage(i, navigationId, nextPage, emojis);
            } catch (err) {
                console.error('Erro na paginação de servidores:', err.message);
            }
        });

        navigation.collector.on('end', () => {
            serverNavigation.delete(navigationId);
        });
    }
}
