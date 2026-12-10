DROP INDEX ix_session_messages_queued
-- ;;
CREATE INDEX ix_session_messages_queued ON session_messages (session_id, seq, id) WHERE kind IN ('queued', 'queued_held', 'queued_passive')
-- ;;
UPDATE alembic_version SET version_num='00000040' WHERE alembic_version.version_num = '00000039'
