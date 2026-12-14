//! The `mcp` tool is the agent's from the start, with or without MCP servers
//! of the user's own: a plugin's servers arrive after the agent is built.

use crate::local_app;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_agent_has_the_mcp_tool_with_no_server_configured() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let kernel = appv3_kernel::global();
    for m in appv3_api::modules::builtin(&pool) {
        kernel.add(m).unwrap();
    }
    kernel.start_all().await.unwrap();

    // What a session resumed at startup holds: plugins have not started yet.
    let agent = appv3_agent::loader::load_agent(&appv3_agent::loader::default_provider_factory()).unwrap();
    assert!(agent.tools.contains("mcp"), "{:?}", agent.tools.names());
    kernel.stop_all().await;
}
