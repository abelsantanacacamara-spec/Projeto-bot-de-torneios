// guildCreate.js - Evento quando o bot entra em um servidor
const { isGuildBanned } = require('../utils/database');
const { getEmojis } = require('../utils/emojis');
const { createBlueEmbed } = require('../utils/embeds');
const { notifyGuildBeforeLeaving } = require('../handlers/buttonHandler');
const { ChannelType, PermissionFlagsBits } = require('discord.js');

module.exports = {
    name: 'guildCreate',
    async execute(guild) {
        console.log(`➕ Bot adicionado ao servidor: ${guild.name} (ID: ${guild.id})`);

        const emojis = getEmojis(guild.client);

        // Verifica se o servidor está banido
        const isBanned = await isGuildBanned(guild.id);

        if (isBanned) {
            console.log(`⚠️ Servidor ${guild.name} (${guild.id}) está banido. Enviando aviso e saindo...`);

            const bannedEmbed = createBlueEmbed({
                title: `${emojis.negative} Servidor Banido`,
                description: `Este servidor está banido de usar este bot. O bot sairá automaticamente.`,
                timestamp: true
            });

            // Envia a mensagem no servidor ANTES de sair
            await notifyGuildBeforeLeaving(guild, bannedEmbed);

            // Também tenta avisar o dono por DM antes de sair
            try {
                const owner = await guild.fetchOwner();
                await owner.send(`${emojis.negative} O servidor **${guild.name}** (\`${guild.id}\`) está banido de usar este bot.`);
            } catch (error) {
                console.log('Não foi possível enviar DM ao dono do servidor banido');
            }

            try {
                await guild.leave();
                console.log(`✅ Bot saiu do servidor banido: ${guild.name} (${guild.id})`);
            } catch (leaveError) {
                console.error(`❌ Erro ao sair do servidor banido ${guild.id}:`, leaveError.message);
            }
            return;
        }

        // Tenta enviar mensagem de boas-vindas
        try {
            const me = guild.members.me || await guild.members.fetch(guild.client.user.id).catch(() => null);
            const isSendable = (ch) =>
                ch &&
                ch.type === ChannelType.GuildText &&
                me &&
                ch.permissionsFor(me)?.has(PermissionFlagsBits.ViewChannel) &&
                ch.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages);

            const channel = isSendable(guild.systemChannel)
                ? guild.systemChannel
                : guild.channels.cache.find(isSendable);

            if (channel) {
                await channel.send({
                    embeds: [createBlueEmbed({
                        title: `${emojis.fogo} Bot de Torneios Ativado!`,
                        description: `Obrigado por me adicionar!\n\n${emojis.pergaminhopixel} Use \`/setup\` para configurar o cargo que pode criar torneios.\n${emojis.trofeupixel} Use \`/simulador1v1\`, \`/simulador2v2\`, etc para criar torneios.`,
                        timestamp: true
                    })]
                });
            }
        } catch (error) {
            console.log('Não foi possível enviar mensagem de boas-vindas');
        }
    }
};
