//! `agentd run` against the real binary, with a stand-in model provider on a
//! local port. Nothing here touches real user data or the network.

use crate::common;

use common::mock::*;

use serde_json::{json, Value};
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// A run that has not ended by now is waiting on something nobody will give it.
const LIMIT: Duration = Duration::from_secs(60);

struct Ran {
    code: i32,
    stdout: String,
    stderr: String,
}

/// `agentd run <args>` in throw-away roots under `root`, with the `local`
/// provider at `base`. `listed` is whether the install already lists
/// `mock-1`, as it does once the app has shown the provider's models.
fn agentd_run(root: &Path, base: &str, listed: bool, args: &[&str]) -> Ran {
    agentd_run_with(root, base, listed, args, &[])
}

/// [`agentd_run`] with more of the environment set.
fn agentd_run_with(root: &Path, base: &str, listed: bool, args: &[&str], env: &[(&str, &Path)]) -> Ran {
    agentd_run_full(root, base, listed, args, env, None)
}

/// [`agentd_run_with`] with `stdin` written to a pipe (closed after it).
fn agentd_run_full(root: &Path, base: &str, listed: bool, args: &[&str], env: &[(&str, &Path)], stdin: Option<&[u8]>) -> Ran {
    settings(root, listed);
    let workspace = root.join("proj");
    std::fs::create_dir_all(&workspace).unwrap();
    let (out, err) = (root.join("stdout"), root.join("stderr"));
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_agentd"));
    cmd.arg("run").args(args).current_dir(&workspace).stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() });
    cmd.stdout(std::fs::File::create(&out).unwrap()).stderr(std::fs::File::create(&err).unwrap());
    common::sandbox(&mut cmd, root);
    cmd.env("LOCALAI_BASE_URL", base);
    cmd.envs(env.iter().copied());
    let mut child = cmd.spawn().expect("spawn agentd");
    if let Some(bytes) = stdin {
        let mut pipe = child.stdin.take().unwrap();
        pipe.write_all(bytes).unwrap();
        drop(pipe);
    }
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if started.elapsed() > LIMIT {
            let _ = child.kill();
            let _ = child.wait();
            panic!("agentd run was still running after {LIMIT:?}\nstdout: {}", std::fs::read_to_string(&out).unwrap_or_default());
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    Ran { code: status.code().unwrap_or(-1), stdout: std::fs::read_to_string(&out).unwrap(), stderr: std::fs::read_to_string(&err).unwrap() }
}

#[test]
fn shared_cooldown_crosses_processes_but_not_profiles() {
    use appv3_core::credentials as store;
    if let Some(action) = std::env::var_os("TEST_COOLDOWN_ACTION") {
        store::enable_shared_cooldowns();
        let mut a = store::Credential::new("first");
        a.id = "first".into();
        let b = store::Credential::new("other");
        match action.to_str().unwrap() {
            "mark" => store::set_cooldown("example", &a.id, store::now_s() + 600.0, "quota"),
            "clear" => store::clear_cooldown("example", &a.id),
            state => assert_eq!(store::select("example", &[&a, &b]).unwrap().id == a.id, state == "ready"),
        }
        return;
    }
    let profile = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    for (path, action) in [(profile.path(), "mark"), (profile.path(), "skip"), (other.path(), "ready"), (profile.path(), "clear"), (profile.path(), "ready")] {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        common::sandbox(&mut cmd, path);
        cmd.args(["--exact", "run::shared_cooldown_crosses_processes_but_not_profiles"]).env("TEST_COOLDOWN_ACTION", action);
        assert!(cmd.status().unwrap().success(), "{action}");
    }
}

#[test]
fn run_telemetry_concurrent_local_and_server_turns_have_distinct_roots() {
    let local = tempfile::tempdir().unwrap();
    let remote = tempfile::tempdir().unwrap();
    let (first, local_requests) = provider(|n| match n {
        0 => calls("read", json!({"path":"frame-missing.png"})),
        _ => says("Checked output"),
    });
    let (second, server_requests) = provider(|_| says("From the server"));
    let server = Server::start(remote.path(), &second);
    let args = ["--model", "local:mock-1", "inspect"];
    std::thread::scope(|scope| {
        let child = scope.spawn(|| agentd_run(local.path(), &first, true, &args));
        let ran = agentd_run(remote.path(), &second, true, &args);
        assert_eq!(ran.code, 0, "{}", ran.stderr);
        assert_eq!(child.join().unwrap().code, 0);
    });
    // The server writes spans once a second, and on Windows stopping it is a
    // forced kill that loses what is not written yet.
    let deadline = Instant::now() + Duration::from_secs(10);
    while run_roots(remote.path()).is_empty() {
        assert!(Instant::now() < deadline, "the server never wrote its run");
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(server);
    assert_eq!(server_requests.lock().unwrap().len(), 1);
    let requests = local_requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].contains("List the output directory"));
    for (profile, standalone) in [(local.path(), true), (remote.path(), false)] {
        let roots = run_roots(profile);
        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0]["attributes"]["execution.mode"] == "cli", standalone);
    }
}

fn run_roots(root: &Path) -> Vec<Value> {
    let mut roots = Vec::new();
    for file in std::fs::read_dir(root.join("state/otel/spans")).unwrap() {
        for line in std::fs::read_to_string(file.unwrap().path()).unwrap().lines() {
            let span: Value = serde_json::from_str(line).unwrap();
            if span["name"].as_str().unwrap().starts_with("agent_run ") {
                roots.push(span);
            }
        }
    }
    roots
}

#[test]
fn run_telemetry_flushes_one_local_root_for_success_and_error() {
    for success in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let (base, _) =
            provider(move |_| if success { says("ok") } else { http("400 Bad Request", "Content-Type: application/json\r\n", r#"{"error":{"message":"invalid input"}}"#) });
        let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "hi"]);
        assert_eq!(ran.code == 0, success, "{}", ran.stderr);
        let roots = run_roots(root.path());
        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0]["status"], if success { "OK" } else { "ERROR" });
        assert_eq!(roots[0]["attributes"]["execution.mode"], "cli");
    }
}

#[test]
fn a_run_prints_the_models_reply() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(|_| says("Hello from the model."));
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "hi"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    assert!(ran.stdout.contains("Hello from the model."), "{}", ran.stdout);
    assert_eq!(bodies.lock().unwrap().len(), 1);
}

/// A usage limit that resets in hours: the run says so and ends, instead of
/// sleeping until the reset with nothing on screen.
#[test]
fn a_run_ends_with_an_error_when_the_usage_limit_resets_hours_later() {
    let root = tempfile::tempdir().unwrap();
    let limited = || http("429 Too Many Requests", "Content-Type: application/json\r\nRetry-After: 7200\r\n", r#"{"error":{"message":"Too many requests."}}"#);
    let (base, bodies) = provider(move |_| limited());
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "--json", "hi"]);
    assert_eq!(ran.code, 4, "a usage limit is exit code 4\n{}", ran.stderr);
    assert!(ran.stderr.contains("usage limit") && ran.stderr.contains("2h 00m"), "{}", ran.stderr);
    assert!(ran.stdout.contains(r#""status":"waiting_quota""#), "the JSON log keeps the provider's status\n{}", ran.stdout);
    assert_eq!(bodies.lock().unwrap().len(), 1, "it did not ask again");
}

/// Nobody can answer a question in a one-shot run: the agent is told so and
/// goes on, and the run does not end with an error.
#[test]
fn a_question_is_refused_and_the_run_goes_on() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(|n| match n {
        0 => calls("ask_human", json!({"questions": [{"question": "Which colour?"}]})),
        _ => says("Picked blue."),
    });
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "paint it"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    assert!(ran.stdout.contains("Picked blue."), "{}", ran.stdout);
    let bodies = bodies.lock().unwrap();
    assert_eq!(bodies.len(), 2);
    assert!(bodies[1].contains("nobody is there to answer"), "the agent was not told why\n{}", bodies[1]);
}

/// An install that has only used the CLI has no model list yet (the app's
/// routes are what fetch one), so `--model` asks the provider.
#[test]
fn a_model_the_install_has_not_listed_yet_is_looked_up() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| says("Hello from the model."));
    let ran = agentd_run(root.path(), &base, false, &["--model", "local:mock-1", "hi"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    assert!(ran.stdout.contains("Hello from the model."), "{}", ran.stdout);

    let ran = agentd_run(root.path(), &base, false, &["--model", "local:no-such-model", "hi"]);
    assert_eq!(ran.code, 1);
    assert!(ran.stderr.contains("unknown model"), "{}", ran.stderr);
}

/// The provider could not be asked for its models: that is what the run
/// says, not that the model does not exist.
#[test]
fn a_model_list_that_cannot_be_fetched_is_not_an_unknown_model() {
    let root = tempfile::tempdir().unwrap();
    let ran = agentd_run(root.path(), &nobody_home(), false, &["--model", "local:mock-1", "hi"]);
    assert_eq!(ran.code, 1);
    assert!(ran.stderr.contains("could not get local's models"), "{}", ran.stderr);
    assert!(!ran.stderr.contains("unknown model"), "{}", ran.stderr);
    assert!(!ran.stderr.contains("ca-certificates"), "this system has certificates\n{}", ran.stderr);
}

/// A bare container image (`ubuntu:24.04`) has no CA certificates, so every
/// HTTPS request fails: the run says what to install. Both variables are set,
/// since certificates load from `SSL_CERT_DIR` too, and a CI runner may set it.
#[test]
fn a_system_without_ca_certificates_is_told_to_install_them() {
    let root = tempfile::tempdir().unwrap();
    let no_certificates = root.path().join("empty.pem");
    std::fs::write(&no_certificates, "").unwrap();
    let no_certificate_dir = root.path().join("no-certs");
    std::fs::create_dir_all(&no_certificate_dir).unwrap();
    let env = [("SSL_CERT_FILE", no_certificates.as_path()), ("SSL_CERT_DIR", no_certificate_dir.as_path())];
    let ran = agentd_run_with(root.path(), &nobody_home(), false, &["--model", "local:mock-1", "hi"], &env);
    assert_eq!(ran.code, 1);
    assert!(ran.stderr.contains("could not get local's models"), "{}", ran.stderr);
    assert!(ran.stderr.contains("ca-certificates") && ran.stderr.contains("SSL_CERT_FILE"), "{}", ran.stderr);
}

#[test]
fn piped_text_is_sent_under_the_prompt() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(|_| says("Looks fine."));
    let ran = agentd_run_full(root.path(), &base, true, &["--model", "local:mock-1", "Review this"], &[], Some(b"diff --git a/x b/x\n+PIPED-LINE\n"));
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    assert!(ran.stdout.contains("Looks fine."), "{}", ran.stdout);
    let body = bodies.lock().unwrap()[0].clone();
    assert!(body.contains(r"Review this\n\n```\ndiff --git a/x b/x\n+PIPED-LINE\n```"), "{body}");
}

#[test]
fn a_dash_takes_the_whole_prompt_from_stdin() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(|_| says("ok"));
    let ran = agentd_run_full(root.path(), &base, true, &["--model", "local:mock-1", "-"], &[], Some(b"PROMPT-FROM-STDIN"));
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    let body = bodies.lock().unwrap()[0].clone();
    // The guide's example fence is in this same request. Stdin still has to
    // arrive as the prompt, not inside a fence the way piped text does.
    assert!(body.contains("PROMPT-FROM-STDIN"), "{body}");
    assert!(!body.contains("```\nPROMPT-FROM-STDIN"), "{body}");
}

#[test]
fn an_attached_file_reaches_the_model() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(|_| says("Read it."));
    let notes = root.path().join("notes.txt");
    std::fs::write(&notes, "ATTACHED-FILE-TEXT").unwrap();
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "-f", notes.to_str().unwrap(), "what does it say?"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    let body = bodies.lock().unwrap()[0].clone();
    assert!(body.contains("ATTACHED-FILE-TEXT") || body.contains("notes.txt"), "{body}");
}

/// `--output result`: one JSON object with the reply, the usage and the
/// files the agent patched; `-o` writes the reply to a file too.
#[test]
fn the_result_output_is_one_json_object() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|n| match n {
        0 => calls("patch", json!({"patch_text": "*** Begin Patch\n*** Add File: notes.md\n+hello\n*** End Patch"})),
        _ => says("Wrote notes.md."),
    });
    let reply_file = root.path().join("reply.md");
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "--output", "result", "-o", reply_file.to_str().unwrap(), "write notes"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    let result: Value = serde_json::from_str(ran.stdout.trim()).unwrap_or_else(|e| panic!("{e}: {}", ran.stdout));
    assert_eq!(result["status"], "ok");
    assert_eq!(result["reply"], "Wrote notes.md.");
    assert_eq!(result["files_changed"], json!(["notes.md"]));
    // Two model calls of 10 + 5 tokens: the turn's own total is not added again.
    assert_eq!(result["usage"]["total_tokens"], 30, "{result}");
    assert_eq!(result["usage"]["prompt_tokens"], 20, "{result}");
    assert_eq!(result["usage"]["completion_tokens"], 10, "{result}");
    assert!(result["session_id"].as_str().is_some_and(|s| s.len() == 36), "{result}");
    assert_eq!(std::fs::read_to_string(&reply_file).unwrap(), "Wrote notes.md.");
    assert_eq!(std::fs::read_to_string(root.path().join("proj/notes.md")).unwrap(), "hello\n");
}

/// A model that does not answer in time: the run stops and exits 4.
#[test]
fn a_run_past_its_timeout_stops_with_exit_code_4() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| {
        std::thread::sleep(Duration::from_secs(20));
        says("too late")
    });
    let started = Instant::now();
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "--timeout", "1s", "--output", "result", "hi"]);
    assert_eq!(ran.code, 4, "{}", ran.stderr);
    assert!(started.elapsed() < Duration::from_secs(15), "it did not wait for the model: {:?}", started.elapsed());
    assert!(ran.stderr.contains("--timeout"), "{}", ran.stderr);
    let result: Value = serde_json::from_str(ran.stdout.trim()).unwrap_or_else(|e| panic!("{e}: {}", ran.stdout));
    assert_eq!(result["status"], "limit");
}

/// `--ephemeral`: the session is gone once the run ends.
#[test]
fn an_ephemeral_run_leaves_no_session() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| says("bye"));
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "--ephemeral", "--output", "result", "hi"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    let result: Value = serde_json::from_str(ran.stdout.trim()).unwrap();
    let sid = result["session_id"].as_str().unwrap();
    let again = agentd_run(root.path(), &base, true, &["--session", sid, "hi"]);
    assert_eq!(again.code, 1);
    assert!(again.stderr.contains("session not found"), "{}", again.stderr);
}

/// The model's provider: a background command it waits for, then the end of
/// its turn, then (once the command's report starts the next turn) the
/// answer that reads it.
fn waits_for_a_background_command(command: &'static str) -> impl Fn(usize) -> String + Send + 'static {
    move |n| match n {
        0 => calls("shell", json!({"command": command, "background": true, "wait": true})),
        1 => says("Started the build."),
        _ => says("The build finished."),
    }
}

/// A turn that ends while a background command it waits for still runs:
/// the run waits, the command's report starts a second turn, and the run
/// ends after that one.
#[test]
fn a_run_waits_for_its_background_command_and_answers_its_report() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(waits_for_a_background_command("sleep 1; echo BUILD-OUTPUT-LINE"));
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "--output", "result", "build it"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    let bodies = bodies.lock().unwrap();
    assert_eq!(bodies.len(), 3, "the report started a second turn");
    assert!(bodies[2].contains("BUILD-OUTPUT-LINE"), "the second turn read the command's output\n{}", bodies[2]);
    let result: Value = serde_json::from_str(ran.stdout.trim()).unwrap_or_else(|e| panic!("{e}: {}", ran.stdout));
    assert_eq!(result["status"], "ok");
    assert_eq!(result["reply"], "Started the build.\n\nThe build finished.");
}

/// `--timeout` bounds the whole run, the wait for a background command too.
#[test]
fn a_run_waiting_for_a_background_command_still_stops_at_its_timeout() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(waits_for_a_background_command("sleep 30"));
    let started = Instant::now();
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "--timeout", "3s", "--output", "result", "build it"]);
    assert_eq!(ran.code, 4, "{}", ran.stderr);
    assert!(started.elapsed() < Duration::from_secs(20), "it did not wait for the command: {:?}", started.elapsed());
    assert!(ran.stderr.contains("--timeout"), "{}", ran.stderr);
    assert_eq!(bodies.lock().unwrap().len(), 2, "no turn after the timeout");
}

/// The lead hands the work to another agent with `team` and ends its turn
/// saying it will pass the findings on: the run waits for the agent's reply
/// and for the lead's turn that answers it, and prints that turn too.
#[test]
fn a_run_waits_for_the_agent_it_started_and_answers_its_reply() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider_reading(|_, body| {
        if !body.contains("LEAD-PROMPT") {
            says("CHILD-FINDINGS: stats.py divides by zero.")
        } else if body.contains("CHILD-FINDINGS") {
            says("The reviewer found a division by zero.")
        } else if body.contains("\"role\":\"tool\"") {
            says("I'll pass on its findings when they arrive.")
        } else {
            calls("team", json!({"message": "Review stats.py and report what you find.", "fork": false}))
        }
    });
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "--timeout", "45s", "--output", "result", "LEAD-PROMPT: have an agent review stats.py"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    let result: Value = serde_json::from_str(ran.stdout.trim()).unwrap_or_else(|e| panic!("{e}: {}", ran.stdout));
    assert_eq!(result["status"], "ok", "{result}");
    assert_eq!(result["reply"], "I'll pass on its findings when they arrive.\n\nThe reviewer found a division by zero.", "{result}");
    let bodies = bodies.lock().unwrap();
    assert_eq!(bodies.iter().filter(|b| !b.contains("LEAD-PROMPT")).count(), 1, "the agent answered once");
}

/// A run without a server loads the plugin bundles a server would: a
/// bundle's `turn.context` note reaches the model and its `tool.before`
/// refusal is the tool's result.
#[test]
fn a_run_without_a_server_runs_plugin_hooks() {
    let root = tempfile::tempdir().unwrap();
    let plugin = root.path().join("config/plugins/guard");
    std::fs::create_dir_all(plugin.join("dev.openagentd")).unwrap();
    std::fs::write(
        plugin.join("plugin.json"),
        r#"{"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "name": "guard", "extensions": {"dev.openagentd": {"api": 2}}}"#,
    )
    .unwrap();
    std::fs::write(
        plugin.join("dev.openagentd/plugin.luau"),
        r#"return {
    hooks = {
        ["tool.before"] = function(input, state)
            if input.tool == "shell" then
                return { action = "deny", reason = "GUARD-DENIED" }
            end
            return { action = "allow" }
        end,
        ["turn.context"] = function(ctx)
            return "GUARD-CONTEXT"
        end,
    },
}
"#,
    )
    .unwrap();
    let (base, bodies) = provider(|n| match n {
        0 => calls("shell", json!({"command": "echo SHELL-RAN"})),
        _ => says("Refused."),
    });
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "reset it"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    let bodies = bodies.lock().unwrap();
    assert!(bodies[0].contains("GUARD-CONTEXT"), "the turn note reached the model\n{}", bodies[0]);
    assert!(bodies[1].contains("GUARD-DENIED") && !bodies[1].contains("SHELL-RAN\\n"), "the hook refused the call\n{}", bodies[1]);
}

/// Through the server, the run follows the turn the report starts as well.
#[cfg(unix)]
#[test]
fn a_run_through_the_server_waits_for_its_background_command() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(waits_for_a_background_command("sleep 1; echo SERVER-BUILD-LINE"));
    let _server = Server::start(root.path(), &base);
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "--output", "result", "build it"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    let bodies = bodies.lock().unwrap();
    assert_eq!(bodies.len(), 3, "the report started a second turn");
    assert!(bodies[2].contains("SERVER-BUILD-LINE"), "{}", bodies[2]);
    let result: Value = serde_json::from_str(ran.stdout.trim()).unwrap_or_else(|e| panic!("{e}: {}", ran.stdout));
    assert!(result["reply"].as_str().unwrap().ends_with("The build finished."), "{result}");
}

/// With this install's server running, the run goes through it (so the app
/// shows it live and only one process drives the session), and its turn is
/// still unattended: a question is refused and the run goes on.
#[cfg(unix)]
#[test]
fn a_run_goes_through_the_running_server() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(|n| match n {
        0 => calls("ask_human", json!({"questions": [{"question": "Which colour?"}]})),
        _ => says("Picked blue via the server."),
    });
    let server = Server::start(root.path(), &base);
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "--output", "result", "paint it"]);
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    let result: Value = serde_json::from_str(ran.stdout.trim()).unwrap_or_else(|e| panic!("{e}: {}", ran.stdout));
    assert_eq!(result["reply"], "Picked blue via the server.", "{result}");
    let bodies = bodies.lock().unwrap();
    assert!(bodies[1].contains("nobody is there to answer"), "the server's turn was unattended\n{}", bodies[1]);
    let log = server.log();
    assert!(log.contains("agent_chat_received"), "the server took the message\n{log}");
}

/// No model is set up: the run needs something only a person can give, so
/// it exits 3 and says how to connect one.
#[test]
fn a_run_with_no_model_set_up_exits_3() {
    let root = tempfile::tempdir().unwrap();
    let ran = agentd_run(root.path(), &nobody_home(), false, &["--output", "result", "hi"]);
    assert_eq!(ran.code, 3, "{}", ran.stderr);
    assert!(ran.stderr.contains("connect a model provider"), "{}", ran.stderr);
    let result: Value = serde_json::from_str(ran.stdout.trim()).unwrap_or_else(|e| panic!("{e}: {}", ran.stdout));
    assert_eq!(result["status"], "needs_input");
}

/// Through the server too: piped text, an attached file, and `--ephemeral`.
#[cfg(unix)]
#[test]
fn piped_text_files_and_ephemeral_work_through_the_server() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(|_| says("Seen."));
    let _server = Server::start(root.path(), &base);
    let notes = root.path().join("notes.txt");
    std::fs::write(&notes, "SERVER-ATTACHED-TEXT").unwrap();
    let args = ["--model", "local:mock-1", "--ephemeral", "--output", "result", "-f", notes.to_str().unwrap(), "Review this"];
    let ran = agentd_run_full(root.path(), &base, true, &args, &[], Some(b"SERVER-PIPED-LINE\n"));
    assert_eq!(ran.code, 0, "{}", ran.stderr);
    let result: Value = serde_json::from_str(ran.stdout.trim()).unwrap_or_else(|e| panic!("{e}: {}", ran.stdout));
    assert_eq!(result["reply"], "Seen.");
    let body = bodies.lock().unwrap()[0].clone();
    assert!(body.contains("SERVER-PIPED-LINE") && (body.contains("SERVER-ATTACHED-TEXT") || body.contains("notes.txt")), "{body}");
    let again = agentd_run(root.path(), &base, true, &["--session", result["session_id"].as_str().unwrap(), "hi"]);
    assert!(again.stderr.contains("session not found"), "the server deleted it\n{}", again.stderr);
}

/// Through the server, a timeout stops the server's turn and exits 4.
#[cfg(unix)]
#[test]
fn a_timeout_through_the_server_stops_the_turn() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| {
        std::thread::sleep(Duration::from_secs(20));
        says("too late")
    });
    let _server = Server::start(root.path(), &base);
    let started = Instant::now();
    let ran = agentd_run(root.path(), &base, true, &["--model", "local:mock-1", "--timeout", "1s", "hi"]);
    assert_eq!(ran.code, 4, "{}", ran.stderr);
    assert!(started.elapsed() < Duration::from_secs(15), "{:?}", started.elapsed());
}
