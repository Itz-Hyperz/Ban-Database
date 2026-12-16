const { text, row, link, tierName, organizationOption } = require('./panel-ui');
const { sourceNames, explanations } = require('./report-verification');

const statuses = {
    verified: 'Verified', not_confirmed: 'No matching role', unavailable: 'Unavailable',
    expired: 'Expired', revoked: 'Revoked', authorized: 'Authorized, awaiting evidence',
    awaiting_consent: 'Awaiting authorization', withdrawn: 'Withdrawn', invalidated: 'Invalidated'
};

function summary(result) {
    const time = result.checkedAt || result.verifiedAt || result.requestedAt;
    return '**' + text(result.name) + '** · ' + tierName(result.tier) + ' · `' + result.product + '`' +
        '\n**' + statuses[result.status] + '** · ' + (sourceNames[result.source] || 'Verification') +
        (time ? ' · <t:' + Math.floor(time / 1000) + ':f>' : '');
}

async function authorize(ctx) {
    const { data } = ctx.session;
    const report = await ctx.checks.requireStaffReport(data.reportId, ctx.actor);
    data.reportId = report.id;
}

async function act(ctx, action, values) {
    const { data } = ctx.session;
    switch (action) {
        case 'home': data.view = 'home'; return;
        case 'organizations': data.view = 'organizations'; data.page = 1; return;
        case 'affiliations': data.view = 'affiliations'; data.page = 1; return;
        case 'previous': case 'next': data.page += action === 'next' ? 1 : -1; return;
        case 'choose': data.slug = values[0]; data.product = null; data.view = 'scope'; return;
        case 'product': data.product = values[0]; data.view = 'scope'; return;
        case 'check':
            data.result = await ctx.checks.reportCheck(data.reportId, ctx.actor, data.slug, data.product, 'discord');
            data.view = 'result';
            return;
    }
}

async function render(ctx) {
    const { data } = ctx.session;
    const title = 'Customer verification · Report #' + data.reportId;
    const review = link('Report review', ctx.settings.origin + '/program/report-review/' + data.reportId);
    if (data.view === 'organizations') {
        const list = await ctx.checks.reportOrganizationPage(data.reportId, ctx.actor, data.page);
        return ctx.view(title, list.rows.length ? 'Choose one organization’s approved Discord server. · Page ' + list.page :
            'No eligible organizations on this page.', [ctx.select('choose', 'Choose an organization', list.rows.map(organizationOption)),
        row(...ctx.navigation(list.page, list.more), ctx.button('home', 'Back'))]);
    }
    if (data.view === 'affiliations') {
        const list = await ctx.checks.reportAffiliations(data.reportId, ctx.actor, data.page || 1);
        data.page = list.page;
        return ctx.view('Verified affiliations · Report #' + data.reportId,
            (list.rows.length ? list.rows.map(summary).join('\n\n') : 'This report has no relevant authorized relationships to display.') +
            '\n\nPage ' + list.page, [row(...ctx.navigation(list.page, list.more), ctx.button('home', 'Back'), review)]);
    }
    if (data.view === 'result') {
        const result = data.result;
        return ctx.view(title, summary(result) + '\n' + (result.message || explanations[result.status]) +
            (result.status !== 'verified' ? '\nA missing or unavailable role leaves purchase history unknown.' :
                '\nThis is a Discord role match. Use the store integration to check a purchase.'), [
            row(ctx.button('check', 'Refresh check', 'PRIMARY'), ctx.button('organizations', 'Another organization'), ctx.button('home', 'Back'), review)
        ]);
    }
    if (data.slug && data.view !== 'home') {
        const { org, scopes } = await ctx.checks.reportRoleScopes(data.reportId, ctx.actor, data.slug);
        if (!scopes.includes(data.product)) data.product = scopes.includes('general') ? 'general' : scopes.length === 1 ? scopes[0] : null;
        return ctx.view(title, '**' + text(org.name) + '** · ' + tierName(org.tier) + '\n' +
            (scopes.length ? data.product ? 'Scope: ' + (data.product === 'general' ? 'General customer' : '`' + data.product + '`') :
                'Choose a product scope.' : 'There are no mapped Discord roles. Open the report review to choose another verification method.'), [
            ctx.select('product', 'Choose a product scope', scopes.map(value => ({ value,
                label: value === 'general' ? 'General customer' : value, default: value === data.product }))),
            row(ctx.button('check', 'Check Discord role', 'PRIMARY', !data.product), ctx.button('organizations', 'Choose another'), review)
        ]);
    }
    return ctx.view(title, 'Check one organization’s Discord roles or review the customer relationships already linked to this report.', [
        row(ctx.button('organizations', 'Check organization', 'PRIMARY'), ctx.button('affiliations', 'View verified affiliations'), review)
    ]);
}

module.exports = { authorize, act, render };
