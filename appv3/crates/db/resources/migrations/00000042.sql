DROP INDEX ix_chat_sessions_top_created
-- ;;
DROP INDEX ix_chat_sessions_top_workspace_created
-- ;;
DROP INDEX ix_chat_sessions_top_last_message
-- ;;
DROP INDEX ix_chat_sessions_top_workspace_last_message
-- ;;
CREATE INDEX ix_chat_sessions_created ON chat_sessions (created_at, id)
-- ;;
CREATE INDEX ix_chat_sessions_workspace_created ON chat_sessions (workspace, created_at, id)
-- ;;
CREATE INDEX ix_chat_sessions_last_message ON chat_sessions (last_message_at, id)
-- ;;
CREATE INDEX ix_chat_sessions_workspace_last_message ON chat_sessions (workspace, last_message_at, id)
-- ;;
UPDATE alembic_version SET version_num='00000042' WHERE alembic_version.version_num = '00000041'
