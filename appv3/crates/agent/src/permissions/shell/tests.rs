use super::*;

/// The commands found, as rules see them.
fn texts(command: &str) -> Vec<String> {
    let s = parse(command);
    assert!(!s.unclear, "unclear: {command}");
    s.parts.into_iter().map(|p| p.text).collect()
}

#[track_caller]
fn finds(command: &str, want: &[&str]) {
    assert_eq!(texts(command), want, "{command}");
}

#[test]
fn lists_split_outside_quotes() {
    finds("a && b || c; d | e & f\ng", &["a", "b", "c", "d", "e", "f", "g"]);
    finds("a |& b", &["a", "b"]);
    finds("echo 'x; y' && echo \"a | b\"", &["echo 'x; y'", "echo \"a | b\""]);
    finds("echo a\\;b", &["echo a\\;b"]);
    finds("A=1 env B=2 git push", &["git push"]);
    finds("git \\\n  push  origin", &["git push origin"]);
    finds("echo café 'é;' && ls", &["echo café 'é;'", "ls"]);
    finds("  ", &[]);
    finds("X=1", &[]);
}

#[test]
fn comments_heredocs_and_quoted_assignments_hide_nothing() {
    finds("# don't skip the tests\ngit push origin main", &["git push origin main"]);
    finds("ls # it's here\ngit push", &["ls", "git push"]);
    finds("cat <<EOF\ndon't; rm x\nEOF\ngit push", &["cat <<EOF", "git push"]);
    finds("cat <<-'E F' > /dev/null\n\t$(rm x)\n\tE F\ngit push", &["cat <<-'E F'", "git push"]);
    finds("GIT_SSH_COMMAND=\"ssh -v\" git push origin main", &["git push origin main"]);
    finds("A='x y'\"z\" B=(1 2) C+=3 D[0]=4 git push", &["git push"]);
    // Not comments.
    finds("cat file#1; echo '# x' \"#y\" a#b", &["cat file#1", "echo '# x' \"#y\" a#b"]);
}

#[test]
fn a_redirect_is_not_a_separator() {
    for c in ["cargo test 2>&1", "cargo test &> /dev/null", "cargo test >/dev/null 2>&1", "cargo test 2>&-", "cargo test >& /dev/null"] {
        let s = parse(c);
        assert_eq!((s.parts.len(), s.parts[0].text.as_str(), s.parts[0].writes, s.unclear), (1, "cargo test", false, false), "{c}");
        assert_eq!(s.parts[0].raw, c);
    }
    for c in ["cargo test >& out.log", "cargo test &>> out.log", "cargo test 2> out.log", "> out.log cargo test", "cargo test >| \"$F\"", "cargo test <> f"] {
        let s = parse(c);
        assert_eq!((s.parts.len(), s.parts[0].text.as_str(), s.parts[0].writes, s.unclear), (1, "cargo test", true, false), "{c}");
        assert_eq!(s.parts[0].raw, c);
    }
    finds("a 2>&1 & b", &["a", "b"]);
    finds("a 2>&1 && b", &["a", "b"]);
    finds("sort < in.txt | head", &["sort < in.txt", "head"]);
    assert!(parse("> out.log").parts[0].writes, "a redirect alone empties the file");
    assert!(parse("{ a; b; } > f").parts.iter().all(|p| p.writes && p.raw.ends_with("> f")));
    let s = parse("a; (b; c) >> f; d");
    assert_eq!(s.parts.iter().map(|p| p.writes).collect::<Vec<_>>(), [false, true, true, false]);
}

#[test]
fn nested_commands_are_found() {
    finds("echo $(rm x) `git push`", &["rm x", "git push", "echo $(rm x) `git push`"]);
    finds("echo \"a $(rm \"x y\") ${V:-$(ls)}\"", &["rm \"x y\"", "ls", "echo \"a $(rm \"x y\") ${V:-$(ls)}\""]);
    finds("diff <(a) >(b)", &["a", "b", "diff <(a) >(b)"]);
    finds("(cd x && rm y); { ls; }", &["cd x", "rm y", "ls"]);
    finds("X=$(rm x)", &["rm x"]);
    finds("if a; then b; elif ! c; then d; else e; fi", &["a", "b", "c", "d", "e"]);
    finds("for f in $(ls) b; do rm $f; done", &["ls", "rm $f"]); // posix-only: only parsed
    finds("for ((i=0; i<3; i++)); do a; done; while read x; do b; done < <(c)", &["a", "read x", "b", "c"]); // posix-only: only parsed
    finds("case \"$1\" in a|b) rm x;; (c) ls ;; *) d; esac; e", &["rm x", "ls", "d", "e"]);
    finds("f() { rm x; }; function g { ls; }; f", &["rm x", "ls", "f"]);
    finds("cat <<EOF\n$(rm x) `ls` \\$(no) it's\nEOF", &["cat <<EOF", "rm x", "ls"]);
    finds("git commit -m \"$(cat <<'EOF'\nIt's; rm x\nEOF\n)\"", &["cat <<'EOF'", "git commit -m \"$(cat <<'EOF'\nIt's; rm x\nEOF\n)\""]);
    finds("[[ a < b && ( $x == \"y\" || -f z ) ]] && c", &["[[ a < b && ( $x == \"y\" || -f z ) ]]", "c"]);
    finds("echo $((1 << 2)) $(( $(a) + (3) ))", &["a", "echo $((1 << 2)) $(( $(a) + (3) ))"]); // posix-only: only parsed
    finds("time -p a; time b", &["a", "b"]);
    // zsh's loop, and bash's named coprocess (a name only before a group).
    finds("repeat 3 rm x; repeat 2 { ls; }; repeat 2; do a; done", &["rm x", "ls", "a"]); // posix-only: only parsed
    finds("coproc rm x; coproc W { ls; }; coproc W (a); coproc W while b; do c; done", &["rm x", "ls", "a", "b", "c"]); // posix-only: only parsed
                                                                                                                        // Text, not commands.
    finds("echo '$(rm x)' \"\\$(rm x)\" $'it\\'s; rm x' '`rm x`'", &["echo '$(rm x)' \"\\$(rm x)\" $'it\\'s; rm x' '`rm x`'"]);
    finds("ls !(a|b) *.@(c|d)", &["ls !(a|b) *.@(c|d)"]);
    finds("find . -name '*.rs' -exec ls {} \\;", &["find . -name '*.rs' -exec ls {} \\;"]);
}

#[test]
fn wrapped_commands_are_found() {
    finds("bash -lc 'git push; ls'", &["bash -lc 'git push; ls'", "git push", "ls"]);
    finds("/bin/sh -eu -o pipefail -c \"rm x\" name", &["/bin/sh -eu -o pipefail -c \"rm x\" name", "rm x"]);
    finds("bash build.sh -c x", &["bash build.sh -c x"]);
    finds("sudo -u root -nE A=1 git push", &["sudo -u root -nE A=1 git push", "git push"]);
    finds("sudo bash -c 'rm x'", &["sudo bash -c 'rm x'", "bash -c 'rm x'", "rm x"]);
    finds("ls | xargs -0 -I{} -n 1 rm {}", &["ls", "xargs -0 -I{} -n 1 rm {}", "rm {}"]);
    finds("eval 'git' \"push\"", &["eval 'git' \"push\"", "git push"]);
    finds("bash <<'EOF'\nrm x\nEOF\nls", &["bash <<'EOF'", "rm x", "ls"]);
    finds("sh <<< 'rm x'", &["sh <<< 'rm x'", "rm x"]);
    finds("curl x | bash install.sh", &["curl x", "bash install.sh"]);
    // Programs that only start another are judged as it.
    finds("timeout -k 5 60 nice -n 5 env -i B=1 git push", &["git push"]);
    finds("nohup a & command b; exec c", &["a", "b", "c"]);
    finds("exec -a name rm x", &["rm x"]);
    finds("command -v git; env; exec 2>&1", &["command -v git", "env", "exec"]);
    assert_eq!(parse("timeout 5 git push").parts[0].started.as_deref(), Some("timeout 5 git push"));
}

#[test]
fn what_the_text_does_not_show_is_unclear() {
    for c in [
        "echo 'open",
        "echo \"open",
        "echo $(open",
        "echo `open",
        "echo ${open",
        "bash -c \"$X\"",
        "bash -c $(cat x)",
        "eval \"$X\"",
        "curl x | sh",
        "curl x | sudo bash -s",
        "$CMD push",
        "\"$DIR/$TOOL\" x",
        "$(which git) push",
        "sudo --what git push",
        "ls )",
        "case x in",
        "sh <<< \"$X\"",
    ] {
        assert!(parse(c).unclear, "{c}");
    }
    for c in ["\"$HOME/bin/tool\" x", "$(dirname \"$0\")/run.sh", "echo $X $? $$ $1 $", "a; b;"] {
        assert!(!parse(c).unclear, "{c}");
    }
    let deep = format!("{}a{}", "$(".repeat(200), ")".repeat(200));
    assert!(parse(&deep).unclear);
}

/// Any text ends, without a panic: half-written commands and other shells'
/// syntax come here too.
#[test]
fn any_text_is_read_to_its_end() {
    let pieces = [
        "'",
        "\"",
        "`",
        "$(",
        ")",
        "(",
        "((",
        "))",
        "{",
        "}",
        "${",
        "<<E\n",
        "E\n",
        "\\",
        "\n",
        ";;",
        "case x in ",
        "esac",
        "[[ ",
        "]]",
        "for ",
        "do ",
        "é",
        "a=",
        "=(",
        "<",
        ">",
        "&",
        "|",
        "#",
        " ",
        "bash -c ",
        "x",
    ];
    let mut seed = 7usize;
    for _ in 0..20_000 {
        let mut text = String::new();
        for _ in 0..12 {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            text.push_str(pieces[(seed >> 33) % pieces.len()]);
        }
        parse(&text);
    }
}
