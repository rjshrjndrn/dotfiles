help: ## Prints help for targets with comments
	@awk 'BEGIN {FS = ":.*##"; printf "\nUsage:\n  make \033[36m<target>\033[0m\n"} /^[a-zA-Z_0-9-]+:.*?##/ { printf "  \033[36m%-25s\033[0m %s\n", $$1, $$2 } /^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5) } ' $(MAKEFILE_LIST)

secrets-get: ## Get secrets from doppler
	@doppler secrets download \
     -p lap -c shell \
     --no-file --format=env \
     | sed 's/^/export /'
secrets-set: ## Upsert secrets from stdin to doppler: cat file | make secrets-set
	@sed 's/^export //' | grep -v '^DOPPLER_' \
		| doppler secrets upload /dev/stdin -p lap -c shell --silent \
		&& echo "done" || { echo "failed" >&2; exit 1; }

hypr-test: ## Run hyprland live tests (blanks screens briefly)
	@for t in omarchy/hypr/tests/test_*.sh; do $$t || exit 1; done

secrets-dispatcher-install: ## Opt-in: gate keyring access with secrets-dispatcher (units + latest/ drop-in)
	@secrets-dispatcher service install \
		&& stow secrets-dispatcher -t ~/ --no-folding \
		&& systemctl --user daemon-reload \
		&& systemctl --user restart secrets-dispatcher.service

secrets-dispatcher-uninstall: ## Remove secrets-dispatcher, restore stock gnome-keyring (safe to re-run)
	@stow -D secrets-dispatcher -t ~/ --no-folding
	@if ls $$HOME/.config/systemd/user/secrets-dispatcher*.service >/dev/null 2>&1; then \
		secrets-dispatcher service uninstall; fi
	@rmdir $$HOME/.config/systemd/user/secrets-dispatcher.service.d 2>/dev/null || true
	@systemctl --user daemon-reload \
		&& systemctl --user restart gnome-keyring-daemon.service

secrets-dispatcher-test-disabled: ## Check stock gnome-keyring serves secrets and no dispatcher is left (live)
	@secrets-dispatcher/tests/test_disabled.sh

secrets-dispatcher-test: ## Check secrets-dispatcher runs mise latest/ and gates keyring access (live)
	@secrets-dispatcher/tests/test_latest.sh

wezterm-test: ## Run wezterm config tests (isolated HOME, real mux untouched)
	@for t in wezterm/tests/test_*.sh; do $$t 2>/dev/null || exit 1; done

agent-usage-test: ## Run pi -> Claude token sync tests (temp HOME, no network)
	@python3 omarchy/agent-usage/tests/test_sync.py

agent-usage-install: ## Feed Omarchy Claude limit bars from pi's login (user timer)
	@stow -d omarchy agent-usage -t ~/ --no-folding --ignore='^tests$$' \
		&& systemctl --user daemon-reload \
		&& systemctl --user enable --now pi-claude-token-sync.timer
