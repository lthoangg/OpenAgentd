CREATE TABLE delegations (
	id CHAR(32) NOT NULL,
	sender_session_id CHAR(32) NOT NULL REFERENCES chat_sessions (id) ON DELETE CASCADE,
	session_id CHAR(32) NOT NULL REFERENCES chat_sessions (id) ON DELETE CASCADE,
	handle VARCHAR(100) NOT NULL,
	profile VARCHAR(100),
	status VARCHAR(16) NOT NULL,
	detail TEXT,
	created_at DATETIME NOT NULL,
	updated_at DATETIME NOT NULL,
	PRIMARY KEY (id)
)
-- ;;
CREATE UNIQUE INDEX uq_delegations_link ON delegations (sender_session_id, session_id)
-- ;;
CREATE UNIQUE INDEX uq_delegations_handle ON delegations (sender_session_id, handle COLLATE NOCASE)
-- ;;
CREATE INDEX ix_delegations_session ON delegations (session_id)
-- ;;
CREATE INDEX ix_delegations_waiting ON delegations (sender_session_id) WHERE status IN ('working', 'stalled')
-- ;;
CREATE TRIGGER ck_delegations_status_insert BEFORE INSERT ON delegations WHEN NEW.status NOT IN ('working', 'stalled', 'notified', 'answered', 'stopped', 'handed_off') BEGIN SELECT RAISE(ABORT, 'delegations.status must be working, stalled, notified, answered, stopped or handed_off'); END
-- ;;
CREATE TRIGGER ck_delegations_status_update BEFORE UPDATE OF status ON delegations WHEN NEW.status NOT IN ('working', 'stalled', 'notified', 'answered', 'stopped', 'handed_off') BEGIN SELECT RAISE(ABORT, 'delegations.status must be working, stalled, notified, answered, stopped or handed_off'); END
-- ;;
DROP INDEX ix_session_messages_reply_requests
-- ;;
UPDATE alembic_version SET version_num='00000035' WHERE alembic_version.version_num = '00000034'
