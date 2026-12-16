-- Run migrate-affiliate-partner-program.js to check for collisions before applying this schema.
-- All timestamps use UTC Unix milliseconds and require no MySQL session timezone.
CREATE TABLE IF NOT EXISTS organizations (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    slug VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL UNIQUE,
    tier ENUM('affiliate', 'partner') NOT NULL,
    status ENUM('pending', 'active', 'suspended', 'removed') NOT NULL DEFAULT 'pending',
    guild_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin UNIQUE,
    website VARCHAR(500) NOT NULL,
    logo VARCHAR(500),
    description VARCHAR(400) NOT NULL,
    listed BOOLEAN NOT NULL DEFAULT FALSE,
    created_at BIGINT UNSIGNED NOT NULL,
    updated_at BIGINT UNSIGNED NOT NULL,
    activated_at BIGINT UNSIGNED,
    suspended_at BIGINT UNSIGNED,
    removed_at BIGINT UNSIGNED,
    access_version INT UNSIGNED NOT NULL DEFAULT 1,
    discord_version INT UNSIGNED NOT NULL DEFAULT 1,
    manual_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    manual_version INT UNSIGNED NOT NULL DEFAULT 1,
    INDEX public_listing (status, listed, tier, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/001';

CREATE TABLE IF NOT EXISTS representatives (
    organization_id INT UNSIGNED NOT NULL,
    user_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (organization_id, user_id),
    INDEX by_user (user_id, organization_id),
    FOREIGN KEY (organization_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/001';

CREATE TABLE IF NOT EXISTS discord_roles (
    organization_id INT UNSIGNED NOT NULL,
    product VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    role_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (organization_id, product, role_id),
    FOREIGN KEY (organization_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/001';

CREATE TABLE IF NOT EXISTS store_credentials (
    organization_id INT UNSIGNED PRIMARY KEY,
    digest BINARY(32) NOT NULL UNIQUE,
    created_at BIGINT UNSIGNED NOT NULL,
    expires_at BIGINT UNSIGNED NOT NULL,
    last_used_at BIGINT UNSIGNED,
    FOREIGN KEY (organization_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/001';

CREATE TABLE IF NOT EXISTS org_audit (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    organization_id INT UNSIGNED NOT NULL,
    actor_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    action VARCHAR(40) NOT NULL,
    detail VARCHAR(240),
    created_at BIGINT UNSIGNED NOT NULL,
    INDEX by_organization (organization_id, id),
    FOREIGN KEY (organization_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/001';

CREATE TABLE IF NOT EXISTS notifications (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    audit_id INT UNSIGNED NOT NULL,
    audience ENUM('owner', 'representative', 'owner_channel') NOT NULL,
    destination VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    state ENUM('queued', 'sending', 'sent', 'failed', 'skipped') NOT NULL DEFAULT 'queued',
    updated_at BIGINT UNSIGNED NOT NULL,
    failure VARCHAR(32),
    UNIQUE KEY by_event (audit_id, audience, destination),
    INDEX by_state (state, updated_at, id),
    FOREIGN KEY (audit_id) REFERENCES org_audit(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/001';

CREATE TABLE IF NOT EXISTS verifications (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    appeal_id INT NOT NULL,
    organization_id INT UNSIGNED NOT NULL,
    product VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    source ENUM('discord', 'store', 'manual') NOT NULL,
    state ENUM('awaiting_consent', 'authorized', 'completed', 'withdrawn', 'invalidated') NOT NULL,
    outcome ENUM('verified', 'not_confirmed', 'unavailable', 'revoked'),
    access_version INT UNSIGNED NOT NULL,
    discord_version INT UNSIGNED NOT NULL,
    manual_version INT UNSIGNED NOT NULL,
    created_at BIGINT UNSIGNED NOT NULL,
    consent_at BIGINT UNSIGNED,
    verified_at BIGINT UNSIGNED,
    fresh_until BIGINT UNSIGNED,
    delete_after BIGINT UNSIGNED NOT NULL,
    challenge BINARY(32) UNIQUE,
    challenge_until BIGINT UNSIGNED,
    INDEX by_appeal (appeal_id, created_at, id),
    INDEX retention (delete_after),
    FOREIGN KEY (organization_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/001';

CREATE TABLE IF NOT EXISTS verification_audit (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    verification_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    actor ENUM('staff', 'customer', 'representative', 'store') NOT NULL,
    actor_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin,
    action VARCHAR(32) NOT NULL,
    created_at BIGINT UNSIGNED NOT NULL,
    INDEX by_verification (verification_id, id),
    FOREIGN KEY (verification_id) REFERENCES verifications(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/001';

CREATE TABLE IF NOT EXISTS program_limits (
    bucket VARCHAR(72) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    window_start BIGINT UNSIGNED NOT NULL,
    hits INT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket, window_start),
    INDEX retention (window_start)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/001';

CREATE TABLE IF NOT EXISTS web_sessions (
    sid VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    data MEDIUMTEXT NOT NULL,
    expires_at BIGINT UNSIGNED NOT NULL,
    INDEX retention (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/001';
