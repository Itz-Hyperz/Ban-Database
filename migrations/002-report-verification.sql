-- Run through migrate-affiliate-partner-program.js after migration 001.
CREATE TABLE IF NOT EXISTS report_verification_cases (
    report_id INT PRIMARY KEY,
    subject_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    created_at BIGINT UNSIGNED NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/002';

CREATE TABLE IF NOT EXISTS report_verification_audit (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    report_id INT NOT NULL,
    actor_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    action ENUM('customer_check', 'affiliations') NOT NULL,
    organization_id INT UNSIGNED,
    product VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin,
    outcome VARCHAR(32) NOT NULL,
    created_at BIGINT UNSIGNED NOT NULL,
    delete_after BIGINT UNSIGNED NOT NULL,
    INDEX by_report (report_id, id),
    INDEX retention (delete_after),
    FOREIGN KEY (report_id) REFERENCES report_verification_cases(report_id) ON DELETE CASCADE,
    FOREIGN KEY (organization_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='affiliate-partner-program/002';

ALTER TABLE verifications
    MODIFY COLUMN appeal_id INT NULL,
    ADD COLUMN report_id INT NULL AFTER appeal_id,
    ADD INDEX by_report (report_id, created_at, id),
    ADD CONSTRAINT verification_report FOREIGN KEY (report_id) REFERENCES report_verification_cases(report_id) ON DELETE CASCADE,
    ADD CONSTRAINT verification_has_one_case CHECK ((appeal_id IS NULL) <> (report_id IS NULL));
