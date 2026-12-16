const { MessageActionRow, MessageButton, MessageSelectMenu, MessageEmbed, Modal, TextInputComponent, Util } = require('discord.js');

const mentions = { parse: [], repliedUser: false };
const clip = (value, length) => value.length > length ? value.slice(0, length - 1) + '…' : value;
const text = value => Util.escapeMarkdown(String(value));
const tierName = tier => tier === 'partner' ? 'Partner' : 'Affiliate';
const statusName = status => ({ pending: 'Pending setup', active: 'Active', suspended: 'Suspended', removed: 'Removed' })[status];
const row = (...components) => new MessageActionRow().addComponents(components.filter(Boolean));
const link = (label, url) => new MessageButton().setLabel(label).setStyle('LINK').setURL(url);
const integrationUrl = (settings, slug) => settings.origin + '/program/integration/' + slug;
const installUrl = (botId, guildId) => 'https://discord.com/oauth2/authorize?' + new URLSearchParams({
    client_id: botId, scope: 'bot applications.commands', permissions: '0', guild_id: guildId, disable_guild_select: 'true'
});
const organizationOption = org => ({ label: org.name, value: org.slug,
    description: [tierName(org.tier), statusName(org.status)].filter(Boolean).join(' · ') });

function embed(color, title, description, fields = []) {
    const result = new MessageEmbed().setColor(color || '#3B82F6').setTitle(clip(title, 256));
    if (description) result.setDescription(clip(description, 4096));
    if (fields.length) result.addFields(fields);
    return result;
}

function modal(id, title, fields) {
    return new Modal().setCustomId(id).setTitle(title).addComponents(fields.map(field => {
        const input = new TextInputComponent().setCustomId(field.name).setLabel(field.label)
            .setStyle(field.multiline ? 'PARAGRAPH' : 'SHORT').setRequired(field.required !== false).setMaxLength(field.max);
        if (field.value) input.setValue(field.value);
        return row(input);
    }));
}

function makeControls(state) {
    const id = name => 'ptd:' + state.id + ':' + state.version + ':' + name;
    function button(name, label, style = 'SECONDARY', disabled = false) {
        if (!disabled) state.controls.set(name, null);
        return new MessageButton().setCustomId(id(name)).setLabel(label).setStyle(style).setDisabled(disabled);
    }
    function select(name, placeholder, options, { min = 1, max = 1 } = {}) {
        if (!options.length) return null;
        state.controls.set(name, { allowed: new Set(options.map(item => item.value)), min, max });
        return row(new MessageSelectMenu().setCustomId(id(name)).setPlaceholder(placeholder).setMinValues(min).setMaxValues(max)
            .addOptions(options.map(item => ({ ...item, label: clip(item.label, 100),
                ...(item.description ? { description: clip(item.description, 100) } : {}) }))));
    }
    function navigation(page, more) {
        return [button('previous', 'Previous', 'SECONDARY', page <= 1), button('next', 'Next', 'SECONDARY', !more || page >= 9999)];
    }
    return { id, button, select, navigation };
}

module.exports = { mentions, clip, text, tierName, statusName, row, link, embed, modal, makeControls,
    integrationUrl, installUrl, organizationOption };
