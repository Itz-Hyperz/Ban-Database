const { isDiscordId } = require('./validation');
const { embed, text, row: buttons, link, tierName, integrationUrl, installUrl } = require('./panel-ui');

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

function messageFor(row, settings, botId, server = {}) {
    const name = text(row.name);
    if (row.audience !== 'representative' || !onboardingEvents.includes(row.action)) {
        const transition = /^(affiliate|partner) to (affiliate|partner)\b/.exec(row.detail || '');
        const detail = row.action === 'tier_changed' && transition ? ' from ' + tierName(transition[1]) + ' to ' + tierName(transition[2]) :
            row.action === 'profile_updated' && row.detail?.includes('Store credential revoked') ? '. The store credential was revoked' : '';
        const next = ['activated', 'reactivated'].includes(row.action) ? '\nOpen your existing setup panel to review verification.' : '';
        return { embeds: [embed(settings.themeColor, 'PTD program update', '**' + name + '** ' +
            (actions[row.action] || 'updated its program status') + detail + '.' + next)] };
    }
    const store = link('Store integration', integrationUrl(settings, row.slug));
    const guide = link('Setup guide', settings.documentation);
    const needsInstall = row.guild_id && !server.installed && isDiscordId(botId);
    const serverName = server.name ? '**' + text(server.name) + '**' : 'your approved server';
    const setup = row.guild_id
        ? (needsInstall ? 'Add PTD if it is missing from ' + serverName + '.\n' : '') +
            'Run `/organization setup` in ' + serverName + (row.discord_configured ?
                ' to review your saved roles and check the connection.' : '. Choose your customer role and PTD will check the connection.')
        : 'Open Store integration to review setup. Once PTD activates your organization, you can connect your store there.';
    return { embeds: [embed(settings.themeColor, 'Welcome to the PTD ' + tierName(row.tier) + ' Program',
        '**' + name + '** is approved to set up customer verification.\n\n' + setup)],
    components: [buttons(needsInstall && link('Add PTD', installUrl(botId, row.guild_id)), store, guide)] };
}

function notifications(db, orgs, discord, settings, owners, botId, now = Date.now) {
    let running = false;

    async function deliver(slug) {
        if (!slug && running) return;
        if (!slug) running = true;
        try {
            // An expired lease has an unknown Discord outcome. Retrying it automatically could duplicate a DM.
            await db.query('UPDATE notifications SET state = ?, failure = ?, updated_at = ? ' +
                'WHERE state = ? AND updated_at < ?', ['failed', 'delivery_unknown', now(), 'sending', now() - 120000]);
            const pending = await db.query(
                'SELECT n.id, n.audience, n.destination, a.action, a.detail, o.id AS organization_id, o.slug, o.name, o.tier, o.guild_id, o.status, ' +
                'EXISTS (SELECT 1 FROM discord_roles r WHERE r.organization_id = o.id) AS discord_configured ' +
                'FROM notifications n JOIN org_audit a ON a.id = n.audit_id ' +
                'JOIN organizations o ON o.id = a.organization_id WHERE n.state = ?' +
                (slug ? " AND o.slug = ? AND a.action IN (?) ORDER BY (n.audience = 'representative') DESC, n.id DESC" : ' ORDER BY n.id') +
                ' LIMIT 16', slug ? ['queued', slug, onboardingEvents] : ['queued']
            );
            await Promise.all(pending.map(async row => {
                const claim = await db.query('UPDATE notifications SET state = ?, updated_at = ? WHERE id = ? AND state = ?',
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
                        await discord.notify(row.audience, row.destination, messageFor(row, settings, botId(), discord.guildDetails(row.guild_id)));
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
                await db.query('UPDATE notifications SET state = ?, failure = ?, updated_at = ? WHERE id = ? AND state = ?',
                    [status, failure, now(), row.id, 'sending']);
            }));
        } finally {
            if (!slug) running = false;
        }
    }

    return { deliver };
}

module.exports = { notifications, messageFor };
