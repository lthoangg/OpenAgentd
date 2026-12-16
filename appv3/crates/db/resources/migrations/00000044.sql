UPDATE session_messages SET content = 'This plan review was closed by an update. Call plan with submit: true to put the plan up for review again.', extra = json_remove(extra, '$.pending_question') WHERE role = 'tool' AND EXISTS (SELECT 1 FROM pending_questions q WHERE q.session_id = session_messages.session_id AND q.tool_call_id = session_messages.tool_call_id AND q.status = 'pending' AND json_extract(q.payload, '$.kind') = 'plan_review')
-- ;;
UPDATE chat_sessions SET history_revision = history_revision + 1, history_structure_revision = history_structure_revision + 1 WHERE id IN (SELECT session_id FROM pending_questions WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'plan_review')
-- ;;
UPDATE pending_questions SET status = 'expired', answered_at = strftime('%Y-%m-%d %H:%M:%f000', 'now') WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'plan_review'
-- ;;
ALTER TABLE chat_sessions DROP COLUMN interaction_mode
-- ;;
UPDATE alembic_version SET version_num='00000044' WHERE alembic_version.version_num = '00000043'
