CREATE TABLE pending_questions_new (
	id CHAR(32) NOT NULL, 
	session_id CHAR(32) NOT NULL, 
	tool_call_id VARCHAR(100) NOT NULL, 
	payload JSON NOT NULL, 
	status VARCHAR(20) DEFAULT 'pending' NOT NULL, 
	answers JSON, 
	created_at DATETIME NOT NULL, 
	answered_at DATETIME, 
	PRIMARY KEY (id), 
	FOREIGN KEY(session_id) REFERENCES chat_sessions (id) ON DELETE CASCADE
)
-- ;;
INSERT INTO pending_questions_new (id, session_id, tool_call_id, payload, status, answers, created_at, answered_at) SELECT id, session_id, tool_call_id, payload, status, answers, created_at, answered_at FROM pending_questions
-- ;;
DROP TABLE pending_questions
-- ;;
ALTER TABLE pending_questions_new RENAME TO pending_questions
-- ;;
CREATE INDEX ix_pending_questions_session_id ON pending_questions (session_id)
-- ;;
CREATE INDEX ix_pending_questions_status ON pending_questions (status)
-- ;;
CREATE UNIQUE INDEX uq_pending_questions_open_per_session ON pending_questions (session_id) WHERE status = 'pending'
-- ;;
CREATE TRIGGER ck_pending_questions_status_insert BEFORE INSERT ON pending_questions WHEN NEW.status NOT IN ('pending', 'answered', 'dismissed', 'superseded', 'expired') BEGIN SELECT RAISE(ABORT, 'pending_questions.status must be pending, answered, dismissed, superseded or expired'); END
-- ;;
CREATE TRIGGER ck_pending_questions_status_update BEFORE UPDATE OF status ON pending_questions WHEN NEW.status NOT IN ('pending', 'answered', 'dismissed', 'superseded', 'expired') BEGIN SELECT RAISE(ABORT, 'pending_questions.status must be pending, answered, dismissed, superseded or expired'); END
-- ;;
UPDATE alembic_version SET version_num='00000046' WHERE alembic_version.version_num = '00000045'
