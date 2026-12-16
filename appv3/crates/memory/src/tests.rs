use super::*;

/// Today's suffix of a small page in the list.
fn fresh() -> String {
    format!("(1 KB, updated {})", chrono::Utc::now().format("%Y-%m-%d"))
}

/// Write `rel` under `root`, last modified `days_ago` days before now.
fn page_aged(root: &Path, rel: &str, text: &str, days_ago: u64) {
    let p = root.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(&p, text).unwrap();
    let t = std::time::SystemTime::now() - std::time::Duration::from_secs(days_ago * 86_400);
    std::fs::File::options().write(true).open(&p).unwrap().set_modified(t).unwrap();
}

#[test]
fn compose_empty_and_catalog() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let s = compose_memory_context(&compile_global_snapshot(root), root);
    // The root renders with forward slashes on every OS.
    assert_eq!(
        s,
        format!("<openagentd_memory>\n  <memory_roots>\n    <global_root>{}</global_root>\n  </memory_roots>\n</openagentd_memory>", root.to_string_lossy().replace('\\', "/"))
    );
    std::fs::write(root.join("preferences.md"), "Use tabs <always>").unwrap();
    std::fs::write(root.join("db.md"), "---\ntitle: Database\n---\nPostgres notes").unwrap();
    let snap = compile_global_snapshot(root);
    assert_eq!(snap.preferences_content, "Use tabs <always>");
    assert_eq!(snap.knowledge_catalog(), format!("- db.md: Database — Postgres notes {}", fresh()));
    let s = compose_memory_context(&snap, root);
    assert!(s.contains("  <global_preferences>\nUse tabs &lt;always&gt;\n  </global_preferences>\n"));
    assert!(s.contains(&format!("  <global_knowledge>\n    - db.md: Database — Postgres notes {}\n  </global_knowledge>\n", fresh())));
}

#[test]
fn preferences_are_pinned_up_to_1500_chars() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let long = "p".repeat(1400);
    std::fs::write(root.join("preferences.md"), &long).unwrap();
    assert_eq!(compile_global_snapshot(root).preferences_content, long);
    std::fs::write(root.join("preferences.md"), "q".repeat(1600)).unwrap();
    let pref = compile_global_snapshot(root).preferences_content;
    assert_eq!(pref.chars().count(), 1500);
    assert!(pref.ends_with("..."));
}

/// `user.md` is who the user is: the agent should know it from the first
/// turn, not find a one-line catalog entry and have to go read the page.
#[test]
fn user_profile_is_pinned_in_full_and_left_out_of_the_catalog() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    std::fs::write(root.join("user.md"), "---\ntitle: About the user\n---\n# About the user\n\n- Name: Hoang\n- Role: maintains <OpenAgentd>\n- Time zone: Asia/Ho_Chi_Minh\n")
        .unwrap();
    std::fs::write(root.join("db.md"), "# Database\n\nPostgres notes").unwrap();
    let snap = compile_global_snapshot(root);
    assert_eq!(snap.user_profile, "# About the user\n\n- Name: Hoang\n- Role: maintains <OpenAgentd>\n- Time zone: Asia/Ho_Chi_Minh");
    assert_eq!(snap.knowledge_catalog(), format!("- db.md: Database — Postgres notes {}", fresh()));
    let s = compose_memory_context(&snap, root);
    assert!(s.contains("  <user_profile>\n# About the user\n\n- Name: Hoang\n- Role: maintains &lt;OpenAgentd&gt;\n- Time zone: Asia/Ho_Chi_Minh\n  </user_profile>\n"), "{s}");
    assert!(!s.contains("user.md"), "{s}");
}

#[test]
fn user_profile_is_pinned_up_to_1000_chars() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    std::fs::write(root.join("user.md"), "u".repeat(1000)).unwrap();
    assert_eq!(compile_global_snapshot(root).user_profile, "u".repeat(1000));
    std::fs::write(root.join("user.md"), "v".repeat(1200)).unwrap();
    let profile = compile_global_snapshot(root).user_profile;
    assert_eq!(profile.chars().count(), 1000);
    assert!(profile.ends_with("..."));
}

#[test]
fn memory_block_fits_its_budget_with_a_full_profile_and_catalog() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    std::fs::write(root.join("preferences.md"), "r".repeat(1400)).unwrap();
    std::fs::write(root.join("user.md"), "s".repeat(1000)).unwrap();
    for i in 0..40 {
        std::fs::write(root.join(format!("topic{i:02}.md")), format!("# Topic {i}\n\nNotes about topic number {i} and its details.")).unwrap();
    }
    let s = compose_memory_context(&compile_global_snapshot(root), root);
    assert!(s.chars().count() <= 4000, "block is {} chars", s.chars().count());
    assert!(s.contains(&"r".repeat(1400)), "preferences were truncated");
    assert!(s.contains(&"s".repeat(1000)), "the user profile was truncated");
    // Pinned pages must still leave room for the catalog.
    assert!(s.contains("    - topic"), "{s}");
    // The model cannot run the `/memory` slash command; it searches with its own tools.
    assert!(s.contains("... more pages in global_root: list or search them with `ls` or `rg` in shell"), "{s}");
    assert!(!s.contains("/memory search"), "{s}");
}

/// A pinned page past its limit used to be saved and then cut in every
/// session, without a word to anyone (a credentials rule lost its end).
#[test]
fn check_page_refuses_a_pinned_page_past_its_limit() {
    let err = check_page("preferences.md", &format!("# User Preferences\n\n{}", "p".repeat(1560))).unwrap_err();
    assert!(err.starts_with(REFUSAL_PREFIX), "{err}");
    assert!(err.contains("preferences.md would be 1,580 chars, and each session shows only the first 1,500"), "{err}");
    assert!(check_page("user.md", &"u".repeat(1001)).unwrap_err().contains("first 1,000"));
    // Frontmatter does not count: the session shows the body.
    assert_eq!(check_page("user.md", &format!("---\ntitle: Me\n---\n{}", "u".repeat(1000))), Ok(None));
    assert_eq!(check_page("preferences.md", "- Use Bun."), Ok(None));
}

#[test]
fn check_page_saves_a_large_topic_page_with_a_note() {
    assert_eq!(check_page("projects/tv.md", "# TV\n\nfacts"), Ok(None));
    let note = check_page("projects/bench.md", &"x".repeat(21_000)).unwrap().unwrap();
    assert!(note.contains("projects/bench.md is now 21 KB"), "{note}");
    assert!(note.contains("current facts, not a log"), "{note}");
}

#[test]
fn lint_flags_pinned_pages_past_their_limit_and_log_sized_pages() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    std::fs::write(root.join("preferences.md"), "p".repeat(1574)).unwrap();
    std::fs::write(root.join("user.md"), "Name: Hoang").unwrap();
    std::fs::create_dir_all(root.join("projects")).unwrap();
    std::fs::write(root.join("projects/bench.md"), "x".repeat(9000)).unwrap();
    let codes: Vec<(String, String)> = lint(root).iter().map(|f| (f["code"].as_str().unwrap().to_string(), f["path"].as_str().unwrap().to_string())).collect();
    assert_eq!(codes, vec![("PINNED_PAGE_TOO_LONG".to_string(), "preferences.md".to_string()), ("PAGE_IS_A_LOG".to_string(), "projects/bench.md".to_string())]);
    let msg = lint(root).iter().find(|f| f["code"] == "PINNED_PAGE_TOO_LONG").unwrap()["message"].as_str().unwrap().to_string();
    assert_eq!(msg, "preferences.md is 1,574 chars, and each session shows only the first 1,500: the rest is cut.");
}

/// Summaries are cached per page; an edit made outside the app (a new
/// size or mtime) or a deleted page must show on the next compile.
#[test]
fn catalog_follows_edits_and_deletes() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    page_aged(root, "db.md", "# Database\n\nPostgres notes", 0);
    page_aged(root, "ops.md", "# Ops\n\nDeploy notes", 0);
    std::fs::File::options().write(true).open(root.join("db.md")).unwrap().set_modified(std::time::SystemTime::now()).unwrap();
    assert_eq!(compile_global_snapshot(root).knowledge_catalog(), format!("- db.md: Database — Postgres notes {f}\n- ops.md: Ops — Deploy notes {f}", f = fresh()));
    std::fs::write(root.join("db.md"), "# Database\n\nSQLite notes, longer").unwrap();
    std::fs::remove_file(root.join("ops.md")).unwrap();
    assert_eq!(compile_global_snapshot(root).knowledge_catalog(), format!("- db.md: Database — SQLite notes, longer {}", fresh()));
}

/// The list runs newest first, so the pages that fall off a full list are
/// the stale ones, not the ones late in the alphabet.
#[test]
fn the_list_shows_the_newest_page_first() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    page_aged(root, "alpha.md", "# Alpha\n\nOld notes", 30);
    page_aged(root, "zulu.md", "# Zulu\n\nNew notes", 1);
    let lines: Vec<String> = compile_global_snapshot(root).knowledge_catalog().lines().map(|l| l.split(':').next().unwrap().to_string()).collect();
    assert_eq!(lines, ["- zulu.md", "- alpha.md"]);
}

/// A list too long for its budget folds the deepest folder into one line
/// that names its pages, before any page drops off.
#[test]
fn a_full_list_folds_a_folder_into_one_line_naming_its_pages() {
    let d = tempfile::tempdir().unwrap();
    let root = canon(d.path());
    std::fs::write(root.join("preferences.md"), "p".repeat(1400)).unwrap();
    std::fs::write(root.join("user.md"), "u".repeat(900)).unwrap();
    page_aged(&root, "teachflux.md", "# TeachFlux\n\nLanding page and marketing.", 2);
    for i in 0..20u64 {
        page_aged(&root, &format!("projects/openagentd/n{i:02}.md"), &format!("# Note {i}\n\nA long enough summary line about note {i} so that the list fills up."), i);
    }
    let block = render_block(&root);
    let today = chrono::Utc::now().format("%Y-%m-%d");
    let names = (0..20).map(|i| format!("n{i:02}.md")).collect::<Vec<_>>().join(", ");
    assert!(block.text.contains(&format!("\n    - projects/openagentd/: 20 pages — {names} (updated {today})\n    - teachflux.md: TeachFlux")), "{}", block.text);
    assert!(block.text.contains("- teachflux.md: TeachFlux — Landing page and marketing."), "a lone page keeps its line: {}", block.text);
    assert!(!block.text.contains("more pages in global_root"), "nothing dropped off: {}", block.text);
    assert_eq!(block.stats.left_out, 0);
    assert_eq!(block.stats.pages, 2 + 21);
}

/// Folding stops as soon as the list fits: a list with room keeps every
/// page on its own line.
#[test]
fn a_list_with_room_keeps_one_line_per_page() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    page_aged(root, "projects/openagentd/growth.md", "# Growth\n\nUsers.", 1);
    page_aged(root, "projects/openagentd/ios.md", "# iOS\n\nReleases.", 2);
    let s = render_block(root).text;
    assert!(s.contains("- projects/openagentd/growth.md: Growth — Users.") && s.contains("- projects/openagentd/ios.md: iOS — Releases."), "{s}");
}

/// Telemetry reads these: a pinned page cut to its limit, and pages
/// that did not fit the list, must be counted, not guessed.
#[test]
fn block_stats_count_cut_pinned_pages_and_pages_left_out() {
    let d = tempfile::tempdir().unwrap();
    let root = canon(d.path());
    std::fs::write(root.join("preferences.md"), "p".repeat(1600)).unwrap();
    std::fs::write(root.join("user.md"), "Name: Hoang").unwrap();
    for i in 0..60 {
        std::fs::write(root.join(format!("topic{i:02}.md")), format!("# Topic {i}\n\nNotes about topic number {i} and its many details.")).unwrap();
    }
    let block = render_block(&root);
    assert_eq!(block.stats.truncated, vec!["preferences.md".to_string()]);
    assert_eq!(block.stats.chars, block.text.chars().count());
    let listed = block.text.lines().filter(|l| l.trim_start().starts_with("- topic")).count();
    assert!(listed > 0 && listed < 60, "{listed}");
    assert_eq!(block.stats.pages, 2 + listed);
    assert_eq!(block.stats.left_out, 60 - listed);
}

#[test]
fn page_under_names_memory_pages_only() {
    let d = tempfile::tempdir().unwrap();
    let root = canon(d.path());
    std::fs::create_dir_all(root.join("projects")).unwrap();
    assert_eq!(page_under(&root, &root.join("projects/tv.md")).as_deref(), Some("projects/tv.md"));
    assert_eq!(page_under(&root, &root.join("user.md")).as_deref(), Some("user.md"));
    assert_eq!(page_under(&root, &root.join("notes.txt")), None);
    assert_eq!(page_under(&root, &root), None);
    assert_eq!(page_under(&root, Path::new("/elsewhere/user.md")), None);
}

/// A folder linked into itself must not be walked for ever.
#[cfg(unix)]
#[test]
fn a_symlink_back_to_a_parent_folder_is_not_walked_again() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    page_aged(root, "notes/a.md", "note", 0);
    std::os::unix::fs::symlink(root.join("notes"), root.join("notes/again")).unwrap();
    std::os::unix::fs::symlink(root.join("notes"), root.join("notes/twice")).unwrap();
    let mut all = Vec::new();
    walk_md(root, &mut all);
    assert_eq!(all.len(), 1, "{all:?}");
}

/// A folder linked in from elsewhere is still part of the memory.
#[cfg(unix)]
#[test]
fn a_symlinked_folder_of_pages_is_still_listed() {
    let d = tempfile::tempdir().unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    page_aged(elsewhere.path(), "vault/b.md", "note", 0);
    std::os::unix::fs::symlink(elsewhere.path().join("vault"), d.path().join("vault")).unwrap();
    let mut all = Vec::new();
    walk_md(d.path(), &mut all);
    assert_eq!(all.len(), 1);
}

/// A page is replaced whole through core's writer (synced file, synced
/// directory), stays owner-only as before, and leaves no temporary file.
#[test]
fn a_written_page_is_replaced_whole_and_owner_only() {
    let d = tempfile::tempdir().unwrap();
    let page = d.path().join("topics").join("db.md");
    write_atomic(&page, "one").unwrap();
    write_atomic(&page, "two").unwrap();
    assert_eq!(std::fs::read_to_string(&page).unwrap(), "two");
    let names: Vec<_> = std::fs::read_dir(page.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names, ["db.md"]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&page).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
