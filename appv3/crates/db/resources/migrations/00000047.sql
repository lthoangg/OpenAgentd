UPDATE session_messages AS m
SET content = coalesce(nullif(json_extract(q.payload, '$.saved'), '') || char(10), '')
    || 'Submitted plan revision ' || json_extract(q.payload, '$.plan_revision')
    || ' for review. It stays ready to review while you reply. Do not implement it until the human approves; their decision arrives as a later message.',
    extra = json_remove(m.extra, '$.pending_question')
FROM pending_questions AS q
WHERE q.status = 'pending' AND json_extract(q.payload, '$.kind') = 'plan_approval'
  AND m.id = (
    SELECT id FROM session_messages
    WHERE session_id = q.session_id AND tool_call_id = q.tool_call_id
      AND role = 'tool' AND json_extract(extra, '$.pending_question')
    ORDER BY seq DESC, id DESC LIMIT 1
  )
-- ;;
UPDATE chat_sessions SET history_revision = history_revision + 1, history_structure_revision = history_structure_revision + 1 WHERE id IN (SELECT session_id FROM pending_questions WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'plan_approval')
-- ;;
UPDATE pending_questions SET status = 'expired', answered_at = strftime('%Y-%m-%d %H:%M:%f000', 'now') WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'plan_approval'
-- ;;
UPDATE alembic_version SET version_num='00000047' WHERE alembic_version.version_num = '00000046'
