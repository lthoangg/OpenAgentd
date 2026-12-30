//! The line ending each line of a file has, kept beside its text while hunks
//! replace lines: a file can mix `\n`, `\r\n` and a lone `\r`, and a line no
//! hunk touches keeps its own.

pub(super) struct Endings {
    /// One per line. The last line's is what it gets if a line follows it.
    of: Vec<&'static str>,
    /// Whether the file ends with a line ending (an empty file counts).
    trailing: bool,
}

impl Endings {
    /// The lines of `content`, without their endings, and the endings.
    pub(super) fn split(content: &str) -> (Vec<String>, Endings) {
        let (mut lines, mut of) = (vec![], vec![]);
        let mut rest = content;
        while let Some(at) = rest.find(['\r', '\n']) {
            let end = match &rest[at..] {
                r if r.starts_with("\r\n") => "\r\n",
                r if r.starts_with('\r') => "\r",
                _ => "\n",
            };
            lines.push(rest[..at].to_string());
            of.push(end);
            rest = &rest[at + end.len()..];
        }
        let trailing = rest.is_empty();
        if !trailing {
            lines.push(rest.to_string());
            of.push(of.last().copied().unwrap_or("\n"));
        }
        (lines, Endings { of, trailing })
    }

    /// `n` new lines replace the lines `start..end`. `kept` pairs a replaced
    /// line with the new line it became, both counted from `start`, in order.
    /// Any other new line ends like the line it stands in for, else like the
    /// line above it, else like the one below.
    pub(super) fn splice(&mut self, start: usize, end: usize, kept: &[(usize, usize)], n: usize) {
        let mut new = Vec::with_capacity(n);
        let mut from = start;
        for (old_at, new_at) in kept.iter().map(|(o, n)| (start + o, *n)).chain([(end, n)]) {
            while new.len() < new_at.min(n) {
                let above = new.last().or_else(|| start.checked_sub(1).and_then(|i| self.of.get(i)));
                let ending = if from < old_at { Some(&self.of[from]) } else { above.or_else(|| self.of.get(old_at)) };
                new.push(ending.copied().unwrap_or("\n"));
                from += 1;
            }
            if new.len() < n && old_at < end {
                new.push(self.of[old_at]);
            }
            from = old_at + 1;
        }
        self.of.splice(start..end, new);
    }

    pub(super) fn join(&self, lines: &[String]) -> String {
        let mut out = String::new();
        for (i, (line, ending)) in lines.iter().zip(&self.of).enumerate() {
            out.push_str(line);
            if self.trailing || i + 1 < lines.len() {
                out.push_str(ending);
            }
        }
        out
    }
}
