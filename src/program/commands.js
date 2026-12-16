const { open } = require('./panels');

const sub = (name, description, options = []) => ({ name, description, type: 'SUB_COMMAND', options });
const command = (name, description, options, run) => ({
    program: true, info: { name, description, dmPermission: false, options }, run,
    autocomplete: (client, interaction) => interaction.respond([])
});

const representativeActions = ['setup', 'integrations', 'setup-status', 'setup-discord', 'customer-roles', 'test-verification'];
const organizationCommand = command('organization', 'Set up or manage the PTD affiliate and partner program', [
    sub('setup', 'Open your organization’s private setup panel'),
    sub('admin', 'Open affiliate and partner management for PTD administrators')
], (client, con, interaction) => {
    const action = interaction.options.getSubcommand();
    const kind = representativeActions.includes(action) ? 'setup' : 'admin';
    return open(client, interaction, kind, { slug: interaction.options.getString('slug') || undefined });
});

const customerCommand = command('customer', 'Privately check customer verification on a PTD report', [
    sub('check', 'Open the customer verification panel for an open report', [
        { name: 'case', description: 'ID of the open report', type: 'INTEGER', required: true, minValue: 1, maxValue: 2147483647 }
    ])
], (client, con, interaction) => open(client, interaction, 'customer', {
    reportId: interaction.options.getInteger('case', true),
    slug: interaction.options.getString('organization') || undefined,
    product: interaction.options.getString('product') || undefined,
    view: interaction.options.getSubcommand() === 'affiliations' ? 'affiliations' : undefined
}));

const legacyTierCommand = {
    run: (client, con, interaction) => open(client, interaction, 'admin', { slug: interaction.options.getString('slug') || undefined }),
    autocomplete: (client, interaction) => interaction.respond([])
};

module.exports = { organizationCommand, customerCommand, legacyTierCommand };
