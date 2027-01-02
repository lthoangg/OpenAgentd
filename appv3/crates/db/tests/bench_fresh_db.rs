//! Benchmark: what a test pays to open a fresh database.
//!
//! Ignored by default. Prints the median of BENCH_RUNS (default 20)
//! `create_pool` calls for a file-backed database in a temp dir and for
//! `:memory:`, so test-setup costs can be compared against suite wall time.
//!
//!   cargo test --release -p appv3-db --test bench_fresh_db -- --ignored --nocapture

use std::time::Instant;

use appv3_db::create_pool;

fn env_num(name: &str, default: usize) -> usize {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

#[tokio::test]
#[ignore = "benchmark; run with --ignored --nocapture"]
async fn bench_fresh_db() {
    let runs = env_num("BENCH_RUNS", 20);
    let dir = tempfile::tempdir().unwrap();
    // Warm both paths first: statement cache, page cache, allocator.
    {
        let pool = create_pool(dir.path().join("warm.db")).await.unwrap();
        pool.close().await;
        let pool = create_pool(":memory:").await.unwrap();
        pool.close().await;
    }
    let mut file_times: Vec<f64> = Vec::with_capacity(runs);
    for n in 0..runs {
        let start = Instant::now();
        let pool = create_pool(dir.path().join(format!("bench-{n}.db"))).await.unwrap();
        pool.close().await;
        file_times.push(start.elapsed().as_secs_f64() * 1e3);
    }
    let mut mem_times: Vec<f64> = Vec::with_capacity(runs);
    for _ in 0..runs {
        let start = Instant::now();
        let pool = create_pool(":memory:").await.unwrap();
        pool.close().await;
        mem_times.push(start.elapsed().as_secs_f64() * 1e3);
    }
    let median = |mut v: Vec<f64>| {
        v.sort_by(|a, b| a.partial_cmp(b).unwrap());
        v[v.len() / 2]
    };
    println!("\nfresh create_pool — median of {runs} runs:\n  file:   {:.2} ms\n  memory: {:.2} ms\n", median(file_times), median(mem_times));
}
