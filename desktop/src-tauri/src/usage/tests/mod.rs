use super::*;

// The popup says an allowance's tokens left; the summary used to drop them.
#[test]
fn an_allowance_reaches_the_popup_with_its_tokens_and_days() {
    let limit = serde_json::json!({
        "limit_name": "Free month",
        "primary": {"used_percent": 38.0, "window_minutes": null, "resets_at": null},
        "tokens": {"total": 100_000_000, "used": 38_000_000, "left": 62_000_000},
        "days": 30,
    });
    let read: UsageLimit = serde_json::from_value(limit).unwrap();
    let sent = serde_json::to_value(&read).unwrap();
    assert_eq!(sent["tokens"]["left"], 62_000_000);
    assert_eq!(sent["days"], 30);
}

// The popup used to answer with nothing (and sit on its placeholders)
// when it asked while the background poll was fetching.
#[tokio::test]
async fn a_second_caller_waits_for_the_fetch_that_is_running() {
    let fetches = std::sync::Arc::new(InflightFetches::default());
    let server = ServerId::Bundled;
    let FetchTurn::Mine(guard) = fetches.claim(&server, false) else { panic!("the first caller fetches") };
    let FetchTurn::Running(running) = fetches.claim(&server, false) else { panic!("the second finds a fetch running") };
    let mut ended = Box::pin(running.ended());
    let still_running = tokio::select! {
        biased;
        _ = &mut ended => false,
        _ = std::future::ready(()) => true,
    };
    assert!(still_running, "the wait ended while the fetch was still running");

    drop(guard);
    ended.await;
    assert!(matches!(fetches.claim(&server, false), FetchTurn::Mine(_)), "the server is free again");
}

// Refresh used to wait for a background fetch that may have answered
// from the backend's cache, and then show that.
#[test]
fn a_refresh_is_not_answered_by_a_fetch_that_may_read_the_cache() {
    let fetches = std::sync::Arc::new(InflightFetches::default());
    let server = ServerId::Bundled;
    let covers = |forced: bool, wanted: bool| {
        let _fetching = fetches.claim(&server, forced);
        let FetchTurn::Running(running) = fetches.claim(&server, wanted) else { panic!("a fetch is running") };
        running.covers(wanted)
    };
    assert!(!covers(false, true), "a background fetch is not a refresh");
    assert!(covers(true, true), "another refresh is");
    assert!(covers(false, false));
    assert!(covers(true, false));
}

#[test]
fn a_fetch_on_one_server_does_not_hold_up_another() {
    let fetches = std::sync::Arc::new(InflightFetches::default());
    let _studio = fetches.claim(&ServerId::External("http://studio:4082".into()), false);
    assert!(matches!(fetches.claim(&ServerId::Bundled, false), FetchTurn::Mine(_)));
}

fn body(items: Vec<UsageSummaryItem>, checked_at: i64) -> UsageSummaryBody {
    UsageSummaryBody { items, checked_at }
}

#[test]
fn a_snapshot_from_another_server_is_never_read_as_this_ones() {
    let remote = ServerId::External("http://192.168.1.30:4082".into());
    let mut cache = UsageCache::default();
    cache.record(&remote, body(vec![item_ok("codex", "Codex", 40.0, None)], 100));

    assert_eq!(cache.reading(&ServerId::Bundled), (None, None));
    assert_eq!(cache.reading(&remote).0.map(|b| b.checked_at), Some(100));
}

#[test]
fn a_removed_server_leaves_no_reading_behind() {
    let remote = ServerId::External("http://192.168.1.30:4082".into());
    let mut cache = UsageCache::default();
    cache.record(&remote, body(vec![item_ok("codex", "Codex", 95.0, None)], 100));
    cache.record(&ServerId::Bundled, body(vec![], 200));
    cache.record_failure(&remote, "timeout".into());

    cache.forget(&remote);
    assert_eq!(cache.reading(&remote), (None, None));
    assert_eq!(cache.reading(&ServerId::Bundled).0.map(|b| b.checked_at), Some(200));
    // Added again and still critical: that is news once more.
    assert_eq!(cache.record(&remote, body(vec![item_ok("codex", "Codex", 95.0, None)], 300)), ["codex"]);
}

#[test]
fn a_failed_fetch_keeps_the_last_numbers_and_says_why() {
    let remote = ServerId::External("http://192.168.1.30:4082".into());
    let mut cache = UsageCache::default();
    cache.record_failure(&remote, "operation timed out".into());
    assert_eq!(cache.reading(&remote), (None, Some("operation timed out".into())));

    cache.record(&remote, body(vec![], 100));
    cache.record_failure(&remote, "operation timed out".into());
    let (snapshot, error) = cache.reading(&remote);
    assert_eq!(snapshot.map(|b| b.checked_at), Some(100));
    assert_eq!(error.as_deref(), Some("operation timed out"));

    cache.record(&remote, body(vec![], 200));
    assert_eq!(cache.reading(&remote).1, None, "a good fetch clears the error");
}

// Switching windows between a server at 95% and one at 20% used to
// re-arm the alert on every switch, so it fired again each time.
#[test]
fn usage_alerts_are_deduplicated_per_server() {
    let hot = ServerId::External("http://192.168.1.30:4082".into());
    let mut cache = UsageCache::default();
    let critical = || body(vec![item_ok("example", "Example", 95.0, None)], 1);
    let calm = || body(vec![item_ok("example", "Example", 20.0, None)], 1);

    assert_eq!(cache.record(&hot, critical()), ["example"]);
    assert!(cache.record(&ServerId::Bundled, calm()).is_empty());
    assert!(cache.record(&hot, critical()).is_empty(), "already told about this server's Example");
    assert!(cache.record(&ServerId::Bundled, calm()).is_empty());

    assert!(cache.record(&hot, calm()).is_empty());
    assert_eq!(cache.record(&hot, critical()), ["example"], "re-armed after its own quota reset");
}

#[test]
fn native_client_uses_platform_certificate_roots() {
    let manifest = std::fs::read_to_string(format!(
        "{}/Cargo.toml",
        env!("CARGO_MANIFEST_DIR")
    ))
    .expect("read Cargo manifest");

    assert!(
        manifest.contains("rustls-tls-native-roots"),
        "external health checks must trust certificates installed in the platform trust store"
    );
}

fn item_ok(provider: &str, label: &str, used_percent: f64, resets_at: Option<i64>) -> UsageSummaryItem {
    UsageSummaryItem {
        provider: provider.to_string(),
        label: label.to_string(),
        status: "ok".to_string(),
        stale: false,
        retry_at: None,
        retry_after: None,
        account: None,
        usage: Some(UsageResponse {
            provider: provider.to_string(),
            updated_at: None,
            limits: vec![UsageLimit {
                limit_name: None,
                primary: Some(UsageWindow {
                    used_percent,
                    window_minutes: Some(60),
                    resets_at,
                }),
                secondary: None,
                credits: None,
                spend: None,
                plan_type: None,
                rate_limit_reached_type: None,
                period_start_at: None,
                period_end_at: None,
                tokens: None,
                days: None,
            }],
        }),
    }
}

#[test]
fn format_reset_in_covers_minutes_hours_days() {
    assert_eq!(format_reset_in(1_000, 1_030), "resetting");
    assert_eq!(format_reset_in(1_090, 1_000), "resets 1m");
    assert_eq!(format_reset_in(1_000 + 3600, 1_000), "resets 1h");
    assert_eq!(format_reset_in(1_000 + 3600 + 600, 1_000), "resets 1h 10m");
    assert_eq!(format_reset_in(1_000 + 86400 * 2, 1_000), "resets 2d");
}

#[test]
fn glyph_thresholds_match_the_web_usage_panel() {
    assert_eq!(status_glyph(95.0, None), "\u{1F534}");
    assert_eq!(status_glyph(70.0, None), "\u{1F7E0}");
    assert_eq!(status_glyph(69.9, None), "\u{1F7E2}");
    // With the window known, the pace decides: 76% is fine when 80% has gone.
    assert_eq!(status_glyph(76.0, Some(80.0)), "\u{1F7E2}");
    assert_eq!(status_glyph(50.0, Some(39.0)), "\u{1F7E0}");
    assert_eq!(status_glyph(95.0, Some(99.0)), "\u{1F534}");
}

#[test]
fn render_bar_fills_proportionally_and_clamps() {
    assert_eq!(render_bar(0.0), "\u{2591}".repeat(BAR_WIDTH));
    assert_eq!(render_bar(100.0), "\u{2588}".repeat(BAR_WIDTH));
    // 42% of 10 segments rounds to 4 filled, 6 empty.
    assert_eq!(render_bar(42.0), format!("{}{}", "\u{2588}".repeat(4), "\u{2591}".repeat(6)));
    // Out-of-range inputs (defensive: upstream already clamps
    // used_percent, but the renderer must never panic/overflow).
    assert_eq!(render_bar(-10.0), "\u{2591}".repeat(BAR_WIDTH));
    assert_eq!(render_bar(150.0), "\u{2588}".repeat(BAR_WIDTH));
}

#[test]
fn format_window_suffix_includes_the_bar_between_percent_and_reset() {
    let limit = UsageLimit {
        limit_name: None,
        primary: Some(UsageWindow {
            used_percent: 50.0,
            window_minutes: Some(60),
            resets_at: Some(2_000),
        }),
        secondary: None,
        credits: None,
        spend: None,
        plan_type: None,
        rate_limit_reached_type: None,
        period_start_at: None,
        period_end_at: None,
        tokens: None,
        days: None,
    };
    let (_, suffix) = format_window_suffix(
        limit.primary.as_ref().expect("measurable limit"),
        None,
        1_000,
    );
    assert_eq!(suffix, format!("50% {} \u{00B7} resets 16m", render_bar(50.0)));
}

#[test]
fn rows_render_one_line_per_connected_provider() {
    let body = UsageSummaryBody {
        items: vec![
            item_ok("codex", "ChatGPT", 42.0, Some(2_000)),
            item_ok("agy", "Antigravity Gemini Auth", 91.0, None),
        ],
        checked_at: 1_000,
    };
    let rows = format_summary_rows(&body, 1_000);
    assert_eq!(rows.len(), 2);
    assert!(rows[0].text.contains("ChatGPT"));
    assert!(rows[0].text.contains("42%"));
    assert!(rows[1].text.starts_with("\u{1F534}"));
}

#[test]
fn period_only_limits_render_neutral_availability_without_unlimited_usage() {
    let item = UsageSummaryItem {
        provider: "grok".to_string(),
        label: "Grok".to_string(),
        status: "ok".to_string(),
        stale: false,
        retry_at: None,
        retry_after: None,
        account: None,
        usage: Some(UsageResponse {
            provider: "grok".to_string(),
            updated_at: None,
            limits: vec![UsageLimit {
                limit_name: Some("Weekly usage period".to_string()),
                primary: None,
                secondary: None,
                credits: None,
                spend: None,
                plan_type: None,
                rate_limit_reached_type: None,
                period_start_at: Some(1_000),
                period_end_at: Some(1_000 + 6 * 86_400),
                tokens: None,
                days: None,
            }],
        }),
    };
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 1);
    assert!(
        rows[0].text.contains("Weekly usage period"),
        "{}",
        rows[0].text
    );
    assert!(rows[0].text.contains("period available"), "{}", rows[0].text);
    assert!(rows[0].text.contains("ends 6d"), "{}", rows[0].text);
    assert!(!rows[0].text.contains("unlimited"), "{}", rows[0].text);
}

#[test]
fn unlimited_credits_with_a_balance_show_the_ratio_not_unlimited_copy() {
    let item = UsageSummaryItem {
        provider: "copilot".to_string(),
        label: "GitHub Copilot".to_string(),
        status: "ok".to_string(),
        stale: false,
        retry_at: None,
        retry_after: None,
        account: None,
        usage: Some(UsageResponse {
            provider: "copilot".to_string(),
            updated_at: None,
            limits: vec![UsageLimit {
                limit_name: Some("Premium requests".to_string()),
                primary: None,
                secondary: None,
                credits: Some(UsageCredits {
                    has_credits: true,
                    unlimited: true,
                    balance: Some("237/\u{221e}".to_string()),
                }),
                spend: None,
                plan_type: Some("business".to_string()),
                rate_limit_reached_type: None,
                period_start_at: None,
                period_end_at: None,
                tokens: None,
                days: None,
            }],
        }),
    };
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 1);
    assert!(
        rows[0].text.contains("237/\u{221e}"),
        "{}",
        rows[0].text
    );
    assert!(!rows[0].text.contains("unlimited"), "{}", rows[0].text);
    assert!(!rows[0].text.contains("0%"), "{}", rows[0].text);
}

#[test]
fn credentials_missing_and_unavailable_render_distinct_rows() {
    let body = UsageSummaryBody {
        items: vec![
            UsageSummaryItem {
                provider: "example".to_string(),
                label: "Example AI".to_string(),
                status: "credentials_missing".to_string(),
                stale: false,
                retry_at: None,
                retry_after: None,
                account: None,
                usage: None,
            },
            UsageSummaryItem {
                provider: "copilot".to_string(),
                label: "GitHub Copilot".to_string(),
                status: "unavailable".to_string(),
                stale: false,
                retry_at: None,
                retry_after: None,
                account: None,
                usage: None,
            },
        ],
        checked_at: 1_000,
    };
    let rows = format_summary_rows(&body, 1_000);
    assert!(rows[0].text.contains("reconnect"));
    assert!(rows[1].text.contains("unavailable"));
}

#[test]
fn empty_summary_produces_no_rows() {
    let body = UsageSummaryBody::default();
    assert!(format_summary_rows(&body, 1_000).is_empty());
}

#[test]
fn footer_reports_relative_age_and_cache_state() {
    let body = UsageSummaryBody {
        items: vec![],
        checked_at: 1_000,
    };
    // "(cached)" is deliberately not surfaced — implementation detail.
    assert_eq!(format_footer(&body, 1_000), "Checked just now");
    assert_eq!(format_footer(&body, 1_130), "Checked 2m ago");
    assert_eq!(
        format_footer(&UsageSummaryBody::default(), 1_000),
        "Not checked yet"
    );
}

#[test]
fn backoff_delay_is_flat_when_healthy_and_doubles_per_failure() {
    let base = Duration::from_secs(300);
    let max = Duration::from_secs(1_800);
    assert_eq!(backoff_delay(base, 0, max), base);
    assert_eq!(backoff_delay(base, 1, max), Duration::from_secs(600));
    assert_eq!(backoff_delay(base, 2, max), Duration::from_secs(1_200));
    // Would be 2400s uncapped; clamps to the 1800s ceiling.
    assert_eq!(backoff_delay(base, 3, max), max);
    // Large failure counts must not overflow/panic — still capped.
    assert_eq!(backoff_delay(base, 1_000, max), max);
}

#[test]
fn has_critical_usage_detects_hot_providers() {
    let hot = UsageSummaryBody {
        items: vec![item_ok("codex", "ChatGPT", 92.0, None)],
        checked_at: 1_000,
    };
    let cool = UsageSummaryBody {
        items: vec![item_ok("codex", "ChatGPT", 10.0, None)],
        checked_at: 1_000,
    };
    assert!(has_critical_usage(&hot));
    assert!(!has_critical_usage(&cool));
}

#[test]
fn stale_items_render_a_last_known_marker() {
    let mut item = item_ok("codex", "ChatGPT", 42.0, Some(2_000));
    item.stale = true;
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 1);
    assert!(
        rows[0].text.ends_with("(old)"),
        "stale row should carry the marker: {}",
        rows[0].text
    );
    // Fresh items must not carry the marker.
    let fresh = item_ok("codex", "ChatGPT", 42.0, Some(2_000));
    let rows = format_item_rows(&fresh, 1_000, 3);
    assert!(!rows[0].text.contains("(old)"));
}

#[test]
fn failed_footer_keeps_snapshot_age_when_a_previous_snapshot_exists() {
    let body = UsageSummaryBody {
        items: vec![],
        checked_at: 1_000,
    };
    let footer = format_failed_footer(Some(&body), 1_130, "connection refused");
    assert_eq!(footer, "\u{26A0} Checked 2m ago \u{00B7} refresh failed");
    // The raw error is deliberately NOT in the footer when we still
    // have numbers on screen — it's noise next to real data.
    assert!(!footer.contains("connection refused"));
}

#[test]
fn failed_footer_surfaces_the_error_when_nothing_was_ever_fetched() {
    let footer = format_failed_footer(None, 1_000, "connection refused");
    assert!(footer.contains("connection refused"));
    // A zero checked_at (default body) is treated like no snapshot.
    let empty = UsageSummaryBody::default();
    let footer = format_failed_footer(Some(&empty), 1_000, "boom");
    assert!(footer.contains("boom"));
}

#[test]
fn critical_providers_lists_only_hot_items_including_stale_ones() {
    let mut stale_hot = item_ok("agy", "Antigravity", 95.0, None);
    stale_hot.stale = true;
    let body = UsageSummaryBody {
        items: vec![
            item_ok("codex", "ChatGPT", 10.0, None),
            stale_hot,
            item_ok("example", "Example AI", 90.0, None), // exactly at threshold
        ],
        checked_at: 1_000,
    };
    let critical = critical_providers(&body);
    assert!(!critical.contains("codex"));
    assert!(critical.contains("agy"), "stale-but-hot still counts");
    assert!(critical.contains("example"), "exactly-at-threshold counts");
}

#[test]
fn notification_fires_once_per_crossing_and_rearms_after_reset() {
    let notified = HashSet::new();

    // Poll 1: codex crosses → notify, remember.
    let critical: HashSet<String> = ["codex".to_string()].into();
    let (fire, notified) = notification_transitions(&critical, &notified);
    assert_eq!(fire, vec!["codex".to_string()]);

    // Poll 2: still critical → no re-notification.
    let (fire, notified) = notification_transitions(&critical, &notified);
    assert!(fire.is_empty(), "must not spam while still critical");

    // Poll 3: quota reset (below threshold) → re-armed, nothing fires.
    let cooled: HashSet<String> = HashSet::new();
    let (fire, notified) = notification_transitions(&cooled, &notified);
    assert!(fire.is_empty());
    assert!(notified.is_empty(), "reset must re-arm the provider");

    // Poll 4: crosses again → fires again.
    let (fire, _) = notification_transitions(&critical, &notified);
    assert_eq!(fire, vec!["codex".to_string()]);
}

#[test]
fn notification_transitions_handle_multiple_providers_deterministically() {
    let notified: HashSet<String> = ["codex".to_string()].into();
    let critical: HashSet<String> =
        ["codex".to_string(), "example".to_string(), "agy".to_string()].into();
    let (fire, next) = notification_transitions(&critical, &notified);
    // Only the newcomers fire, sorted for stable notification text.
    assert_eq!(fire, vec!["agy".to_string(), "example".to_string()]);
    assert_eq!(next.len(), 3, "all critical providers stay tracked");
}

#[test]
fn notification_body_reads_grammatically_for_one_and_many() {
    let one = format_notification_body(&["ChatGPT".to_string()]);
    assert!(one.starts_with("ChatGPT is near"));
    let two = format_notification_body(&[
        "ChatGPT".to_string(),
        "Example AI".to_string(),
    ]);
    assert!(two.starts_with("ChatGPT, Example AI are near"));
}

#[test]
fn rate_limit_reached_is_surfaced_compactly() {
    let item = UsageSummaryItem {
        provider: "codex".to_string(),
        label: "ChatGPT".to_string(),
        status: "ok".to_string(),
        stale: false,
        retry_at: None,
        retry_after: None,
        account: None,
        usage: Some(UsageResponse {
            provider: "codex".to_string(),
            updated_at: None,
            limits: vec![UsageLimit {
                limit_name: None,
                primary: Some(UsageWindow {
                    used_percent: 100.0,
                    window_minutes: Some(60),
                    resets_at: None,
                }),
                secondary: None,
                credits: None,
                spend: None,
                plan_type: None,
                rate_limit_reached_type: Some(
                    "workspace_member_usage_limit_reached".to_string(),
                ),
                period_start_at: None,
                period_end_at: None,
                tokens: None,
                days: None,
            }],
        }),
    };
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 1);
    // Compact: the marker alone; the provider-specific reason string
    // stays in Settings → Model providers, not the tray.
    assert!(rows[0].text.ends_with("LIMIT REACHED"), "{}", rows[0].text);
    assert!(!rows[0].text.contains("workspace_member"));
}

#[test]
fn long_rows_are_truncated_with_an_ellipsis() {
    let very_long_name = "X".repeat(200);
    let item = UsageSummaryItem {
        provider: "codex".to_string(),
        label: very_long_name.clone(),
        status: "ok".to_string(),
        stale: false,
        retry_at: None,
        retry_after: None,
        account: None,
        usage: Some(UsageResponse {
            provider: "codex".to_string(),
            updated_at: None,
            limits: vec![UsageLimit {
                limit_name: Some(very_long_name),
                primary: Some(UsageWindow {
                    used_percent: 10.0,
                    window_minutes: Some(60),
                    resets_at: None,
                }),
                secondary: None,
                credits: None,
                spend: None,
                plan_type: None,
                rate_limit_reached_type: None,
                period_start_at: None,
                period_end_at: None,
                tokens: None,
                days: None,
            }],
        }),
    };
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows[0].text.chars().count(), MAX_ROW_LEN);
    assert!(rows[0].text.ends_with('\u{2026}'));
}

#[test]
fn extra_limits_beyond_the_cap_collapse_into_a_see_more_row() {
    let mut limits = Vec::new();
    for i in 0..5 {
        limits.push(UsageLimit {
            limit_name: Some(format!("Limit {i}")),
            primary: Some(UsageWindow {
                used_percent: 10.0,
                window_minutes: Some(60),
                resets_at: None,
            }),
            secondary: None,
            credits: None,
            spend: None,
            plan_type: None,
            rate_limit_reached_type: None,
            period_start_at: None,
            period_end_at: None,
            tokens: None,
            days: None,
        });
    }
    let item = UsageSummaryItem {
        provider: "codex".to_string(),
        label: "ChatGPT".to_string(),
        status: "ok".to_string(),
        stale: false,
        retry_at: None,
        retry_after: None,
        account: None,
        usage: Some(UsageResponse { provider: "codex".to_string(), limits, updated_at: None }),
    };
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 5); // header + 3 limits + "more" row
    assert!(rows[0].text.contains("ChatGPT"), "header row leads");
    assert!(
        rows.last().unwrap().text.contains("2 more"),
        "overflow row counts the hidden limits: {}",
        rows.last().unwrap().text
    );
}

#[test]
fn single_limit_renders_one_flat_row_with_provider_label_first() {
    let mut item = item_ok("copilot", "GitHub Copilot", 12.0, None);
    item.usage.as_mut().unwrap().limits[0].limit_name =
        Some("Premium requests".to_string());
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 1);
    assert!(
        rows[0].text.contains("GitHub Copilot \u{00B7} Premium requests \u{00B7} 12%"),
        "provider label must lead, then the limit name: {}",
        rows[0].text
    );
}

#[test]
fn single_limit_omits_duplicate_or_missing_limit_name() {
    // limit_name == provider label → no "Codex · Codex" duplication.
    let mut item = item_ok("codex", "ChatGPT", 50.0, None);
    item.usage.as_mut().unwrap().limits[0].limit_name = Some("ChatGPT".to_string());
    let rows = format_item_rows(&item, 1_000, 3);
    assert!(rows[0].text.contains("ChatGPT \u{00B7} 50%"));
    assert_eq!(rows[0].text.matches("ChatGPT").count(), 1);
    // Missing limit_name → same flat shape.
    let item = item_ok("codex", "ChatGPT", 50.0, None);
    let rows = format_item_rows(&item, 1_000, 3);
    assert!(rows[0].text.contains("ChatGPT \u{00B7} 50%"));
}

#[test]
fn codex_primary_and_secondary_windows_render_as_five_hour_and_seven_day_rows() {
    let mut item = item_ok("codex", "ChatGPT", 42.0, Some(2_000));
    item.usage.as_mut().unwrap().limits[0]
        .primary
        .as_mut()
        .unwrap()
        .window_minutes = Some(5 * 60);
    item.usage.as_mut().unwrap().limits[0].secondary = Some(UsageWindow {
        used_percent: 8.0,
        window_minutes: Some(7 * 24 * 60),
        resets_at: Some(1_000 + 6 * 86_400),
    });

    let rows = format_item_rows(&item, 1_000, 3);

    assert_eq!(rows.len(), 3, "provider header plus both quota windows");
    assert!(rows[1].text.contains("5h \u{00B7} 42%"), "{}", rows[1].text);
    assert!(rows[2].text.contains("7d \u{00B7} 8%"), "{}", rows[2].text);
}

#[test]
fn multi_limit_provider_groups_under_a_header_with_worst_glyph() {
    let make_limit = |name: &str, used: f64| UsageLimit {
        limit_name: Some(name.to_string()),
        primary: Some(UsageWindow {
            used_percent: used,
            window_minutes: Some(60),
            resets_at: None,
        }),
        secondary: None,
        credits: None,
        spend: None,
        plan_type: None,
        rate_limit_reached_type: None,
        period_start_at: None,
        period_end_at: None,
        tokens: None,
        days: None,
    };
    let item = UsageSummaryItem {
        provider: "agy".to_string(),
        label: "Antigravity Gemini".to_string(),
        status: "ok".to_string(),
        stale: false,
        retry_at: None,
        retry_after: None,
        account: None,
        usage: Some(UsageResponse {
            provider: "agy".to_string(),
            updated_at: None,
            limits: vec![
                make_limit("Gemini 3.1 Pro (High)", 10.0),
                make_limit("Example Large 2", 95.0),
            ],
        }),
    };
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 3); // header + 2 limits
    // Header carries the provider label and the WORST limit's glyph.
    assert!(rows[0].text.starts_with("\u{1F534} Antigravity Gemini"));
    // Limit rows are indented and do NOT repeat the provider label.
    assert!(rows[1].text.starts_with(GROUP_INDENT));
    assert!(rows[1].text.contains("Gemini 3.1 Pro (High) \u{00B7} 10%"));
    assert!(!rows[1].text.contains("Antigravity Gemini"));
    assert!(rows[2].text.contains("Example Large 2 \u{00B7} 95%"));
}

#[test]
fn stale_marker_lands_on_the_header_for_grouped_providers() {
    let mut item = item_ok("codex", "ChatGPT", 10.0, None);
    // Grow to two limits so the grouped path is taken.
    let extra = item.usage.as_ref().unwrap().limits[0].clone();
    item.usage.as_mut().unwrap().limits.push(extra);
    item.stale = true;
    let rows = format_item_rows(&item, 1_000, 3);
    assert!(
        rows[0].text.contains("(old)"),
        "header should carry the stale marker: {}",
        rows[0].text
    );
    assert!(
        !rows[1].text.contains("(old)"),
        "indented rows should not repeat it: {}",
        rows[1].text
    );
}

/// The captured shape of a business account over its workspace spend
/// cap: Codex stops sending rate-limit windows entirely, so the cap is
/// the only usage signal left (see
/// `tests/agent/providers/codex/test_usage.py`).
fn codex_spend_capped_item() -> UsageSummaryItem {
    UsageSummaryItem {
        provider: "codex".to_string(),
        label: "ChatGPT".to_string(),
        status: "ok".to_string(),
        stale: false,
        retry_at: None,
        retry_after: None,
        account: None,
        usage: Some(UsageResponse {
            provider: "codex".to_string(),
            updated_at: None,
            limits: vec![UsageLimit {
                limit_name: None,
                primary: None,
                secondary: None,
                credits: Some(UsageCredits {
                    // Still true while the account is hard-blocked.
                    has_credits: true,
                    unlimited: false,
                    balance: None,
                }),
                spend: Some(UsageSpend {
                    reached: true,
                    source: Some("workspace_spend_controls".to_string()),
                    limit: Some(700.0),
                    used: Some(1811.965924501419),
                    remaining: Some(0.0),
                    used_percent: Some(259.0),
                    resets_at: Some(1_000 + 2 * 86_400),
                }),
                plan_type: Some("business".to_string()),
                rate_limit_reached_type: Some(
                    "workspace_member_usage_limit_reached".to_string(),
                ),
                period_start_at: None,
                period_end_at: None,
                tokens: None,
                days: None,
            }],
        }),
    }
}

#[test]
fn format_amount_groups_thousands_and_trims_trailing_zeros() {
    assert_eq!(format_amount(1811.965924501419), "1,811.97");
    assert_eq!(format_amount(700.0), "700");
    assert_eq!(format_amount(0.0), "0");
    assert_eq!(format_amount(12.5), "12.5");
    assert_eq!(format_amount(1_234_567.0), "1,234,567");
}

#[test]
fn spend_capped_provider_shows_the_cap_instead_of_claiming_credits() {
    let rows = format_item_rows(&codex_spend_capped_item(), 1_000, 3);
    assert_eq!(rows.len(), 1, "one measurement, one flat row: {rows:?}");
    let text = &rows[0].text;
    assert_eq!(
        *text,
        format!(
            "\u{1F534} ChatGPT \u{00B7} Spend cap \u{00B7} 259% {} \u{00B7} resets 2d \u{00B7} 1,811.97 of 700 used",
            render_bar(259.0)
        )
    );
    // The old rendering advertised credits on a blocked account.
    assert!(!text.contains("credits available"), "{text}");
    // The bar clamps, the percent does not.
    assert!(text.contains(&"\u{2588}".repeat(BAR_WIDTH)), "{text}");
    assert!(text.chars().count() <= MAX_ROW_LEN, "{text}");
}

#[test]
fn a_reached_spend_cap_is_critical_for_the_badge_and_notification() {
    let body = UsageSummaryBody {
        items: vec![codex_spend_capped_item()],
        checked_at: 1_000,
    };
    assert!(has_critical_usage(&body));
    assert!(critical_providers(&body).contains("codex"));
}

#[test]
fn a_spend_cap_renders_alongside_a_rate_limit_window() {
    let mut item = codex_spend_capped_item();
    {
        let limit = &mut item.usage.as_mut().unwrap().limits[0];
        limit.primary = Some(UsageWindow {
            used_percent: 12.0,
            window_minutes: Some(300),
            resets_at: None,
        });
        limit.limit_name = Some("Codex".to_string());
    }
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 3, "header + window + spend cap: {rows:?}");
    // A cap is orthogonal to the window: the header takes the cap's
    // red even though the window sits at 12%.
    assert!(rows[0].text.starts_with("\u{1F534} ChatGPT"), "{}", rows[0].text);
    assert!(rows[1].text.contains("Codex \u{00B7} 12%"), "{}", rows[1].text);
    assert!(
        rows[2].text.contains("Codex \u{00B7} Spend cap \u{00B7} 259%"),
        "{}",
        rows[2].text
    );
}

#[test]
fn a_reached_cap_without_amounts_corrects_the_credits_row() {
    let mut item = codex_spend_capped_item();
    // `reached` with no configured individual limit: nothing to meter,
    // so the credits row must carry the truth instead.
    item.usage.as_mut().unwrap().limits[0].spend = Some(UsageSpend {
        reached: true,
        source: None,
        limit: None,
        used: None,
        remaining: None,
        used_percent: None,
        resets_at: None,
    });
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].text, "\u{1F534} ChatGPT \u{00B7} usage limit reached");
}

#[test]
fn an_unbreached_cap_reports_headroom_without_a_red_glyph() {
    let mut item = codex_spend_capped_item();
    item.usage.as_mut().unwrap().limits[0].rate_limit_reached_type = None;
    item.usage.as_mut().unwrap().limits[0].spend = Some(UsageSpend {
        reached: false,
        source: Some("workspace_spend_controls".to_string()),
        limit: Some(700.0),
        used: Some(84.0),
        remaining: Some(616.0),
        used_percent: Some(12.0),
        resets_at: None,
    });
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 1);
    assert!(rows[0].text.starts_with("\u{1F7E2}"), "{}", rows[0].text);
    assert!(rows[0].text.contains("12% "), "{}", rows[0].text);
    assert!(rows[0].text.contains("84 of 700 used"), "{}", rows[0].text);
}

#[test]
fn providers_without_spend_data_render_unchanged() {
    // Guardrail for the entry refactor: a plain window provider must
    // still collapse to one flat row with no spend wording.
    let rows = format_item_rows(&item_ok("codex", "ChatGPT", 42.0, Some(2_000)), 1_000, 3);
    assert_eq!(rows.len(), 1);
    assert!(!rows[0].text.contains(SPEND_LABEL), "{}", rows[0].text);
}

#[test]
fn extract_host_port_handles_http_and_https_and_slashes() {
    assert_eq!(extract_host_port("http://192.168.1.10:4082/"), "192.168.1.10:4082");
    assert_eq!(extract_host_port("https://api.example.com"), "api.example.com");
    assert_eq!(extract_host_port("localhost:8000"), "localhost:8000");
}

fn rate_limited(
    usage: Option<f64>,
    stale: bool,
    retry_at: Option<i64>,
    retry_after: Option<i64>,
) -> UsageSummaryItem {
    let mut item = match usage {
        Some(percent) => item_ok("codex", "ChatGPT", percent, Some(10_000)),
        None => UsageSummaryItem { usage: None, ..item_ok("codex", "ChatGPT", 0.0, None) },
    };
    item.status = "rate_limited".to_string();
    item.stale = stale;
    item.retry_at = retry_at;
    item.retry_after = retry_after;
    item
}

#[test]
fn rate_limited_with_last_good_keeps_old_numbers_and_shows_retry_time() {
    let item = rate_limited(Some(42.0), true, Some(1_000 + 300), Some(300));
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 1);
    let text = &rows[0].text;
    assert!(text.contains("42%"), "{text}");
    assert!(text.contains("old"), "{text}");
    assert!(text.contains("rate limited"), "{text}");
    assert!(text.contains("retry in 5m"), "{text}");
    assert!(!text.contains("reconnect") && !text.contains("unavailable"), "{text}");
    assert!(text.chars().count() <= MAX_ROW_LEN, "{text}");
}

#[test]
fn rate_limited_usage_is_never_presented_as_fresh_even_if_stale_flag_is_missing() {
    let item = rate_limited(Some(42.0), false, None, Some(60));
    let rows = format_item_rows(&item, 1_000, 3);
    assert!(rows[0].text.contains("42%") && rows[0].text.contains("old"), "{}", rows[0].text);
}

#[test]
fn rate_limited_without_last_good_gets_its_own_row_not_unavailable_or_reconnect() {
    let item = rate_limited(None, false, Some(1_000 + 90), None);
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 1);
    let text = &rows[0].text;
    assert!(text.contains("ChatGPT"), "{text}");
    assert!(text.contains("rate limited"), "{text}");
    assert!(text.contains("retry in 1m"), "{text}");
    assert!(!text.contains("reconnect") && !text.contains("unavailable"), "{text}");
    assert!(!text.contains("no usage data"), "{text}");
}

#[test]
fn rate_limited_timing_is_optional_and_never_panics() {
    let now = 1_000;
    let none = format_item_rows(&rate_limited(None, false, None, None), now, 3);
    assert!(none[0].text.contains("retry later"), "{}", none[0].text);
    let after_only = format_item_rows(&rate_limited(None, false, None, Some(7_200)), now, 3);
    assert!(after_only[0].text.contains("retry in 2h"), "{}", after_only[0].text);
    let past = format_item_rows(&rate_limited(None, false, Some(now - 5), Some(999)), now, 3);
    assert!(past[0].text.contains("retrying soon"), "{}", past[0].text);
    let zero = format_item_rows(&rate_limited(Some(10.0), true, None, Some(0)), now, 3);
    assert!(zero[0].text.contains("retrying soon"), "{}", zero[0].text);
    let short = format_item_rows(&rate_limited(None, false, Some(now + 20), None), now, 3);
    assert!(short[0].text.contains("retry in <1m"), "{}", short[0].text);
}

#[test]
fn absurd_timing_is_bounded_and_never_overflows() {
    let now = 1_000;
    for (at, after, expected) in [
        (Some(i64::MAX), None, "retry later"),
        (Some(i64::MIN), None, "retrying soon"),
        (None, Some(i64::MAX), "retry later"),
        (None, Some(i64::MIN), "retrying soon"),
        (None, Some(40 * 86_400), "retry later"),
        (None, Some(3 * 86_400), "retry in 3d"),
    ] {
        let rows = format_item_rows(&rate_limited(None, false, at, after), now, 3);
        assert!(rows[0].text.contains(expected), "{at:?}/{after:?}: {}", rows[0].text);
    }
    // Huge or non-finite floats saturate at parse time instead of wrapping.
    let huge: UsageSummaryItem = serde_json::from_str(
        r#"{"provider":"p","label":"P","status":"rate_limited","retry_after":1e300}"#,
    )
    .unwrap();
    assert_eq!(huge.retry_after, Some(i64::MAX));
}

#[test]
fn retry_at_wins_over_retry_after() {
    let item = rate_limited(None, false, Some(1_000 + 600), Some(60));
    let rows = format_item_rows(&item, 1_000, 3);
    assert!(rows[0].text.contains("retry in 10m"), "{}", rows[0].text);
}

fn unavailable_with_last_good(percent: f64) -> UsageSummaryItem {
    let mut item = item_ok("codex", "ChatGPT", percent, Some(10_000));
    item.status = "unavailable".to_string();
    item.stale = true;
    item
}

#[test]
fn unavailable_with_last_good_keeps_old_numbers_instead_of_discarding_them() {
    let rows = format_item_rows(&unavailable_with_last_good(42.0), 1_000, 3);
    assert_eq!(rows.len(), 1);
    let text = &rows[0].text;
    assert!(text.contains("42%"), "{text}");
    assert!(text.ends_with("(old \u{00B7} unavailable)"), "{text}");
    assert!(!text.contains("reconnect") && !text.contains("retry"), "{text}");
}

#[test]
fn unavailable_last_good_is_old_even_when_the_stale_flag_is_missing() {
    let mut item = unavailable_with_last_good(42.0);
    item.stale = false;
    let rows = format_item_rows(&item, 1_000, 3);
    assert!(rows[0].text.contains("42%") && rows[0].text.contains("old"), "{}", rows[0].text);
}

#[test]
fn grouped_unavailable_last_good_marks_the_header_only() {
    let mut item = unavailable_with_last_good(10.0);
    let extra = item.usage.as_ref().unwrap().limits[0].clone();
    item.usage.as_mut().unwrap().limits.push(extra);
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 3);
    assert!(rows[0].text.contains("(old \u{00B7} unavailable)"), "{}", rows[0].text);
    assert!(!rows[1].text.contains("unavailable"), "{}", rows[1].text);
}

#[test]
fn unavailable_without_numbers_still_renders_the_plain_unavailable_row() {
    let mut item = unavailable_with_last_good(10.0);
    item.usage = None;
    let rows = format_item_rows(&item, 1_000, 3);
    assert!(rows[0].text.ends_with("\u{00B7} unavailable"), "{}", rows[0].text);
    item.usage = Some(UsageResponse { provider: "codex".into(), limits: vec![], updated_at: None });
    let rows = format_item_rows(&item, 1_000, 3);
    assert!(rows[0].text.ends_with("\u{00B7} unavailable"), "{}", rows[0].text);
}

#[test]
fn unavailable_last_good_never_trips_the_badge_or_notification() {
    let hot = body(vec![unavailable_with_last_good(97.0)], 1_000);
    assert!(!has_critical_usage(&hot));
    assert!(critical_providers(&hot).is_empty());
    let mut cache = UsageCache::default();
    assert!(cache.record(&ServerId::Bundled, hot).is_empty());
    // And it neither fires nor re-arms an alert already given.
    let fresh = || body(vec![item_ok("codex", "Codex", 95.0, None)], 1);
    let mut cache = UsageCache::default();
    assert_eq!(cache.record(&ServerId::Bundled, fresh()), ["codex"]);
    assert!(cache.record(&ServerId::Bundled, body(vec![unavailable_with_last_good(95.0)], 2)).is_empty());
    assert!(cache.record(&ServerId::Bundled, fresh()).is_empty());
}

#[test]
fn grouped_rate_limited_header_carries_the_marker_and_retry() {
    let mut item = rate_limited(Some(10.0), true, None, Some(300));
    let extra = item.usage.as_ref().unwrap().limits[0].clone();
    item.usage.as_mut().unwrap().limits.push(extra);
    let rows = format_item_rows(&item, 1_000, 3);
    assert_eq!(rows.len(), 3);
    assert!(rows[0].text.contains("rate limited") && rows[0].text.contains("retry in 5m"), "{}", rows[0].text);
    assert!(!rows[1].text.contains("rate limited"), "{}", rows[1].text);
}

#[test]
fn a_long_row_keeps_its_rate_limited_marker_when_truncated() {
    let mut item = rate_limited(Some(42.0), true, None, Some(300));
    item.label = "A very long provider label ".repeat(5);
    let rows = format_item_rows(&item, 1_000, 3);
    assert!(rows[0].text.chars().count() <= MAX_ROW_LEN, "{}", rows[0].text);
    assert!(rows[0].text.ends_with("retry in 5m)"), "{}", rows[0].text);
}

#[test]
fn unknown_status_with_usage_still_renders_the_usage() {
    let mut item = item_ok("codex", "ChatGPT", 42.0, None);
    item.status = "some_future_status".to_string();
    let rows = format_item_rows(&item, 1_000, 3);
    assert!(rows[0].text.contains("42%"), "{}", rows[0].text);
}

#[test]
fn rate_limited_never_trips_the_badge_or_the_critical_notification() {
    // A usage-endpoint 429 says nothing about the *inference* quota,
    // even when the last good snapshot was hot.
    let body = UsageSummaryBody {
        items: vec![rate_limited(Some(97.0), true, None, Some(300))],
        checked_at: 1_000,
    };
    assert!(!has_critical_usage(&body));
    assert!(critical_providers(&body).is_empty());
    let mut cache = UsageCache::default();
    assert!(cache.record(&ServerId::Bundled, body).is_empty());
}

#[test]
fn a_throttled_poll_neither_fires_nor_rearms_the_alert_for_a_hot_provider() {
    let mut cache = UsageCache::default();
    let hot = || body(vec![item_ok("codex", "Codex", 95.0, None)], 1);
    assert_eq!(cache.record(&ServerId::Bundled, hot()), ["codex"]);
    let throttled = body(vec![rate_limited(Some(95.0), true, None, None)], 2);
    assert!(cache.record(&ServerId::Bundled, throttled).is_empty());
    // The throttle says nothing about the quota: still already notified.
    assert!(cache.record(&ServerId::Bundled, hot()).is_empty());
    // A real drop below the threshold still re-arms.
    assert!(cache.record(&ServerId::Bundled, body(vec![item_ok("codex", "Codex", 5.0, None)], 3)).is_empty());
    assert_eq!(cache.record(&ServerId::Bundled, hot()), ["codex"]);
}

#[test]
fn rate_limited_payload_parses_with_and_without_timing_and_updated_at() {
    let full: UsageSummaryItem = serde_json::from_str(
        r#"{"provider":"codex","label":"Codex","status":"rate_limited","error":"429",
            "stale":true,"retry_at":1700000300,"retry_after":300,
            "usage":{"provider":"codex","limits":[],"updated_at":1700000000}}"#,
    )
    .unwrap();
    assert_eq!((full.retry_at, full.retry_after), (Some(1_700_000_300), Some(300)));
    assert_eq!(full.usage.unwrap().updated_at, Some(1_700_000_000));

    let bare: UsageSummaryItem = serde_json::from_str(
        r#"{"provider":"codex","label":"Codex","status":"rate_limited","usage":null}"#,
    )
    .unwrap();
    assert_eq!((bare.retry_at, bare.retry_after, bare.stale), (None, None, false));

    // Odd timing types degrade to "unknown" instead of failing the whole poll.
    let odd: UsageSummaryItem = serde_json::from_str(
        r#"{"provider":"codex","label":"Codex","status":"rate_limited","retry_at":"soon",
            "retry_after":12.2,"usage":{"provider":"codex","updated_at":"2024-01-01T00:00:00Z"}}"#,
    )
    .unwrap();
    assert_eq!((odd.retry_at, odd.retry_after), (None, Some(13)));
    assert_eq!(odd.usage.unwrap().updated_at, None);
}

#[test]
fn resolve_server_display_name_prefers_friendly_name_then_host_port() {
    let servers = vec![
        crate::config::SavedAppServer {
            base_url: "http://192.168.1.10:4082".to_string(),
            name: Some("Mac Studio".to_string()),
            enabled: false,
        },
        crate::config::SavedAppServer {
            base_url: "http://10.0.0.5:8000".to_string(),
            name: None,
            enabled: false,
        },
    ];
    assert_eq!(resolve_server_display_name("http://192.168.1.10:4082", &servers), "Mac Studio");
    assert_eq!(resolve_server_display_name("http://192.168.1.10:4082/", &servers), "Mac Studio");
    assert_eq!(resolve_server_display_name("http://10.0.0.5:8000", &servers), "10.0.0.5:8000");
    assert_eq!(resolve_server_display_name("http://192.168.1.99:5000", &servers), "192.168.1.99:5000");
}

#[tokio::test]
async fn is_server_available_returns_false_for_unreachable_endpoint() {
    assert!(!is_server_available("http://127.0.0.1:59999").await);
}
