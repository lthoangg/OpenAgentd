use super::*;

fn dp(ws: &Path) -> WorkspacePaths {
    WorkspacePaths::new(ws, None)
}

#[test]
fn add_update_delete_move() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    let (out, _) = apply_patch(&d, "*** Begin Patch\n*** Add File: a.txt\n+one\n+two\n*** End Patch").unwrap();
    assert!(out.starts_with("@@ openagentd-diff-meta {\"files\":[{\"path\":\"a.txt\",\"hunks\":[{\"old_start\":1,\"new_start\":1}]}]}\nPatch applied successfully."));
    apply_patch(&d, "*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n@@\n one\n-two\n+three\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("b.txt")).unwrap(), "one\nthree\n");
    assert!(!t.path().join("a.txt").exists());
    let e = apply_patch(&d, "*** Begin Patch\n*** Update File: b.txt\n@@\n one\n*** End Patch").unwrap_err();
    assert!(e.to_string().contains("would change nothing"));
    let e = apply_patch(&d, "*** Begin Patch\n*** Update File: b.txt\n@@\n-missing\n+x\n*** End Patch").unwrap_err();
    assert!(e.to_string().starts_with("Could not find patch context in b.txt."));
    apply_patch(&d, "*** Begin Patch\n*** Delete File: b.txt\n*** End Patch").unwrap();
    assert!(!t.path().join("b.txt").exists());
}

/// A patch whose first line is not the opening marker says which marker is
/// missing and where the text starts, so the model can resend it whole
/// instead of guessing.
#[test]
fn a_missing_envelope_marker_is_named() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\n").unwrap();
    let e = apply_patch(&d, "Here is the patch:\n*** Update File: a.txt\n@@\n-one\n+uno\n*** End Patch").unwrap_err().to_string();
    assert!(e.contains("does not start with '*** Begin Patch'"), "{e}");
    assert!(e.contains("it starts with: `Here is the patch:`"), "{e}");
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "one\n", "nothing was written");
}

/// A patch that opens directly with a file operation line is the same patch
/// with its opening marker left off: it applies, with or without the
/// closing line.
#[test]
fn a_patch_without_its_opening_marker_applies() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\ntwo\n").unwrap();
    apply_patch(&d, "*** Update File: a.txt\n@@\n-one\n+uno\n two\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "uno\ntwo\n");
    apply_patch(&d, "\n  *** Add File: b.txt\n+b").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("b.txt")).unwrap(), "b\n");
    apply_patch(&d, "*** Delete File: b.txt\n").unwrap();
    assert!(!t.path().join("b.txt").exists());
    // Anything else without the marker stays refused, and writes nothing.
    for text in ["@@\n-one\n+uno", "-one\n+uno\n*** End Patch", "Done:\n*** Delete File: a.txt", "```\nplain text\n```"] {
        let e = apply_patch(&d, text).unwrap_err().to_string();
        assert!(e.contains("does not start with '*** Begin Patch'"), "{e}");
    }
    assert!(t.path().join("a.txt").exists());
    // The paths a patch names, which the permission checks read, are the
    // same with or without the marker.
    let bare = parse_patch("*** Update File: ../x.txt\n-a\n+b\n*** Delete File: y.txt").unwrap();
    let full = parse_patch("*** Begin Patch\n*** Update File: ../x.txt\n-a\n+b\n*** Delete File: y.txt\n*** End Patch").unwrap();
    assert_eq!(bare.iter().map(|p| (p.kind, p.path.as_str())).collect::<Vec<_>>(), full.iter().map(|p| (p.kind, p.path.as_str())).collect::<Vec<_>>());
}

/// Hunk lines straight under an Update line, with no `@@`, are one hunk
/// with an empty header: located by their context, and refused when that
/// context does not match exactly once.
#[test]
fn an_update_without_a_hunk_header_is_one_hunk() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\ntwo\nthree\n").unwrap();
    apply_patch(&d, "*** Begin Patch\n*** Update File: a.txt\n two\n-three\n+tres\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "one\ntwo\ntres\n");
    // The same, without either marker.
    apply_patch(&d, "*** Update File: a.txt\n-one\n+uno").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "uno\ntwo\ntres\n");
    // A hunk that matches twice is refused, and nothing is written.
    std::fs::write(t.path().join("dup.txt"), "x\ny\nx\n").unwrap();
    let e = apply_patch(&d, "*** Begin Patch\n*** Update File: dup.txt\n-x\n+z\n*** End Patch").unwrap_err().to_string();
    assert_eq!(
        e,
        "Patch context is ambiguous in dup.txt.\nFound 2 matching locations at line 1, line 3.\nThe ambiguous block was:\n  | x\nAdd more surrounding context lines above or below this block to uniquely identify the target location."
    );
    assert_eq!(std::fs::read_to_string(t.path().join("dup.txt")).unwrap(), "x\ny\nx\n");
    // Context that is not in the file is still a miss.
    let e = apply_patch(&d, "*** Begin Patch\n*** Update File: a.txt\n-missing\n+x\n*** End Patch").unwrap_err().to_string();
    assert!(e.starts_with("Could not find patch context in a.txt."), "{e}");
}

/// With no `@@` and no context or `-` line there is nothing to locate, and
/// the lines would land at the top of the file. That is refused, and the
/// file is left alone. An explicit `@@` still means "insert at the start".
#[test]
fn a_headerless_insert_only_hunk_is_refused() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\ntwo\n").unwrap();
    let want = "Update section for a.txt has a hunk with no '@@' header and no context or '-' line, so there is nowhere to place its '+' lines. Add unchanged context lines beside them, or an '@@' header line above them.";
    for text in ["*** Update File: a.txt\n+x", "*** Begin Patch\n*** Update File: a.txt\n+x\n+y\n*** End Patch"] {
        assert_eq!(apply_patch(&d, text).unwrap_err().to_string(), want);
        assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "one\ntwo\n");
    }
    // The same lines under an `@@` header keep inserting at the start.
    apply_patch(&d, "*** Update File: a.txt\n@@\n+x").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "x\none\ntwo\n");
    // With a context line the hunk has a place.
    apply_patch(&d, "*** Update File: a.txt\n two\n+three").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "x\none\ntwo\nthree\n");
}

/// A header-less hunk of only context lines changes nothing: refused.
#[test]
fn a_headerless_context_only_hunk_is_refused() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\ntwo\n").unwrap();
    let e = apply_patch(&d, "*** Update File: a.txt\n one\n two").unwrap_err().to_string();
    assert!(e.starts_with("Update section for a.txt would change nothing: no hunk line starts with '-' or '+'"), "{e}");
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "one\ntwo\n");
}

/// A header-less hunk may follow `*** Move to:`; the file is renamed with
/// the hunk applied.
#[test]
fn a_headerless_hunk_after_a_move_applies() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\ntwo\n").unwrap();
    apply_patch(&d, "*** Update File: a.txt\n*** Move to: b.txt\n-one\n+uno\n two").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("b.txt")).unwrap(), "uno\ntwo\n");
    assert!(!t.path().join("a.txt").exists());
}

/// Models sometimes leave out the closing line of an otherwise complete
/// patch. The arguments reached the tool whole (a reply cut at the output
/// limit never does), so the patch applies as written.
#[test]
fn a_patch_without_its_closing_line_applies() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\ntwo\n").unwrap();
    apply_patch(&d, "*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+uno\n two").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "uno\ntwo\n", "the last line is part of the hunk");
    apply_patch(&d, "*** Begin Patch\n*** Add File: b.txt\n+b\n").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("b.txt")).unwrap(), "b\n");
    // Everything else about the patch is still checked.
    let e = apply_patch(&d, "*** Begin Patch\n*** Update File: a.txt\n@@\n-missing\n+x").unwrap_err().to_string();
    assert!(e.starts_with("Could not find patch context in a.txt."), "{e}");
    let e = apply_patch(&d, "*** Begin Patch\n*** Update File: a.txt").unwrap_err().to_string();
    assert!(e.contains("would change nothing"), "{e}");
    let e = apply_patch(&d, "*** Begin Patch").unwrap_err().to_string();
    assert!(e.contains("no file operations"), "{e}");
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "uno\ntwo\n", "a refused patch wrote nothing");
}

/// Only a line that starts with the marker closes a patch. Text that
/// mentions it inside a line is content: with the closing line left out,
/// the patch must not be cut short there.
#[test]
fn a_marker_mentioned_inside_a_line_does_not_end_the_patch() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    apply_patch(&d, "*** Begin Patch\n*** Add File: notes.txt\n+a patch ends with *** End Patch on its own line\n+last").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("notes.txt")).unwrap(), "a patch ends with *** End Patch on its own line\nlast\n");
    // With its closing line, text after the patch is still dropped.
    apply_patch(&d, "Here it is:\n*** Begin Patch\n*** Add File: more.txt\n+says *** End Patch here\n*** End Patch\nDone.").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("more.txt")).unwrap(), "says *** End Patch here\n");
    // Without an opening marker, text after the closing line is dropped too.
    apply_patch(&d, "*** Add File: plain.txt\n+plain\n*** End Patch\nLet me know if you need more.").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("plain.txt")).unwrap(), "plain\n");
}

/// A closing marker written as a hunk line (`+*** End Patch`) is neither
/// a closing line nor, in all likelihood, a line meant for the file: the
/// patch is refused and says which it must be.
#[test]
fn a_closing_marker_behind_a_hunk_prefix_is_refused() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    for last in ["+*** End Patch", "-*** End Patch", "+*** End Patch  "] {
        let e = apply_patch(&d, &format!("*** Begin Patch\n*** Add File: c.txt\n+c\n{last}")).unwrap_err().to_string();
        assert!(e.contains(&format!("its last line is `{}`", last.trim())), "{e}");
        assert!(e.contains("'*** End Patch' on a line of its own"), "{e}");
    }
    assert!(!t.path().join("c.txt").exists(), "nothing was written");
    // Followed by a real closing line, it is a line of the file.
    apply_patch(&d, "*** Begin Patch\n*** Add File: c.txt\n+c\n+*** End Patch\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("c.txt")).unwrap(), "c\n*** End Patch\n");
}

/// A patch that stops on a file header changes nothing in that file, so
/// it is refused whole, closing line or not.
#[test]
fn a_patch_that_stops_on_a_file_header_is_refused() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\n").unwrap();
    std::fs::write(t.path().join("b.txt"), "two\n").unwrap();
    for end in ["", "\n*** End Patch"] {
        let e = apply_patch(&d, &format!("*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+uno\n*** Update File: b.txt{end}")).unwrap_err().to_string();
        assert!(e.contains("b.txt"), "{e}");
    }
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "one\n", "nothing was written");
}

#[test]
fn indentation_tolerant_and_crlf() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("c.py"), "def f():\r\n    return 1\r\n").unwrap();
    apply_patch(&d, "*** Begin Patch\n*** Update File: c.py\n@@ def f():\n-return 1\n+return 2\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("c.py")).unwrap(), "def f():\r\n    return 2\r\n");
}

#[test]
fn failing_later_file_leaves_earlier_files_untouched() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\n").unwrap();
    let e = apply_patch(&d, "*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+uno\n*** Add File: new/b.txt\n+b\n*** Update File: missing.txt\n@@\n-x\n+y\n*** End Patch")
        .unwrap_err();
    assert!(e.to_string().contains("File not found"), "{e}");
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "one\n");
    assert!(!t.path().join("new").exists());
}

#[test]
fn multi_file_patch_reports_every_changed_path_once() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\ntwo\n").unwrap();
    let (out, changed) =
        apply_patch(&d, "*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+uno\n*** Update File: a.txt\n@@\n-two\n+dos\n*** Add File: b.txt\n+b\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "uno\ndos\n");
    assert_eq!(changed.len(), 2);
    assert!(out.ends_with("Updated paths:\na.txt\nb.txt"), "{out}");
}

#[cfg(unix)]
#[test]
fn update_keeps_file_mode() {
    use std::os::unix::fs::PermissionsExt;
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    let p = t.path().join("run.sh");
    std::fs::write(&p, "echo 1\n").unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    apply_patch(&d, "*** Begin Patch\n*** Update File: run.sh\n@@\n-echo 1\n+echo 2\n*** End Patch").unwrap();
    assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o7777, 0o755);
}

fn context(paths: WorkspacePaths) -> ToolContext {
    ToolContext {
        session_id: None,
        agent_name: "t".into(),
        tool_call_id: "c".into(),
        paths: std::sync::Arc::new(paths),
        workspace: None,
        output: None,
        metadata: Default::default(),
        messages: None,
    }
}

/// Run `patch` with a `write` argument, as a repaired `write` call does.
async fn run_write(ws: &Path, patch_text: &str, path: &str, content: &str) -> ToolResult {
    PatchTool.run(&context(dp(ws)), json!({"patch_text": patch_text, WRITE_ARGUMENT: {"path": path, "content": content}})).await
}

/// The text the user approved says whether the write replaces a file. A
/// write whose text says "add" over a file that exists would overwrite it
/// with no delete ask, so it is refused, and so is a "replace" over a file
/// that is gone. The error says to send the write again.
#[tokio::test]
async fn a_write_runs_only_under_the_stub_for_the_files_state_now() {
    let t = tempfile::tempdir().unwrap();
    std::fs::write(t.path().join("old.txt"), "keep").unwrap();

    let err = run_write(t.path(), &write_stub("old.txt", false), "old.txt", "gone").await.unwrap_err().to_string();
    assert!(err.contains("send the write again"), "{err}");
    assert_eq!(std::fs::read_to_string(t.path().join("old.txt")).unwrap(), "keep");

    let err = run_write(t.path(), &write_stub("new.txt", true), "new.txt", "x").await.unwrap_err().to_string();
    assert!(err.contains("send the write again"), "{err}");
    assert!(!t.path().join("new.txt").exists());

    run_write(t.path(), &write_stub("old.txt", true), "old.txt", "new").await.unwrap();
    run_write(t.path(), &write_stub("new.txt", false), "new.txt", "x").await.unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("old.txt")).unwrap(), "new");
    assert_eq!(std::fs::read_to_string(t.path().join("new.txt")).unwrap(), "x");
}

/// The card shows the trimmed path, so a path with spaces around it or a line
/// break in it is not written.
#[tokio::test]
async fn a_write_path_must_be_what_the_card_shows() {
    let t = tempfile::tempdir().unwrap();
    for path in [" a.txt", "a.txt ", "a.txt\n", "a\r.txt", "a\n.txt"] {
        assert!(run_write(t.path(), &write_stub(path, false), path, "x").await.is_err(), "{path:?}");
    }
    assert_eq!(std::fs::read_dir(t.path()).unwrap().count(), 0);
}

/// The file's state is read under the path lock. A file created while the
/// write waits for the lock is seen, so an "add" is refused and nothing is
/// overwritten.
#[tokio::test]
async fn a_write_reads_the_files_state_after_taking_the_path_lock() {
    let t = tempfile::tempdir().unwrap();
    let held = appv3_core::acquire_all_locks(&[dp(t.path()).resolve_input("a.txt").unwrap()]).await;
    let ws = t.path().to_path_buf();
    let write = tokio::spawn(async move { run_write(&ws, &write_stub("a.txt", false), "a.txt", "mine").await });
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
    std::fs::write(t.path().join("a.txt"), "theirs").unwrap();
    drop(held);

    let err = write.await.unwrap().unwrap_err().to_string();
    assert!(err.contains("send the write again"), "{err}");
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "theirs");
}

/// `write_file` itself refuses a write meant to add a file when one is there,
/// and one meant to replace a file when none is, whatever the caller checked.
#[test]
fn write_file_refuses_a_file_state_the_write_did_not_expect() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("old.txt"), "keep").unwrap();

    let err = write_file(&d, "old.txt", "gone", false).unwrap_err().to_string();
    assert!(err.contains("already exists"), "{err}");
    assert_eq!(std::fs::read_to_string(t.path().join("old.txt")).unwrap(), "keep");

    let err = write_file(&d, "new.txt", "x", true).unwrap_err().to_string();
    assert!(err.contains("not found"), "{err}");
    assert!(!t.path().join("new.txt").exists());

    write_file(&d, "old.txt", "new", true).unwrap();
    write_file(&d, "new.txt", "x", false).unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("old.txt")).unwrap(), "new");
}

/// Each hunk reports the rule that placed it, so the log shows how often a
/// looser rule decided where an edit went.
#[test]
fn each_hunk_names_the_rule_that_placed_it() {
    let chunks = |text: &str| parse_patch(text).unwrap().remove(0).chunks;
    let file = "fn a() {\n    one();\n}\nfn b() {\n    two();\n}\n";
    let exact = chunks("*** Begin Patch\n*** Update File: f.rs\n@@\n fn a() {\n-    one();\n+    uno();\n*** End Patch");
    let indent = chunks("*** Begin Patch\n*** Update File: f.rs\n@@\n-  two();\n+  dos();\n*** End Patch");
    let both = [exact.clone(), indent.clone()].concat();
    let (out, _, rules) = apply_chunks(file, &both, "f.rs").unwrap();
    assert_eq!(out, "fn a() {\n    uno();\n}\nfn b() {\n    dos();\n}\n");
    assert_eq!(rules, ["exact", "indent"]);
    let spaced = chunks("*** Begin Patch\n*** Update File: f.rs\n@@\n fn a() {  \n-    one();\n+    uno();\n*** End Patch");
    assert_eq!(apply_chunks(file, &spaced, "f.rs").unwrap().2, ["trailing_whitespace"]);
    assert_eq!(rule_counts(&["indent", "exact", "exact"]), "exact:2,indent:1");
}

/// A model that closes each file's section with `*** End Patch` and then
/// starts the next file gets one patch with both sections, not a context
/// line that matches nothing.
#[test]
fn a_closing_line_before_the_next_file_ends_the_section() {
    let between = ["*** End Patch\n", "*** End Patch\n*** Begin Patch\n", "*** End Patch\n\n*** Begin Patch\n\n", "*** End Patch\n\n"];
    for gap in between {
        let t = tempfile::tempdir().unwrap();
        let d = dp(t.path());
        std::fs::write(t.path().join("a.txt"), "one\n").unwrap();
        std::fs::write(t.path().join("b.txt"), "two\n").unwrap();
        let text = format!("*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+uno\n{gap}*** Update File: b.txt\n@@\n-two\n+dos\n*** End Patch");
        apply_patch(&d, &text).unwrap_or_else(|e| panic!("{gap:?}: {e}"));
        assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "uno\n", "{gap:?}");
        assert_eq!(std::fs::read_to_string(t.path().join("b.txt")).unwrap(), "dos\n", "{gap:?}");
    }
    // After an Add section too.
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "one\n").unwrap();
    apply_patch(&d, "*** Begin Patch\n*** Add File: c.txt\n+c\n*** End Patch\n*** Update File: a.txt\n@@\n-one\n+uno\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("c.txt")).unwrap(), "c\n");
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "uno\n");
}

/// The marker as a context line, as added content, or followed by anything
/// but a file header reads as before.
#[test]
fn a_closing_line_that_is_file_text_stays_file_text() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    std::fs::write(t.path().join("a.txt"), "x\n*** End Patch\n").unwrap();
    std::fs::write(t.path().join("b.txt"), "two\n").unwrap();
    // A leading space makes it a context line, even before a header.
    apply_patch(&d, "*** Begin Patch\n*** Update File: a.txt\n@@\n-x\n+y\n *** End Patch\n*** Update File: b.txt\n@@\n-two\n+dos\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "y\n*** End Patch\n");
    // A `+` makes it a line of the added file.
    apply_patch(&d, "*** Begin Patch\n*** Add File: c.txt\n+*** End Patch\n*** Update File: b.txt\n@@\n-dos\n+tres\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("c.txt")).unwrap(), "*** End Patch\n");
    // Followed by the closing line or a hunk line, it is context.
    apply_patch(&d, "*** Begin Patch\n*** Update File: a.txt\n@@\n-y\n+z\n*** End Patch\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("a.txt")).unwrap(), "z\n*** End Patch\n");
    std::fs::write(t.path().join("d.txt"), "a\n*** End Patch\nb\n").unwrap();
    apply_patch(&d, "*** Begin Patch\n*** Update File: d.txt\n@@\n-a\n+A\n*** End Patch\n b\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_to_string(t.path().join("d.txt")).unwrap(), "A\n*** End Patch\nb\n");
}

/// Applies `hunks` to `file` as one Update section, returning the new text
/// and the rule that placed each hunk.
fn apply_hunks(file: &str, hunks: &str) -> Result<(String, Vec<&'static str>), ToolError> {
    let chunks = parse_patch(&format!("*** Begin Patch\n*** Update File: f.txt\n{hunks}\n*** End Patch"))?.remove(0).chunks;
    apply_chunks(file, &chunks, "f.txt").map(|(text, _, rules)| (text, rules))
}

/// A block with a blank line more or fewer than the file still finds its
/// place, and the file keeps its own blank lines.
#[test]
fn a_block_that_differs_only_in_blank_lines_applies() {
    // A blank line dropped from the block.
    let (out, rules) = apply_hunks("def f():\n    a = 1\n\n    return a\n", "@@\n def f():\n     a = 1\n-    return a\n+    return a + 1").unwrap();
    assert_eq!(out, "def f():\n    a = 1\n\n    return a + 1\n");
    assert_eq!(rules, ["blank_lines"]);
    // The same in a CRLF file with no final newline.
    let (out, _) = apply_hunks("def f():\r\n    a = 1\r\n\r\n    return a", "@@\n def f():\n     a = 1\n-    return a\n+    return a + 1").unwrap();
    assert_eq!(out, "def f():\r\n    a = 1\r\n\r\n    return a + 1");
    // An extra blank line in the block.
    assert_eq!(apply_hunks("x\ny\nz\n", "@@\n x\n\n-y\n+Y\n z").unwrap().0, "x\nY\nz\n");
    // A context-only hunk moves the cursor past its window, so the second
    // hunk finds the `x` below it, not the one above.
    let (out, rules) = apply_hunks("x\na\n\nb\nx\n", "@@\n a\n b\n@@\n-x\n+X").unwrap();
    assert_eq!(out, "x\na\n\nb\nX\n");
    assert_eq!(rules, ["blank_lines", "exact"]);
    // An added line goes right after the line above it in the block, ahead
    // of the file's blank lines.
    assert_eq!(apply_hunks("c1\n\nc2\n", "@@\n c1\n+p\n c2").unwrap().0, "c1\np\n\nc2\n");
    // A file blank line between two removed lines goes with them.
    assert_eq!(apply_hunks("k\na\n\nb\nz\n", "@@\n k\n-a\n-b\n+B\n z").unwrap().0, "k\nB\nz\n");
    // An exact match elsewhere still wins.
    let (out, rules) = apply_hunks("a\n\nb\nzz\na\nb\n", "@@\n a\n-b\n+B").unwrap();
    assert_eq!(out, "a\n\nb\nzz\na\nB\n");
    assert_eq!(rules, ["exact"]);
}

/// Blank-line tolerance never guesses: two windows, a block with no text,
/// or a blank line marked for removal stay refused.
#[test]
fn blank_line_tolerance_refuses_what_it_cannot_place() {
    for (file, hunks) in [("a\n\nb\na\n\nb\n", "@@\n a\n-b\n+B"), ("a\nb\n", "@@\n\n+x"), ("a\n\nb\nc\n", "@@\n a\n-b\n-\n c")] {
        let e = apply_hunks(file, hunks).unwrap_err().to_string();
        assert!(e.starts_with("Could not find patch context"), "{hunks:?}: {e}");
    }
}

/// A hunk whose text sits above an earlier hunk of the same file applies,
/// and later hunks keep searching below the earlier ones.
#[test]
fn a_hunk_above_an_earlier_hunk_applies() {
    let (out, rules) = apply_hunks("a\nb\nc\nd\n", "@@\n-c\n+C\n@@\n-a\n+A").unwrap();
    assert_eq!(out, "A\nb\nC\nd\n");
    assert_eq!(rules, ["exact", "above_cursor"]);
    // The upper hunk removes a line, so the cursor moves up with it: the
    // third hunk finds the `m` just below the first hunk, not the one at
    // the top.
    let (out, rules) = apply_hunks("m\na1\na2\nb\nm\n", "@@\n-b\n+B\n@@\n-a1\n-a2\n+A\n@@\n-m\n+M").unwrap();
    assert_eq!(out, "m\nA\nB\nM\n");
    assert_eq!(rules, ["exact", "above_cursor", "exact"]);
    // The diff view's line numbers stay in patch order and count the lines
    // the upper hunk added.
    let chunks = parse_patch("*** Begin Patch\n*** Update File: f.txt\n@@\n-c\n+C\n@@\n-a\n+A1\n+A2\n*** End Patch").unwrap().remove(0).chunks;
    let (out, hunks, _) = apply_chunks("a\nb\nc\n", &chunks, "f.txt").unwrap();
    assert_eq!(out, "A1\nA2\nb\nC\n");
    assert_eq!(hunks, [json!({"old_start": 3, "new_start": 4}), json!({"old_start": 1, "new_start": 1})]);
}

/// Searching above the cursor never guesses: it refuses a range an earlier
/// hunk wrote, two matches, a match that needs blank-line tolerance, and an
/// anchored hunk.
#[test]
fn a_hunk_above_the_cursor_is_refused_when_unsure() {
    for (file, hunks) in [
        ("a\nb\nc\nd\n", "@@\n b\n-c\n+c2\n@@\n-a\n-b\n+X"),
        ("a\nx\na\nb\n", "@@\n-b\n+B\n@@\n-a\n+A"),
        ("a\n\nb\nc\n", "@@\n-c\n+C\n@@\n a\n-b\n+B"),
        ("a\nc\nk\n", "@@\n-c\n+C\n@@ k\n-a\n+A"),
    ] {
        let e = apply_hunks(file, hunks).unwrap_err().to_string();
        assert!(e.starts_with("Could not find patch context"), "{hunks:?}: {e}");
    }
}

/// Hunks listed bottom to top: the second one was placed on the only copy
/// below the first, but the third shows the patch is not in file order, so
/// the copy above may be the one meant. Nothing is applied.
#[test]
fn hunks_listed_bottom_to_top_do_not_edit_another_function() {
    let file = "def a():\n    x = 0\n\ndef b():\n    return None\n\ndef c():\n    pass\n\ndef d():\n    return None\n";
    let tail = "@@\n-    x = 0\n+    x = 1";
    for second in [
        "@@\n-    return None\n+    return 2",
        // Placed by a looser rule: trailing whitespace, indentation.
        "@@\n-    return None  \n+    return 2",
        "@@\n-return None\n+return 2",
    ] {
        let e = apply_hunks(file, &format!("@@\n-    pass\n+    return 3\n{second}\n{tail}")).unwrap_err().to_string();
        assert!(e.starts_with("Patch context is ambiguous in f.txt.\nFound 2 matching locations at line 5, line 11."), "{second}: {e}");
        assert!(e.contains("not listed in file order"), "{e}");
    }
    // With blank lines dropped from the block.
    let blank = "x\nb\n\nend\nc\nb\n\nend\n";
    let e = apply_hunks(blank, "@@\n-c\n+C\n@@\n b\n-end\n+END\n@@\n-x\n+X").unwrap_err().to_string();
    assert!(e.contains("at line 2, line 6"), "{e}");
    // Under an anchor that is also above.
    let twice = "a\nfn f\n  1\nmid\nfn f\n  1\n";
    let e = apply_hunks(twice, "@@\n-mid\n+MID\n@@ fn f\n-  1\n+  2\n@@\n-a\n+A").unwrap_err().to_string();
    assert!(e.contains("not listed in file order"), "{e}");
    // Listed in file order, or with enough context, the same edits apply.
    let ordered = apply_hunks(file, &format!("{tail}\n@@\n def b():\n-    return None\n+    return 2\n@@\n-    pass\n+    return 3")).unwrap().0;
    let reversed = apply_hunks(file, &format!("@@\n-    pass\n+    return 3\n@@\n def b():\n-    return None\n+    return 2\n{tail}")).unwrap().0;
    assert_eq!(ordered, reversed);
    assert!(ordered.contains("def b():\n    return 2\n") && ordered.ends_with("def d():\n    return None\n"), "{ordered}");
}

/// The line numbers in the refusal are the file's, whatever the hunks before
/// it added or removed, and text an earlier hunk wrote is not a second copy.
#[test]
fn an_out_of_order_refusal_counts_lines_in_the_file_as_it_is() {
    let e = apply_hunks("a\nk\nb\nc\nk\n", "@@\n-b\n+b1\n+b2\n+b3\n@@\n-k\n+K\n@@\n-a\n+A").unwrap_err().to_string();
    assert!(e.contains("at line 2, line 5"), "{e}");
    let (out, _) = apply_hunks("a\nb\nk\n", "@@\n-b\n+k\n@@\n-k\n+K\n@@\n-a\n+A").unwrap();
    assert_eq!(out, "A\nk\nK\n");
}

/// A miss shows the file's current lines where the block most likely
/// belongs, so the model can copy them instead of reading the file again.
#[test]
fn a_miss_shows_the_current_lines_near_the_block() {
    let e = apply_hunks("fn a() {\n    one();\n    two();\n}\n", "@@\n fn a() {\n-    uno();\n+    x();").unwrap_err().to_string();
    assert!(e.contains("\nCurrent lines of f.txt from line 1:\n  | fn a() {\n  |     one();\n  |     two();\n  | }\n"), "{e}");
    // Of two places, the one that shares more lines with the block.
    let e = apply_hunks("fn a() {\n  x\n}\nfn a() {\n  y\n}\n", "@@\n fn a() {\n-  y\n+  w\n }\n extra").unwrap_err().to_string();
    assert!(e.contains("Current lines of f.txt from line 4:\n  | fn a() {\n  |   y\n  | }\n"), "{e}");
    // At most 8 lines.
    let long: String = (1..=12).map(|i| format!("l{i}\n")).collect();
    let e = apply_hunks(&long, "@@\n l3\n-gone\n+x").unwrap_err().to_string();
    assert!(e.contains("from line 3:\n  | l3\n") && e.contains("  | l10\n") && !e.contains("  | l11"), "{e}");
    // Nothing like the block in the file: no window.
    let e = apply_hunks("a\nb\n", "@@\n-zzz\n+y").unwrap_err().to_string();
    assert!(!e.contains("Current lines"), "{e}");
    // A long line is cut as the read tool cuts it.
    let wide = format!("k\n{}\n", "x".repeat(5_000));
    let e = apply_hunks(&wide, "@@\n k\n-gone\n+y").unwrap_err().to_string();
    assert!(e.contains("… (line truncated to 2000 chars)") && e.len() < 3_000, "{}", e.len());
}

/// `ws/CLAUDE.md` -> `AGENTS.md`, the target's text being `rules\n`.
#[cfg(unix)]
fn linked() -> (tempfile::TempDir, WorkspacePaths, PathBuf) {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    let ws = d.workspace_root.clone();
    std::fs::write(ws.join("AGENTS.md"), "rules\n").unwrap();
    std::os::unix::fs::symlink("AGENTS.md", ws.join("CLAUDE.md")).unwrap();
    (t, d, ws)
}

#[cfg(unix)]
fn text(p: PathBuf) -> String {
    std::fs::read_to_string(p).unwrap()
}

#[cfg(unix)]
#[tokio::test]
async fn deleting_a_link_removes_the_link_and_not_its_target() {
    let (_t, d, ws) = linked();
    std::os::unix::fs::symlink("nowhere", ws.join("broken")).unwrap();
    std::fs::create_dir(ws.join("dir")).unwrap();
    std::os::unix::fs::symlink("dir", ws.join("dirlink")).unwrap();
    let del = "*** Begin Patch\n*** Delete File: CLAUDE.md\n*** Delete File: broken\n*** Delete File: dirlink\n*** End Patch";
    let ToolOutput::Text(out) = PatchTool.run(&context(d), json!({"patch_text": del})).await.unwrap() else { panic!("not text") };
    assert!(out.ends_with("Updated paths:\nCLAUDE.md\nbroken\ndirlink"), "{out}");
    assert_eq!(text(ws.join("AGENTS.md")), "rules\n");
    assert!(ws.join("dir").is_dir());
    for gone in ["CLAUDE.md", "broken", "dirlink"] {
        assert!(!ws.join(gone).is_symlink(), "{gone}");
    }
}

#[cfg(unix)]
#[test]
fn moving_a_link_moves_the_link_and_hunks_edit_its_target() {
    let (_t, d, ws) = linked();
    apply_patch(&d, "*** Begin Patch\n*** Update File: CLAUDE.md\n*** Move to: GEMINI.md\n*** End Patch").unwrap();
    assert!(!ws.join("CLAUDE.md").is_symlink());
    assert_eq!(std::fs::read_link(ws.join("GEMINI.md")).unwrap(), Path::new("AGENTS.md"));
    apply_patch(&d, "*** Begin Patch\n*** Update File: GEMINI.md\n*** Move to: X.md\n@@\n-rules\n+new\n*** End Patch").unwrap();
    assert_eq!(std::fs::read_link(ws.join("X.md")).unwrap(), Path::new("AGENTS.md"));
    apply_patch(&d, "*** Begin Patch\n*** Update File: X.md\n@@\n-new\n+newer\n*** End Patch").unwrap();
    assert!(ws.join("X.md").is_symlink(), "an update goes through the link");
    assert_eq!(text(ws.join("AGENTS.md")), "newer\n");
}

/// Deleting and adding a path in one patch replaces what is at that path.
#[cfg(unix)]
#[test]
fn a_link_deleted_and_added_again_becomes_a_file() {
    let (_t, d, ws) = linked();
    apply_patch(&d, "*** Begin Patch\n*** Delete File: CLAUDE.md\n*** Add File: CLAUDE.md\n+own\n*** End Patch").unwrap();
    assert!(!ws.join("CLAUDE.md").is_symlink());
    assert_eq!((text(ws.join("CLAUDE.md")), text(ws.join("AGENTS.md"))), ("own\n".into(), "rules\n".into()));
}

#[cfg(unix)]
#[test]
fn workspace_only_still_limits_links() {
    let (_t, d, ws) = linked();
    let d = d.workspace_only(true);
    let other = tempfile::tempdir().unwrap();
    std::fs::write(other.path().join("secret"), "s\n").unwrap();
    std::os::unix::fs::symlink(other.path().join("secret"), other.path().join("inner")).unwrap();
    std::os::unix::fs::symlink(other.path(), ws.join("out")).unwrap();
    std::os::unix::fs::symlink(other.path().join("secret"), ws.join("secret-link")).unwrap();
    for op in ["Delete File: out/inner", "Delete File: out/secret", "Update File: secret-link\n@@\n-s\n+x"] {
        let e = apply_patch(&d, &format!("*** Begin Patch\n*** {op}\n*** End Patch")).unwrap_err().to_string();
        assert!(e.contains("limited to the workspace"), "{op}: {e}");
    }
    // The link itself is in the workspace.
    apply_patch(&d, "*** Begin Patch\n*** Delete File: secret-link\n*** End Patch").unwrap();
    assert_eq!(text(other.path().join("secret")), "s\n");
}

#[test]
fn lines_a_patch_does_not_touch_keep_their_endings() {
    let edit = |file: &str, hunks: &str| apply_hunks(file, hunks).unwrap().0;
    assert_eq!(edit("a\nb\r\nc\nd\n", "@@\n-c\n+C"), "a\nb\r\nC\nd\n");
    assert_eq!(edit("a\r\nb\nc\r\n", "@@\n a\n-b\n+B\n+B2\n c"), "a\r\nB\nB2\nc\r\n");
    assert_eq!(edit("a\rb\nc\n", "@@\n-c\n+C"), "a\rb\nC\n", "a lone carriage return stays");
    assert_eq!(edit("a\r\nb\n", "@@\n a\n+new\n b"), "a\r\nnew\r\nb\n", "a new line ends like its neighbour");
    // The same text removed and kept, with different endings.
    assert_eq!(edit("x\na\nb\r\na\r\ny\n", "@@\n x\n-a\n-b\n a\n y"), "x\na\r\ny\n");
    // Blank lines the hunk left out.
    assert_eq!(edit("a\r\n\nb\nc\r\n", "@@\n a\n b\n-c\n+C"), "a\r\n\nb\nC\r\n");
    // One kind of ending only, with and without a last one.
    assert_eq!(edit("a\r\nb\r\n", "@@\n-b\n+B\n+C"), "a\r\nB\r\nC\r\n");
    assert_eq!(edit("a\r\nb", "@@\n b\n+c"), "a\r\nb\r\nc");
    assert_eq!(edit("a\nb", "@@\n-b\n+B"), "a\nB");
}

/// macOS and Windows find `foo.rs` under the name `Foo.rs`.
#[test]
fn a_rename_that_changes_only_case_renames_the_file() {
    let t = tempfile::tempdir().unwrap();
    let d = dp(t.path());
    let names = || {
        let mut v: Vec<String> = std::fs::read_dir(t.path()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        v.sort();
        v
    };
    std::fs::write(t.path().join("foo.rs"), "one\n").unwrap();
    let (out, _) = apply_patch(&d, "*** Begin Patch\n*** Update File: foo.rs\n*** Move to: Foo.rs\n*** End Patch").unwrap();
    assert_eq!(names(), ["Foo.rs"]);
    assert!(out.contains("Foo.rs"), "{out}");
    apply_patch(&d, "*** Begin Patch\n*** Update File: Foo.rs\n*** Move to: FOO.rs\n@@\n-one\n+two\n*** End Patch").unwrap();
    assert_eq!(names(), ["FOO.rs"]);
    assert_eq!(std::fs::read_to_string(t.path().join("FOO.rs")).unwrap(), "two\n");
    let e = apply_patch(&d, "*** Begin Patch\n*** Update File: FOO.rs\n*** Move to: FOO.rs\n*** End Patch").unwrap_err().to_string();
    assert!(e.contains("same path"), "{e}");
}
