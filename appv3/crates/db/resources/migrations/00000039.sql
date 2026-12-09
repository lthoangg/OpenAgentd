CREATE INDEX ix_session_messages_pinned ON session_messages (session_id, seq, id) WHERE pinned = 1
-- ;;
UPDATE alembic_version SET version_num='00000039' WHERE alembic_version.version_num = '00000038'
