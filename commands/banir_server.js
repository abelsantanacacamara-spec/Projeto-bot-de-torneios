// banir_server.js - Comando para o dono banir um servidor
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { banServer, isGuildBanned, isOwnerOrAuthorized } = require('../utils/database');
const { createErrorEmbed, createSuccessEmbed, createBlueEmbed } = require('../utils/embeds');
const { getEmojis } = require('../utils/emojis');
const { notifyGuildBeforeLeaving } = require('../handlers/buttonHandler');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('banir_server')
        .setDescription('[DONO] Bane um servidor de usar o bot')
        .addStringOption(option =>
            option.setName('server_id')
                .setDescription('ID do servidor')
                .setRequired(true)),

    async execute(interaction) {
        const emojis = getEmojis(interaction.client);
        const authorized = await isOwnerOrAuthorized(interaction.user.id);
        if (!authorized) {
            return interaction.reply({
                embeds: [createErrorEmbed(`${emojis.negative} Apenas o dono do bot pode usar este comando.`, interaction.client)],
                flags: MessageFlags.Ephemeral
            });
        }

        const guildId = interaction.options.getString('server_id').trim();
        if (!/^\d{17,20}$/.test(guildId)) {
            return interaction.reply({
                embeds: [createErrorEmbed(`${emojis.negative} ID de servidor inválido.`, interaction.client)],
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        try {
            const alreadyBanned = await isGuildBanned(guildId);
            if (alreadyBanned) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} Este servidor já está banido.`, interaction.client)]
                });
            }

            await banServer(guildId, 'Banido manualmente pelo dono');
            console.log(`🚫 [banir_server] Servidor ${guildId} foi banido por ${interaction.user.tag}`);
        } catch (error) {
            console.error('Erro ao banir servidor:', error);
            return interaction.editReply({
                embeds: [createErrorEmbed(`${emojis.negative} Erro ao salvar o banimento no banco de dados.`, interaction.client)]
            });
        }

        const guild = interaction.client.guilds.cache.get(guildId) ||
            await interaction.client.guilds.fetch(guildId).catch(() => null);
        let leftServer = false;
        let notified = false;

        if (guild) {
            // Envia a mensagem de aviso NO SERVIDOR e para o dono ANTES de sair
            const banNoticeEmbed = createBlueEmbed({
                title: `${emojis.negative} Servidor Banido`,
                description: `Este servidor foi banido de usar este bot pelo administrador do bot. O bot sairá agora.`,
                timestamp: true
            });

            notified = await notifyGuildBeforeLeaving(guild, banNoticeEmbed);

            try {
                const owner = await guild.fetchOwner();
                await owner.send(`${emojis.negative} Seu servidor **${guild.name}** (\`${guildId}\`) foi banido de usar este bot.`).catch(() => {});
            } catch (_) {}

            // Se o comando foi executado DENTRO do próprio servidor banido, responde antes de sair
            if (interaction.guildId === guildId) {
                await interaction.editReply({
                    embeds: [createSuccessEmbed(
                        `${emojis.positive} Servidor \`${guildId}\` banido com sucesso.${notified ? ' Aviso enviado no servidor antes de sair.' : ''} Saindo agora...`,
                        interaction.client
                    )]
                });
                try {
                    await guild.leave();
                } catch (error) {
                    console.error('Erro ao sair do servidor banido:', error);
                }
                return;
            }

            try {
                await guild.leave();
                leftServer = true;
                console.log(`✅ Bot saiu do servidor banido: ${guild.name} (ID: ${guildId})`);
            } catch (error) {
                console.error('Erro ao sair do servidor banido:', error);
            }
        }

        const message = leftServer
            ? `${emojis.positive} Servidor \`${guildId}\` foi banido com sucesso${notified ? ', avisado' : ''} e o bot saiu dele.`
            : `${emojis.positive} Servidor \`${guildId}\` foi banido com sucesso. O bot não estava no servidor.`;

        await interaction.editReply({
            embeds: [createSuccessEmbed(message, interaction.client)]
        });
    }
};
