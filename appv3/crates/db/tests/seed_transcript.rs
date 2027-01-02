//! Seeds long chats for the transcript benchmark (`scripts/perf/run-transcript.sh`)
//! and the `long-transcript` drive journey. Ignored by default:
//!
//!   OAD_SEED_DB=<db> OAD_SEED_WS=<folder> OAD_SEED_SHAPE=chat OAD_SEED_TURNS=2000 \
//!   OAD_SEED_TITLE="Long chat" OAD_SEED_MARK=<word> \
//!     cargo test -p appv3-db --test seed_transcript -- --ignored --nocapture
//!
//! It writes through the public queries into a database a server may have
//! open (WAL), and prints `SEEDED id=<session id>`.
//!
//! Shapes:
//! - `chat`: OAD_SEED_TURNS prompts, each answered with a Markdown section;
//!   every other answer runs one shell call (40 output lines) first, so the
//!   simple transcript shows a fold for it. The first prompt holds
//!   `First turn <mark>`, the last answer `Final turn <mark>`.
//! - `huge`: one prompt answered by OAD_SEED_TURNS shell calls and a final
//!   answer, all one turn.
//! - `media`: like `chat` without the shell calls; every other answer shows
//!   an image (`shots/<i>.png`), and every sixth a video (`shots/<i>.webm`),
//!   which the caller puts in the workspace folder.
//! - `mixed`: answers of very different heights in turn: one line, long
//!   prose, a wide table, a section, an image (`shots/<i>.png`).

use appv3_db::create_pool;
use appv3_db::queries::*;
use serde_json::json;

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("set {name}"))
}

fn section(name: &str) -> String {
    [
        &format!("{name}: what changed in the billing module."),
        "",
        "- rounding happens once, at the invoice level",
        "- tax lines keep **four** decimals until the total",
        "",
        "```rust",
        "fn round_invoice(x: f64) -> f64 {",
        "    (x * 100.0).round() / 100.0",
        "}",
        "```",
        "",
        "| line | before | after |",
        "|---|---|---|",
        "| tax | 1.2345 | 1.23 |",
        "",
        "The remaining edge cases are covered by the tests above.",
    ]
    .join("\n")
}

async fn shell_step(conn: &mut sqlx::SqliteConnection, sid: &str, id: &str, label: &str) {
    let command = format!("cargo test billing::{label}");
    let calls = json!([{"id": id, "type": "function", "function": {"name": "shell", "arguments": json!({"command": command, "description": format!("Run the {label} tests")}).to_string()}}]);
    save_message_id(conn, sid, NewMessage { tool_calls: Some(calls), ..NewMessage::assistant(None) }).await.unwrap();
    let output: String = (1..=40).map(|n| format!("line {n} of {label}: test billing::rounding_{n} ... ok\n")).collect();
    save_message_id(conn, sid, NewMessage::tool(id, "shell", output)).await.unwrap();
}

#[test]
#[ignore]
fn seed_transcript() {
    let db = env("OAD_SEED_DB");
    let ws = env("OAD_SEED_WS");
    let shape = std::env::var("OAD_SEED_SHAPE").unwrap_or_else(|_| "chat".into());
    let turns: usize = std::env::var("OAD_SEED_TURNS").ok().and_then(|v| v.parse().ok()).unwrap_or(2000);
    let title = std::env::var("OAD_SEED_TITLE").unwrap_or_else(|_| format!("Long {shape}"));
    let mark = std::env::var("OAD_SEED_MARK").unwrap_or_else(|_| "zebra-quartz-marker".into());
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let pool = create_pool(&db).await.unwrap();
        let session = create_session(&pool, NewSession { workspace: ws, title: Some(title), ..Default::default() }).await.unwrap();
        let sid = session.id.clone();
        let mut conn = pool.acquire().await.unwrap();
        // One transaction per hundred turns: fast, and a server reading the
        // database is never locked out for long.
        let mut tx = sqlx::Connection::begin(&mut *conn).await.unwrap();
        match shape.as_str() {
            "chat" => {
                for i in 0..turns {
                    let prompt = if i == 0 { format!("First turn {mark}: refactor billing") } else { format!("Turn {i}: go on with the billing refactor") };
                    save_message_id(&mut tx, &sid, NewMessage::user(prompt)).await.unwrap();
                    if i % 2 == 1 {
                        shell_step(&mut tx, &sid, &format!("call-{i}"), &format!("step_{i}")).await;
                    }
                    let answer = if i == turns - 1 { format!("Final turn {mark}\n\n{}", section("Final")) } else { section(&format!("Step {i}")) };
                    save_message_id(&mut tx, &sid, NewMessage::assistant(Some(answer))).await.unwrap();
                    if i % 100 == 99 {
                        tx.commit().await.unwrap();
                        tx = sqlx::Connection::begin(&mut *conn).await.unwrap();
                    }
                }
            }
            "media" => {
                for i in 0..turns {
                    let prompt = if i == 0 { format!("First turn {mark}: show the screens") } else { format!("Turn {i}: show the next screen") };
                    save_message_id(&mut tx, &sid, NewMessage::user(prompt)).await.unwrap();
                    let shown = match i % 6 {
                        0 => format!("![Clip {i}](shots/{i}.webm)\n\n"),
                        2 | 4 => format!("![Screen {i}](shots/{i}.png)\n\n"),
                        _ => String::new(),
                    };
                    let name = if i == turns - 1 { format!("Final turn {mark}") } else { format!("Step {i}") };
                    save_message_id(&mut tx, &sid, NewMessage::assistant(Some(format!("{shown}{}", section(&name))))).await.unwrap();
                }
            }
            "mixed" => {
                for i in 0..turns {
                    let prompt = if i == 0 { format!("First turn {mark}: go through it all") } else { format!("Turn {i}: and then?") };
                    save_message_id(&mut tx, &sid, NewMessage::user(prompt)).await.unwrap();
                    let answer = match i % 5 {
                        _ if i == turns - 1 => format!("Final turn {mark}\n\n{}", section("Final")),
                        0 => format!("Step {i}: done."),
                        1 => vec![format!("Step {i}. {}", "The billing module rounds once, at the invoice, and keeps four decimals before that. ".repeat(8)); 14].join("\n\n"),
                        2 => format!(
                            "Step {i}\n\n| file | owner | before | after | status | note |\n|---|---|---|---|---|---|\n{}",
                            "| billing/rounding.rs | payments | 1.2345 | 1.23 | open | keeps four decimals until the total |\n".repeat(18)
                        ),
                        3 => section(&format!("Step {i}")),
                        _ => format!("![Screen {i}](shots/{i}.png)\n\nStep {i}"),
                    };
                    save_message_id(&mut tx, &sid, NewMessage::assistant(Some(answer))).await.unwrap();
                }
            }
            "huge" => {
                save_message_id(&mut tx, &sid, NewMessage::user(format!("First turn {mark}: check every billing case"))).await.unwrap();
                for i in 0..turns {
                    shell_step(&mut tx, &sid, &format!("call-{i}"), &format!("case_{i}")).await;
                    if i % 100 == 99 {
                        tx.commit().await.unwrap();
                        tx = sqlx::Connection::begin(&mut *conn).await.unwrap();
                    }
                }
                save_message_id(&mut tx, &sid, NewMessage::assistant(Some(format!("Final turn {mark}\n\n{}", section("Final"))))).await.unwrap();
            }
            other => panic!("OAD_SEED_SHAPE must be chat, huge, media or mixed, not {other}"),
        }
        tx.commit().await.unwrap();
        println!("SEEDED id={}", appv3_db::codec::api_uuid(&sid));
    });
}
