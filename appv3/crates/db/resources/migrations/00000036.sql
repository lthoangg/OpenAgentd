ALTER TABLE inflight_turns ADD COLUMN status VARCHAR(16) DEFAULT 'running' NOT NULL
-- ;;
CREATE TRIGGER ck_inflight_turns_status_insert BEFORE INSERT ON inflight_turns WHEN NEW.status NOT IN ('running', 'completed', 'failed', 'stopped') BEGIN SELECT RAISE(ABORT, 'inflight_turns.status must be running, completed, failed or stopped'); END
-- ;;
CREATE TRIGGER ck_inflight_turns_status_update BEFORE UPDATE OF status ON inflight_turns WHEN NEW.status NOT IN ('running', 'completed', 'failed', 'stopped') BEGIN SELECT RAISE(ABORT, 'inflight_turns.status must be running, completed, failed or stopped'); END
-- ;;
UPDATE session_messages SET kind = 'queued_held' WHERE kind = 'queued' AND json_valid(extra) AND COALESCE(json_extract(extra, '$.hold_until_turn_end'), 0) IN (1, 'true')
-- ;;
UPDATE session_messages SET extra = json_remove(extra, '$.queue_status', '$.hold_until_turn_end') WHERE json_valid(extra) AND (extra LIKE '%queue_status%' OR extra LIKE '%hold_until_turn_end%')
-- ;;
DROP INDEX ix_session_messages_queued
-- ;;
CREATE INDEX ix_session_messages_queued ON session_messages (session_id, seq, id) WHERE kind IN ('queued', 'queued_held')
-- ;;
UPDATE alembic_version SET version_num='00000036' WHERE alembic_version.version_num = '00000035'
