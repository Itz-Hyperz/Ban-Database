const { MessageEmbed, Permissions, Util } = require('discord.js');
const { ProgramError, tiers, statuses, sources, requireValue } = require('./validation');
const { sourceNames, explanations } = require('./report-verification');

const option = (name, description, type = 'STRING', required = false, extra = {}) =>
    ({ name, description, type, required, ...extra });
const select = (name, description, values, required = false) =>
    option(name, description, 'STRING', required, { choices: values.map(value => ({ name: value, value })) });
const slug = (autocomplete = true) => option('slug', 'Stable organization slug', 'STRING', true, { autocomplete, maxLength: 48 });
const product = option('product', 'Product slug. Defaults to general.', 'STRING', false, { maxLength: 48 });
const confirm = option('confirm', 'Confirm an action that removes or revokes access', 'BOOLEAN');
const reason = option('reason', 'Short administrative reason', 'STRING', false, { maxLength: 170 });
const sub = (name, description, options = []) => ({ name, description, type: 'SUB_COMMAND', options });

const profile = required => [
    option('name', 'Public display name', 'STRING', required, { maxLength: 100 }),
    option('website', 'Public HTTPS website', 'STRING', required, { maxLength: 500 }),
    option('description', 'Short public description', 'STRING', required, { maxLength: 400 }),
    option('representatives', 'Comma-separated representative Discord IDs', 'STRING', required, { maxLength: 210 }),
    option('guild', 'Approved Discord server ID' + (required ? '' : ' or none to clear'), 'STRING', false, { maxLength: 20 }),
    option('logo', 'Approved HTTPS image URL' + (required ? '' : ' or none to clear'), 'STRING', false, { maxLength: 500 }),
    option('listed', 'Approve the public profile for listing when active', 'BOOLEAN')
];

function readProfile(options) {
    const entries = profile(false).map(field => {
        const value = field.type === 'BOOLEAN' ? options.getBoolean(field.name) : options.getString(field.name);
        return [field.name, ['guild', 'logo'].includes(field.name) && value === 'none' ? '' : value];
    });
    return Object.fromEntries(entries.filter(([, value]) => value !== null));
}

const safe = value => Util.escapeMarkdown(String(value));
const roleList = roles => roles.map(row => row.product + ' / ' + row.role_id).join('\n');
const storeState = store => !store ? 'No credential' : store.current ?
    'Credential active until ' + new Date(store.expires_at).toISOString().slice(0, 10) : 'Credential expired';
const clipped = (text, length = 1024) => text.length > length ? text.slice(0, length - 1) + '…' : text;
const updated = (changed, message) => changed ? message : 'No change was needed.';

function describe(client, org) {
    const embed = new MessageEmbed().setColor(client.config.themeColor).setTitle(safe(org.name))
        .setDescription('**' + org.slug + '** · ' + org.tier + ' · ' + org.status)
        .addFields(
            { name: 'Approved Discord server', value: org.guild_id || 'None' },
            { name: 'Customer role mappings', value: clipped(roleList(org.roles)) || 'None configured' },
            { name: 'Store API', value: storeState(org.store) },
            { name: 'Representative verification', value: org.manual_enabled ? 'Enabled' : 'Disabled' }
        );
    if (org.representatives) {
        const onboarding = org.deliveries.filter(row => row.audience === 'representative' &&
            ['registered', 'onboarding_resent'].includes(row.action)).slice(0, 10);
        embed.addFields(
            { name: 'Representatives', value: org.representatives.join(', ') },
            { name: 'Public profile', value: clipped(safe(org.description) + '\n' + org.website +
                '\n' + (org.listed ? 'Approved for active listing' : 'Hidden')) },
            { name: 'Recent changes', value: clipped(org.changes.slice(0, 4).map(row =>
                row.action + ' · ' + row.actor_id + ' · <t:' + Math.floor(row.created_at / 1000) + ':R>' +
                (row.detail ? ' · ' + safe(row.detail) : '')).join('\n')) || 'None' },
            { name: 'Recent onboarding deliveries', value: onboarding.map(row =>
                row.destination + ' · ' + row.state + (row.failure ? ' (' + row.failure + ')' : '')).join('\n') || 'None' }
        );
    }
    return { embeds: [embed] };
}

async function handle(client, interaction, action) {
    const mentions = { parse: [], repliedUser: false };
    if (!client.program) {
        return interaction.reply({ content: 'The PTD organization program is currently disabled.', ephemeral: true, allowedMentions: mentions });
    }
    await interaction.deferReply({ ephemeral: true });
    try {
        const result = await action(
            client.program.orgs, interaction.user.id, interaction.options,
            interaction.options.getString('slug') ?? undefined
        );
        await interaction.editReply({ ...(typeof result === 'string' ? { content: result } : result), allowedMentions: mentions });
    } catch (error) {
        if (!(error instanceof ProgramError)) console.error('[PTD Program] Discord command failed.');
        await interaction.editReply({
            content: error instanceof ProgramError ? error.message : 'The organization program is temporarily unavailable.',
            allowedMentions: mentions
        }).catch(() => {});
    }
}

function autocomplete(tier) {
    return async (client, interaction) => {
        try {
            const orgs = client.program?.orgs;
            if (!orgs?.isAdmin(interaction.user.id)) return interaction.respond([]);
            const { rows } = await orgs.list(interaction.user.id, { tier, search: interaction.options.getFocused() });
            return await interaction.respond(rows.map(row => ({
                name: clipped(row.name + ' (' + row.slug + ')', 100), value: row.slug
            })));
        } catch {
            return interaction.respond([]).catch(() => {});
        }
    };
}

function tierCommand(tier) {
    return {
        program: true,
        info: {
            name: tier, description: 'Manage approved PTD ' + tier + ' organizations', dmPermission: false,
            options: [
                ...(tier === 'affiliate' ? [sub('add', 'Register an externally approved affiliate', [slug(false), ...profile(true)])] : []),
                sub('list', 'Search and filter organizations', [
                    option('search', 'Search by display name or slug', 'STRING', false, { maxLength: 100 }),
                    select('status', 'Filter by lifecycle', statuses),
                    select('integration', 'Filter by integration configuration', ['discord', 'store', 'unconfigured']),
                    option('page', 'Page number', 'INTEGER', false, { minValue: 1, maxValue: 9999 })
                ]),
                sub('view', 'View an organization and its recent activity', [slug()]),
                sub('edit', 'Edit the public profile, representatives, or approved guild', [slug(), ...profile(false), confirm]),
                sub('remove', 'Remove the organization and revoke its verification access', [
                    slug(), { ...confirm, required: true }, reason
                ])
            ]
        },
        autocomplete: autocomplete(tier),
        run(client, con, interaction) {
            return handle(client, interaction, async (orgs, actor, options, id) => {
                const action = options.getSubcommand();
                if (action === 'add') {
                    requireValue(tier === 'affiliate', 'Register with /affiliate add, then use /organization type to promote.');
                    await orgs.register(actor, { ...readProfile(options), slug: id, tier });
                    return 'Registered **' + id + '** as pending setup. Onboarding has been queued. Use `/organization status` to activate it.';
                }
                if (action === 'list') {
                    const { rows, page, more } = await orgs.list(actor, {
                        tier, search: options.getString('search'), status: options.getString('status'),
                        integration: options.getString('integration'), page: options.getInteger('page') ?? undefined
                    });
                    return { embeds: [new MessageEmbed().setColor(client.config.themeColor)
                        .setTitle(tier === 'partner' ? 'PTD Partners' : 'PTD Affiliates')
                        .setDescription(rows.map(row => '**' + safe(row.name) + '** · ' + row.slug + ' · ' + row.status +
                            (row.discord_configured ? ' · Discord' : '') + (row.store_configured ? ' · Store' : '')).join('\n') ||
                            'No organizations match these filters.').setFooter({ text: 'Page ' + page + (more ? ' · Next page ' + (page + 1) : '') })] };
                }
                if (action === 'remove') {
                    return updated(await orgs.status(actor, id, 'removed', options.getBoolean('confirm'),
                        options.getString('reason') ?? '', tier), 'Organization removed. Verification access was revoked.');
                }
                if (action === 'edit') {
                    return updated(await orgs.edit(actor, id, {
                        ...readProfile(options), confirm: options.getBoolean('confirm')
                    }, tier), 'Organization updated.');
                }
                const org = await orgs.inspect(actor, id, true);
                requireValue(org.tier === tier, 'Use the command for this organization’s current tier.', 409, 'tier_changed');
                return describe(client, org);
            });
        }
    };
}

const organizationCommand = {
    program: true,
    info: {
        name: 'organization', description: 'Manage PTD organization status and verification setup', dmPermission: false,
        options: [
            sub('status', 'Activate or suspend an organization', [slug(), select('status', 'New lifecycle status', ['active', 'suspended'], true), confirm, reason]),
            sub('type', 'Promote or demote an organization', [slug(), select('tier', 'New organization tier', tiers, true), reason]),
            sub('resend-onboarding', 'Queue onboarding for the current representatives', [slug()]),
            sub('integrations', 'Review current integration setup and credential health', [slug(false)]),
            sub('setup-status', 'Review onboarding next steps', [slug(false)]),
            sub('setup-discord', 'Map an approved Discord customer role', [
                slug(false), option('role', 'Customer role in this server', 'ROLE', true), product, confirm
            ]),
            sub('customer-roles', 'Review, replace, or clear role mappings for a product', [
                slug(false), product, option('roles', 'Comma-separated role IDs for the product', 'STRING', false, { maxLength: 210 }),
                option('clear', 'Remove this product’s Discord mapping', 'BOOLEAN'), confirm
            ]),
            sub('test-verification', 'Check whether PTD can read mapped roles and its own guild membership', [slug(false), product])
        ]
    },
    autocomplete: autocomplete(undefined),
    run(client, con, interaction) {
        return handle(client, interaction, async (orgs, actor, options, id) => {
            const context = { guildId: interaction.guildId, manageGuild: interaction.memberPermissions?.has(Permissions.FLAGS.MANAGE_GUILD) === true };
            const scope = options.getString('product') ?? 'general';
            switch (options.getSubcommand()) {
                case 'status':
                    return updated(await orgs.status(actor, id, options.getString('status'), options.getBoolean('confirm'),
                        options.getString('reason') ?? ''), 'Organization status updated. Notifications were queued.');
                case 'type':
                    return updated(await orgs.tier(actor, id, options.getString('tier'), options.getString('reason') ?? ''),
                        'Organization tier updated. Notifications were queued.');
                case 'resend-onboarding':
                    return await orgs.resend(actor, id) ? 'Onboarding was queued for current representatives.' :
                        'Onboarding was already queued recently. Check delivery status and try again in one minute.';
                case 'integrations':
                    return describe(client, await orgs.inspect(actor, id));
                case 'setup-status': {
                    const org = await orgs.inspect(actor, id);
                    return { ...describe(client, org), content: 'Use `/organization setup-discord` and `/organization test-verification` in the approved server. ' +
                        'Store setup: <' + client.program.settings.origin + '/program/integration/' + org.slug + '>' };
                }
                case 'setup-discord':
                    return updated(await orgs.roles(actor, id, context, scope, options.getRole('role').id, options.getBoolean('confirm')),
                        'Role mapped. Run `/organization test-verification` for this product.');
                case 'customer-roles': {
                    const roles = options.getString('roles');
                    const clear = options.getBoolean('clear');
                    requireValue(!clear || roles === null, 'Choose either replacement roles or clear.');
                    if (!clear && roles === null) {
                        const org = await orgs.inspect(actor, id);
                        return clipped(roleList(org.roles.filter(row => row.product === scope))) || 'No roles are mapped for this product.';
                    }
                    return updated(await orgs.roles(actor, id, context, scope, clear ? '' : roles, options.getBoolean('confirm')),
                        'Role mappings updated. Run `/organization test-verification` for this product.');
                }
                case 'test-verification':
                    return (await orgs.testDiscord(actor, id, context, scope)).message;
                default:
                    return 'Choose a supported setup command.';
            }
        });
    }
};

function customerSummary(row) {
    const indicator = row.source ? sourceNames[row.source] : 'No source available';
    const times = row.verifiedAt
        ? '\nChecked <t:' + Math.floor(row.verifiedAt / 1000) + ':f> · Fresh until <t:' + Math.floor(row.freshUntil / 1000) + ':f>'
        : row.requestedAt ? '\nRequested <t:' + Math.floor(row.requestedAt / 1000) + ':f>' : '';
    return '**' + safe(row.name) + '** (' + row.tier + ') · `' + row.product + '`\n**' + row.status.replaceAll('_', ' ') + '** · ' +
        indicator + '. ' + explanations[row.status] + times;
}

const caseOption = option('case', 'ID of the open report', 'INTEGER', true, { minValue: 1, maxValue: 2147483647 });
const customerCommand = {
    program: true,
    info: {
        name: 'customer', description: 'Privately review customer verification for a PTD report', dmPermission: false,
        options: [
            sub('check', 'Check or request verification for a reported user', [
                caseOption,
                option('organization', 'Active affiliate or partner slug', 'STRING', true, { autocomplete: true, maxLength: 48 }),
                product, select('source', 'Specific evidence source to check', sources),
                option('notify', 'Send the reported user a private authorization link if needed', 'BOOLEAN')
            ]),
            sub('affiliations', 'List relevant authorized customer relationships for a report', [
                caseOption, option('page', 'Page number', 'INTEGER', false, { minValue: 1, maxValue: 9999 })
            ])
        ]
    },
    async autocomplete(client, interaction) {
        try {
            const id = interaction.options.getInteger('case');
            if (!client.program || !id) return interaction.respond([]);
            const rows = await client.program.checks.reportOrganizations(id, interaction.user.id, interaction.options.getFocused());
            return await interaction.respond(rows.map(row => ({
                name: clipped(row.name + ' (' + row.slug + ')', 100), value: row.slug
            })));
        } catch {
            return interaction.respond([]).catch(() => {});
        }
    },
    run(client, con, interaction) {
        return handle(client, interaction, async (orgs, actor, options) => {
            const id = options.getInteger('case', true);
            const { checks, settings } = client.program;
            const embed = new MessageEmbed().setColor(client.config.themeColor).setTitle('Customer verification for report #' + id)
                .setURL(settings.origin + '/program/report-review/' + id);
            if (options.getSubcommand() === 'affiliations') {
                const { rows, page, more } = await checks.reportAffiliations(id, actor, options.getInteger('page') ?? undefined);
                embed.setDescription(rows.map(customerSummary).join('\n\n') ||
                    'PTD has no relevant authorized relationships for this report. The customer’s purchase history is unknown.');
                embed.setFooter({ text: 'Page ' + page + (more ? ' · Next page ' + (page + 1) : '') });
            } else {
                const row = await checks.reportCheck(id, actor, options.getString('organization', true),
                    options.getString('product') ?? undefined, options.getString('source') ?? undefined, options.getBoolean('notify'));
                embed.setDescription(customerSummary(row));
                if (row.path) {
                    const delivery = {
                        sent: 'A private Discord invitation was sent.',
                        failed: 'Discord delivery failed. Share the authorization link privately.',
                        already_requested: 'An invitation was already requested. Share the authorization link privately if needed.'
                    }[row.delivery] || 'Share the authorization link privately with the reported user.';
                    embed.addFields({ name: 'Customer authorization', value: delivery + '\n<' + settings.origin + row.path + '>' });
                }
            }
            return { embeds: [embed] };
        });
    }
};

module.exports = { tierCommand, organizationCommand, customerCommand };
