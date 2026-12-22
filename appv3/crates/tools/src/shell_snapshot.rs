//! Shell snapshots: source the user's rc files once, reuse them per call.
//!
//! Without snapshots every `shell` call runs as a login shell that sources `.zshrc` /
//! `.bashrc` so aliases, functions and PATH tweaks work. Typical rc files
//! (oh-my-zsh, nvm, compinit) cost 100+ ms per call. Instead, one login+rc
//! shell dumps its functions (minus zsh's unloaded `_*` completion stubs),
//! aliases, umask, zsh's `fpath`, named directories, modules and disabled
//! builtins, non-default options and the environment variables the rc changed
//! into a script; each call then runs a plain `-c` shell that sources it.
//! Variables the rc sets without exporting are not kept.
//!
//! Trade-offs: rc side effects are not re-run per call, and rc
//! changes are picked up when an rc file's mtime/size changes or after
//! [`MAX_AGE`] (for files the rc sources indirectly; an aged snapshot keeps
//! serving while it rebuilds in the background). Any build failure, or a
//! snapshot that does not load to its last line, falls back to the plain
//! login+rc argv; `OPENAGENTD_SHELL_SNAPSHOT=false` disables snapshots.
//! The script can hold values the rc exports, so it is written owner-only.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

const MAX_AGE: Duration = Duration::from_secs(30 * 60);
const BUILD_TIMEOUT: Duration = Duration::from_secs(15);
/// Never exported from a snapshot: per-process/per-directory state.
const VOLATILE: &[&str] = &["PWD", "OLDPWD", "SHLVL", "_", "ZSH_EXECUTION_STRING", "BASH_EXECUTION_STRING", "COLUMNS", "LINES", "RANDOM", "SECONDS"];
/// Options that cannot or must not be set from a script.
const FIXED_OPTIONS: &[&str] = &["interactive", "login", "shinstdin", "monitor", "zle", "privileged", "restricted", "singlecommand", "login_shell"];
/// Separates definitions from the option listing in the dump.
const OPTIONS_MARKER: &str = "#__openagentd_options__";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Zsh,
    Bash,
}

impl Kind {
    pub fn of(shell_name: &str) -> Option<Kind> {
        match shell_name {
            "zsh" => Some(Kind::Zsh),
            "bash" => Some(Kind::Bash),
            _ => None,
        }
    }

    /// rc files whose changes invalidate a snapshot; `zdotdir` is where zsh's are, if not in `home`.
    fn rc_files(self, home: &Path, zdotdir: Option<&Path>) -> Vec<PathBuf> {
        match self {
            Kind::Zsh => {
                let z = zdotdir.unwrap_or(home);
                let mut v: Vec<PathBuf> =
                    ["/etc/zshenv", "/etc/zprofile", "/etc/zshrc", "/etc/zlogin", "/etc/zsh/zshenv", "/etc/zsh/zprofile", "/etc/zsh/zshrc"].iter().map(PathBuf::from).collect();
                v.push(home.join(".zshenv"));
                v.extend([".zshenv", ".zprofile", ".zshrc", ".zlogin"].iter().map(|f| z.join(f)));
                v
            }
            Kind::Bash => {
                let mut v: Vec<PathBuf> = ["/etc/profile", "/etc/bash.bashrc", "/etc/bashrc"].iter().map(PathBuf::from).collect();
                v.extend([".bash_profile", ".bash_login", ".profile", ".bashrc"].iter().map(|f| home.join(f)));
                v
            }
        }
    }

    /// Run by a login+rc shell; `$1` = body file, `$2` = env file, `$3` = file for zsh's `ZDOTDIR`.
    /// The line editor's and completion's modules are left out: a `-c` shell has no use for them.
    /// `-FL` keeps which features were loaded: all of `zsh/files` would replace `rm` and `mv`.
    fn dump_script(self) -> &'static str {
        match self {
            Kind::Zsh => {
                r#"{ for f in ${(k)functions}; do [[ $f == _* && ${functions[$f]} == "builtin autoload -X"* ]] || typeset -f -- "$f"; done; alias -L; alias -sL; hash -dL; for m in ${(f)"$(zmodload -FL)"}; do [[ $m == *zsh/(main|zle|comp)* ]] || print -r -- "$m"; done; for b in ${(k)dis_builtins}; do print -r -- "disable $b"; done; print -r -- "fpath=(${(@q)fpath})"; echo "umask $(umask)"; echo '#__openagentd_options__'; setopt; } > "$1" 2>/dev/null; print -rn -- "$ZDOTDIR" > "$3"; command env -0 > "$2""#
            }
            Kind::Bash => {
                r#"{ for f in $(compgen -A function); do declare -f -- "$f"; done; alias -p; echo "umask $(umask)"; echo '#__openagentd_options__'; shopt -p; } > "$1" 2>/dev/null; command env -0 > "$2""#
            }
        }
    }
}

pub fn enabled() -> bool {
    !matches!(std::env::var("OPENAGENTD_SHELL_SNAPSHOT").map(|v| v.to_ascii_lowercase()).as_deref(), Ok("0" | "false" | "no" | "off" | "f" | "n"))
}

/// POSIX single-quoting.
pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

fn fingerprint(files: &[PathBuf]) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for f in files {
        f.hash(&mut h);
        if let Ok(m) = std::fs::metadata(f) {
            m.len().hash(&mut h);
            m.modified().ok().and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok()).hash(&mut h);
        }
    }
    h.finish()
}

/// Snapshot body: the dumped definitions with unsettable options removed,
/// plus `export`/`unset` for every variable the rc changed relative to `base`.
fn render(kind: Kind, body: &str, rc_env: &[u8], base: &HashMap<String, String>, never_export: &[&str]) -> String {
    let mut out = String::from("# openagentd shell snapshot (generated; safe to delete)\n");
    let (defs, options) = body.split_once(&format!("{OPTIONS_MARKER}\n")).unwrap_or((body, ""));
    if kind == Kind::Zsh {
        out.push_str(defs);
    }
    for line in options.lines().map(str::trim).filter(|l| !l.is_empty()) {
        match kind {
            // zsh `setopt` lists non-default options by name (`no…` = negated default).
            Kind::Zsh => {
                let name = line.strip_prefix("no").filter(|n| FIXED_OPTIONS.contains(n)).unwrap_or(line);
                if !FIXED_OPTIONS.contains(&name) && line.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    out.push_str(&format!("setopt {line} 2>/dev/null\n"));
                }
            }
            // bash `shopt -p` prints `shopt -s|-u name`.
            Kind::Bash => {
                if !FIXED_OPTIONS.iter().any(|f| line.ends_with(&format!(" {f}"))) {
                    out.push_str(&format!("{line} 2>/dev/null\n"));
                }
            }
        }
    }
    // After the options: bash cannot parse an `extglob` pattern in a function before
    // `shopt -s extglob`.
    if kind == Kind::Bash {
        out.push_str(defs);
    }
    let mut rc: BTreeMap<String, String> = BTreeMap::new();
    for kv in rc_env.split(|b| *b == 0) {
        let kv = String::from_utf8_lossy(kv);
        if let Some((k, v)) = kv.split_once('=') {
            rc.insert(k.to_string(), v.to_string());
        }
    }
    let skip = |k: &str| VOLATILE.contains(&k) || never_export.contains(&k) || k.is_empty() || !k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    for (k, v) in &rc {
        if !skip(k) && base.get(k) != Some(v) {
            out.push_str(&format!("export {k}={}\n", sh_quote(v)));
        }
    }
    for k in base.keys().filter(|k| !rc.contains_key(*k) && !skip(k)) {
        out.push_str(&format!("unset {k}\n"));
    }
    // `source` returns the last command's status: 0 only when it got this far.
    out.push_str(":\n");
    out
}

/// Build a snapshot with `shell_bin` (a login+rc shell using `rc_prefix`,
/// the rc-sourcing prelude the plain argv runs before `eval`) under `env`.
/// Returns the `ZDOTDIR` the rc files left, which `~/.zshenv` may set without exporting.
pub async fn build(kind: Kind, shell_bin: &str, rc_prefix: &str, env: &HashMap<String, String>, never_export: &[&str], dest: &Path) -> Result<Option<PathBuf>, String> {
    let dir = dest.parent().ok_or("snapshot path has no parent")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = tempfile::Builder::new().prefix(".snapshot-").tempdir_in(dir).map_err(|e| e.to_string())?;
    let (body_f, env_f, zdotdir_f) = (tmp.path().join("body"), tmp.path().join("env"), tmp.path().join("zdotdir"));
    let script = format!("{rc_prefix} {}", kind.dump_script());
    let args = [OsStr::new("-l"), OsStr::new("-c"), OsStr::new(&script), OsStr::new("openagentd"), body_f.as_os_str(), env_f.as_os_str(), zdotdir_f.as_os_str()];
    run_shell(shell_bin, &args, env, dir).await?;
    let body = std::fs::read_to_string(&body_f).map_err(|e| e.to_string())?;
    let rc_env = std::fs::read(&env_f).map_err(|e| e.to_string())?;
    if rc_env.is_empty() {
        return Err("rc shell produced no environment".into());
    }
    let script_f = tmp.path().join("snapshot");
    appv3_core::secret_files::write_secret_file(&script_f, &render(kind, &body, &rc_env, env, never_export)).map_err(|e| e.to_string())?;
    // Commands hide what `source` prints, so a snapshot that stops half-way must not be used.
    run_shell(shell_bin, &[OsStr::new("-c"), OsStr::new(&load(kind, &script_f))], env, dir).await.map_err(|e| format!("snapshot does not load: {e}"))?;
    std::fs::rename(&script_f, dest).map_err(|e| e.to_string())?;
    Ok(std::fs::read_to_string(&zdotdir_f).ok().filter(|z| !z.is_empty()).map(PathBuf::from))
}

/// Run `shell_bin` silently under exactly `env`; an error unless it exits with 0.
async fn run_shell(shell_bin: &str, args: &[&OsStr], env: &HashMap<String, String>, dir: &Path) -> Result<(), String> {
    let mut cmd = tokio::process::Command::new(shell_bin);
    appv3_core::proctree::hide_window(&mut cmd)
        .args(args)
        .env_clear()
        .envs(env)
        .current_dir(dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    let status = tokio::time::timeout(BUILD_TIMEOUT, cmd.status()).await.map_err(|_| "timed out".to_string())?.map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!("shell exited with {status}"));
    }
    Ok(())
}

/// Script that sources `snapshot`; its status is 0 only if all of it ran.
fn load(kind: Kind, snapshot: &Path) -> String {
    let src = sh_quote(&snapshot.to_string_lossy());
    match kind {
        // A new zsh has aliases of its own (`run-help`); one named like a function in
        // the snapshot is a parse error that stops the `source`. The snapshot holds
        // every alias the rc files left, so clear them first.
        Kind::Zsh => format!("unalias -a; source {src} >/dev/null 2>&1"),
        Kind::Bash => format!("shopt -s expand_aliases; source {src} >/dev/null 2>&1"),
    }
}

/// `-c` argv that sources `snapshot` and then runs `command` as the plain argv does.
pub fn argv(kind: Kind, snapshot: &Path, command: &str) -> Vec<String> {
    let load = load(kind, snapshot);
    let script = match kind {
        Kind::Zsh => {
            format!("{load}; unset HISTFILE; HISTSIZE=0; SAVEHIST=0; unsetopt appendhistory incappendhistory sharehistory 2>/dev/null; setopt nonomatch 2>/dev/null; eval \"$1\"")
        }
        Kind::Bash => format!("{load}; unset HISTFILE; HISTSIZE=0; HISTFILESIZE=0; set +o history 2>/dev/null; eval \"$1\""),
    };
    vec!["-c".into(), script, "openagentd".into(), command.into()]
}

struct Entry {
    path: PathBuf,
    /// The rc files `fingerprint` covers.
    rc: Vec<PathBuf>,
    fingerprint: u64,
    built: Instant,
    ok: bool,
    /// A background rebuild of this aged entry is in flight.
    refreshing: bool,
}

/// Process-wide cache: one snapshot per shell binary, rebuilt when stale.
pub struct Cache {
    entries: std::sync::Mutex<HashMap<String, Entry>>,
    /// Serialises builds, so the snapshot written last is also the one
    /// recorded last; concurrent callers wait for one build.
    build_lock: tokio::sync::Mutex<()>,
    max_age: Duration,
}

impl Default for Cache {
    fn default() -> Self {
        Self::with_max_age(MAX_AGE)
    }
}

impl Cache {
    pub fn with_max_age(max_age: Duration) -> Self {
        Self { entries: std::sync::Mutex::new(HashMap::new()), build_lock: tokio::sync::Mutex::new(()), max_age }
    }

    /// A fresh snapshot path for `shell_bin`, building it if needed; `None`
    /// means "use the plain login+rc argv" (build failed recently, or unsupported).
    ///
    /// An rc change (fingerprint) rebuilds before returning. An entry that
    /// is only older than `max_age` is served as is while one background
    /// rebuild runs: builds take ~0.5 s (p90 0.8 s), and the file is
    /// replaced atomically, so running commands never see a partial one.
    pub async fn get(&'static self, kind: Kind, shell_bin: &str, rc_prefix: &str, env: &HashMap<String, String>, never_export: &[&str], dir: &Path) -> Option<PathBuf> {
        let home = appv3_core::home::home_dir_opt()?;
        match self.lookup(shell_bin, true) {
            Lookup::Fresh(p) => return p,
            Lookup::Aged(p) => {
                let (bin, prefix, env, dir) = (shell_bin.to_string(), rc_prefix.to_string(), env.clone(), dir.to_path_buf());
                let never: Vec<String> = never_export.iter().map(|s| s.to_string()).collect();
                tokio::spawn(async move {
                    let _b = self.build_lock.lock().await;
                    let never: Vec<&str> = never.iter().map(String::as_str).collect();
                    let entry = build_entry(kind, &bin, &prefix, &env, &never, &dir, &home).await;
                    self.entries.lock().unwrap().insert(bin, entry);
                });
                return p;
            }
            Lookup::Missing => {}
        }
        let _b = self.build_lock.lock().await;
        // Another call may have built it while this one waited.
        if let Lookup::Fresh(p) = self.lookup(shell_bin, false) {
            return p;
        }
        let entry = build_entry(kind, shell_bin, rc_prefix, env, never_export, dir, &home).await;
        let path = entry.ok.then(|| entry.path.clone());
        self.entries.lock().unwrap().insert(shell_bin.to_string(), entry);
        path
    }

    /// `claim_refresh` marks an aged entry as refreshing and reports it as
    /// [`Lookup::Aged`] once; later lookups serve it as fresh until rebuilt.
    fn lookup(&self, shell_bin: &str, claim_refresh: bool) -> Lookup {
        let mut entries = self.entries.lock().unwrap();
        let Some(e) = entries.get_mut(shell_bin).filter(|e| e.fingerprint == fingerprint(&e.rc) && (!e.ok || e.path.is_file())) else {
            return Lookup::Missing;
        };
        let current = e.ok.then(|| e.path.clone());
        if e.built.elapsed() < self.max_age || e.refreshing {
            return Lookup::Fresh(current);
        }
        if !claim_refresh {
            return Lookup::Missing;
        }
        e.refreshing = true;
        Lookup::Aged(current)
    }
}

enum Lookup {
    Fresh(Option<PathBuf>),
    Aged(Option<PathBuf>),
    Missing,
}

async fn build_entry(kind: Kind, shell_bin: &str, rc_prefix: &str, env: &HashMap<String, String>, never_export: &[&str], dir: &Path, home: &Path) -> Entry {
    let name = crate::shell::shell_name_of(shell_bin);
    let mut h = std::collections::hash_map::DefaultHasher::new();
    shell_bin.hash(&mut h);
    let path = dir.join(format!("{name}-{:016x}.sh", h.finish()));
    // Taken before the build, so an edit made during it is noticed.
    let mut rc = kind.rc_files(home, env.get("ZDOTDIR").map(Path::new));
    let mut fp = fingerprint(&rc);
    let t = Instant::now();
    let ok = match build(kind, shell_bin, rc_prefix, env, never_export, &path).await {
        Ok(zdotdir) => {
            tracing::info!("shell_snapshot_built shell={} ms={}", name, t.elapsed().as_millis());
            let used = kind.rc_files(home, zdotdir.as_deref());
            if used != rc {
                fp = fingerprint(&used);
                rc = used;
            }
            true
        }
        Err(e) => {
            tracing::warn!("shell_snapshot_failed shell={} error={} (falling back to sourcing rc files per call)", name, e);
            false
        }
    };
    Entry { path, rc, fingerprint: fp, built: Instant::now(), ok, refreshing: false }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Past `max_age` (rc files can source others we don't fingerprint) the
    /// current snapshot is served at once and rebuilt in the background.
    #[cfg(unix)]
    #[tokio::test]
    async fn aged_snapshot_is_served_while_it_rebuilds() {
        let Some(bin) = appv3_core::which::which("bash") else { return };
        let bin = bin.to_string_lossy().into_owned();
        let home = tempfile::tempdir().unwrap();
        let env: HashMap<String, String> = [("HOME", home.path().to_str().unwrap()), ("PATH", "/usr/bin:/bin")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let dir = home.path().join("snap");
        let cache: &'static Cache = Box::leak(Box::new(Cache::with_max_age(Duration::ZERO)));
        // A slow rc: each build takes 0.4 s, past the 300 ms a served call may take.
        let prefix = "sleep 0.4;";
        let first = cache.get(Kind::Bash, &bin, prefix, &env, &[], &dir).await.expect("first build");
        let built_at = std::fs::metadata(&first).unwrap().modified().unwrap();
        let t = Instant::now();
        let again = cache.get(Kind::Bash, &bin, prefix, &env, &[], &dir).await;
        let third = cache.get(Kind::Bash, &bin, prefix, &env, &[], &dir).await;
        assert!(t.elapsed() < Duration::from_millis(300), "a stale snapshot blocked the call for {:?}", t.elapsed());
        assert_eq!(again.as_deref(), Some(first.as_path()));
        assert_eq!(third.as_deref(), Some(first.as_path()));
        let deadline = Instant::now() + Duration::from_secs(10);
        while std::fs::metadata(&first).unwrap().modified().unwrap() == built_at && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_ne!(std::fs::metadata(&first).unwrap().modified().unwrap(), built_at, "the background rebuild never replaced the snapshot");
    }

    #[test]
    fn render_filters_volatile_and_fixed() {
        let base: HashMap<String, String> = [("PATH", "/bin"), ("KEEP", "same"), ("GONE", "x"), ("PYTHONPATH", "/p")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let rc = b"PATH=/opt/bin:/bin\0KEEP=same\0PWD=/tmp\0SHLVL=2\0NEW=it's\0PYTHONPATH=/leak\0";
        let s = render(Kind::Zsh, "alias ll='ls -l'\nfoo () {\n\techo hi\n}\n#__openagentd_options__\ninteractive\nnomatch\nnoglob\nnomonitor\n", rc, &base, &["PYTHONPATH"]);
        assert!(s.contains("alias ll='ls -l'\n") && s.contains("foo () {\n\techo hi\n}\n"));
        assert!(s.contains("setopt noglob 2>/dev/null\n") && s.contains("setopt nomatch 2>/dev/null\n"));
        assert!(!s.contains("setopt interactive") && !s.contains("setopt nomonitor"));
        assert!(s.contains("export PATH='/opt/bin:/bin'\n"));
        assert!(s.contains("export NEW='it'\\''s'\n"));
        assert!(s.contains("unset GONE\n"));
        for absent in ["KEEP", "PWD", "SHLVL", "PYTHONPATH"] {
            assert!(!s.contains(&format!("export {absent}=")), "{absent}");
        }
    }

    /// Output of `cmd` run through a snapshot of `rc`, or `None` when this
    /// machine lacks the shell. `~/fn` holds an autoloadable `lazy`.
    #[cfg(unix)]
    async fn run_with_rc(kind: Kind, rc: &str, cmd: &str) -> Option<Result<String, String>> {
        let (name, rc_file) = if kind == Kind::Zsh { ("zsh", ".zshrc") } else { ("bash", ".bashrc") };
        let bin = appv3_core::which::which(name)?.to_string_lossy().into_owned();
        let home = tempfile::tempdir().unwrap();
        std::fs::write(home.path().join(rc_file), rc).unwrap();
        std::fs::create_dir(home.path().join("fn")).unwrap();
        std::fs::write(home.path().join("fn/lazy"), "echo loaded\n").unwrap();
        let env: HashMap<String, String> = [("HOME", home.path().to_str().unwrap()), ("PATH", "/usr/bin:/bin")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let plain = crate::shell::build_argv(&bin, "x");
        let dest = home.path().join("snap/s.sh");
        if let Err(e) = build(kind, &bin, plain[2].trim_end_matches("eval \"$1\""), &env, &[], &dest).await {
            assert!(!dest.exists(), "a failed build left a snapshot");
            return Some(Err(e));
        }
        let out = std::process::Command::new(&bin).args(argv(kind, &dest, cmd)).env_clear().envs(&env).output().unwrap();
        Some(Ok(String::from_utf8_lossy(&out.stdout).into_owned()))
    }

    /// The rc redefines `run-help`, which every new zsh aliases to `man`.
    #[cfg(unix)]
    #[tokio::test]
    async fn function_named_like_a_default_zsh_alias_loads() {
        let rc = "unalias run-help\nrun-help() { echo \"help $1\"; }\nalias greet='echo hello'\nexport PATH=\"/oad/snap/bin:$PATH\"\n";
        let Some(out) = run_with_rc(Kind::Zsh, rc, "run-help me; greet; echo \"${PATH%%:*}\"").await else { return };
        assert_eq!(out.unwrap(), "help me\nhello\n/oad/snap/bin\n");
    }

    /// zoxide's `z`, `conda` and `sdk` call `__` functions of their own.
    #[cfg(unix)]
    #[tokio::test]
    async fn functions_keep_their_underscore_helpers_and_the_umask() {
        for kind in [Kind::Zsh, Kind::Bash] {
            let Some(out) = run_with_rc(kind, "__go() { echo \"went $1\"; }\ngo() { __go \"$1\"; }\numask 027\n", "go home; umask").await else { continue };
            assert_eq!(out.unwrap().replace("0027", "027"), "went home\n027\n", "{kind:?}");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn zsh_autoloads_from_the_users_fpath() {
        let Some(out) = run_with_rc(Kind::Zsh, "fpath=(~/fn '/a b' $fpath)\nautoload -Uz lazy\n", "lazy; echo \"${fpath[2]}\"").await else { return };
        assert_eq!(out.unwrap(), "loaded\n/a b\n");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn bash_function_with_an_extglob_pattern_loads() {
        let rc = "shopt -s extglob\npick() { case $1 in @(a|b)) echo hit;; esac; }\nexport PATH=\"/oad/snap/bin:$PATH\"\n";
        let Some(out) = run_with_rc(Kind::Bash, rc, "pick a; echo \"${PATH%%:*}\"").await else { return };
        assert_eq!(out.unwrap(), "hit\n/oad/snap/bin\n");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn zsh_keeps_suffix_aliases_named_dirs_modules_and_disabled_builtins() {
        let rc = "alias -s txt='echo open'\nhash -d proj=/oad/proj\nzmodload zsh/datetime\nzmodload -F zsh/files b:zf_rm\nnow() { echo ${EPOCHSECONDS:+time}; }\ndisable r\n";
        let Some(out) = run_with_rc(Kind::Zsh, rc, "a.txt; echo ~proj; now; whence -w r rm zf_rm").await else { return };
        assert_eq!(out.unwrap(), "open a.txt\n/oad/proj\ntime\nr: none\nrm: command\nzf_rm: builtin\n");
    }

    /// `~/.zshenv` commonly moves the other rc files with an unexported `ZDOTDIR`.
    #[cfg(unix)]
    #[tokio::test]
    async fn edit_under_a_zdotdir_set_in_zshenv_rebuilds() {
        let Some(bin) = appv3_core::which::which("zsh") else { return };
        let bin = bin.to_string_lossy().into_owned();
        let home = tempfile::tempdir().unwrap();
        let zshrc = home.path().join("z/.zshrc");
        std::fs::create_dir(home.path().join("z")).unwrap();
        std::fs::write(home.path().join(".zshenv"), "ZDOTDIR=$HOME/z\n").unwrap();
        std::fs::write(&zshrc, "alias one='echo 1'\n").unwrap();
        let env: HashMap<String, String> = [("HOME", home.path().to_str().unwrap()), ("PATH", "/usr/bin:/bin")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let plain = crate::shell::build_argv(&bin, "x");
        let prefix = plain[2].trim_end_matches("eval \"$1\"");
        let dir = home.path().join("snap");
        let cache: &'static Cache = Box::leak(Box::new(Cache::with_max_age(MAX_AGE)));
        let first = cache.get(Kind::Zsh, &bin, prefix, &env, &[], &dir).await.expect("first build");
        assert!(std::fs::read_to_string(first).unwrap().contains("alias one="));
        std::fs::write(&zshrc, "alias one='echo 1'\nalias second='echo 2'\n").unwrap();
        let after = cache.get(Kind::Zsh, &bin, prefix, &env, &[], &dir).await.expect("rebuild");
        assert!(std::fs::read_to_string(after).unwrap().contains("alias second="), "the edit was not noticed");
    }

    /// zsh stops at an assignment to a read-only variable, losing what follows.
    #[cfg(unix)]
    #[tokio::test]
    async fn snapshot_that_stops_half_way_is_refused() {
        let Some(out) = run_with_rc(Kind::Zsh, "export PPID\nexport ZZ_LAST=1\n", "echo $ZZ_LAST").await else { return };
        assert!(out.as_ref().is_err_and(|e| e.contains("does not load")), "{out:?}");
    }

    /// Commands see the same aliases, functions, env and cwd with and
    /// without a snapshot (per available shell). Snapshots are Unix-only.
    #[cfg(unix)]
    #[tokio::test]
    async fn snapshot_matches_sourcing_rc() {
        for (kind, name, rc_file) in [(Kind::Zsh, "zsh", ".zshrc"), (Kind::Bash, "bash", ".bashrc")] {
            let Some(bin) = appv3_core::which::which(name) else { continue };
            let bin = bin.to_string_lossy().into_owned();
            let home = tempfile::tempdir().unwrap();
            let rc = "alias greet='echo hello'\nshout() { echo \"$1!\"; }\nexport OAD_SNAP_T=\"from rc\"\nexport PATH=\"/oad/snap/bin:$PATH\"\n";
            std::fs::write(home.path().join(rc_file), rc).unwrap();
            if kind == Kind::Bash {
                std::fs::write(home.path().join(".bash_profile"), "[ -f ~/.bashrc ] && . ~/.bashrc\n").unwrap();
            }
            let mut env: HashMap<String, String> =
                [("HOME", home.path().to_str().unwrap()), ("PATH", "/usr/bin:/bin"), ("TERM", "dumb")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            env.insert("PYTHONPATH".into(), "/should/stay/unset".into());
            let plain = crate::shell::build_argv(&bin, "x");
            let prefix = plain[2].trim_end_matches("eval \"$1\"").to_string();
            let dest = home.path().join("snap/s.sh");
            build(kind, &bin, &prefix, &env, &["PYTHONPATH"], &dest).await.unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(std::fs::metadata(&dest).unwrap().permissions().mode() & 0o777, 0o600);
            }
            let work = tempfile::tempdir().unwrap();
            let cmd = "greet; shout hey; echo \"$OAD_SNAP_T\"; echo \"$PATH\" | cut -d: -f1; pwd -P; echo \"py=${PYTHONPATH:-none}\"";
            let run = |argv: Vec<String>| {
                let mut env = env.clone();
                env.remove("PYTHONPATH");
                let out = std::process::Command::new(&bin).args(argv).env_clear().envs(&env).current_dir(work.path()).output().unwrap();
                String::from_utf8_lossy(&out.stdout).into_owned()
            };
            let with = run(argv(kind, &dest, cmd));
            let without = run(crate::shell::build_argv(&bin, cmd));
            let real = std::fs::canonicalize(work.path()).unwrap();
            assert_eq!(with, format!("hello\nhey!\nfrom rc\n/oad/snap/bin\n{}\npy=none\n", real.display()), "{name}");
            assert_eq!(with, without, "{name}");
        }
    }
}
