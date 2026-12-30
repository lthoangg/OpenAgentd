//! LLM providers and their internal streaming chunk protocol.
#![deny(unsafe_code)]

pub mod anthropic;
pub mod bedrock;
pub mod catalog;
pub mod cloudflare;
pub mod codex;
pub mod copilot;
pub mod credentials_migration;
pub mod creds;
pub mod factory;
pub mod google;
pub mod grok;
pub mod hosted_model;
pub mod http;
pub mod images;
pub mod js_plugin;
pub mod media;
pub mod mock;
pub mod oauth;
pub mod openai;
pub mod plugin;
pub mod plugin_json;
pub mod pool;
pub mod registry;
pub mod rejection;
pub mod sse;
pub mod suggest;
pub mod types;
pub mod usage;
pub mod web_search;

pub use factory::build_provider;
pub use types::*;
