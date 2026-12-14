ALTER TABLE chat_sessions ADD COLUMN agent_profile TEXT
-- ;;
UPDATE alembic_version SET version_num='00000043' WHERE alembic_version.version_num = '00000042'
