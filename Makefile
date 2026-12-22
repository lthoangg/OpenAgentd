# Makefile for openagentd

.PHONY: all run dev build-backend kill-dev-ports help \
	verify verify-quick verify-changed verify-backend test-backend verify-scripts verify-signing verify-web verify-docs \
	verify-version verify-native verify-cloud verify-shell-core verify-desktop verify-mobile \
	guardrails static-scans fmt-backend fmt-shell-core fmt-cloud web-static \
	health health-json build-web icons clean clean-stale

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
run: ## Start the API server only (Rust backend, no frontend; :8000, PORT=…)
	OPENAGENTD_ENV=development cargo run --manifest-path appv3/Cargo.toml -p appv3-cli -- server serve --port $(PORT)

dev: kill-dev-ports ## Start the backend (:8000) and Vite (:5173) together; PORT=… WEB_PORT=… to run more
	@trap 'kill 0' INT TERM EXIT; \
	(OPENAGENTD_ENV=development cargo run --manifest-path appv3/Cargo.toml -p appv3-cli -- server serve --port $(PORT) 2>&1 | sed 's/^/[api] /') & \
	(while ! nc -z 127.0.0.1 $(PORT) 2>/dev/null; do sleep 0.1; done; cd web && VITE_API_PROXY_TARGET=http://localhost:$(PORT) bun run dev --port $(WEB_PORT) --strictPort 2>&1 | sed 's/^/[web] /') & \
	wait

build-backend: ## Build the optimized agentd release binary
	cargo build --release --manifest-path appv3/Cargo.toml -p appv3-cli

# Heavy verify steps (builds and test runs) take a machine-wide lock, so
# verifies in several checkouts run one after another instead of side by
# side, and use half the cores, so the machine stays usable while they run.
# CI calls cargo directly and is not capped.
LOCK := python3 "$(CURDIR)/scripts/machine_lock.py"
JOBS ?= $(shell n=$$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4); echo $$(( n > 3 ? n / 2 : 2 )))
export CARGO_BUILD_JOBS := $(JOBS)
# Each checkout builds into its own target folder. A target folder shared
# with a worktree reuses test binaries that compiled the worktree's path in
# (`env!("CARGO_MANIFEST_DIR")`), and they fail once that worktree is gone.
# An inherited CARGO_TARGET_DIR is ignored for the same reason. To put build
# output on another disk (say, an external one that has room), set
# OPENAGENTD_TARGET_ROOT: each checkout then builds in its own folder beneath
# that path, named after the checkout's absolute path.
unexport CARGO_TARGET_DIR
TARGET_ROOT := $(patsubst %/,%,$(strip $(OPENAGENTD_TARGET_ROOT)))
ifneq ($(TARGET_ROOT),)
CARGO_TARGET_DIR := $(TARGET_ROOT)/$(subst :,_,$(patsubst /%,%,$(CURDIR)))
export CARGO_TARGET_DIR
endif

# verify_changed.py narrows these to the changed crates and their dependents.
BACKEND_PACKAGES ?= --workspace

verify-backend: fmt-backend ## Check and test the backend's Rust crates (appv3/)
	$(LOCK) cargo clippy --manifest-path appv3/Cargo.toml $(BACKEND_PACKAGES) --all-targets --locked -- -D warnings
	@cargo nextest --version >/dev/null 2>&1 || { echo "error: cargo-nextest not found; install it with 'cargo install cargo-nextest --locked' or 'brew install cargo-nextest'"; exit 1; }
	$(LOCK) cargo nextest run --manifest-path appv3/Cargo.toml $(BACKEND_PACKAGES) --locked --test-threads $(JOBS)

test-backend: ## One backend crate's tests under the machine lock: CRATE=appv3-agent [FILTER=team::]
	@test -n "$(CRATE)" || { echo "error: set CRATE, e.g. make test-backend CRATE=appv3-agent FILTER=team::"; exit 1; }
	$(LOCK) cargo nextest run --manifest-path appv3/Cargo.toml -p $(CRATE) --locked --test-threads $(JOBS) $(FILTER)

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

verify: verify-backend verify-scripts verify-web verify-docs verify-version ## Run the portable pre-merge contract

# Static checks only, so the pre-push hook can afford to run it every time.
# The command ACL is here because a missing entry compiles, passes every
# cargo check, and fails at runtime.
verify-quick: static-scans guardrails verify-docs verify-version fmt-backend fmt-shell-core fmt-cloud web-static ## Fast static checks (seconds): guardrails, secrets, portable tests, docs, versions, cargo fmt, web lint + types; the pre-push hook runs it

static-scans:
	python3 scripts/check_no_secrets.py
	python3 scripts/check_portable_tests.py

# Steps that several verify-* targets need. Make runs a prerequisite once per
# invocation, so `verify-changed` (verify-quick plus the selected targets)
# formats and lints each surface once.
fmt-backend:
	cargo fmt --all --check --manifest-path appv3/Cargo.toml

fmt-shell-core:
	cd native/shell-core && cargo fmt --check

fmt-cloud:
	cd native/cloud && cargo fmt --check

web-static:
	cd web && bun run lint
	cd web && bun run typecheck

verify-changed: ## Run verify-quick plus the verify-* targets covering the paths changed since the upstream branch
	python3 scripts/verify_changed.py

# Structure checks that read files only (no compiler), so they run in about a
# second anywhere, CI's Python-only docs job included.
guardrails: ## Structure checks (a second): crate and web import layers, unsafe policy, folder width, file sizes, Tauri command ACL
	@# Every check runs even after one fails, so a known failure cannot hide a new one.
	@status=0; for check in check_layers check_folder_width check_file_size check_tauri_commands; do \
		echo "python3 scripts/$$check.py"; python3 scripts/$$check.py || status=1; \
	done; exit $$status

# The repository has no Python project; the tooling tests install their few
# deps into the local, git-ignored .venv.
SCRIPTS_VENV := .venv

$(SCRIPTS_VENV)/bin/python:
	python3 -m venv $(SCRIPTS_VENV)

verify-scripts: $(SCRIPTS_VENV)/bin/python ## Test maintainer scripts, installers, and release/workflow contracts
	$(SCRIPTS_VENV)/bin/python -m pip install -q --disable-pip-version-check pytest pytest-xdist pyyaml pillow
	$(LOCK) $(SCRIPTS_VENV)/bin/python -m pytest scripts/tests -q -n 4 --ignore=scripts/tests/test_sign_macos_release.py

# Signs and packs a real app and DMG (about 20 s, macOS only), so it runs
# when the signing script changes and before a release, not on every verify.
verify-signing: $(SCRIPTS_VENV)/bin/python ## Test the macOS release signing script (macOS; verify-changed and releases run it)
	$(SCRIPTS_VENV)/bin/python -m pip install -q --disable-pip-version-check pytest
	$(LOCK) $(SCRIPTS_VENV)/bin/python -m pytest scripts/tests/test_sign_macos_release.py -q

# verify_changed.py narrows WEB_TESTS to the tests Bun's --changed picks,
# and lists the tests that read files from disk (Bun cannot see those
# dependencies) in WEB_DISK_TESTS.
WEB_TESTS ?=
WEB_DISK_TESTS ?=

verify-web: web-static ## Lint, type-check, and test the web frontend
	cd web && $(LOCK) bun test --parallel=$(JOBS) $(WEB_TESTS)
	$(if $(strip $(WEB_DISK_TESTS)),cd web && $(LOCK) bun test --parallel=$(JOBS) $(WEB_DISK_TESTS))

verify-docs: ## Validate documentation links, metadata, and repository references
	python3 scripts/validate_docs.py

verify-version: ## Verify release-facing versions stay synchronized
	scripts/check_version_consistency.sh

verify-native: verify-shell-core verify-cloud verify-desktop verify-mobile ## Run shared-crate, cloud, desktop, and mobile Rust checks (requires native build dependencies)

verify-cloud: fmt-cloud ## Format-check, lint, and test the OpenAgentd Cloud protocol crate (vectors, flows, release host pin)
	cd native/cloud && $(LOCK) cargo clippy --all-targets --all-features -- -D warnings
	cd native/cloud && $(LOCK) cargo test --all-features -- --test-threads $(JOBS)

verify-shell-core: fmt-shell-core ## Format-check, lint, and test the Rust crate shared by both native shells (no Tauri deps)
	cd native/shell-core && $(LOCK) cargo clippy --all-targets -- -D warnings
	cd native/shell-core && $(LOCK) cargo test -- --test-threads $(JOBS)

verify-desktop: ## Check, test, and lint the desktop Rust crate
	python3 scripts/check_tauri_commands.py desktop/src-tauri
	cd desktop/src-tauri && TAURI_CONFIG="$$(cat tauri.dev.conf.json)" $(LOCK) cargo test --locked -- --test-threads $(JOBS)
	cd desktop/src-tauri && TAURI_CONFIG="$$(cat tauri.dev.conf.json)" $(LOCK) cargo clippy --locked --all-targets -- -D warnings

verify-mobile: ## Check and lint the mobile Rust crate
	python3 scripts/check_tauri_commands.py mobile/src-tauri
	cd mobile/src-tauri && TAURI_CONFIG='{"bundle":{"icon":["icons/icon.png"]}}' $(LOCK) cargo clippy --locked --all-targets -- -D warnings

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
# keeps growing. Anything still needed is rebuilt. It takes the machine lock:
# a fresh build links outputs whose mtime is old, so deleting them under a
# running verify breaks it.
DAYS = 2
clean-stale: ## Delete appv3 build outputs untouched for DAYS days (default 2); cargo rebuilds what is still needed
	@du -sh appv3/target 2>/dev/null || true
	@$(LOCK) sh -c 'for dir in appv3/target/*/deps appv3/target/*/incremental appv3/target/*/build appv3/target/*/.fingerprint; do \
		[ -d "$$dir" ] && find "$$dir" -mindepth 1 -maxdepth 1 -mtime +$(DAYS) -exec rm -rf {} +; \
	done; true'
	@du -sh appv3/target 2>/dev/null || true

help: ## Show this help message
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-15s\033[0m %s\n", $$1, $$2}'
