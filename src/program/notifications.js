const { isDiscordId } = require('./validation');

const onboardingEvents = ['registered', 'onboarding_resent'];
const actions = {
    registered: 'was registered',
    activated: 'was activated',
    reactivated: 'was reactivated',
    tier_changed: 'changed tier',
    suspended: 'was suspended. Verification access is paused and any store credential was revoked',
    removed: 'was removed. Verification access and any store credential were revoked',
    profile_updated: 'updated its organization setup',
    discord_roles_updated: 'updated its Discord customer role mappings',
    manual_enabled: 'enabled representative verification',
    manual_disabled: 'disabled representative verification',
    store_credential_issued: 'issued a store credential',
    store_credential_rotated: 'rotated its store credential',
    store_credential_revoked: 'revoked its store credential'
};

function messageFor(row, settings, botId) {
    const name = row.name.replace(/[\\*_~`|\[\]<>]/g, char => '\\' + char);
    if (row.audience !== 'representative' || !onboardingEvents.includes(row.action)) {
        const transition = /^(affiliate|partner) to (affiliate|partner)\b/.exec(row.detail || '');
        const detail = row.action === 'tier_changed' && transition ? ' from ' + transition[1] + ' to ' + transition[2] :
            row.action === 'registered' && ['affiliate', 'partner'].includes(row.detail) ? ' as ' + row.detail :
                row.action === 'profile_updated' && row.detail?.includes('Store credential revoked') ?
                    '. The store credential was revoked' : '';
        return 'PTD program update\n' + name + ' (' + row.slug + ') ' + actions[row.action] + detail + '.';
    }
    const lines = [
        'Welcome to the PTD ' + (row.tier === 'partner' ? 'Partner' : 'Affiliate') + ' Program, ' + name + '!',
        'PTD uses customer-authorized verification to help staff evaluate ownership during appeals.',
        'Your organization slug is **' + row.slug + '**.'
    ];
    if (row.guild_id) {
        lines.push(
            'In approved server ' + row.guild_id + ', use `/organization setup-discord slug:' + row.slug +
            ' role:YOUR_CUSTOMER_ROLE` with Manage Server permission. Use `/organization customer-roles` to review or change mappings.',
            'If PTD is absent, install it in that server with the bot and applications.commands scopes. Role checks need no bot Administrator or Manage Roles permission.',
            'Install PTD: <https://discord.com/oauth2/authorize?client_id=' + botId + '&scope=bot%20applications.commands&permissions=0&guild_id=' +
                row.guild_id + '&disable_guild_select=true>',
            'Run `/organization test-verification slug:' + row.slug + '` in the approved server.'
        );
    }
    lines.push('Run `/organization setup-status slug:' + row.slug + '` to review setup. After activation, open <' +
        settings.origin + '/program/integration/' + row.slug + '> to issue a store credential and check its status.',
        'Integration guide: <' + settings.documentation + '>');
    if (settings.support) lines.push('PTD support: <' + settings.support + '>');
    return lines.join('\n');
}

function notifications(db, orgs, discord, settings, owners, botId, now = Date.now) {
    let running = false;

    async function deliver() {
        if (running) return;
        running = true;
        try {
            // An expired lease has an unknown Discord outcome. Retrying it automatically could duplicate a DM.
            await db.query('UPDATE ptd_notifications SET state = ?, failure = ?, updated_at = ? ' +
                'WHERE state = ? AND updated_at < ?', ['failed', 'delivery_unknown', now(), 'sending', now() - 120000]);
            const pending = await db.query(
                'SELECT n.id, n.audience, n.destination, a.action, a.detail, o.id AS organization_id, o.slug, o.name, o.tier, o.guild_id, o.status ' +
                'FROM ptd_notifications n JOIN ptd_org_audit a ON a.id = n.audit_id ' +
                'JOIN ptd_organizations o ON o.id = a.organization_id WHERE n.state = ? ORDER BY n.id LIMIT 16', ['queued']
            );
            await Promise.all(pending.map(async row => {
                const claim = await db.query('UPDATE ptd_notifications SET state = ?, updated_at = ? WHERE id = ? AND state = ?',
                    ['sending', now(), row.id, 'queued']);
                if (!claim.affectedRows) return;
                let status = 'sent';
                let failure = null;
                try {
                    let allowed;
                    if (row.audience === 'representative') {
                        allowed = await orgs.representative(db.query, { id: row.organization_id }, row.destination) &&
                            (row.status !== 'removed' || !onboardingEvents.includes(row.action));
                    } else {
                        allowed = row.audience === 'owner' ? owners.includes(row.destination) : settings.ownerChannel === row.destination;
                    }
                    if (allowed && isDiscordId(row.destination)) {
                        await discord.notify(row.audience, row.destination, messageFor(row, settings, botId()));
                    } else {
                        status = 'skipped';
                        failure = 'destination_changed';
                    }
                } catch (error) {
                    status = 'failed';
                    failure = ({
                        50007: 'dm_disabled', 10013: 'recipient_unavailable', 10003: 'channel_unavailable',
                        PTD_TIMEOUT: 'delivery_unknown', PTD_PRIVATE_CHANNEL: 'invalid_private_channel'
                    })[error.code] || 'delivery_error';
                }
                await db.query('UPDATE ptd_notifications SET state = ?, failure = ?, updated_at = ? WHERE id = ? AND state = ?',
                    [status, failure, now(), row.id, 'sending']);
            }));
        } finally {
            running = false;
        }
    }

    return { deliver };
}

module.exports = { notifications, messageFor };
