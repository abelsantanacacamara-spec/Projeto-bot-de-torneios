// verificar-servidor.js - Comando para o dono verificar um servidor e criar/atribuir cargo personalizado
const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { isOwnerOrAuthorized, readConfig, writeConfig } = require('../utils/database');
const { createErrorEmbed, createSuccessEmbed, BLUE_COLOR } = require('../utils/embeds');
const { getEmojis } = require('../utils/emojis');

const COLOR_PRESETS = {
    azul: 0x0099FF,
    'azul-escuro': 0x1E3A8A,
    ciano: 0x00FFFF,
    vermelho: 0xFF0000,
    verde: 0x22C55E,
    roxo: 0x8B5CF6,
    rosa: 0xEC4899,
    dourado: 0xF59E0B,
    amarelo: 0xFACC15,
    laranja: 0xF97316,
    branco: 0xFFFFFF,
    preto: 0x111827
};

const PERMISSION_PRESETS = {
    administrador: {
        label: 'Administrador (Acesso Total)',
        flags: [PermissionFlagsBits.Administrator]
    },
    gerenciar_servidor: {
        label: 'Gerenciar Servidor (Gerenciar Servidor, Cargos e Canais)',
        flags: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.UseApplicationCommands,
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.ManageRoles,
            PermissionFlagsBits.ManageGuild,
            PermissionFlagsBits.ManageMessages,
            PermissionFlagsBits.MentionEveryone
        ]
    },
    moderador: {
        label: 'Moderador (Banir, Expulsar, Gerenciar Mensagens)',
        flags: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.UseApplicationCommands,
            PermissionFlagsBits.ManageMessages,
            PermissionFlagsBits.KickMembers,
            PermissionFlagsBits.BanMembers,
            PermissionFlagsBits.ModerateMembers
        ]
    },
    mediador: {
        label: 'Mediador (Gerenciar Mensagens e Canais)',
        flags: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.UseApplicationCommands,
            PermissionFlagsBits.ManageMessages,
            PermissionFlagsBits.ManageChannels
        ]
    },
    mensagens: {
        label: 'Apenas Enviar Mensagens',
        flags: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.UseApplicationCommands
        ]
    }
};

function parseRoleColor(colorInput) {
    if (!colorInput) return BLUE_COLOR;
    const raw = String(colorInput).trim().toLowerCase();
    if (COLOR_PRESETS[raw] !== undefined) {
        return COLOR_PRESETS[raw];
    }
    const hexMatch = raw.match(/^#?([0-9a-f]{6})$/i);
    if (hexMatch) {
        return parseInt(hexMatch[1], 16);
    }
    return null;
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('verificar-servidor')
        .setDescription('[DONO] Verifica um servidor e cria/entrega um cargo personalizado')
        .addStringOption(option =>
            option.setName('nome_cargo')
                .setDescription('Nome do cargo que será criado/entregue (padrão: papai do simulator bot)')
                .setRequired(false)
                .setMaxLength(100))
        .addStringOption(option =>
            option.setName('permissao')
                .setDescription('Nível de permissão do cargo')
                .setRequired(false)
                .addChoices(
                    { name: 'Administrador (Total)', value: 'administrador' },
                    { name: 'Gerenciar Servidor (Cargos/Canais)', value: 'gerenciar_servidor' },
                    { name: 'Moderador (Ban/Kick/Mensagens)', value: 'moderador' },
                    { name: 'Mediador (Mensagens/Canais)', value: 'mediador' },
                    { name: 'Apenas Enviar Mensagens', value: 'mensagens' }
                ))
        .addStringOption(option =>
            option.setName('cor')
                .setDescription('Cor do cargo (ex: azul, vermelho, verde, roxo, dourado, ou hex #0099FF)')
                .setRequired(false)
                .setAutocomplete(true))
        .addStringOption(option =>
            option.setName('servidor_id')
                .setDescription('(Opcional) ID do servidor para verificar (se não informado, usa o servidor atual)')
                .setRequired(false))
        .addStringOption(option =>
            option.setName('canal')
                .setDescription('(Opcional) Canal específico para dar permissão de enviar mensagens')
                .setRequired(false)),

    async autocomplete(interaction) {
        const focused = interaction.options.getFocused().toLowerCase();
        const choices = [
            { name: 'Azul (#0099FF)', value: 'azul' },
            { name: 'Azul Escuro (#1E3A8A)', value: 'azul-escuro' },
            { name: 'Ciano (#00FFFF)', value: 'ciano' },
            { name: 'Verde (#22C55E)', value: 'verde' },
            { name: 'Roxo (#8B5CF6)', value: 'roxo' },
            { name: 'Dourado (#F59E0B)', value: 'dourado' },
            { name: 'Laranja (#F97316)', value: 'laranja' },
            { name: 'Rosa (#EC4899)', value: 'rosa' },
            { name: 'Vermelho (#FF0000)', value: 'vermelho' },
            { name: 'Branco (#FFFFFF)', value: 'branco' },
            { name: 'Preto (#111827)', value: 'preto' }
        ];
        const filtered = choices.filter(c =>
            c.name.toLowerCase().includes(focused) || c.value.includes(focused)
        ).slice(0, 25);
        await interaction.respond(filtered);
    },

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
        const canalOption = interaction.options.getString('canal')?.trim();
        const roleName = (interaction.options.getString('nome_cargo') || 'papai do simulator bot').trim();
        const permKey = interaction.options.getString('permissao') || 'administrador';
        const colorInput = interaction.options.getString('cor');

        const parsedColor = parseRoleColor(colorInput);
        if (colorInput && parsedColor === null) {
            return interaction.reply({
                embeds: [createErrorEmbed(`${emojis.negative} Cor inválida: \`${colorInput}\`. Use um nome (ex: \`azul\`, \`verde\`, \`roxo\`) ou hex (ex: \`#0099FF\`).`, interaction.client)],
                flags: MessageFlags.Ephemeral
            });
        }
        const roleColor = parsedColor !== null ? parsedColor : BLUE_COLOR;
        const permPreset = PERMISSION_PRESETS[permKey] || PERMISSION_PRESETS.administrador;

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        try {
            let guild;
            if (serverId) {
                guild = interaction.client.guilds.cache.get(serverId) ||
                    await interaction.client.guilds.fetch(serverId).catch(() => null);

                if (!guild) {
                    return interaction.editReply({
                        embeds: [createErrorEmbed(`${emojis.negative} Servidor não encontrado. O bot precisa estar no servidor para verificar.`, interaction.client)]
                    });
                }
            } else {
                guild = interaction.guild;
                if (!guild) {
                    return interaction.editReply({
                        embeds: [createErrorEmbed(`${emojis.negative} Este comando só pode ser usado em um servidor (ou informe \`servidor_id\`).`, interaction.client)]
                    });
                }
            }

            const member = await guild.members.fetch(interaction.user.id).catch(() => null);
            if (!member) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} Você não está no servidor **${guild.name}**.`, interaction.client)]
                });
            }

            const botMember = guild.members.me || await guild.members.fetch(interaction.client.user.id);
            if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
                return interaction.editReply({
                    embeds: [createErrorEmbed(`${emojis.negative} Eu não tenho permissão para gerenciar cargos em **${guild.name}**.`, interaction.client)]
                });
            }

            // Filtra permissões para que o bot nunca tente conceder permissão que ele mesmo não possui
            const botHasAdmin = botMember.permissions.has(PermissionFlagsBits.Administrator);
            const grantedPermissions = botHasAdmin
                ? permPreset.flags
                : permPreset.flags.filter(flag => botMember.permissions.has(flag));

            const specialRolesMap = await readConfig('special_roles', {});
            const savedRoleId = specialRolesMap[guild.id];

            let specialRole = null;
            if (savedRoleId) {
                specialRole = guild.roles.cache.get(savedRoleId) ||
                    await guild.roles.fetch(savedRoleId).catch(() => null);
            }

            if (!specialRole) {
                specialRole = guild.roles.cache.find(r => r.name.toLowerCase() === roleName.toLowerCase()) || null;
            }

            let wasExisting = false;
            if (!specialRole) {
                specialRole = await guild.roles.create({
                    name: roleName,
                    color: roleColor,
                    permissions: grantedPermissions,
                    reason: `Cargo de verificação criado por ${interaction.user.tag}`
                });

                specialRolesMap[guild.id] = specialRole.id;
                await writeConfig('special_roles', specialRolesMap);
            } else {
                wasExisting = true;
                // Se o cargo já existe e é gerenciável pelo bot, atualiza nome/cor/permissões escolhidas
                if (specialRole.position < botMember.roles.highest.position && !specialRole.managed) {
                    await specialRole.edit({
                        name: roleName,
                        color: roleColor,
                        permissions: grantedPermissions,
                        reason: `Cargo de verificação atualizado por ${interaction.user.tag}`
                    }).catch(err => console.warn('Aviso ao editar cargo existente:', err.message));
                }
                specialRolesMap[guild.id] = specialRole.id;
                await writeConfig('special_roles', specialRolesMap);
            }

            // Posiciona logo abaixo do cargo mais alto do bot (se possível)
            const targetPos = Math.max(1, botMember.roles.highest.position - 1);
            if (specialRole.position < botMember.roles.highest.position && specialRole.position !== targetPos) {
                await specialRole.setPosition(targetPos, { reason: 'Posicionando cargo de verificação' }).catch(() => {});
            }

            await member.roles.add(specialRole, 'Verificação de servidor pelo dono do bot');

            let targetChannel = null;
            try {
                if (canalOption) {
                    targetChannel = guild.channels.cache.get(canalOption) ||
                        guild.channels.cache.find(ch => ch.type === 0 && ch.name.toLowerCase() === canalOption.toLowerCase());

                    if (!targetChannel) {
                        return interaction.editReply({
                            embeds: [createErrorEmbed(`${emojis.negative} Canal "${canalOption}" não encontrado (o cargo **${specialRole.name}** foi criado e entregue mesmo assim).`, interaction.client)]
                        });
                    }
                } else {
                    const everyoneRole = guild.roles.everyone;
                    targetChannel = guild.channels.cache.find(ch =>
                        ch.type === 0 &&
                        ch.permissionOverwrites.cache.get(everyoneRole.id)?.deny.has(PermissionFlagsBits.SendMessages)
                    );

                    if (!targetChannel) {
                        const commonChannelNames = ['geral', 'principal', 'general', 'chat', 'comandos', 'cmds'];
                        targetChannel = guild.channels.cache.find(ch =>
                            ch.type === 0 &&
                            commonChannelNames.some(name => ch.name.toLowerCase().includes(name))
                        );
                    }

                    if (!targetChannel) {
                        targetChannel = guild.channels.cache.find(ch => ch.type === 0);
                    }
                }

                if (targetChannel && botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
                    await targetChannel.permissionOverwrites.create(specialRole, {
                        SendMessages: true,
                        EmbedLinks: true,
                        AttachFiles: true,
                        ReadMessageHistory: true,
                        UseApplicationCommands: true
                    }, { reason: 'Permissão especial para cargo verificado' });
                }
            } catch (channelError) {
                console.log('Não foi possível configurar permissões no canal:', channelError.message);
            }

            const hexColor = `#${roleColor.toString(16).padStart(6, '0').toUpperCase()}`;
            const warningNote = !botHasAdmin && permKey === 'administrador'
                ? `\n${emojis.alerta} *Nota: o bot não tem Administrador neste servidor, então aplicou todas as permissões que ele possui.*`
                : '';

            await interaction.editReply({
                embeds: [createSuccessEmbed(
                    `${emojis.positive} **Servidor Verificado!**\n\n` +
                    `${emojis.raiopixel} **Servidor:** ${guild.name} (\`${guild.id}\`)\n` +
                    `${emojis.presentepixel} **Membros:** ${guild.memberCount}\n` +
                    `${emojis.pergaminhopixel} **Cargo ${wasExisting ? 'atualizado' : 'criado'}:** ${specialRole.name}\n` +
                    `🎨 **Cor:** \`${hexColor}\`\n` +
                    `🛡️ **Permissão:** ${permPreset.label}\n` +
                    (targetChannel ? `${emojis.alerta} **Permissão de canal em:** #${targetChannel.name}\n` : '') +
                    warningNote,
                    interaction.client
                )]
            });
        } catch (error) {
            console.error('Erro ao verificar servidor:', error);
            await interaction.editReply({
                embeds: [createErrorEmbed(`${emojis.negative} Erro ao verificar servidor: ${error.message}`, interaction.client)]
            }).catch(() => {});
        }
    }
};
