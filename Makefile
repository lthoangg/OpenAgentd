# Makefile for openagentd

.PHONY: all run dev kill-dev-ports verify verify-quick verify-changed verify-scripts verify-web verify-docs verify-version verify-native verify-cloud verify-shell-core verify-desktop verify-mobile health health-json build-web icons clean clean-stale help
.PHONY: build-v3 verify-v3 verify-vt-mirror guardrails

# Default target
all: help

# Dev ports. Set them on the command line (`make dev PORT=8001 WEB_PORT=5174`)
# to run several checkouts side by side; each keeps its own `.openagentd/dev/`.
# Plain `=` so an inherited PORT (a common variable) cannot move them.
PORT = 8000
WEB_PORT = 5173

# A debug build already runs in development; pinning the mode as well keeps an
# inherited OPENAGENTD_ENV=production from moving source checkouts onto the
# installed app's database.
run: ## Start the API server only (v3 Rust backend, no frontend; :8000, PORT=…)
	OPENAGENTD_ENV=development cargo run --manifest-path appv3/Cargo.toml -p appv3-cli -- server serve --port $(PORT)

dev: kill-dev-ports ## Start the v3 backend (:8000) and Vite (:5173) together; PORT=… WEB_PORT=… to run more
	@trap 'kill 0' INT TERM EXIT; \
	(OPENAGENTD_ENV=development cargo run --manifest-path appv3/Cargo.toml -p appv3-cli -- server serve --port $(PORT) 2>&1 | sed 's/^/[api] /') & \
	(while ! nc -z 127.0.0.1 $(PORT) 2>/dev/null; do sleep 0.1; done; cd web && VITE_API_PROXY_TARGET=http://localhost:$(PORT) bun run dev --port $(WEB_PORT) --strictPort 2>&1 | sed 's/^/[web] /') & \
	wait

build-v3: ## Build optimized OpenAgentd v3 release binary
	cargo build --release --manifest-path appv3/Cargo.toml -p appv3-cli

verify-v3: ## Check and test all appv3 Rust crates
	cargo fmt --all --check --manifest-path appv3/Cargo.toml
	cargo clippy --manifest-path appv3/Cargo.toml --all-targets --locked -- -D warnings
	@cargo nextest --version >/dev/null 2>&1 || { echo "error: cargo-nextest not found; install it with 'cargo install cargo-nextest --locked' or 'brew install cargo-nextest'"; exit 1; }
	cargo nextest run --manifest-path appv3/Cargo.toml --all-targets --locked

verify-vt-mirror: ## Lint and test the libghostty-vt terminal mirror (opt-in `vt-mirror`; needs Zig 0.17, not in CI)
	LIBGHOSTTY_VT_SYS_OPTIMIZE=ReleaseFast cargo clippy --manifest-path appv3/Cargo.toml -p appv3-terminal -p appv3-api --features appv3-api/vt-mirror --all-targets --locked -- -D warnings
	LIBGHOSTTY_VT_SYS_OPTIMIZE=ReleaseFast cargo test --manifest-path appv3/Cargo.toml -p appv3-terminal --features vt-mirror --locked
	LIBGHOSTTY_VT_SYS_OPTIMIZE=ReleaseFast cargo test --manifest-path appv3/Cargo.toml -p appv3-api --features vt-mirror --locked --test terminal_ws

kill-dev-ports: ## Stop processes listening on this checkout's dev ports (PORT, WEB_PORT)
	@command -v lsof >/dev/null 2>&1 || { echo "error: 'lsof' not found"; exit 1; }
	@for port in $(PORT) $(WEB_PORT); do \
		pids=$$(lsof -tiTCP:$$port -sTCP:LISTEN); \
		if [ -n "$$pids" ]; then \
			echo "stopping processes on port $$port: $$pids"; \
			kill $$pids; \
			for i in 1 2 3 4 5; do \
				sleep 0.2; \
				pids=$$(lsof -tiTCP:$$port -sTCP:LISTEN); \
				[ -z "$$pids" ] && break; \
			done; \
			pids=$$(lsof -tiTCP:$$port -sTCP:LISTEN); \
			if [ -n "$$pids" ]; then \
				echo "force stopping processes on port $$port: $$pids"; \
				kill -9 $$pids; \
			fi; \
		fi; \
	done

verify: verify-v3 verify-scripts verify-web verify-docs verify-version ## Run the portable pre-merge contract

# Static checks only, so the pre-push hook can afford to run it every time.
# The command ACL is here because a missing entry compiles, passes every
# cargo check, and fails at runtime.
verify-quick: guardrails verify-docs verify-version ## Fast static checks (seconds): guardrails, secrets, portable tests, docs, versions, cargo fmt, web lint + types; the pre-push hook runs it
	python3 scripts/check_no_secrets.py
	python3 scripts/check_portable_tests.py
	cargo fmt --all --check --manifest-path appv3/Cargo.toml
	cd native/shell-core && cargo fmt --check
	cd native/cloud && cargo fmt --check
	cd web && bun run lint
	cd web && bun run typecheck

verify-changed: ## Run verify-quick plus the verify-* targets covering the paths changed since the upstream branch
	python3 scripts/verify_changed.py

# Structure checks that read files only (no compiler), so they run in about a
# second anywhere, CI's Python-only docs job included.
guardrails: ## Structure checks (a second): crate and web import layers, unsafe policy, folder width, file sizes, Tauri command ACL
	python3 scripts/check_layers.py
	python3 scripts/check_folder_width.py
	python3 scripts/check_file_size.py
	python3 scripts/check_tauri_commands.py

# The repository has no Python project; the tooling tests install their few
# deps into the local, git-ignored .venv.
SCRIPTS_VENV := .venv

$(SCRIPTS_VENV)/bin/python:
	python3 -m venv $(SCRIPTS_VENV)

verify-scripts: $(SCRIPTS_VENV)/bin/python ## Test maintainer scripts, installers, and release/workflow contracts
	$(SCRIPTS_VENV)/bin/python -m pip install -q --disable-pip-version-check pytest pyyaml pillow
	$(SCRIPTS_VENV)/bin/python -m pytest scripts/tests -q

verify-web: ## Lint, type-check, and test the web frontend
	cd web && bun run lint
	cd web && bun run typecheck
	cd web && bun test --parallel

verify-docs: ## Validate documentation links, metadata, and repository references
	python3 scripts/validate_docs.py

verify-version: ## Verify release-facing versions and release docs stay synchronized
	scripts/check_version_consistency.sh
	@VERSION=$$(scripts/release_version.sh); \
		grep -F "**Latest release:** v$${VERSION} ·" documents/docs/features.md; \
		grep -E '^updated: [0-9]{4}-[0-9]{2}-[0-9]{2}$$' documents/docs/features.md

verify-native: verify-shell-core verify-cloud verify-desktop verify-mobile ## Run shared-crate, cloud, desktop, and mobile Rust checks (requires native build dependencies)

verify-cloud: ## Format-check, lint, and test the OpenAgentd Cloud protocol crate (vectors, flows, release host pin)
	cd native/cloud && cargo fmt --check
	cd native/cloud && cargo clippy --all-targets --all-features -- -D warnings
	cd native/cloud && cargo test --all-features

verify-shell-core: ## Format-check, lint, and test the Rust crate shared by both native shells (no Tauri deps)
	cd native/shell-core && cargo fmt --check
	cd native/shell-core && cargo clippy --all-targets -- -D warnings
	cd native/shell-core && cargo test

verify-desktop: ## Check, test, and lint the desktop Rust crate
	python3 scripts/check_tauri_commands.py desktop/src-tauri
	cd desktop/src-tauri && TAURI_CONFIG="$$(cat tauri.dev.conf.json)" cargo check --locked
	cd desktop/src-tauri && TAURI_CONFIG="$$(cat tauri.dev.conf.json)" cargo test --locked
	cd desktop/src-tauri && TAURI_CONFIG="$$(cat tauri.dev.conf.json)" cargo clippy --locked --all-targets -- -D warnings

verify-mobile: ## Check and lint the mobile Rust crate
	python3 scripts/check_tauri_commands.py mobile/src-tauri
	cd mobile/src-tauri && TAURI_CONFIG='{"bundle":{"icon":["icons/icon.png"]}}' cargo check --locked
	cd mobile/src-tauri && TAURI_CONFIG='{"bundle":{"icon":["icons/icon.png"]}}' cargo clippy --locked --all-targets -- -D warnings

health: ## Rank web frontend god files + detect circular imports (text report)
	python3 -m scripts.codehealth --lang ts

health-json: ## Same as 'health' but emit JSON (for baselines / CI)
	python3 -m scripts.codehealth --lang ts --json

build-web: ## Build web UI into web/dist/ for desktop packaging
	# --frozen-lockfile: install exactly what bun.lock pins instead of
	# re-resolving. Matches tauri.conf.json's beforeBuildCommand, web.yml CI,
	# and mobile/Makefile so a local packaging build cannot ship different
	# dependency versions than the ones that were tested.
	cd web && bun install --frozen-lockfile && bun run build

icons: ## Generate all app & platform icons from the brand masters (python3 scripts/generate_icons.py --force to rebuild)
	python3 scripts/generate_icons.py

clean: ## Remove build and cache artifacts
	rm -rf .pytest_cache
	rm -rf web/dist
	find . -type d -name "__pycache__" -exec rm -rf {} +

# Cargo never deletes an output it stopped using: each version bump, feature
# set and command (check, clippy, test) leaves its own copies, so appv3/target
# keeps growing. Anything still needed is rebuilt.
DAYS = 2
clean-stale: ## Delete appv3 build outputs untouched for DAYS days (default 2); cargo rebuilds what is still needed
	@du -sh appv3/target 2>/dev/null || true
	@for dir in appv3/target/*/deps appv3/target/*/incremental appv3/target/*/build appv3/target/*/.fingerprint; do \
		[ -d "$$dir" ] && find "$$dir" -mindepth 1 -maxdepth 1 -mtime +$(DAYS) -exec rm -rf {} +; \
	done; true
	@du -sh appv3/target 2>/dev/null || true

help: ## Show this help message
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-15s\033[0m %s\n", $$1, $$2}'
