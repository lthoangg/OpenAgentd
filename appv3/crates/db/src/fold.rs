//! Case- and accent-insensitive matching for session search.
//!
//! SQLite's `LIKE` ignores case for ASCII only and matches bytes, so a
//! Vietnamese search — "tieng viet", "TIẾNG", the NFD form of "tiếng Việt" —
//! finds nothing. [`fold_contains`] answers whether one text contains
//! another after [fold]; the session queries use it as the SQL function
//! `fold_contains(needle, text)`, which [`crate::pool`] registers on every
//! connection as it opens.
//!
//! [fold]'s rules: Unicode NFD, drop combining marks, `đ` and `Đ` to `d`,
//! a final `ς` to `σ`, lowercase. The web mirrors them in
//! `web/src/lib/text/fold-text.ts`; keep the two in step.

use sqlx::sqlite::SqliteConnection;
use std::cell::RefCell;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

/// Fold `s` the way session search matches: NFD, drop combining marks,
/// `đ` and `Đ` to `d`, lowercase. "Tiếng Việt" and its NFD form both fold
/// to "tieng viet".
pub fn fold(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        fold_into(&mut out, c);
    }
    out
}

fn fold_into(out: &mut String, c: char) {
    // Most characters of a Vietnamese text are ASCII: they need no
    // decomposition and no full lowercase mapping, which is what makes a
    // fold of 50,000 messages affordable.
    if c.is_ascii() {
        out.push(c.to_ascii_lowercase());
        return;
    }
    for f in c.nfd().filter(|c| !is_combining_mark(*c)) {
        if f.is_ascii() {
            out.push(f.to_ascii_lowercase());
            continue;
        }
        for l in f.to_lowercase() {
            out.push(match l {
                'đ' => 'd',
                'ς' => 'σ',
                other => other,
            });
        }
    }
}

/// Whether `text` contains `needle` after [fold]. An empty needle is
/// contained in everything.
///
/// An all-ASCII pair takes a fast path — no folding, ASCII-only case —
/// because [`crate::search_sessions`] scans every message's content with
/// it. Otherwise both sides fold and the folded needle is searched for,
/// through per-thread buffers a search reuses: the same needle folds once
/// per query and each row's text folds into the same string, so a scan of
/// 50,000 messages allocates nothing per row after the first.
pub fn fold_contains(needle: &str, text: &str) -> bool {
    if needle.is_empty() {
        return true;
    }
    if text.is_ascii() && needle.is_ascii() {
        return ascii_find(text, needle).is_some();
    }
    FOLD_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if cache.needle != needle {
            cache.needle.clear();
            cache.needle.push_str(needle);
            cache.folded_needle.clear();
            for c in needle.chars() {
                fold_into(&mut cache.folded_needle, c);
            }
        }
        cache.folded_text.clear();
        for c in text.chars() {
            fold_into(&mut cache.folded_text, c);
        }
        cache.folded_text.find(&cache.folded_needle).is_some()
    })
}

thread_local! {
    /// The buffers [`fold_contains`] reuses across the rows of one search.
    /// A search calls it with the same needle on every row, so the folded
    /// needle and the folded text are built once per change, in place.
    static FOLD_CACHE: RefCell<FoldCache> = const { RefCell::new(FoldCache::new()) };
}

struct FoldCache {
    needle: String,
    folded_needle: String,
    folded_text: String,
}

impl FoldCache {
    const fn new() -> Self {
        Self { needle: String::new(), folded_needle: String::new(), folded_text: String::new() }
    }
}

/// The byte offset of the first ASCII-case-insensitive occurrence.
fn ascii_find(text: &str, needle: &str) -> Option<usize> {
    text.as_bytes().windows(needle.len()).position(|w| w.eq_ignore_ascii_case(needle.as_bytes()))
}

/// The byte offset in `text` where [fold_contains] would start matching
/// `needle`, or `None` when it does not. Folding changes byte lengths, so
/// the answer is the character whose folded form starts the match.
pub fn fold_find(text: &str, needle: &str) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    if text.is_ascii() && needle.is_ascii() {
        return ascii_find(text, needle);
    }
    let folded_needle = fold(needle);
    let mut folded = String::with_capacity(text.len());
    // (folded length before the character, the character's byte offset).
    let mut spans: Vec<(usize, usize)> = Vec::with_capacity(text.chars().count());
    for (offset, c) in text.char_indices() {
        spans.push((folded.len(), offset));
        fold_into(&mut folded, c);
    }
    let at = folded.find(&folded_needle)?;
    spans.iter().rev().find(|(start, _)| *start <= at).map(|(_, offset)| *offset)
}

/// Register `fold_contains(needle, text)` on one connection.
pub async fn register(connection: &mut SqliteConnection) -> sqlx::Result<()> {
    let mut handle = connection.lock_handle().await?;
    // SAFETY: `handle` locks the database handle out from the worker
    // thread, so no other call touches it while the function is registered;
    // the function pointer is a Rust `unsafe extern "C" fn` with SQLite's
    // documented scalar-function signature, and the trailing destructors
    // are `None` (the function owns nothing).
    #[allow(unsafe_code)]
    let rc = unsafe {
        libsqlite3_sys::sqlite3_create_function_v2(
            handle.as_raw_handle().as_ptr(),
            c"fold_contains".as_ptr().cast(),
            2,
            libsqlite3_sys::SQLITE_UTF8 | libsqlite3_sys::SQLITE_DETERMINISTIC,
            std::ptr::null_mut(),
            Some(fold_contains_sqlite),
            None,
            None,
            None,
        )
    };
    if rc != libsqlite3_sys::SQLITE_OK {
        return Err(sqlx::Error::Protocol(format!("fold_contains registration failed (rc {rc})")));
    }
    Ok(())
}

/// `fold_contains(needle, text)` as SQLite calls it. NULL arguments and
/// invalid UTF-8 answer 0, like a non-match. A panic never crosses the C
/// boundary — SQLite would unwind through its own frames — so the body
/// runs under a guard that answers 0 if anything goes wrong.
#[allow(unsafe_code)]
unsafe extern "C" fn fold_contains_sqlite(result: *mut libsqlite3_sys::sqlite3_context, argc: std::os::raw::c_int, argv: *mut *mut libsqlite3_sys::sqlite3_value) {
    // SAFETY: `argv` holds `argc` argument pointers SQLite owns for this
    // call; each is read once through [`value_text`], which borrows the
    // value's text only until the next call on it. The guard keeps a panic
    // from unwinding into SQLite's frames.
    let found = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
        if argc != 2 || argv.is_null() || result.is_null() {
            return false;
        }
        match (value_text(*argv), value_text(*argv.add(1))) {
            (Some(needle), Some(text)) => fold_contains(needle, text),
            _ => false,
        }
    }));
    // SAFETY: `result` is the result pointer SQLite passed for this call
    // and is valid until the function returns.
    unsafe {
        libsqlite3_sys::sqlite3_result_int(result, i32::from(found.unwrap_or(false)));
    }
}

/// One argument's text. NULL answers `None`; so does invalid UTF-8 — a
/// search term that is not text matches nothing.
///
/// SAFETY: `v` is one of the function's arguments, valid for this call;
/// `sqlite3_value_text` and `sqlite3_value_bytes` borrow it, and the slice
/// they describe lives as long as the value does.
#[allow(unsafe_code)]
unsafe fn value_text<'a>(v: *mut libsqlite3_sys::sqlite3_value) -> Option<&'a str> {
    // SAFETY: see above.
    unsafe {
        let ptr = libsqlite3_sys::sqlite3_value_text(v);
        if ptr.is_null() {
            return None;
        }
        let len = usize::try_from(libsqlite3_sys::sqlite3_value_bytes(v)).ok()?;
        std::str::from_utf8(std::slice::from_raw_parts(ptr, len)).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The fold drops accents and case and maps đ/Đ to d, whichever form
    /// the text arrives in.
    #[test]
    fn fold_drops_accents_case_and_the_stroked_d() {
        assert_eq!(fold("Tiếng Việt"), "tieng viet");
        assert_eq!(fold("TIẾNG VIỆT"), "tieng viet");
        assert_eq!(fold("tiếng".nfd().collect::<String>().as_str()), "tieng", "NFD input");
        assert_eq!(fold("ĐỒNG"), "dong");
        assert_eq!(fold("đồng"), "dong");
        assert_eq!(fold("plain ASCII"), "plain ascii");
        assert_eq!(fold("ΟΔΟΣ"), fold("οδος"), "a final sigma");
        assert_eq!(fold("οδός"), "οδοσ");
    }

    /// A folded needle is found in the folded text, whichever normal form
    /// each side arrives in.
    #[test]
    fn fold_contains_matches_accent_and_case_forms() {
        let nfc = "Tiếng Việt";
        let nfd = nfc.nfd().collect::<String>();
        assert!(fold_contains("tieng viet", nfc));
        assert!(fold_contains(nfc, nfd.as_str()), "NFC query, NFD stored");
        assert!(fold_contains(nfd.as_str(), nfc), "NFD query, NFC stored");
        assert!(fold_contains("TIẾNG", "tiếng"));
        assert!(fold_contains("dong", "ĐỒNG"));
        assert!(!fold_contains("tieng", "tieing"));
        assert!(fold_contains("", "anything"));
        assert!(!fold_contains("zzz", "a zzy text"));
    }

    /// The fast path and the folding path agree on an ASCII pair.
    #[test]
    fn the_ascii_fast_path_agrees_with_folding() {
        for (text, needle) in [("Hello World", "lo wo"), ("Hello World", "LO WORLD"), ("Hello World", "hello"), ("MiXeD", "ixed"), ("aaa", "aa"), ("abc", "cd")] {
            assert_eq!(fold_contains(needle, text), fold(text).contains(&fold(needle)), "{needle:?} in {text:?}");
        }
    }

    /// The offset points at the character the match starts on, in the
    /// original text, whichever form it is written in.
    #[test]
    fn fold_find_points_at_the_match_in_the_original() {
        let text = "Xin chào TIẾNG VIỆT nam";
        let at = fold_find(text, "tieng viet").unwrap();
        assert_eq!(&text[at..], "TIẾNG VIỆT nam");
        let nfd_text = "chào tiếng".nfd().collect::<String>();
        let at = fold_find(&nfd_text, "TIENG").unwrap();
        assert!(nfd_text[at..].starts_with('t'));
        assert_eq!(fold_find("abc", "B"), Some(1));
        assert_eq!(fold_find("abc", "x"), None);
        assert_eq!(fold_find("abc", ""), Some(0));
    }
}
