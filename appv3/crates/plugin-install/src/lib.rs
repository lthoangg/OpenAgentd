//! Installing a plugin folder from somewhere else.
//!
//! [`tree`] is the fingerprint of a plugin folder as it is installed
//! (`agentd-plugin-tree-v1`): the marketplace lists it for every plugin
//! entry, `agentd plugin check` prints it, and `agentd plugin add --sha256`
//! refuses a folder whose files hash differently.

#![deny(unsafe_code)]

pub mod tree;
