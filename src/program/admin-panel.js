const { randomBytes } = require('node:crypto');
const { requireValue } = require('./validation');
const { text, row, link, tierName, statusName, organizationOption } = require('./panel-ui');

const profileFields = [
    { name: 'name', label: 'Organization name', max: 100 },
    { name: 'website', label: 'Public website (HTTPS)', max: 500 },
    { name: 'description', label: 'Short public description', max: 400, multiline: true },
    { name: 'representatives', label: 'Representative Discord IDs', max: 210 },
    { name: 'guild', label: 'Approved Discord server ID', max: 20, required: false }
];

const changes = {
    activate: { field: 'status', value: 'active', label: 'Activate', effect: 'Enable the saved verification methods and any approved public listing.' },
    suspend: { field: 'status', value: 'suspended', label: 'Suspend', effect: 'Pause verification, hide the public listing, and revoke the store credential.' },
    promote: { field: 'tier', value: 'partner', label: 'Promote to partner', effect: 'Change the tier to Partner.' },
    demote: { field: 'tier', value: 'affiliate', label: 'Demote to affiliate', effect: 'Change the tier to Affiliate.' },
    remove: { field: 'status', value: 'removed', label: 'Remove', effect: 'Permanently remove the organization, clear role mappings, and revoke verification and the store credential.' }
};

async function authorize(ctx) {
    ctx.orgs.admin(ctx.actor);
    if (ctx.session.data.slug) ctx.organization = await ctx.orgs.inspect(ctx.actor, ctx.session.data.slug, true);
}

function profileInput(interaction) {
    return Object.fromEntries(profileFields.map(({ name }) => [name, interaction.fields.getTextInputValue(name).trim()]));
}

function newSlug(name) {
    const prefix = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 38).replace(/^-|-$/g, '') || 'organization';
    return prefix + '-' + randomBytes(4).toString('hex');
}

async function sendOnboarding(ctx, slug) {
    let deliveryUnavailable = false;
    try {
        await ctx.outbox.deliver(slug);
    } catch {
        deliveryUnavailable = true;
    }
    ctx.session.feedback = deliveryUnavailable ? 'Onboarding is queued. Use Refresh delivery to check its status.' : 'Onboarding delivery status is shown below.';
}

async function act(ctx, action, values) {
    const { data } = ctx.session;
    switch (action) {
        case 'home':
            delete data.slug; data.view = 'home'; return;
        case 'browse':
            delete data.slug; data.view = 'browse'; data.page ||= 1; return;
        case 'previous': case 'next':
            data.page += action === 'next' ? 1 : -1; return;
        case 'choose':
            data.slug = values[0]; data.view = 'detail'; return;
        case 'cancel':
            data.view = 'detail'; delete data.pending; return;
        case 'action':
            data.pending = { change: values[0], expected: ctx.organization }; data.view = 'confirm'; return;
        case 'confirm': {
            const { change, expected } = data.pending;
            const selected = changes[change];
            if (selected.field === 'tier') await ctx.orgs.tier(ctx.actor, data.slug, selected.value, '', expected);
            else await ctx.orgs.status(ctx.actor, data.slug, selected.value, true, '', expected.tier, expected);
            delete data.pending;
            data.view = 'detail';
            ctx.session.feedback = 'Organization updated.';
            return;
        }
        case 'submit-add': {
            const input = profileInput(ctx.interaction);
            data.slug = await ctx.orgs.register(ctx.actor, { ...input, slug: newSlug(input.name) });
            data.view = 'detail';
            await sendOnboarding(ctx, data.slug);
            return;
        }
        case 'submit-edit': {
            const input = profileInput(ctx.interaction);
            const expected = data.editSnapshot;
            requireValue(expected?.slug === data.slug, 'Reopen the edit form and try again.', 409);
            const reps = input.representatives.split(',').map(value => value.trim());
            if ((input.guild || null) !== expected.guild_id || expected.representatives.some(id => !reps.includes(id))) {
                data.revision = { input, expected };
                data.view = 'confirm-edit';
                return;
            }
            await ctx.orgs.edit(ctx.actor, data.slug, input, expected.tier, expected);
            ctx.session.feedback = 'Organization details saved.';
            return;
        }
        case 'confirm-edit': {
            const { input, expected } = data.revision;
            await ctx.orgs.edit(ctx.actor, data.slug, { ...input, confirm: true }, expected.tier, expected);
            delete data.revision;
            data.view = 'detail';
            ctx.session.feedback = 'Organization details saved.';
            return;
        }
        case 'resend':
            if (await ctx.orgs.resend(ctx.actor, data.slug)) await sendOnboarding(ctx, data.slug);
            else ctx.session.feedback = 'Onboarding was queued recently. Wait a minute before resending.';
            return;
        case 'refresh':
            return;
    }
}

function onboardingStatus(org) {
    const events = org.deliveries.filter(row => row.audience === 'representative' && org.representatives.includes(row.destination) &&
        ['registered', 'onboarding_resent'].includes(row.action));
    const latest = [...new Map(events.slice().reverse().map(event => [event.destination, event])).values()];
    if (!latest.length) return 'No delivery recorded';
    const sent = latest.filter(event => event.state === 'sent').length;
    const failed = latest.filter(event => ['failed', 'skipped'].includes(event.state)).length;
    const queued = latest.length - sent - failed;
    const reason = latest.some(event => event.failure === 'dm_disabled') ? ' · Check recipient DM settings' : '';
    return [sent && sent + ' sent', failed && failed + ' not delivered', queued && queued + ' pending'].filter(Boolean).join(' · ') + reason;
}

async function render(ctx) {
    const { data } = ctx.session;
    if (!data.slug && data.view !== 'browse') {
        const stats = await ctx.orgs.adminCounts(ctx.actor);
        return ctx.view('Affiliate & Partner Management', null, [row(ctx.button('add', 'Add affiliate', 'PRIMARY'), ctx.button('browse', 'Browse organizations'))], [
            { name: 'Affiliates', value: String(stats.affiliate), inline: true },
            { name: 'Partners', value: String(stats.partner), inline: true },
            { name: 'Pending setup', value: String(stats.pending), inline: true }
        ]);
    }
    if (!data.slug) {
        const list = await ctx.orgs.list(ctx.actor, { page: data.page });
        return ctx.view('Browse organizations', list.rows.length ? 'Page ' + list.page : 'No organizations on this page.', [
            ctx.select('choose', 'Choose an organization', list.rows.map(organizationOption)),
            row(...ctx.navigation(list.page, list.more), ctx.button('home', 'Back'))
        ]);
    }
    const org = await ctx.orgs.inspect(ctx.actor, data.slug, true);
    if (data.view === 'confirm') {
        const change = changes[data.pending.change];
        return ctx.view(change.label, '**' + text(data.pending.expected.name) + '**\n' + change.effect, [row(
            ctx.button('confirm', change.label, ['suspended', 'removed'].includes(change.value) ? 'DANGER' : 'PRIMARY'), ctx.button('cancel', 'Cancel'))]);
    }
    if (data.view === 'confirm-edit') {
        const { input, expected } = data.revision;
        const effects = [(input.guild || null) !== expected.guild_id && 'Changing the approved server clears the existing role mappings.',
            expected.representatives.some(id => !input.representatives.split(',').map(value => value.trim()).includes(id)) &&
                'Removing a representative revokes their access and the current store credential.'].filter(Boolean).join('\n');
        return ctx.view('Confirm organization edit', '**' + text(expected.name) + '**\n' + effects,
            [row(ctx.button('confirm-edit', 'Save changes', 'DANGER'), ctx.button('cancel', 'Cancel'))]);
    }
    const active = org.status !== 'removed';
    const allowedChanges = [org.status === 'active' ? 'suspend' : 'activate', org.tier === 'affiliate' ? 'promote' : 'demote', 'remove'];
    return ctx.view(org.name, tierName(org.tier) + ' · ' + statusName(org.status), [
        active && ctx.select('action', 'Change status or tier', allowedChanges.map(value => ({ label: changes[value].label, value }))),
        row(active && ctx.button('edit', 'Edit details', 'PRIMARY'), active && ctx.button('resend', 'Resend onboarding'),
            ctx.button('refresh', 'Refresh delivery'), ctx.button('browse', 'Back to list')),
        row(link('Profile and audit details', ctx.settings.origin + '/program/admin/' + org.slug))
    ], [
        { name: 'Discord verification', value: org.roles.length ? 'Configured' : 'Not configured', inline: true },
        { name: 'Store integration', value: org.store?.current ? 'Connected' : 'Not connected', inline: true },
        { name: 'Onboarding', value: onboardingStatus(org) }
    ]);
}

const forms = {
    add: () => ({ title: 'Register an approved affiliate', fields: profileFields }),
    edit(ctx) {
        const org = ctx.organization;
        ctx.session.data.editSnapshot = org;
        const values = { ...org, guild: org.guild_id, representatives: org.representatives.join(', ') };
        return { title: 'Edit organization details', fields: profileFields.map(field => ({ ...field, value: values[field.name] })) };
    }
};

module.exports = { authorize, act, render, forms };
