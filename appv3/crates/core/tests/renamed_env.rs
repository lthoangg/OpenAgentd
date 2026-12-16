//! Settings variables carry the `OPENAGENTD_` prefix, so a project's
//! `API_PORT` or `DATABASE_URL` is not read as the app's. Separate test
//! binary: it mutates the environment.

use appv3_core::settings::Settings;

#[test]
fn generic_names_do_not_configure_the_app() {
    std::env::remove_var("OPENAGENTD_PORT");
    std::env::remove_var("OPENAGENTD_DATABASE_URL");
    let default = Settings::from_env();
    std::env::set_var("API_PORT", "9123");
    std::env::set_var("DATABASE_URL", "sqlite:////tmp/oad-project.db");
    let s = Settings::from_env();
    assert_eq!((s.api_port, &s.database_path), (default.api_port, &default.database_path));

    std::env::set_var("OPENAGENTD_PORT", "9124");
    std::env::set_var("OPENAGENTD_DATABASE_URL", "/tmp/oad-new.db");
    let s = Settings::from_env();
    assert_eq!((s.api_port, s.database_path), (9124, std::path::PathBuf::from("/tmp/oad-new.db")));
}
