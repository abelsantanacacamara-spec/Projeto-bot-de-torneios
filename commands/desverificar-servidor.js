// desverificar-servidor.js - Comando para o dono remover/apagar o cargo de verificação de um servidor
const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { isOwnerOrAuthorized, readConfig, writeConfig } = require('../utils/database');
const { createErrorEmbed, createSuccessEmbed } = require('../utils/embeds');
const { getEmojis } = require('../utils/emojis');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('desverificar-servidor')
        .setDescription('[DONO] Remove e apaga o cargo de verificação criado no servidor')
        .addRoleOption(option =>
            option.setName('cargo')
                .setDescription('(Opcional) Cargo específico para apagar (se usado no servidor atual)')
                .setRequired(false))
        .addStringOption(option =>
            option.setName('nome_cargo')
                .setDescription('(Opcional) Nome do cargo para apagar caso não esteja salvo')
                .setRequired(false))
        .addStringOption(option =>
            option.setName('servidor_id')
                .setDescription('(Opcional) ID do servidor (se não informado, usa o servidor atual)')
                .setRequired(false)),

    async execute(interaction) {
        const emojis = getEmojis(interaction.client);

        const authorized = await isOwnerOrAuthorized(interaction.user.id);
        if (!authorized) {
            return interaction.reply({
                embeds: [createErrorEmbed(`${emojis.negative} Apenas o dono do bot pode usar este comando.`, interaction.client)],
                flags: MessageFlags.Ephemeral
            });
        }

        const serverId = interaction.options.getString('servidor_id')?.trim();
        const roleOption = interaction.options.getRole('cargo');
        const roleNameOption = interaction.options.getString('nome_cargo')?.trim();

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        try {
            let guild;
            if (serverId) {
                guild = interaction.client.guilds.cache.get(serverId) ||
                    await interaction.client.guilds.fetch(serverId).catch(() => null);
                if (!guild) {
                    return interaction.editReply({
                        embeds: [createErrorEmbed(`${emojis.negative} Servidor não encontrado.`, interaction.client)]
                    });
                }
            } else {
                guild = interaction.guild;
                if (!guild) {
                    return interaction.editReply({
                        embeds: [createErrorEmbed(`${emojis.negative} Use este comando dentro de um servidor ou informe \`servidor_id\`.`, interaction.client)]
                    });
                }
            }

            const botMember = guild.members.me || await guild.members.fetch(interaction.client.user.id);
            if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} Eu não tenho permissão para gerenciar/apagar cargos em **${guild.name}**.`, interaction.client)]
                });
            }

            const specialRolesMap = await readConfig('special_roles', {});
            const savedRoleId = specialRolesMap[guild.id];

            let targetRole = null;
            if (roleOption && roleOption.guild?.id === guild.id) {
                targetRole = roleOption;
            } else if (savedRoleId) {
                targetRole = guild.roles.cache.get(savedRoleId) ||
                    await guild.roles.fetch(savedRoleId).catch(() => null);
            }

            if (!targetRole) {
                const searchName = (roleNameOption || 'papai do simulator bot').toLowerCase();
                targetRole = guild.roles.cache.find(r => r.name.toLowerCase() === searchName) || null;
            }

            if (!targetRole) {
                if (savedRoleId) {
                    delete specialRolesMap[guild.id];
                    await writeConfig('special_roles', specialRolesMap);
                }
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} Nenhum cargo de verificação encontrado em **${guild.name}** para apagar.`, interaction.client)]
                });
            }

            if (targetRole.id === guild.id || targetRole.managed) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} Não é possível apagar o cargo **${targetRole.name}** (cargo padrão ou gerenciado por integração).`, interaction.client)]
                });
            }

            if (targetRole.position >= botMember.roles.highest.position) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} O cargo **${targetRole.name}** está acima ou no mesmo nível do meu cargo mais alto e não pode ser apagado.`, interaction.client)]
                });
            }

            const deletedName = targetRole.name;
            const deletedId = targetRole.id;

            await targetRole.delete(`Servidor desverificado por ${interaction.user.tag}`);

            if (specialRolesMap[guild.id]) {
                delete specialRolesMap[guild.id];
                await writeConfig('special_roles', specialRolesMap);
            }

            await interaction.editReply({
                embeds: [createSuccessEmbed(
                    `${emojis.positive} **Servidor Desverificado!**\n\n` +
                    `${emojis.raiopixel} **Servidor:** ${guild.name} (\`${guild.id}\`)\n` +
                    `🗑️ **Cargo apagado:** ${deletedName} (\`${deletedId}\`)`,
                    interaction.client
                )]
            });
        } catch (error) {
            console.error('Erro ao desverificar servidor:', error);
            await interaction.editReply({
                embeds: [createErrorEmbed(`${emojis.negative} Erro ao desverificar servidor: ${error.message}`, interaction.client)]
            }).catch(() => {});
        }
    }
};
