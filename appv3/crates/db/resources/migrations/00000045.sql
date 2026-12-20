UPDATE chat_sessions SET scheduled_task_name = substr(title, 18, instr(title, ']') - 18), title = CASE WHEN instr(title, char(10) || 'Run ') > 0 THEN 'Run ' || substr(substr(title, instr(title, char(10) || 'Run ') + 5), 1, instr(substr(title, instr(title, char(10) || 'Run ') + 5) || ' ', ' ') - 1) ELSE 'Run' END WHERE scheduled_task_name IS NULL AND parent_session_id IS NULL AND title LIKE '[Scheduled Task: %]%' AND instr(title, ']') > 18
-- ;;
UPDATE alembic_version SET version_num='00000045' WHERE alembic_version.version_num = '00000044'
