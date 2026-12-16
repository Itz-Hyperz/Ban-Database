const {
    DAY, tiers, statuses, requireValue, choice, label, identifier, isDiscordId,
    discordId, idList, httpsUrl, logoUrl, pageNumber, token, tokenDigest
} = require('./validation');

const pageSize = 10;
const onboardingActions = ['registered', 'onboarding_resent'];

function organizations(db, discord, settings, owners, now = Date.now) {
    const ownerIds = [...new Set((owners || []).filter(isDiscordId))];

    function isAdmin(actor) {
        return ownerIds.includes(actor);
    }

    function admin(actor) {
        requireValue(isAdmin(actor), 'Only designated PTD administrators can do that.', 403, 'forbidden');
    }

    async function staff(actor, query = db.query) {
        return isDiscordId(actor) && (await query('SELECT 1 FROM staff WHERE userid = ? LIMIT 1', [actor])).length > 0;
    }

    async function bySlug(query, slug, lock = false) {
        const [org] = await query('SELECT * FROM organizations WHERE slug = ?' +
            (lock ? ' FOR UPDATE' : ''), [identifier(slug)]);
        requireValue(org, 'Organization not found.', 404, 'not_found');
        return org;
    }

    async function representative(query, org, actor) {
        return isDiscordId(actor) && (await query(
            'SELECT 1 FROM representatives WHERE organization_id = ? AND user_id = ?', [org.id, actor]
        )).length > 0;
    }

    async function configure(query, org, actor) {
        requireValue(isAdmin(actor) || (org.status !== 'removed' && await representative(query, org, actor)),
            'You are not authorized to configure this organization.', 403, 'forbidden');
    }

    async function audit(query, org, actor, action, detail, notify = true) {
        const time = now();
        const event = await query(
            'INSERT INTO org_audit (organization_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)',
            [org.id, actor, action, detail || null, time]
        );
        if (!notify) return;
        const reps = await query('SELECT user_id FROM representatives WHERE organization_id = ?', [org.id]);
        const deliveries = reps.map(({ user_id }) => [event.insertId, 'representative', user_id, time]);
        // One DM per recipient when an owner is also a representative.
        const recipients = new Set(reps.map(row => row.user_id));
        for (const id of ownerIds) {
            if (!recipients.has(id) && action !== 'onboarding_resent') {
                deliveries.push([event.insertId, 'owner', id, time]);
            }
        }
        if (settings.ownerChannel && action !== 'onboarding_resent') {
            deliveries.push([event.insertId, 'owner_channel', settings.ownerChannel, time]);
        }
        if (deliveries.length) {
            await query('INSERT INTO notifications (audit_id, audience, destination, updated_at) VALUES ?', [deliveries]);
        }
    }

    function profile(input, existing = {}) {
        const name = input.name === undefined ? existing.name : label(input.name, 100, 'display name');
        const website = input.website === undefined ? existing.website : httpsUrl(input.website);
        const description = input.description === undefined ? existing.description : label(input.description, 400, 'description');
        const logo = input.logo === undefined ? existing.logo || null : input.logo ? logoUrl(input.logo) : null;
        requireValue(!input.logo || settings.logoOrigins.has(new URL(logo).origin), 'Use a configured logo host.');
        requireValue(name && website && description, 'Enter a name, website, and description.');
        requireValue(input.listed === undefined || typeof input.listed === 'boolean', 'Choose whether to list the organization.');
        return { name, website, description, logo, listed: input.listed ?? Boolean(existing.listed) };
    }

    async function replaceReps(query, id, reps) {
        await query('DELETE FROM representatives WHERE organization_id = ?', [id]);
        await query('INSERT INTO representatives (organization_id, user_id) VALUES ?', [reps.map(rep => [id, rep])]);
    }

    async function unique(callback) {
        try {
            return await db.transaction(callback);
        } catch (error) {
            if (error.code === 'ER_DUP_ENTRY') {
                requireValue(false, 'The organization slug, name, or authorized guild is already registered.', 409, 'duplicate_organization');
            }
            throw error;
        }
    }

    async function register(actor, input) {
        admin(actor);
        const slug = identifier(input.slug);
        requireValue(input.tier === undefined || input.tier === 'affiliate', 'Register an affiliate first, then use the tier change action.');
        const tier = 'affiliate';
        const reps = idList(input.representatives, 10);
        const guild = input.guild ? discordId(input.guild) : null;
        const { name, website, description, logo, listed } = profile(input);
        return unique(async query => {
            const time = now();
            const result = await query(
                'INSERT INTO organizations (slug, name, tier, guild_id, website, description, logo, listed, created_at, updated_at) ' +
                'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [slug, name, tier, guild, website, description, logo, listed, time, time]
            );
            await replaceReps(query, result.insertId, reps);
            await audit(query, { id: result.insertId }, actor, 'registered', tier);
            return slug;
        });
    }

    function requireCurrent(org, expected) {
        requireValue(!expected || ['updated_at', 'tier', 'status', 'discord_version', 'access_version'].every(key => org[key] === expected[key]),
            'This organization changed. Reopen its details and try again.', 409, 'organization_changed');
    }

    async function edit(actor, slug, input, expectedTier, expected) {
        admin(actor);
        return unique(async query => {
            const org = await bySlug(query, slug, true);
            requireCurrent(org, expected);
            requireValue(!expectedTier || expectedTier === org.tier, 'This organization has a different tier.', 409, 'tier_changed');
            requireValue(org.status !== 'removed', 'This organization has been removed.', 409, 'organization_removed');
            const { name, website, description, logo, listed } = profile(input, org);
            const reps = input.representatives === undefined ? null : idList(input.representatives, 10);
            const guild = input.guild === undefined ? org.guild_id : input.guild ? discordId(input.guild) : null;
            const guildChanged = guild !== org.guild_id;
            requireValue(!guildChanged || input.confirm === true,
                'Confirm the guild change to clear its customer-role mappings.');
            const current = reps && (await query(
                'SELECT user_id FROM representatives WHERE organization_id = ? ORDER BY user_id', [org.id]
            )).map(row => row.user_id);
            const repsChanged = reps && reps.join(',') !== current.join(',');
            const removedRep = repsChanged && current.some(id => !reps.includes(id));
            requireValue(!removedRep || input.confirm === true,
                'Confirm representative removal to revoke their organization access.');
            if (!guildChanged && !repsChanged && name === org.name && website === org.website &&
                description === org.description && logo === org.logo && listed === Boolean(org.listed)) return false;
            if (guildChanged) await query('DELETE FROM discord_roles WHERE organization_id = ?', [org.id]);
            if (repsChanged) await replaceReps(query, org.id, reps);
            await query('UPDATE organizations SET name = ?, website = ?, description = ?, logo = ?, listed = ?, guild_id = ?, ' +
                'updated_at = ?, discord_version = discord_version + ?, access_version = access_version + ? WHERE id = ?',
            [name, website, description, logo, listed, guild, now(), Number(guildChanged), Number(Boolean(removedRep)), org.id]);
            if (removedRep) await query('DELETE FROM store_credentials WHERE organization_id = ?', [org.id]);
            await audit(query, org, actor, 'profile_updated',
                [guildChanged && 'Discord guild changed', repsChanged && 'Representatives changed',
                    removedRep && 'Store credential revoked'].filter(Boolean).join('. '), Boolean(guildChanged || repsChanged));
            return true;
        });
    }

    async function status(actor, slug, next, confirm, reason = '', expectedTier, expected) {
        admin(actor);
        choice(next, ['active', 'suspended', 'removed'], 'status');
        reason = label(reason, 200, 'reason', true);
        return db.transaction(async query => {
            const org = await bySlug(query, slug, true);
            requireCurrent(org, expected);
            requireValue(!expectedTier || expectedTier === org.tier, 'This organization has a different tier.', 409, 'tier_changed');
            if (org.status === next) return false;
            requireValue(org.status !== 'removed', 'A removed organization cannot be reactivated.', 409, 'organization_removed');
            requireValue(next === 'active' || confirm === true, 'Confirm the change to revoke integration access.');
            const time = now();
            if (next === 'active') {
                await query('UPDATE organizations SET status = ?, activated_at = ?, updated_at = ? WHERE id = ?',
                    [next, time, time, org.id]);
            } else {
                // Keep mappings for suspension. Removal releases the guild for future registration.
                const fields = next === 'removed' ? 'removed_at = ?, guild_id = NULL' : 'suspended_at = ?';
                await query('UPDATE organizations SET status = ?, ' + fields +
                    ', access_version = access_version + 1, updated_at = ? WHERE id = ?', [next, time, time, org.id]);
                await query('DELETE FROM store_credentials WHERE organization_id = ?', [org.id]);
                if (next === 'removed') await query('DELETE FROM discord_roles WHERE organization_id = ?', [org.id]);
            }
            const action = next === 'active' && org.activated_at ? 'reactivated' :
                { active: 'activated', suspended: 'suspended', removed: 'removed' }[next];
            await audit(query, org, actor, action, reason);
            return true;
        });
    }

    async function tier(actor, slug, next, reason = '', expected) {
        admin(actor);
        choice(next, tiers, 'tier');
        reason = label(reason, 170, 'reason', true);
        return db.transaction(async query => {
            const org = await bySlug(query, slug, true);
            requireCurrent(org, expected);
            requireValue(org.status !== 'removed', 'This organization has been removed.', 409, 'organization_removed');
            if (org.tier === next) return false;
            await query('UPDATE organizations SET tier = ?, updated_at = ? WHERE id = ?', [next, now(), org.id]);
            await audit(query, org, actor, 'tier_changed', org.tier + ' to ' + next + (reason ? '. ' + reason : ''));
            return true;
        });
    }

    async function resend(actor, slug) {
        admin(actor);
        return db.transaction(async query => {
            const org = await bySlug(query, slug, true);
            requireValue(org.status !== 'removed', 'This organization has been removed.', 409, 'organization_removed');
            const [recent] = await query(
                'SELECT 1 FROM org_audit WHERE organization_id = ? AND action IN (?) AND created_at > ? LIMIT 1',
                [org.id, onboardingActions, now() - 60000]
            );
            if (recent) return false;
            await audit(query, org, actor, 'onboarding_resent');
            return true;
        });
    }

    async function list(actor, filters = {}) {
        admin(actor);
        const predicates = [];
        const args = [];
        if (filters.tier) {
            predicates.push('o.tier = ?');
            args.push(choice(filters.tier, tiers, 'tier'));
        }
        if (filters.status) {
            predicates.push('o.status = ?');
            args.push(choice(filters.status, statuses, 'status'));
        }
        if (filters.search) {
            const search = label(filters.search, 100, 'search');
            predicates.push('(LOCATE(?, o.name) > 0 OR LOCATE(?, o.slug) > 0)');
            args.push(search, search);
        }
        if (filters.integration) {
            const configured = {
                discord: 'r.organization_id IS NOT NULL',
                store: 'c.organization_id IS NOT NULL',
                unconfigured: 'r.organization_id IS NULL AND c.organization_id IS NULL'
            };
            predicates.push(configured[choice(filters.integration, Object.keys(configured), 'integration filter')]);
        }
        const page = pageNumber(filters.page);
        const rows = await db.query(
            'SELECT o.slug, o.name, o.tier, o.status, (r.organization_id IS NOT NULL) AS discord_configured, ' +
            '(c.organization_id IS NOT NULL) AS store_configured FROM organizations o ' +
            'LEFT JOIN (SELECT DISTINCT organization_id FROM discord_roles) r ON r.organization_id = o.id ' +
            'LEFT JOIN store_credentials c ON c.organization_id = o.id AND c.expires_at > ? ' +
            (predicates.length ? 'WHERE ' + predicates.join(' AND ') + ' ' : '') +
            'ORDER BY o.name, o.slug LIMIT ? OFFSET ?', [now(), ...args, pageSize + 1, (page - 1) * pageSize]
        );
        return { rows: rows.slice(0, pageSize), page, more: rows.length > pageSize };
    }

    function integrations(query, id) {
        return Promise.all([
            query('SELECT product, role_id FROM discord_roles WHERE organization_id = ? ORDER BY product, role_id', [id]),
            query('SELECT created_at, expires_at, last_used_at FROM store_credentials WHERE organization_id = ?', [id])
        ]).then(([roles, [store]]) => ({
            roles, store: store && { ...store, current: store.expires_at > now() }
        }));
    }

    async function inspect(actor, slug, adminOnly = false) {
        if (adminOnly) admin(actor);
        return db.transaction(async query => {
            const org = await bySlug(query, slug);
            await configure(query, org, actor);
            const details = await integrations(query, org.id);
            if (!adminOnly) {
                return { slug: org.slug, name: org.name, tier: org.tier, status: org.status, guild_id: org.guild_id,
                    manual_enabled: org.manual_enabled, discord_version: org.discord_version, ...details };
            }
            const representatives = await query('SELECT user_id FROM representatives WHERE organization_id = ? ORDER BY user_id', [org.id]);
            const changes = await query('SELECT action, actor_id, detail, created_at FROM org_audit ' +
                'WHERE organization_id = ? ORDER BY id DESC LIMIT 12', [org.id]);
            const deliveries = await query(
                'SELECT a.action, n.audience, n.destination, n.state, n.failure, n.updated_at ' +
                'FROM notifications n JOIN org_audit a ON a.id = n.audit_id ' +
                'WHERE a.organization_id = ? ORDER BY n.id DESC LIMIT 24', [org.id]
            );
            return { ...org, ...details, representatives: representatives.map(row => row.user_id), changes, deliveries };
        });
    }

    async function guildSetup(query, org, actor, context) {
        await configure(query, org, actor);
        requireValue(['active', 'pending'].includes(org.status), 'This organization cannot configure Discord in its current state.', 409, 'organization_inactive');
        requireValue(org.guild_id && org.guild_id === context?.guildId && context.manageGuild === true,
            'Run this command in the approved server with Manage Server permission.', 403, 'wrong_guild');
    }

    async function setupChoices(actor, guildId, page = 1) {
        requireValue(isDiscordId(actor), 'Sign in with a representative Discord account.', 401, 'login_required');
        if (guildId) {
            const rows = await db.query('SELECT o.slug, o.name, o.tier, o.status FROM organizations o ' +
                'WHERE o.guild_id = ? AND o.status <> ? AND (? OR EXISTS (SELECT 1 FROM representatives r ' +
                'WHERE r.organization_id = o.id AND r.user_id = ?))', [guildId, 'removed', isAdmin(actor), actor]);
            if (rows.length) return { rows, page: 1, more: false, inApprovedServer: true };
        }
        const rows = await db.query('SELECT o.slug, o.name, o.tier, o.status FROM organizations o JOIN representatives r ON r.organization_id = o.id ' +
            'WHERE r.user_id = ? AND o.status <> ? ORDER BY o.name, o.slug LIMIT ? OFFSET ?',
        [actor, 'removed', pageSize + 1, (pageNumber(page) - 1) * pageSize]);
        return { rows: rows.slice(0, pageSize), page, more: rows.length > pageSize };
    }

    async function setupRoles(actor, slug, context) {
        const org = await bySlug(db.query, slug);
        await guildSetup(db.query, org, actor, context);
        return discord.roleOptions(org.guild_id);
    }

    async function adminCounts(actor) {
        admin(actor);
        const rows = await db.query('SELECT tier, status, COUNT(*) AS total FROM organizations WHERE status <> ? GROUP BY tier, status', ['removed']);
        const counts = { affiliate: 0, partner: 0, pending: 0 };
        for (const row of rows) {
            counts[row.tier] += row.total;
            if (row.status === 'pending') counts.pending += row.total;
        }
        return counts;
    }

    async function roles(actor, slug, context, product, roleIds, confirm, expectedDiscordVersion) {
        product = identifier(product || 'general', 'product slug');
        const ids = roleIds === '' ? [] : idList(roleIds, 10);
        // Discord network checks run outside SQL transactions. Recheck authorization on commit.
        const initial = await bySlug(db.query, slug);
        await guildSetup(db.query, initial, actor, context);
        if (ids.length) {
            const health = await discord.health(initial.guild_id, ids);
            requireValue(health.ok, health.message, 422, 'discord_unavailable');
        }
        return db.transaction(async query => {
            const org = await bySlug(query, slug, true);
            await guildSetup(query, org, actor, context);
            requireValue(expectedDiscordVersion === undefined || org.discord_version === expectedDiscordVersion,
                'The role mappings changed. Reopen setup and try again.', 409, 'organization_changed');
            const current = (await query('SELECT role_id FROM discord_roles WHERE organization_id = ? AND product = ? ORDER BY role_id',
                [org.id, product])).map(row => row.role_id);
            if (ids.join(',') === current.join(',')) return false;
            requireValue(!current.some(id => !ids.includes(id)) || confirm === true, 'Confirm removal of the existing role mappings.');
            const [{ scope_count }] = await query('SELECT COUNT(DISTINCT product) AS scope_count FROM discord_roles WHERE organization_id = ? AND product <> ?', [org.id, product]);
            requireValue(!ids.length || scope_count < 20, 'An organization can map roles for up to 20 product scopes.');
            await query('DELETE FROM discord_roles WHERE organization_id = ? AND product = ?', [org.id, product]);
            if (ids.length) {
                await query('INSERT INTO discord_roles (organization_id, product, role_id) VALUES ?', [ids.map(id => [org.id, product, id])]);
            }
            await query('UPDATE organizations SET discord_version = discord_version + 1, updated_at = ? WHERE id = ?', [now(), org.id]);
            await audit(query, org, actor, 'discord_roles_updated', product);
            return true;
        });
    }

    async function testDiscord(actor, slug, context, product) {
        const org = await bySlug(db.query, slug);
        await guildSetup(db.query, org, actor, context);
        const scope = product === undefined ? null : identifier(product, 'product slug');
        const roles = await db.query('SELECT product, role_id FROM discord_roles WHERE organization_id = ? ORDER BY product, role_id', [org.id]);
        if (!roles.length) return { ok: false, message: 'No Discord customer roles are mapped for this organization. Choose a customer role in setup.' };

        const selected = scope ? roles.filter(row => row.product === scope) : roles;
        const scopes = mappings => [...new Set(mappings.map(row => row.product))].map(value => '`' + value + '`').join(', ');
        if (!selected.length) return { ok: false, message: 'No Discord roles are mapped for `' + scope + '`. Saved scopes: ' + scopes(roles) + '.' };

        const result = await discord.health(org.guild_id, [...new Set(selected.map(row => row.role_id))]);
        return { ...result, message: result.message + ' Tested scopes: ' + scopes(selected) + '.' };
    }

    async function credential(actor, slug, action, confirm) {
        choice(action, ['issue', 'rotate', 'revoke'], 'credential action');
        return db.transaction(async query => {
            const org = await bySlug(query, slug, true);
            await configure(query, org, actor);
            requireValue(org.status === 'active', 'Only active organizations can manage store credentials.', 409, 'organization_inactive');
            const [current] = await query('SELECT created_at FROM store_credentials WHERE organization_id = ?', [org.id]);
            if (action === 'revoke' && !current) return null;
            requireValue(action !== 'issue' || !current, 'Use rotation to replace the existing credential.', 409, 'credential_exists');
            requireValue(action !== 'rotate' || current, 'Issue a credential first.', 409, 'no_credential');
            requireValue(action === 'issue' || confirm === true, 'Confirm the change to revoke the existing store credential.');
            await query('DELETE FROM store_credentials WHERE organization_id = ?', [org.id]);
            if (action === 'revoke') {
                await query('UPDATE verifications SET challenge = NULL, challenge_until = NULL ' +
                    'WHERE organization_id = ? AND source = ? AND challenge IS NOT NULL', [org.id, 'store']);
                await audit(query, org, actor, 'store_credential_revoked');
                return null;
            }
            const key = token('ptd_store_');
            const expiry = now() + 90 * DAY;
            await query('INSERT INTO store_credentials (organization_id, digest, created_at, expires_at) VALUES (?, ?, ?, ?)',
                [org.id, tokenDigest(key, 'ptd_store_', 401), now(), expiry]);
            await audit(query, org, actor, action === 'issue' ? 'store_credential_issued' : 'store_credential_rotated');
            return { token: key, expiresAt: expiry };
        });
    }

    async function manualPolicy(actor, slug, enabled, confirm) {
        requireValue(typeof enabled === 'boolean', 'Choose whether to enable representative verification.');
        return db.transaction(async query => {
            const org = await bySlug(query, slug, true);
            await configure(query, org, actor);
            requireValue(['pending', 'active'].includes(org.status), 'This organization cannot change manual verification in its current state.',
                409, 'organization_inactive');
            if (enabled === Boolean(org.manual_enabled)) return false;
            requireValue(enabled || confirm === true, 'Confirm disabling representative verification.');
            await query('UPDATE organizations SET manual_enabled = ?, manual_version = manual_version + 1, updated_at = ? WHERE id = ?',
                [enabled, now(), org.id]);
            await audit(query, org, actor, enabled ? 'manual_enabled' : 'manual_disabled');
            return true;
        });
    }

    async function publicList() {
        const rows = await db.query('SELECT name, tier, website, logo, description FROM organizations ' +
            'WHERE status = ? AND listed = TRUE ORDER BY name, slug', ['active']);
        return {
            partners: rows.filter(row => row.tier === 'partner'),
            affiliates: rows.filter(row => row.tier === 'affiliate')
        };
    }

    return { isAdmin, staff, admin, bySlug, representative, register, edit, status, tier, resend, list, inspect,
        roles, testDiscord, setupChoices, setupRoles, adminCounts, credential, manualPolicy, publicList };
}

module.exports = organizations;
