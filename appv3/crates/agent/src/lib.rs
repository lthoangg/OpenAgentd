//! Agent runtime — loop, hooks, session and the runtime-facing services
//! (stream store, event broadcaster, session manager, agent service).
#![deny(unsafe_code)]

pub mod agent;
pub mod approvals;
pub mod background_commands;
pub mod broadcaster;
pub mod checkpointer;
pub mod confirm;
pub mod date_note;
pub mod delegation;
pub mod errors;
pub mod events;
pub mod goal;
pub mod history;
pub mod hooks;
pub mod idle_compaction;
pub mod loader;
pub mod manager;
pub mod mcp_apps;
pub mod memory_note;
pub mod notification;
pub mod permissions;
pub mod plan;
pub mod plugins;
pub mod prompts;
pub mod pystr;
pub mod question;
pub mod question_expiry;
pub mod queue;
pub mod restart_resume;
pub mod retry;
pub mod revert;
pub mod scheduler;
pub mod service;
pub mod session;
pub mod session_activity;
pub mod session_frozen;
pub mod side_question;
pub mod skills;
pub mod snapshot;
mod snapshot_gix;
pub mod stream_store;
pub mod streaming;
pub mod tool_registry;
pub mod tools;
pub mod turn_files;
pub mod util;
pub mod workspace_changes;
pub mod workspace_groups;
pub mod workspace_messages;
pub mod workspace_note;
pub mod worktrees;

pub use agent::{Agent, RunOptions, RunOutcome};
pub use errors::{format_agent_error, AgentError};
pub use events::{Envelope, WireEvent};
pub use stream_store::store;
