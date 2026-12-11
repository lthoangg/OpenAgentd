ALTER TABLE chat_sessions ADD COLUMN frozen_prompt TEXT
-- ;;
UPDATE alembic_version SET version_num='00000041' WHERE alembic_version.version_num = '00000040'
