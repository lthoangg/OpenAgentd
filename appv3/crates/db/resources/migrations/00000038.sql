ALTER TABLE chat_sessions ADD COLUMN last_error TEXT
-- ;;
UPDATE alembic_version SET version_num='00000038' WHERE alembic_version.version_num = '00000037'
