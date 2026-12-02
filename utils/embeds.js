// embeds.js - Utilitário para criar embeds padronizados
const { getEmojis } = require('./emojis');
const { EmbedBuilder } = require('discord.js');

// Cor azul padrão para todos os embeds do bot
const BLUE_COLOR = 0x0099FF;
// Alias mantido para compatibilidade com módulos existentes
const RED_COLOR = BLUE_COLOR;

function createEmbed(title, description, color = BLUE_COLOR, client = null) {
    const embed = {
        color: color,
        title: title,
        description: description,
        timestamp: new Date().toISOString()
    };

    if (client) {
        embed._client = client;
    }

    return embed;
}

function getEmbedEmojis(embed) {
    return getEmojis(embed._client);
}

function getInteractionEmojis(interaction) {
    return getEmojis(interaction.client);
}

/**
 * Cria um embed azul padrão (cor base do bot)
 * @param {Object} options - Opções do embed
 * @returns {EmbedBuilder}
 */
function createBlueEmbed(options = {}) {
    const embed = new EmbedBuilder()
        .setColor(options.color || BLUE_COLOR);

    if (options.title) embed.setTitle(String(options.title).slice(0, 256));
    if (options.description) embed.setDescription(String(options.description).slice(0, 4096));
    if (options.footer) embed.setFooter(options.footer);
    if (options.thumbnail) embed.setThumbnail(options.thumbnail);
    if (options.image) embed.setImage(options.image);
    if (options.timestamp) embed.setTimestamp();
    if (Array.isArray(options.fields) && options.fields.length > 0) {
        options.fields.slice(0, 25).forEach(field => {
            embed.addFields({
                name: String(field.name || '\u200B').slice(0, 256),
                value: String(field.value || '\u200B').slice(0, 1024),
                inline: Boolean(field.inline)
            });
        });
    }

    return embed;
}

// Alias mantido para compatibilidade retroativa
const createRedEmbed = createBlueEmbed;

/**
 * Cria um embed de erro
 * @param {string} message - Mensagem de erro
 * @param {Object} client - Cliente do Discord (opcional, para emojis dinâmicos)
 * @returns {EmbedBuilder}
 */
function createErrorEmbed(message, client = null) {
    const emojis = client ? getEmojis(client) : { negative: '❌' };
    return createBlueEmbed({
        title: `${emojis.negative} Erro`,
        description: message
    });
}

/**
 * Cria um embed de sucesso
 * @param {string} message - Mensagem de sucesso
 * @param {Object} client - Cliente do Discord (opcional, para emojis dinâmicos)
 * @returns {EmbedBuilder}
 */
function createSuccessEmbed(message, client = null) {
    const emojis = client ? getEmojis(client) : { positive: '✅' };
    return createBlueEmbed({
        title: `${emojis.positive} Sucesso`,
        description: message
    });
}

module.exports = {
    createBlueEmbed,
    createRedEmbed,
    createErrorEmbed,
    createSuccessEmbed,
    BLUE_COLOR,
    RED_COLOR,
    createEmbed,
    getEmbedEmojis,
    getInteractionEmojis
};
