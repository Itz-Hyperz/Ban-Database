const { Permissions } = require('discord.js');
const { requireValue, identifier } = require('./validation');
const { text, clip, row, link, tierName, organizationOption, integrationUrl, installUrl } = require('./panel-ui');

const perPage = 20;
const context = ctx => ({ guildId: ctx.guildId, manageGuild: ctx.interaction.memberPermissions?.has(Permissions.FLAGS.MANAGE_GUILD) === true });

async function authorize(ctx) {
    const { slug } = ctx.session.data;
    if (slug) ctx.organization = await ctx.orgs.inspect(ctx.actor, slug);
}

function startPicker(data, org, scope, advanced) {
    Object.assign(data, { view: 'roles', scope, advanced, rolePage: 1, mappingVersion: org.discord_version,
        draft: org.roles.filter(role => role.product === scope).map(role => role.role_id) });
}

async function save(ctx, ids, confirmed) {
    const { data } = ctx.session;
    await ctx.orgs.roles(ctx.actor, data.slug, context(ctx), data.scope, ids.join(','), confirmed, data.mappingVersion);
    data.view = 'detail';
    data.feedbackConnection = ids.length > 0;
    ctx.session.feedback = ids.length ? 'Role mapping saved and connection checked.' : 'Role mapping cleared.';
}

async function act(ctx, action, values) {
    const { data } = ctx.session;
    const org = ctx.organization;
    switch (action) {
        case 'choose':
            data.slug = values[0]; data.view = 'detail'; delete data.feedbackConnection; return;
        case 'organizations':
            delete data.slug; delete data.feedbackConnection; data.choose = true; data.page = 1; return;
        case 'previous': case 'next': {
            const key = data.view === 'roles' && data.slug ? 'rolePage' : 'page';
            data[key] += action === 'next' ? 1 : -1;
            return;
        }
        case 'back':
            data.view = 'detail'; return;
        case 'advanced':
            data.view = 'advanced'; return;
        case 'scope':
            startPicker(data, org, values[0], true); return;
        case 'submit-new-scope':
            startPicker(data, org, identifier(ctx.interaction.fields.getTextInputValue('product').trim(), 'product slug'), true); return;
        case 'change':
            startPicker(data, org, 'general', false); return;
        case 'connection': {
            const result = await ctx.orgs.testDiscord(ctx.actor, data.slug, context(ctx));
            data.feedbackConnection = result.ok;
            ctx.session.feedback = result.ok ? 'Connected. PTD can read the saved roles.' : result.message;
            return;
        }
        case 'roles': {
            if (data.advanced) {
                const draft = data.draft.filter(id => !data.pageRoleIds.includes(id)).concat(values);
                requireValue(draft.length <= 10, 'Select up to 10 customer roles for a product.');
                data.draft = draft;
                return;
            }
            if (data.draft.some(id => id !== values[0])) {
                data.draft = values;
                data.view = 'confirm';
                return;
            }
            return save(ctx, values, false);
        }
        case 'save':
            data.view = 'confirm'; return;
        case 'clear':
            data.draft = []; data.view = 'confirm'; return;
        case 'confirm':
            return save(ctx, data.draft, true);
    }
}

function displayRoles(ctx, ids) {
    const guild = ctx.client.guilds.cache.get(ctx.organization.guild_id);
    return ids.map(id => guild?.roles.cache.get(id)?.name || 'Unavailable role').map(text).join(', ');
}

async function picker(ctx, org) {
    const { data } = ctx.session;
    const roles = await ctx.orgs.setupRoles(ctx.actor, org.slug, context(ctx));
    if (!roles?.length) return ctx.view('Customer role', roles ? 'Create a customer role in your Discord server and reopen this panel.' :
        'PTD could not read this server’s roles. Try again when the server is available.', [row(ctx.button('back', 'Back'), ctx.button('retry', 'Try again'))]);

    const lastPage = Math.ceil(roles.length / perPage);
    data.rolePage = Math.min(data.rolePage, lastPage);
    const options = roles.slice((data.rolePage - 1) * perPage, data.rolePage * perPage).map(role => ({
        label: role.name, value: role.id, default: data.advanced && data.draft.includes(role.id)
    }));
    data.pageRoleIds = options.map(option => option.value);
    return ctx.view('Choose customer roles', text(org.name) + ' · ' + (data.scope === 'general' ? 'General customer' : '`' + data.scope + '`') +
        '\nChoose roles your organization manages. A role supports a verification check. Store purchase checks use the store integration.', [
        ctx.select('roles', data.advanced ? 'Select customer roles' : 'Select a customer role', options,
            data.advanced ? { min: 0, max: Math.min(10, options.length) } : undefined),
        row(...ctx.navigation(data.rolePage, data.rolePage < lastPage), ctx.button('back', 'Back'),
            data.advanced && ctx.button('save', 'Review changes', 'PRIMARY'), data.advanced && ctx.button('clear', 'Clear roles', 'DANGER'))
    ], data.advanced ? [{ name: 'Selected roles', value: clip(displayRoles(ctx, data.draft) || 'None', 1024) }] : []);
}

async function render(ctx) {
    const { data } = ctx.session;
    if (!data.slug) {
        const choices = await ctx.orgs.setupChoices(ctx.actor, ctx.guildId, data.page || 1);
        data.page = choices.page;
        if (!choices.rows.length) return ctx.view('Organization setup', 'This server has no organization you can manage. Open setup in your approved server or ask PTD to register you as a representative.');
        if (!choices.inApprovedServer && (data.choose || choices.more || choices.page > 1 || choices.rows.length > 1)) {
            return ctx.view('Choose your organization', 'Select an organization you represent.', [
                ctx.select('choose', 'Choose an organization', choices.rows.map(organizationOption)), row(...ctx.navigation(choices.page, choices.more))
            ]);
        }
        data.slug = choices.rows[0].slug;
    }
    const org = await ctx.orgs.inspect(ctx.actor, data.slug);
    ctx.organization = org;
    const server = ctx.discord.guildDetails(org.guild_id);
    const canConfigure = org.guild_id && org.guild_id === ctx.guildId && context(ctx).manageGuild && ['active', 'pending'].includes(org.status);
    const store = link('Store integration', integrationUrl(ctx.settings, org.slug));
    if (canConfigure && data.view === 'roles') return picker(ctx, org);
    if (canConfigure && data.view === 'advanced') {
        const scopes = [...new Set(['general', ...org.roles.map(role => role.product)])];
        return ctx.view('Product and multiple roles', text(org.name), [ctx.select('scope', 'Choose a scope',
            scopes.map(value => ({ label: value === 'general' ? 'General customer' : value, value }))),
        row(ctx.button('new-scope', 'Add product'), ctx.button('back', 'Back'))]);
    }
    if (canConfigure && data.view === 'confirm') {
        return ctx.view('Confirm role mapping', text(org.name) + ' · `' + data.scope + '`\n' +
            (data.draft.length ? 'Save these roles: ' + displayRoles(ctx, data.draft) + '.' : 'Clear every mapped role for this scope.') +
            '\nChanging mappings expires relevant Discord verification evidence.', [row(ctx.button('confirm', 'Confirm', 'PRIMARY'), ctx.button('back', 'Cancel'))]);
    }
    if (canConfigure && !org.roles.length && !data.view) {
        startPicker(data, org, 'general', false);
        const initial = await picker(ctx, org);
        initial.components.push(row(ctx.button('advanced', 'Advanced roles'), store, link('Setup guide', ctx.settings.documentation)));
        return initial;
    }

    const description = !org.guild_id ? 'Use the store integration to set up customer verification.' :
        org.status === 'suspended' ? 'This organization is suspended. Contact PTD about restoring verification.' :
            !server.installed ? 'Add PTD to your approved server, then open this panel there.' :
                org.guild_id !== ctx.guildId ? 'Open `/organization setup` in ' + text(server.name || 'your approved server') + ' to manage Discord roles.' :
                    !canConfigure ? 'Ask a representative with Manage Server permission to update these mappings.' :
                        'Manage the Discord roles for ' + text(server.name || 'your approved server') + '.';
    const general = org.roles.filter(role => role.product === 'general').map(role => role.role_id);
    return ctx.view(data.feedbackConnection ? 'Discord verification connected' : 'Organization setup',
        '**' + text(org.name) + '** · ' + tierName(org.tier) + '\n' + description, [
            row(canConfigure && ctx.button('change', general.length ? 'Change role' : 'Choose customer role', 'PRIMARY'),
                canConfigure && org.roles.length > 0 && ctx.button('connection', 'Check connection'),
                canConfigure && ctx.button('advanced', 'Advanced roles'),
                org.guild_id && !server.installed && link('Add PTD', installUrl(ctx.client.user.id, org.guild_id)), store),
            row(ctx.button('organizations', 'My organizations'), link('Setup guide', ctx.settings.documentation))
        ], [
            { name: 'Discord verification', value: !org.guild_id ? 'Not configured' : !server.installed ? 'Unavailable' :
                data.feedbackConnection === false ? 'Needs attention' : data.feedbackConnection ? 'Connected' :
                    org.roles.length ? 'Configured' : 'Not configured', inline: true },
            { name: 'Customer roles', value: clip(displayRoles(ctx, general) || (org.roles.length ? 'Product roles configured' : 'None selected'), 1024), inline: true },
            { name: 'Store integration', value: org.store?.current ? 'Connected' : 'Not connected (optional)', inline: true }
        ]);
}

const forms = {
    'new-scope': () => ({ title: 'Add a product scope', fields: [{ name: 'product', label: 'Product slug', max: 48 }] })
};

module.exports = { authorize, act, render, forms };
