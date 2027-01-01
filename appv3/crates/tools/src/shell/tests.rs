use super::*;

#[test]
fn child_env_never_inherits_openagentd_secrets() {
    // posix-only: never spawned; the test reads the environment it would get.
    let mut cmd = tokio::process::Command::new("sh");
    shell_env::scrubbed_env(&mut cmd, None);
    let removed: Vec<String> = cmd.as_std().get_envs().filter(|(_, v)| v.is_none()).map(|(k, _)| k.to_string_lossy().into_owned()).collect();
    for k in ["OPENAGENTD_DESKTOP_TOKEN", "OPENAGENTD_ACCESS_KEY", "OPENAGENTD_HANDSHAKE_FILE"] {
        assert!(removed.iter().any(|r| r == k), "{k} reaches agent shell commands: {removed:?}");
    }
}

#[test]
fn a_command_knows_the_session_that_runs_it_and_no_other() {
    let seen = |session: Option<&str>| {
        // posix-only: never spawned; the test reads the environment it would get.
        let mut cmd = tokio::process::Command::new("sh");
        shell_env::scrubbed_env(&mut cmd, session);
        let value = cmd.as_std().get_envs().find(|(k, _)| *k == appv3_core::auth::AGENT_SESSION_ENV).map(|(_, v)| v.map(|v| v.to_string_lossy().into_owned()));
        value
    };
    assert_eq!(seen(Some("s1")), Some(Some("s1".to_string())));
    assert_eq!(seen(None), Some(None), "an inherited session is dropped");
}

#[test]
fn tail_text_line_cut() {
    let text = (0..400).map(|i| i.to_string()).collect::<Vec<_>>().join("\n");
    let (t, cut) = tail_text(&text, 300, OUTPUT_MAX_BYTES);
    assert!(cut);
    assert!(t.contains("...output truncated (100 lines omitted)..."));
}

#[test]
fn strips_ansi() {
    assert_eq!(strip_ansi("\x1b[31mred\x1b[0m"), "red");
}

#[test]
fn spill_path_reads_the_file_a_cut_result_names() {
    let spilled = "[Failed — exit code 1]\n\n...output truncated — full output saved to /s/.tool_results/shell/ab12.txt\n\n...output truncated (9 lines omitted)...\nlast";
    assert_eq!(spill_path(spilled), Some("/s/.tool_results/shell/ab12.txt"));
    let capped = "[Succeeded]\n\n...output truncated (spill file capped) — full output saved to /s/x.txt\n\ntail";
    assert_eq!(spill_path(capped), Some("/s/x.txt"));
    assert_eq!(spill_path("[Succeeded]\n\n...output truncated\n\ntail"), None, "cut, but no spill file");
    assert_eq!(spill_path("[Succeeded]\n\nhello"), None);
}

#[test]
fn live_text_keeps_characters_split_across_reads() {
    let (mut out, mut carry) = (String::new(), Vec::new());
    let bytes = "é 日本 🦀".as_bytes();
    // Every split point, including inside 2-, 3- and 4-byte characters.
    for cut in 0..=bytes.len() {
        out.clear();
        push_utf8_lossy(&mut out, &mut carry, &bytes[..cut]);
        push_utf8_lossy(&mut out, &mut carry, &bytes[cut..]);
        assert_eq!(out, "é 日本 🦀", "split at byte {cut}");
        assert!(carry.is_empty());
    }
    // Invalid bytes still decode lossily instead of being held forever.
    out.clear();
    push_utf8_lossy(&mut out, &mut carry, b"a\xffb\x80");
    assert_eq!(out, "a\u{fffd}b\u{fffd}");
    assert!(carry.is_empty());
}

fn ctx(ws: &Path) -> ToolContext {
    ToolContext {
        session_id: None,
        agent_name: "t".into(),
        tool_call_id: "c".into(),
        paths: Arc::new(crate::WorkspacePaths::new(ws, None)),
        workspace: None,
        output: None,
        metadata: Default::default(),
        messages: None,
    }
}

#[tokio::test]
async fn runs_commands_like_v2() {
    let d = tempfile::tempdir().unwrap();
    let c = ctx(d.path());
    // Same behaviour, spelled for whichever shell `acceptable()` picked.
    let (both, sleep) = match shell_name_of(&acceptable()).as_str() {
        "pwsh" | "powershell" => ("Write-Output hi; [Console]::Error.WriteLine('err')", "Start-Sleep -Seconds 5"),
        "cmd" => ("echo hi& >&2 echo err", "ping -n 6 127.0.0.1 >nul"),
        _ => ("echo hi; echo err 1>&2", "sleep 5"),
    };
    let out = ShellTool.run(&c, serde_json::json!({"command": both})).await.unwrap();
    let out = match out {
        ToolOutput::Text(t) => ToolOutput::Text(t.replace("\r\n", "\n")),
        o => o,
    };
    assert_eq!(out, ToolOutput::text("[Succeeded]\n\nhi\nerr\n"));
    let out = ShellTool.run(&c, serde_json::json!({"command": "exit 3"})).await.unwrap();
    assert_eq!(out, ToolOutput::failed("[Failed — exit code 3]"));
    let out = ShellTool.run(&c, serde_json::json!({"command": sleep, "timeout": 1})).await.unwrap();
    let ToolOutput::Failed(t) = out else { panic!() };
    assert!(t.starts_with("[Timed out after 1s]\n\n(No output before timeout)\n\n<shell_metadata>"), "{t}");
}

#[tokio::test]
async fn timeout_seconds_is_an_alias_for_timeout() {
    let d = tempfile::tempdir().unwrap();
    let c = ctx(d.path());
    let sleep = match shell_name_of(&acceptable()).as_str() {
        "pwsh" | "powershell" => "Start-Sleep -Seconds 5",
        "cmd" => "ping -n 6 127.0.0.1 >nul",
        _ => "sleep 5",
    };
    let out = ShellTool.run(&c, serde_json::json!({"command": sleep, "timeout_seconds": 1})).await.unwrap();
    let ToolOutput::Failed(t) = out else { panic!() };
    assert!(t.starts_with("[Timed out after 1s]"), "{t}");
}

#[tokio::test]
async fn zsh_passes_unmatched_globs_through_like_bash() {
    // Prod: 566 calls/week died on `grep … --include=*.ts` (zsh NOMATCH).
    if shell_name_of(&acceptable()) != "zsh" {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let out = ShellTool.run(&ctx(d.path()), serde_json::json!({"command": "echo --include=*.nomatchxyz"})).await.unwrap();
    assert_eq!(out, ToolOutput::text("[Succeeded]\n\n--include=*.nomatchxyz\n"));
}

#[test]
fn zsh_argv_turns_off_nomatch_after_the_rc_files() {
    let a = build_argv("/bin/zsh", "x");
    assert!(a[2].ends_with("setopt nonomatch 2>/dev/null; eval \"$1\""), "{}", a[2]);
    let s = crate::shell_snapshot::argv(crate::shell_snapshot::Kind::Zsh, Path::new("/tmp/s"), "x");
    assert!(s.iter().any(|x| x.contains("setopt nonomatch 2>/dev/null; eval \"$1\"")), "{s:?}");
}

#[test]
fn timeout_hint_points_to_background_at_the_ceiling() {
    assert!(timeout_hint(1, "sleep 9").contains("higher timeout value (at most 270)"));
    let at_cap = timeout_hint(MAX_TIMEOUT_SECONDS, "sleep 999");
    assert!(at_cap.contains("background=true") && !at_cap.contains("higher timeout"), "{at_cap}");
}

#[tokio::test]
async fn timeout_is_capped_at_the_ceiling() {
    let d = tempfile::tempdir().unwrap();
    let c = ctx(d.path());
    // A requested 10_000s is clamped; the call still runs and succeeds.
    let out = ShellTool.run(&c, serde_json::json!({"command": "exit 0", "timeout": 10_000})).await.unwrap();
    assert_eq!(out, ToolOutput::text("[Succeeded]"));
}

/// A call dropped mid-command (the user stopped the turn) hands its
/// pending output to the sink and leaves no live-output timer behind.
#[cfg(unix)]
#[tokio::test]
async fn dropped_call_flushes_its_output_and_stops_streaming() {
    let d = tempfile::tempdir().unwrap();
    let marker = d.path().join("printed");
    let seen = Arc::new(Mutex::new(String::new()));
    let sink: crate::OutputSink = {
        let seen = seen.clone();
        Arc::new(move |t: String| seen.lock().unwrap().push_str(&t))
    };
    let mut c = ctx(d.path());
    c.output = Some(sink.clone());
    let command = format!("echo started; touch '{}'; sleep 30", marker.display());
    {
        let run = ShellTool.run(&c, serde_json::json!({"command": command}));
        tokio::pin!(run);
        let printed = async {
            while !marker.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            // Let the reader pick the line up from the pipe.
            tokio::time::sleep(Duration::from_millis(100)).await;
        };
        tokio::select! {
            _ = &mut run => panic!("the command should still be running"),
            _ = tokio::time::timeout(Duration::from_secs(20), printed) => {}
        }
    }
    assert_eq!(seen.lock().unwrap().trim(), "started");
    drop(c);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(Arc::strong_count(&sink), 1, "a live-output timer outlived the call");
}

/// Run `command` through the tool and drop the call (the user stopped
/// the turn) once it has created `started`.
#[cfg(unix)]
async fn run_then_stop(c: &ToolContext, command: String, started: &Path) {
    let run = ShellTool.run(c, serde_json::json!({"command": command}));
    tokio::pin!(run);
    let ready = async {
        while std::fs::read_to_string(started).map(|s| s.trim().is_empty()).unwrap_or(true) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::select! {
        _ = &mut run => panic!("the command should still be running"),
        _ = tokio::time::timeout(Duration::from_secs(20), ready) => {}
    }
}

#[cfg(unix)]
async fn wait_until(limit: Duration, done: impl Fn() -> bool) {
    let deadline = std::time::Instant::now() + limit;
    while !done() && std::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Stopping a turn sends SIGTERM first, so the command can clean up:
/// git removes `.git/index.lock` on SIGTERM, while SIGKILL strands it.
#[cfg(unix)]
#[tokio::test]
async fn stopped_call_lets_the_command_clean_up() {
    let d = tempfile::tempdir().unwrap();
    let (started, cleaned) = (d.path().join("started"), d.path().join("cleaned"));
    let c = ctx(d.path());
    let command = format!("trap 'touch \"{}\"; exit 0' TERM; echo 1 > \"{}\"; while :; do sleep 0.1; done", cleaned.display(), started.display());
    run_then_stop(&c, command, &started).await;
    wait_until(Duration::from_secs(5), || cleaned.exists()).await;
    assert!(cleaned.exists(), "the command was killed without a SIGTERM to clean up on");
}

/// A command that ignores SIGTERM still dies once the grace period ends.
#[cfg(unix)]
#[tokio::test]
async fn stopped_call_kills_what_ignores_sigterm() {
    use nix::sys::signal::kill;
    use nix::unistd::Pid;
    let d = tempfile::tempdir().unwrap();
    let pidfile = d.path().join("pid");
    let c = ctx(d.path());
    let command = format!("trap '' TERM; sleep 60 & echo $! > \"{}\"; wait", pidfile.display());
    run_then_stop(&c, command, &pidfile).await;
    let pid = Pid::from_raw(std::fs::read_to_string(&pidfile).unwrap().trim().parse().unwrap());
    wait_until(TERM_GRACE + Duration::from_secs(5), || kill(pid, None).is_err()).await;
    assert!(kill(pid, None).is_err(), "a SIGTERM-ignoring child outlived the stopped call");
}

/// Prod: 9 timeouts a week were commands that had finished, but left a
/// process running in the background (`server &`, `(sleep 1e5 > fifo &)`)
/// that still held the output pipe. The call returns when the shell exits,
/// and leaves that process running.
#[cfg(unix)]
#[tokio::test]
async fn returns_when_the_command_exits_and_leaves_its_background_process_running() {
    use nix::sys::signal::{kill, Signal};
    use nix::unistd::Pid;
    let d = tempfile::tempdir().unwrap();
    let pidfile = d.path().join("pid");
    let c = ctx(d.path());
    let command = format!("sleep 30 & echo $! > '{}'; echo done", pidfile.display());
    let started = std::time::Instant::now();
    let out = ShellTool.run(&c, serde_json::json!({"command": command, "timeout": 20})).await.unwrap();
    let ToolOutput::Text(t) = out else { panic!() };
    assert!(started.elapsed() < Duration::from_secs(5), "waited {:?} for a process the command left running", started.elapsed());
    assert!(t.starts_with("[Succeeded]\n\ndone\n"), "{t}");
    assert!(t.contains("still running in the background"), "{t}");
    let pid = Pid::from_raw(std::fs::read_to_string(&pidfile).unwrap().trim().parse().unwrap());
    assert!(kill(pid, None).is_ok(), "the background process was ended with the call");
    let _ = kill(pid, Signal::SIGKILL);
}

/// The timeout limits the command, not the moment spent collecting what a
/// finished command left in its pipe: one that exits just inside its time and
/// leaves a process holding the pipe succeeded, and nothing is signalled.
#[cfg(unix)]
#[tokio::test]
async fn a_command_that_exits_in_time_is_not_timed_out_by_the_pipe_grace() {
    use nix::sys::signal::{kill, Signal};
    use nix::unistd::Pid;
    let d = tempfile::tempdir().unwrap();
    let pidfile = d.path().join("pid");
    let c = ctx(d.path());
    // Exits after 0.8 s of its 1 s; the pipe grace (0.3 s in tests) would end past it.
    let command = format!("sleep 30 & echo $! > '{}'; sleep 0.8; echo done", pidfile.display());
    let out = ShellTool.run(&c, serde_json::json!({"command": command, "timeout": 1})).await.unwrap();
    let ToolOutput::Text(t) = out else { panic!() };
    assert!(t.starts_with("[Succeeded]\n\ndone\n"), "{t}");
    let pid = Pid::from_raw(std::fs::read_to_string(&pidfile).unwrap().trim().parse().unwrap());
    let _ = kill(pid, Signal::SIGKILL);
}

/// Prod: 12 timeouts a week were `grep -r` or `find` over a home folder or a
/// tree with build output in it; `rg` skips what .gitignore ignores.
#[test]
fn timeout_hint_points_a_recursive_grep_or_find_to_rg() {
    for slow in ["grep -rn foo ~ | head", "cd x && grep -rln --include=*.rs bar .", "find / -name x", "grep -R foo src"] {
        assert!(timeout_hint(120, slow).contains("rg "), "{slow}");
    }
    for other in ["grep foo file.txt", "rg foo", "cargo test", "git grep -n foo"] {
        assert!(!timeout_hint(120, other).contains("rg "), "{other}");
    }
}

#[test]
fn a_tilde_names_the_home_folder_only_alone_or_before_a_slash() {
    assert_eq!(expand_home("~", "/home/me"), "/home/me");
    assert_eq!(expand_home("~/work", "/home/me"), "/home/me/work");
    // Another user's folder is not ours with the name glued on.
    assert_eq!(expand_home("~root/work", "/home/me"), "~root/work");
    assert_eq!(expand_home("relative/~x", "/home/me"), "relative/~x");
}
