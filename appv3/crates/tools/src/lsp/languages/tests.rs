use super::*;
use std::path::Path;

fn exe(dir: &Path, name: &str) {
    let p = dir.join(if cfg!(windows) { format!("{name}.exe") } else { name.to_string() });
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(&p, "").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}

struct Env {
    bin: tempfile::TempDir,
    cache: tempfile::TempDir,
    bundled: Vec<&'static str>,
    custom: Vec<(&'static str, Vec<String>)>,
    running: Vec<(String, String)>,
}

impl Env {
    fn new() -> Self {
        Self { bin: tempfile::tempdir().unwrap(), cache: tempfile::tempdir().unwrap(), bundled: vec![], custom: vec![], running: vec![] }
    }
    fn rows(&self) -> Vec<Value> {
        let managed = ManagedLspTools::new(Some(self.cache.path().to_path_buf()));
        let path = self.bin.path().to_string_lossy().into_owned();
        let bundled = |n: &str| self.bundled.contains(&n);
        let custom = |id: &str| self.custom.iter().find(|(i, _)| *i == id).map(|(_, c)| c.clone()).unwrap_or_default();
        let probe = Probe { path: &path, bundled: &bundled, managed: &managed, custom: &custom, running: &self.running, os: "macos" };
        probe.languages().as_array().unwrap().clone()
    }
    fn row(&self, id: &str) -> Value {
        self.rows().into_iter().find(|r| r["id"] == id).unwrap()
    }
}

fn servers(row: &Value) -> Vec<(String, String)> {
    row["servers"].as_array().unwrap().iter().map(|s| (s["name"].as_str().unwrap().to_string(), s["source"].as_str().unwrap().to_string())).collect()
}

fn pairs(items: &[(&str, &str)]) -> Vec<(String, String)> {
    items.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
}

#[test]
fn lists_the_four_languages_with_their_file_types() {
    let rows = Env::new().rows();
    let ids: Vec<&str> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["python", "typescript", "go", "c"]);
    assert_eq!(rows[1]["extensions"], json!([".ts", ".tsx", ".js", ".jsx"]));
    assert_eq!(rows[3]["extensions"], json!([".c", ".cpp", ".h", ".hpp"]));
}

#[test]
fn missing_servers_carry_the_platform_install_command() {
    let env = Env::new();
    let c = env.row("c");
    assert_eq!(servers(&c), pairs(&[("clangd", "missing")]));
    assert_eq!(c["servers"][0]["install"], "xcode-select --install");
    assert_eq!(env.row("go")["servers"][0]["install"], "go install golang.org/x/tools/gopls@latest");
    assert_eq!(servers(&env.row("python")), pairs(&[("ty", "missing"), ("ruff", "missing")]));
    assert_eq!(install_hint("clangd", "linux"), Some("sudo apt install clangd"));
    assert_eq!(install_hint("clangd", "windows"), Some("winget install LLVM.LLVM"));
    assert_eq!(install_hint("ruff", "linux"), Some("pipx install ruff"));
}

#[test]
fn bundled_python_tools_run_beside_each_other() {
    let mut env = Env::new();
    env.bundled = vec!["ty", "ruff"];
    let py = env.row("python");
    assert_eq!(servers(&py), pairs(&[("ty", "bundled"), ("ruff", "bundled")]));
    assert_eq!(py["servers"][0]["install"], Value::Null);
}

#[test]
fn python_shows_only_the_first_type_checker_found() {
    let mut env = Env::new();
    exe(env.bin.path(), "pyright-langserver");
    exe(env.bin.path(), "pylsp");
    exe(&env.cache.path().join("python/ruff-0.9.0"), "ruff");
    assert_eq!(servers(&env.row("python")), pairs(&[("ruff", "managed"), ("pyright-langserver", "path")]));
    // A ty on PATH comes before the bundled one, and wins over pyright.
    env.bundled = vec!["ty"];
    exe(env.bin.path(), "ty");
    assert_eq!(servers(&env.row("python")), pairs(&[("ty", "path"), ("ruff", "managed")]));
}

#[test]
fn servers_on_the_path_are_found() {
    let env = Env::new();
    exe(env.bin.path(), "gopls");
    exe(env.bin.path(), "vtsls");
    assert_eq!(servers(&env.row("go")), pairs(&[("gopls", "path")]));
    assert_eq!(servers(&env.row("typescript")), pairs(&[("vtsls", "path")]));
    exe(env.bin.path(), "typescript-language-server");
    assert_eq!(servers(&env.row("typescript")), pairs(&[("typescript-language-server", "path")]));
}

#[test]
fn a_command_from_settings_replaces_the_defaults() {
    let mut env = Env::new();
    exe(env.bin.path(), "my-go-server");
    env.custom = vec![("go", vec!["my-go-server".into(), "--stdio".into()]), ("c", vec!["/no/such/clangd".into()])];
    assert_eq!(servers(&env.row("go")), pairs(&[("my-go-server", "settings")]));
    let c = env.row("c");
    assert_eq!(servers(&c), pairs(&[("clangd", "missing")]));
    assert_eq!(c["servers"][0]["install"], "xcode-select --install");
}

#[test]
fn running_counts_distinct_projects_per_language() {
    let mut env = Env::new();
    let r = |root: &str, lang: &str| (root.to_string(), lang.to_string());
    // ty and ruff in one project are one project; c and cpp share the C row.
    env.running = vec![r("/a", "python"), r("/a", "python"), r("/b", "python"), r("/a", "typescript"), r("/c", "c"), r("/c", "cpp"), r("/d", "cpp")];
    let counts: Vec<u64> = env.rows().iter().map(|row| row["running"].as_u64().unwrap()).collect();
    assert_eq!(counts, [2, 1, 0, 2]);
}
