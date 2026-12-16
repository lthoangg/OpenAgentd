CREATE TABLE alembic_version (
	version_num VARCHAR(32) NOT NULL, 
	CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
)
-- ;;
CREATE TABLE session_messages (
	id CHAR(32) NOT NULL, 
	session_id CHAR(32) NOT NULL, 
	role VARCHAR(50) NOT NULL, 
	content VARCHAR, 
	reasoning_content VARCHAR, 
	tool_calls JSON, 
	tool_call_id VARCHAR(100), 
	name VARCHAR(100), 
	extra JSON, 
	created_at DATETIME NOT NULL, seq INTEGER DEFAULT '0' NOT NULL, kind VARCHAR(16) DEFAULT 'chat' NOT NULL, pinned BOOLEAN DEFAULT 0 NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(session_id) REFERENCES chat_sessions (id) ON DELETE CASCADE
)
-- ;;
CREATE TABLE coding_workspaces (
	id CHAR(32) NOT NULL, 
	path VARCHAR NOT NULL, 
	kind VARCHAR(20) DEFAULT 'repo' NOT NULL, 
	source_path VARCHAR, 
	name VARCHAR(255), 
	managed BOOLEAN DEFAULT 0 NOT NULL, 
	hidden BOOLEAN DEFAULT 0 NOT NULL, 
	deleted_at DATETIME, 
	created_at DATETIME NOT NULL, 
	updated_at DATETIME NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_coding_workspaces_path UNIQUE (path)
)
-- ;;
CREATE INDEX ix_coding_workspaces_source_path ON coding_workspaces (source_path)
-- ;;
CREATE TABLE pending_questions (
	id CHAR(32) NOT NULL, 
	session_id CHAR(32) NOT NULL, 
	tool_call_id VARCHAR(100) NOT NULL, 
	payload JSON NOT NULL, 
	status VARCHAR(20) DEFAULT 'pending' NOT NULL, 
	answers JSON, 
	created_at DATETIME NOT NULL, 
	answered_at DATETIME, 
	PRIMARY KEY (id), 
	FOREIGN KEY(session_id) REFERENCES chat_sessions (id) ON DELETE CASCADE, 
	CONSTRAINT uq_pending_questions_tool_call_id UNIQUE (tool_call_id)
)
-- ;;
CREATE INDEX ix_pending_questions_session_id ON pending_questions (session_id)
-- ;;
CREATE INDEX ix_pending_questions_status ON pending_questions (status)
-- ;;
CREATE UNIQUE INDEX uq_pending_questions_open_per_session ON pending_questions (session_id) WHERE status = 'pending'
-- ;;
CREATE INDEX ix_session_messages_active_summary ON session_messages (session_id, id) WHERE kind = 'summary'
-- ;;
CREATE INDEX ix_session_messages_session_seq_id ON session_messages (session_id, seq, id)
-- ;;
CREATE INDEX ix_session_messages_session_id ON session_messages (session_id, id)
-- ;;
CREATE TABLE "chat_sessions" (
	id CHAR(32) NOT NULL, 
	parent_session_id CHAR(32), 
	agent_name VARCHAR(100), 
	title VARCHAR(255), 
	scheduled_task_name VARCHAR(100), 
	created_at DATETIME NOT NULL, 
	updated_at DATETIME NOT NULL, 
	workspace VARCHAR NOT NULL, 
	revert JSON, 
	model VARCHAR(255), 
	thinking_level VARCHAR(50), 
	history_revision INTEGER DEFAULT '0' NOT NULL, 
	history_structure_revision INTEGER DEFAULT '0' NOT NULL, interaction_mode VARCHAR(16) DEFAULT 'code' NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(parent_session_id) REFERENCES chat_sessions (id) ON DELETE CASCADE
)
-- ;;
CREATE INDEX ix_chat_sessions_parent_created ON chat_sessions (parent_session_id, created_at, id)
-- ;;
CREATE INDEX ix_chat_sessions_parent_agent_created ON chat_sessions (parent_session_id, agent_name, created_at)
-- ;;
CREATE INDEX ix_chat_sessions_top_created ON chat_sessions (parent_session_id, created_at, id)
-- ;;
CREATE INDEX ix_chat_sessions_top_workspace_created ON chat_sessions (parent_session_id, workspace, created_at, id)
-- ;;
CREATE TABLE "scheduled_task" (
	id CHAR(32) NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	schedule_type VARCHAR(20) NOT NULL, 
	at_datetime DATETIME, 
	every_seconds INTEGER, 
	cron_expression VARCHAR(100), 
	timezone VARCHAR(50) DEFAULT 'UTC' NOT NULL, 
	prompt TEXT NOT NULL, 
	session_id VARCHAR(200), 
	enabled BOOLEAN DEFAULT 1 NOT NULL, 
	status VARCHAR(20) DEFAULT 'pending' NOT NULL, 
	run_count INTEGER DEFAULT '0' NOT NULL, 
	last_run_at DATETIME, 
	last_error TEXT, 
	next_fire_at DATETIME, 
	created_at DATETIME NOT NULL, 
	updated_at DATETIME NOT NULL, 
	workspace VARCHAR NOT NULL, 
	max_runs INTEGER, 
	slug VARCHAR(100) NOT NULL, 
	PRIMARY KEY (id)
)
-- ;;
CREATE UNIQUE INDEX ix_scheduled_task_name ON scheduled_task (name)
-- ;;
CREATE UNIQUE INDEX ix_scheduled_task_slug ON scheduled_task (slug)
-- ;;
INSERT INTO alembic_version (version_num) VALUES ('00000022')
