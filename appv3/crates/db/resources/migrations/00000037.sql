ALTER TABLE chat_sessions ADD COLUMN announced_workspace VARCHAR
-- ;;
UPDATE alembic_version SET version_num='00000037' WHERE alembic_version.version_num = '00000036'
