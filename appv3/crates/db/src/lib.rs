//! Persistence layer for OpenAgentd.
//!
//! See [`codec`] for the on-disk encoding and [`migrations`] for
//! schema/version handling.
#![deny(unsafe_code)]

pub mod api;
pub mod codec;
pub mod fold;
pub mod migrations;
pub mod models;
pub mod pool;
pub mod queries;
pub mod tool_args;

pub use models::*;
pub use pool::{close_pool, create_pool, retry_while_locked, DbPool};
pub use queries::*;
