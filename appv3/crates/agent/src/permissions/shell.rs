//! The commands a shell command line visibly runs, for permission rules.
//!
//! A small scanner of POSIX shell syntax, as bash and zsh read it. It finds
//! the commands in lists, pipelines, subshells, groups, `if`/loop/`case`
//! bodies, functions, command and process substitution, heredocs, and behind
//! the programs that run another (`bash -c`, `sudo`, `xargs`, …). It runs
//! and expands nothing: a command it cannot read from the text (a quote that
//! never closes, `bash -c "$X"`, `curl … | sh`) makes the script
//! [`Script::unclear`], and the rules treat that as its own case.

/// Deepest nesting read; past it a script is unclear.
const MAX_DEPTH: usize = 32;

const SHELLS: [&str; 6] = ["sh", "bash", "zsh", "dash", "ksh", "ash"];
/// Programs that run a command in a way that matters to a rule (as root,
/// with arguments from elsewhere): judged beside the command they run.
const WRAPPERS: [&str; 4] = ["sudo", "doas", "xargs", "eval"];
/// Programs that only start the command they are given: judged as it.
const STARTERS: [&str; 7] = ["env", "command", "builtin", "exec", "nohup", "nice", "timeout"];

#[derive(Debug, Default)]
pub struct Script {
    pub parts: Vec<Part>,
    /// Something in it runs that the text does not show.
    pub unclear: bool,
}

/// One command.
#[derive(Debug, Clone)]
pub struct Part {
    /// Its words, one space apart, without output redirects, leading
    /// `NAME=value`, or a program that only starts it (`timeout 60`).
    pub text: String,
    /// `text` with the program that starts it.
    pub started: Option<String>,
    /// The same as written, output redirects included.
    pub raw: String,
    /// Its output goes to a file. `2>&1` and `/dev/null` are not one.
    pub writes: bool,
}

impl Part {
    /// Whether it runs a shell or a wrapper, so a rule for the program alone
    /// would cover every command.
    pub fn runs_others(&self) -> bool {
        let program = self.text.split_whitespace().next().unwrap_or("").replace(['\'', '"', '\\'], "");
        let name = program.rsplit('/').next().unwrap_or("");
        SHELLS.contains(&name) || WRAPPERS.contains(&name) || STARTERS.contains(&name)
    }
}

pub fn parse(command: &str) -> Script {
    let mut out = Script::default();
    scan(command, 0, &mut out);
    out
}

fn scan(text: &str, depth: usize, out: &mut Script) {
    if depth > MAX_DEPTH {
        out.unclear = true;
        return;
    }
    let mut s = Scan { s: text, i: 0, depth, heredocs: vec![], out };
    while !s.list(End::Text) {}
}

/// A word: as written, and its text once quotes are gone, or `None` when
/// that depends on an expansion.
#[derive(Debug, Clone, Default)]
struct Word {
    raw: String,
    value: Option<String>,
}

impl Word {
    fn push(&mut self, raw: &str, value: &str) {
        self.raw.push_str(raw);
        if let Some(v) = &mut self.value {
            v.push_str(value);
        }
    }

    fn is_assignment(&self) -> bool {
        let Some((name, _)) = self.raw.split_once('=') else { return false };
        let name = name.strip_suffix('+').unwrap_or(name);
        let name = name.split_once('[').filter(|(_, rest)| rest.ends_with(']')).map_or(name, |(name, _)| name);
        !name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit()) && name.chars().all(|c| c == '_' || c.is_ascii_alphanumeric())
    }
}

struct Heredoc {
    delimiter: String,
    /// A quoted delimiter: the body is plain text.
    plain: bool,
    strip_tabs: bool,
    /// A shell reads the body as its script.
    script: bool,
}

/// What a nested list runs up to.
#[derive(Clone, Copy, PartialEq)]
enum End {
    Text,
    /// `)`
    Paren,
    /// `;;` or, unread, `esac`
    Arm,
}

/// The command being read.
#[derive(Default)]
struct Cmd {
    words: Vec<Word>,
    /// The words and input redirects, as `Part::text` shows them.
    shown: Vec<String>,
    start: usize,
    /// Where its last word or redirect ended.
    end: usize,
    /// Its output redirects to files, as written.
    writes: Vec<String>,
    /// Its heredocs in `Scan::heredocs`, and a `<<<` word.
    heredocs: Vec<usize>,
    herestring: Option<Word>,
    /// Its input is another command's output.
    piped: bool,
    /// It closed a compound command whose parts start here.
    group: Option<usize>,
    /// A `for`/`select` line: names and words, not a command.
    header: bool,
}

struct Scan<'a> {
    s: &'a str,
    i: usize,
    depth: usize,
    heredocs: Vec<Heredoc>,
    out: &'a mut Script,
}

impl Scan<'_> {
    fn peek(&self) -> Option<u8> {
        self.at(0)
    }

    fn at(&self, n: usize) -> Option<u8> {
        self.s.as_bytes().get(self.i + n).copied()
    }

    fn rest(&self) -> &str {
        &self.s[self.i..]
    }

    /// The end came before something closed.
    fn unclosed(&mut self) {
        self.out.unclear = true;
        self.i = self.s.len();
    }

    /// A `\` before a line break, which joins the lines.
    fn continuation(&self) -> Option<usize> {
        ["\\\n", "\\\r\n"].iter().find(|c| self.rest().starts_with(**c)).map(|c| c.len())
    }

    /// Read commands up to `end`. False when the text ended first, or, for
    /// the whole text, on a stray `)`.
    fn list(&mut self, end: End) -> bool {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            self.unclosed();
        }
        let outer = std::mem::take(&mut self.heredocs);
        let closed = self.commands(end);
        // `$(cat <<EOF)`: the body follows the outer line.
        let open = std::mem::replace(&mut self.heredocs, outer);
        self.heredocs.extend(open);
        self.depth -= 1;
        closed
    }

    fn commands(&mut self, end: End) -> bool {
        let mut cmd = Cmd::default();
        // Where the parts of each open `{`, `if`, `for`, … start.
        let mut groups: Vec<usize> = vec![];
        loop {
            if let Some(n) = self.continuation() {
                self.i += n;
                continue;
            }
            let Some(c) = self.peek() else {
                self.finish(&mut cmd);
                self.bodies();
                return end == End::Text;
            };
            match c {
                b' ' | b'\t' | b'\r' => self.i += 1,
                b'\n' => {
                    self.finish(&mut cmd);
                    self.i += 1;
                    self.bodies();
                }
                b'#' => self.i += self.rest().find('\n').unwrap_or(self.rest().len()),
                b';' => {
                    self.finish(&mut cmd);
                    self.i += 1;
                    if matches!(self.peek(), Some(b';' | b'&')) {
                        self.i += self.rest().bytes().take_while(|b| matches!(b, b';' | b'&')).count();
                        if end == End::Arm {
                            return true;
                        }
                        self.out.unclear = true;
                    }
                }
                b'&' if self.at(1) == Some(b'>') => self.redirect(&mut cmd, self.i),
                b'&' | b'|' => {
                    self.finish(&mut cmd);
                    self.i += 1;
                    let both = self.peek() == Some(c);
                    if both || (c == b'|' && self.peek() == Some(b'&')) {
                        self.i += 1;
                    }
                    cmd.piped = c == b'|' && !both;
                }
                b'(' => self.open_paren(&mut cmd),
                b')' => {
                    self.finish(&mut cmd);
                    self.i += 1;
                    if end == End::Paren {
                        return true;
                    }
                    self.out.unclear = true;
                    return false;
                }
                b'<' | b'>' if self.at(1) != Some(b'(') => self.redirect(&mut cmd, self.i),
                _ => {
                    let from = self.i;
                    let word = self.word();
                    let is_fd = word.raw.bytes().all(|b| b.is_ascii_digit()) || (word.raw.starts_with('{') && word.raw.ends_with('}') && word.raw.len() > 2);
                    if is_fd && matches!(self.peek(), Some(b'<' | b'>')) && self.at(1) != Some(b'(') {
                        self.redirect(&mut cmd, from);
                    } else if end == End::Arm && cmd.words.is_empty() && word.raw == "esac" {
                        self.finish(&mut cmd);
                        self.i = from;
                        return true;
                    } else {
                        self.accept(&mut cmd, word, from, &mut groups);
                    }
                }
            }
        }
    }

    /// `(` where a word could start: arithmetic, a subshell or a function.
    fn open_paren(&mut self, cmd: &mut Cmd) {
        if (cmd.words.is_empty() || cmd.header) && self.at(1) == Some(b'(') && self.arithmetic() {
            return;
        }
        self.i += 1;
        if cmd.words.is_empty() {
            let from = self.out.parts.len();
            if !self.list(End::Paren) {
                self.out.unclear = true;
            }
            cmd.group = Some(from);
        } else if cmd.words.len() == 1 && self.rest().trim_start().starts_with(')') {
            // `name() …`: the body's commands are read as they stand.
            self.i += self.rest().find(')').map_or(0, |at| at + 1);
            *cmd = Cmd::default();
        } else {
            self.out.unclear = true;
        }
    }

    /// Take `word`, which started at `from`, into `cmd`: shell keywords and
    /// assignments before a command are not part of it.
    fn accept(&mut self, cmd: &mut Cmd, word: Word, from: usize, groups: &mut Vec<usize>) {
        if cmd.words.is_empty() && !cmd.header {
            match word.raw.as_str() {
                "if" | "while" | "until" | "{" => return groups.push(self.out.parts.len()),
                "then" | "do" | "else" | "elif" | "!" => return,
                // zsh: `repeat COUNT command`.
                "repeat" => return self.skip_word(),
                "coproc" => {
                    // `coproc NAME { …; }`: a name comes only before a group.
                    let mut next = self.rest().split_whitespace().skip(1);
                    let group = |w: &str| w.starts_with('(') || matches!(w, "{" | "if" | "while" | "until" | "for" | "select" | "case" | "repeat" | "[[");
                    if next.next().is_some_and(group) {
                        self.skip_word();
                    }
                    return;
                }
                "time" => {
                    if self.rest().starts_with(" -p ") {
                        self.i += 3;
                    }
                    return;
                }
                "fi" | "done" | "}" => {
                    cmd.group = Some(groups.pop().unwrap_or(self.out.parts.len()));
                    return;
                }
                "for" | "select" => {
                    groups.push(self.out.parts.len());
                    cmd.header = true;
                    return;
                }
                "case" => {
                    let start = self.out.parts.len();
                    self.case();
                    cmd.group = Some(start);
                    return;
                }
                "function" => {
                    self.skip_word();
                    let after = self.rest().trim_start();
                    if after.starts_with('(') && after[1..].trim_start().starts_with(')') {
                        self.i += self.rest().find(')').map_or(0, |at| at + 1);
                    }
                    return;
                }
                "[[" => {
                    self.condition();
                    (cmd.start, cmd.end) = (from, self.i);
                    let raw = self.s[from..self.i].to_string();
                    cmd.shown.push(raw.clone());
                    return cmd.words.push(Word { value: Some("[[".into()), raw });
                }
                _ if word.is_assignment() => return,
                _ => {}
            }
            if cmd.writes.is_empty() {
                cmd.start = from;
            }
        }
        cmd.end = self.i;
        cmd.shown.push(word.raw.clone());
        cmd.words.push(word);
    }

    /// Step over the next word, reading what runs inside it.
    fn skip_word(&mut self) {
        self.i += self.rest().len() - self.rest().trim_start_matches([' ', '\t']).len();
        if self.peek().is_some() {
            self.word();
        }
    }

    /// The command in `cmd` is complete.
    fn finish(&mut self, cmd: &mut Cmd) {
        let cmd = std::mem::take(cmd);
        if cmd.words.is_empty() {
            let writes = cmd.writes.join(" ");
            if writes.is_empty() {
                return;
            }
            match cmd.group.filter(|from| *from < self.out.parts.len()) {
                // Every command in the group writes there.
                Some(from) => {
                    for p in &mut self.out.parts[from..] {
                        p.writes = true;
                        p.raw = format!("{} {writes}", p.raw);
                    }
                }
                // A redirect alone empties the file.
                None => self.out.parts.push(Part { text: writes.clone(), started: None, raw: writes, writes: true }),
            }
            return;
        }
        if cmd.header {
            return;
        }
        let raw = self.s[cmd.start..cmd.end].to_string();
        self.command(&cmd, &cmd.words, cmd.shown.join(" "), raw, None);
    }

    /// Record a command and look inside it when it runs another.
    fn command(&mut self, cmd: &Cmd, words: &[Word], text: String, raw: String, started: Option<String>) {
        let Some((first, args)) = words.split_first() else { return };
        let program = first.value.as_deref().map(|p| p.rsplit('/').next().unwrap_or(p)).unwrap_or("");
        let rest = if STARTERS.contains(&program) || WRAPPERS.contains(&program) { self.command_of(program, args) } else { &[] };
        let run_text = rest.iter().map(|w| w.raw.as_str()).collect::<Vec<_>>().join(" ");
        let run_raw = [run_text.as_str(), &cmd.writes.join(" ")].join(" ").trim().to_string();
        if !rest.is_empty() && STARTERS.contains(&program) {
            return self.command(cmd, rest, run_text, run_raw, Some(started.unwrap_or(text)));
        }
        self.out.parts.push(Part { text, started, raw, writes: !cmd.writes.is_empty() });
        if !rest.is_empty() {
            self.command(cmd, rest, run_text, run_raw, None);
        } else if SHELLS.contains(&program) {
            self.shell(cmd, args);
        } else if program == "eval" {
            match args.iter().map(|w| w.value.as_deref()).collect::<Option<Vec<_>>>() {
                Some(words) => self.nested(&words.join(" ")),
                None => self.out.unclear = true,
            }
        } else if first.value.is_none() {
            // `$DIR/bin/tool` names a tool; `$TOOL` does not.
            let name = first.raw.rsplit('/').next().unwrap_or("");
            self.out.unclear |= name.contains(['$', '`', '(', ')']);
        }
    }

    /// The words of the command that `program` runs, after its own options.
    /// Empty when it runs none; an option not known here is unclear.
    fn command_of<'w>(&mut self, program: &str, args: &'w [Word]) -> &'w [Word] {
        // Options that take the next word, and those that stand alone.
        let (with_value, alone): (&[&str], &[&str]) = match program {
            "command" if args.first().is_some_and(|w| matches!(w.raw.as_str(), "-v" | "-V")) => return &[],
            "command" => (&[], &["-p"]),
            "exec" => (&["-a"], &["-c", "-l"]),
            "nice" => (&["-n", "--adjustment"], &[]),
            "timeout" => (&["-k", "-s", "--kill-after", "--signal"], &["-v", "-p", "-f", "--foreground", "--preserve-status", "--verbose"]),
            "doas" => (&["-u", "-C"], &["-n", "-L"]),
            "sudo" => (
                &["-u", "-g", "-h", "-p", "-C", "-T", "-U", "-D", "-R", "-r", "-t", "--user", "--group", "--host", "--prompt", "--chdir", "--chroot"],
                &[
                    "-n",
                    "-E",
                    "-H",
                    "-k",
                    "-K",
                    "-S",
                    "-A",
                    "-b",
                    "-B",
                    "-P",
                    "-i",
                    "-s",
                    "-l",
                    "-v",
                    "-V",
                    "--non-interactive",
                    "--preserve-env",
                    "--set-home",
                    "--stdin",
                    "--login",
                    "--shell",
                ],
            ),
            "env" => (&["-u", "-C", "-P", "--unset", "--chdir"], &["-i", "-0", "-v", "--ignore-environment", "--null", "--debug"]),
            "xargs" => (
                &[
                    "-I",
                    "-n",
                    "-P",
                    "-L",
                    "-s",
                    "-d",
                    "-E",
                    "-a",
                    "-J",
                    "-R",
                    "-S",
                    "--replace",
                    "--max-args",
                    "--max-procs",
                    "--max-lines",
                    "--max-chars",
                    "--delimiter",
                    "--arg-file",
                ],
                &["-0", "-r", "-t", "-p", "-o", "-x", "--null", "--no-run-if-empty", "--verbose", "--interactive", "--exit", "--open-tty"],
            ),
            "eval" => return &[],
            _ => (&[], &[]),
        };
        let mut rest = args;
        while let Some(value) = rest.first().and_then(|w| w.value.as_deref()) {
            if value == "--" {
                rest = &rest[1..];
                break;
            }
            if !value.starts_with('-') || value == "-" {
                break;
            }
            let long = value.starts_with("--");
            // `--user=root`; `-uroot`, or several letters that stand alone.
            let one_word = alone.contains(&value)
                || (long && value.contains('='))
                || (!long && value.len() > 2 && value.get(..2).is_some_and(|o| with_value.contains(&o)))
                || (!long && value[1..].chars().all(|c| alone.contains(&format!("-{c}").as_str())))
                || (program == "nice" && value[1..].bytes().all(|b| b.is_ascii_digit()));
            if !one_word && !with_value.contains(&value) {
                self.out.unclear = true;
                return &[];
            }
            rest = rest.get(if one_word { 1 } else { 2 }..).unwrap_or_default();
        }
        if matches!(program, "sudo" | "env" | "doas") {
            rest = &rest[rest.iter().take_while(|w| w.is_assignment()).count()..];
        }
        if program == "timeout" {
            rest = rest.get(1..).unwrap_or_default();
        }
        rest
    }

    /// A shell's script: after `-c`, or its input when it names no file.
    fn shell(&mut self, cmd: &Cmd, args: &[Word]) {
        let mut inline = false;
        let mut i = 0;
        while let Some(word) = args.get(i) {
            let Some(value) = word.value.as_deref() else { break };
            i += match value {
                "--" => {
                    i += 1;
                    break;
                }
                "--rcfile" | "--init-file" => 2,
                v if v.starts_with("--") => 1,
                v if v.len() > 1 && v.starts_with(['-', '+']) => {
                    inline |= v.starts_with('-') && v.contains('c');
                    1 + usize::from(v.ends_with(['o', 'O']))
                }
                _ => break,
            };
        }
        match (args.get(i), inline) {
            (Some(Word { value: Some(script), .. }), true) => self.nested(&script.clone()),
            (Some(_), true) => self.out.unclear = true,
            (Some(_), false) | (None, true) => {}
            (None, false) => {
                for h in &cmd.heredocs {
                    if let Some(h) = self.heredocs.get_mut(*h) {
                        h.script = true;
                    }
                }
                match &cmd.herestring {
                    Some(Word { value: Some(script), .. }) => self.nested(&script.clone()),
                    Some(_) => self.out.unclear = true,
                    None => self.out.unclear |= cmd.piped && cmd.heredocs.is_empty(),
                }
            }
        }
    }

    fn nested(&mut self, script: &str) {
        scan(script, self.depth + 1, self.out);
    }

    /// `case word in pattern) … ;; esac`, after `case`.
    fn case(&mut self) {
        for wanted in [None, Some("in")] {
            self.blanks();
            if self.peek().is_none_or(|b| b";&|()<>".contains(&b)) {
                return self.unclosed();
            }
            let word = self.word();
            if wanted.is_some_and(|w| w != word.raw) {
                return self.unclosed();
            }
        }
        loop {
            self.blanks();
            let rest = self.rest();
            if rest.strip_prefix("esac").is_some_and(|after| !after.starts_with(|c: char| c.is_alphanumeric() || c == '_' || c == ')')) {
                self.i += 4;
                return;
            }
            if self.peek() == Some(b'(') {
                self.i += 1;
            }
            let mut pattern = Word::default();
            loop {
                match self.peek() {
                    None => return self.unclosed(),
                    Some(b')') => break,
                    Some(_) => self.piece(&mut pattern),
                }
            }
            self.i += 1;
            if !self.list(End::Arm) {
                self.out.unclear = true;
                return;
            }
        }
    }

    /// Skip blanks, line breaks and comments.
    fn blanks(&mut self) {
        loop {
            match self.peek() {
                Some(b' ' | b'\t' | b'\r' | b'\n') => self.i += 1,
                Some(b'#') => self.i += self.rest().find('\n').unwrap_or(self.rest().len()),
                _ => match self.continuation() {
                    Some(n) => self.i += n,
                    None => return,
                },
            }
        }
    }

    /// The rest of `[[ … ]]`, where `<`, `>`, `&&` and `(` compare.
    fn condition(&mut self) {
        loop {
            match self.peek() {
                None => return self.unclosed(),
                Some(b' ' | b'\t' | b'\r' | b'\n' | b'<' | b'>' | b'&' | b'|' | b'(' | b')' | b';') => self.i += 1,
                Some(_) => {
                    if self.word().raw == "]]" {
                        return;
                    }
                }
            }
        }
    }

    /// `((…))` from its first `(`. False, with nothing read, when it is not
    /// arithmetic but a subshell in a subshell.
    fn arithmetic(&mut self) -> bool {
        let (from, parts, unclear) = (self.i, self.out.parts.len(), self.out.unclear);
        self.i += 2;
        let mut open = 0;
        let mut skipped = Word::default();
        loop {
            match self.peek() {
                Some(b'(') => {
                    open += 1;
                    self.i += 1;
                }
                Some(b')') if open > 0 => {
                    open -= 1;
                    self.i += 1;
                }
                Some(b')') if self.at(1) == Some(b')') => {
                    self.i += 2;
                    return true;
                }
                None | Some(b')') => {
                    self.i = from;
                    self.out.parts.truncate(parts);
                    self.out.unclear = unclear;
                    return false;
                }
                Some(_) => self.piece(&mut skipped),
            }
        }
    }

    /// A redirect whose text starts at `from` (its descriptor, if any); the
    /// scanner is at its operator.
    fn redirect(&mut self, cmd: &mut Cmd, from: usize) {
        const OPERATORS: [&str; 13] = ["&>>", "&>", "<<<", "<<-", "<<", "<&", "<>", "<", ">>", ">|", ">&", ">!", ">"];
        let Some(op) = OPERATORS.into_iter().find(|op| self.rest().starts_with(op)) else { return self.unclosed() };
        self.i += op.len();
        while matches!(self.peek(), Some(b' ' | b'\t')) || self.continuation().is_some() {
            self.i += self.continuation().unwrap_or(1);
        }
        if self.peek().is_none_or(|b| b"\r\n;&|()".contains(&b)) {
            self.out.unclear = true;
            return;
        }
        let word = self.word();
        let raw = self.s[from..self.i].to_string();
        let value = word.value.as_deref().unwrap_or("");
        match op {
            "<<" | "<<-" => {
                self.out.unclear |= word.value.is_none();
                cmd.heredocs.push(self.heredocs.len());
                let plain = word.raw.contains(['\'', '"', '\\']);
                self.heredocs.push(Heredoc { delimiter: value.to_string(), plain, strip_tabs: op == "<<-", script: false });
                cmd.shown.push(raw);
            }
            "<<<" => {
                cmd.herestring = Some(word);
                cmd.shown.push(raw);
            }
            "<" | "<&" => cmd.shown.push(raw),
            ">&" if value.trim_end_matches('-').bytes().all(|b| b.is_ascii_digit()) && word.value.is_some() => {}
            _ if matches!(value, "/dev/null" | "/dev/stdout" | "/dev/stderr") => {}
            _ => cmd.writes.push(raw),
        }
        if cmd.words.is_empty() {
            // Before the command, an input redirect is not shown.
            cmd.shown.clear();
            if cmd.writes.len() == 1 {
                cmd.start = from;
            }
        }
        cmd.end = self.i;
    }

    /// The bodies of the heredocs this line opened, from the next line on.
    fn bodies(&mut self) {
        for h in std::mem::take(&mut self.heredocs) {
            let from = self.i;
            let mut to = self.s.len();
            while self.i < self.s.len() {
                let line_at = self.i;
                let text = self.s;
                let line = text[line_at..].split('\n').next().unwrap_or("");
                self.i = (self.i + line.len() + 1).min(self.s.len());
                let line = line.trim_end_matches('\r');
                if (if h.strip_tabs { line.trim_start_matches('\t') } else { line }) == h.delimiter {
                    to = line_at;
                    break;
                }
            }
            let body = &self.s[from..to];
            if h.script {
                scan(body, self.depth + 1, self.out);
            } else if !h.plain {
                // Text, but its `$(…)` runs.
                let mut s = Scan { s: body, i: 0, depth: self.depth + 1, heredocs: vec![], out: self.out };
                let mut text = Word::default();
                while let Some(b) = s.peek() {
                    match b {
                        b'$' => s.dollar(&mut text, true),
                        b'`' => s.backtick(&mut text),
                        b'\\' => s.escaped(&mut text),
                        _ => s.plain(&mut text),
                    }
                }
            }
        }
    }

    /// A word, up to an unquoted blank or operator.
    fn word(&mut self) -> Word {
        let mut w = Word { value: Some(String::new()), raw: String::new() };
        while let Some(c) = self.peek() {
            match c {
                b' ' | b'\t' | b'\r' | b'\n' | b';' | b'&' | b'|' | b')' => break,
                b'<' | b'>' if self.at(1) == Some(b'(') => {
                    let from = self.i;
                    self.i += 2;
                    self.substituted(&mut w, from);
                }
                b'<' | b'>' => break,
                // An array's values, or a pattern such as `*.@(a|b)`.
                b'(' if w.raw.ends_with(['=', '?', '*', '+', '@', '!']) => {
                    let from = self.i;
                    self.i += 1;
                    let mut open = 1;
                    let mut inside = Word::default();
                    while open > 0 {
                        match self.peek() {
                            None => {
                                self.unclosed();
                                break;
                            }
                            Some(b @ (b'(' | b')')) => {
                                open += if b == b'(' { 1 } else { -1 };
                                self.i += 1;
                            }
                            Some(_) => self.piece(&mut inside),
                        }
                    }
                    w.raw.push_str(&self.s[from..self.i]);
                    w.value = None;
                }
                b'(' => break,
                _ => self.piece(&mut w),
            }
        }
        w
    }

    /// One quoted run, expansion, escape or character.
    fn piece(&mut self, w: &mut Word) {
        match self.peek() {
            Some(b'\'') => match self.s[self.i + 1..].find('\'') {
                Some(n) => {
                    let (s, from) = (self.s, self.i);
                    self.i += n + 2;
                    w.push(&s[from..self.i], &s[from + 1..self.i - 1]);
                }
                None => self.unclosed(),
            },
            Some(b'"') => self.double_quoted(w),
            Some(b'$') => self.dollar(w, false),
            Some(b'`') => self.backtick(w),
            Some(b'\\') => self.escaped(w),
            _ => self.plain(w),
        }
    }

    fn plain(&mut self, w: &mut Word) {
        let s = self.s;
        let Some(c) = s[self.i..].chars().next() else { return };
        let c = &s[self.i..self.i + c.len_utf8()];
        self.i += c.len();
        w.push(c, c);
    }

    fn escaped(&mut self, w: &mut Word) {
        if let Some(n) = self.continuation() {
            self.i += n;
            return;
        }
        self.i += 1;
        w.raw.push('\\');
        self.plain(w);
    }

    fn double_quoted(&mut self, w: &mut Word) {
        self.i += 1;
        w.raw.push('"');
        loop {
            match self.peek() {
                None => return self.unclosed(),
                Some(b'"') => {
                    self.i += 1;
                    return w.raw.push('"');
                }
                Some(b'$') => self.dollar(w, true),
                Some(b'`') => self.backtick(w),
                Some(b'\\') if self.at(1).is_none_or(|n| b"$`\"\\\r\n".contains(&n)) => self.escaped(w),
                Some(_) => self.plain(w),
            }
        }
    }

    /// A list up to `)`, written from `from`, whose output is part of `w`.
    fn substituted(&mut self, w: &mut Word, from: usize) {
        if !self.list(End::Paren) {
            self.unclosed();
        }
        w.raw.push_str(&self.s[from..self.i]);
        w.value = None;
    }

    fn dollar(&mut self, w: &mut Word, quoted: bool) {
        let from = self.i;
        self.i += 1;
        match self.peek() {
            Some(b'(') => {
                if self.at(1) == Some(b'(') && self.arithmetic() {
                    w.raw.push_str(&self.s[from..self.i]);
                    w.value = None;
                    return;
                }
                self.i += 1;
                self.substituted(w, from);
            }
            Some(b'{') => {
                self.i += 1;
                let mut inside = Word::default();
                loop {
                    match self.peek() {
                        None => {
                            self.unclosed();
                            break;
                        }
                        Some(b'}') => {
                            self.i += 1;
                            break;
                        }
                        Some(b'\'') if quoted => self.plain(&mut inside),
                        Some(_) => self.piece(&mut inside),
                    }
                }
                w.raw.push_str(&self.s[from..self.i]);
                w.value = None;
            }
            Some(b'\'') if !quoted => {
                // `$'…'`, where `\'` is a quote.
                self.i += 1;
                loop {
                    match self.peek() {
                        None => {
                            self.unclosed();
                            break;
                        }
                        Some(b'\'') => {
                            self.i += 1;
                            break;
                        }
                        Some(b) => {
                            self.i += if b == b'\\' { 1 } else { 0 };
                            self.plain(&mut Word::default());
                        }
                    }
                }
                let raw = &self.s[from..self.i];
                w.raw.push_str(raw);
                match (&mut w.value, raw.contains('\\')) {
                    (Some(v), false) => v.push_str(raw.trim_start_matches("$'").trim_end_matches('\'')),
                    (v, _) => *v = None,
                }
            }
            Some(b'"') if !quoted => self.double_quoted(w),
            Some(c) if c == b'_' || c.is_ascii_alphanumeric() || b"@*#?$!-".contains(&c) => {
                let name = self.rest().bytes().take_while(|b| *b == b'_' || b.is_ascii_alphanumeric()).count();
                self.i += name.max(1);
                w.raw.push_str(&self.s[from..self.i]);
                w.value = None;
            }
            _ => w.push("$", "$"),
        }
    }

    fn backtick(&mut self, w: &mut Word) {
        let from = self.i;
        self.i += 1;
        let mut script = String::new();
        loop {
            match self.peek() {
                None => {
                    self.unclosed();
                    break;
                }
                Some(b'`') => {
                    self.i += 1;
                    break;
                }
                Some(b) => {
                    if b == b'\\' && self.at(1).is_some_and(|n| b"`\\$".contains(&n)) {
                        self.i += 1;
                    }
                    let mut c = Word::default();
                    self.plain(&mut c);
                    script.push_str(&c.raw);
                }
            }
        }
        self.nested(&script);
        w.raw.push_str(&self.s[from..self.i]);
        w.value = None;
    }
}

#[cfg(test)]
mod tests;
