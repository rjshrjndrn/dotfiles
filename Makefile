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

falco-install: ## Install Falco and its dashboard, 127.0.0.1:2802, from mise (Linux, asks for sudo)
	@stow mise -t ~/ \
		&& mise install --system http:falco github:falcosecurity/falcosidekick \
		&& $(MAKE) --no-print-directory falco-check \
		&& mise bootstrap --only files,services

FALCO := /usr/local/share/mise/installs/http-falco/latest
FALCO_CONF := mise/.config/mise/conf.d/falco

falco-check: ## Check that your own Falco rules are valid. A bad rule can stop Falco (no sudo)
	@$(FALCO)/usr/bin/falco -c $(FALCO_CONF)/falco.yaml \
		-V $(FALCO)/etc/falco/falco_rules.yaml -V $(FALCO_CONF)/local_rules.yaml >/dev/null \
		&& echo "Falco rules are valid"

falco-restart-test: ## Check that Falco restarts after an upgrade, with a fake Falco (no sudo, about 1 min)
	@mise/.config/mise/conf.d/falco/test_restart.sh

falco-test: ## Check the live Falco service: root-owned, active, sends alerts (asks for sudo)
	@mise/.config/mise/conf.d/falco/test_falco.sh

wezterm-test: ## Run wezterm config tests (isolated HOME, real mux untouched)
	@for t in wezterm/tests/test_*.sh; do $$t 2>/dev/null || exit 1; done

tmux-test: ## Run pi-tmux.sh tests (isolated tmux server, stub notify-send)
	@tmux/tests/test_pi_tmux.sh

agent-usage-test: ## Run pi -> Claude token sync tests (temp HOME, no network)
	@python3 omarchy/agent-usage/tests/test_sync.py

agent-usage-install: ## Feed Omarchy Claude limit bars from pi's login (user timer)
	@stow -d omarchy agent-usage -t ~/ --no-folding --ignore='^tests$$' \
		&& systemctl --user daemon-reload \
		&& systemctl --user enable --now pi-claude-token-sync.timer

PIPANE_ENV := $(HOME)/.config/pipane/env

pipane-install: ## pipane web UI as user unit, HTTPS on tailnet via tailscale serve
	@stow pipane -t ~/ --no-folding --ignore='^tests$$'
	@if [ ! -f $(PIPANE_ENV) ]; then \
		mkdir -p $(dir $(PIPANE_ENV)) && umask 077 \
		&& printf 'PIPANE_AUTH_TOKEN=%s\nPI_PUBLIC_HOSTNAME=%s\n' \
		"$$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')" \
		"$$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")')" > $(PIPANE_ENV); fi
	@systemctl --user daemon-reload && systemctl --user enable --now pipane.service
	@sudo tailscale serve --bg 8222

pipane-test: ## Check pipane unit, token auth and tailnet HTTPS (live)
	@pipane/tests/test_service.sh

PI_AGENT := pi/.pi/agent

pi-lsp-test: ## Run pi lsp generator unit tests (no network)
	@python3 -m unittest discover -s $(PI_AGENT)/__tests__ -p 'test_lsp_gen.py'

pi-lsp-live-test: ## Run pi lsp live tests (model calls, downloads servers)
	@bash $(PI_AGENT)/__tests__/omp-lsp-live.sh && bash $(PI_AGENT)/__tests__/omp-lsp-mise-x-live.sh

pi-sec-test: ## Run /sec extension unit tests (no network)
	@cd $(PI_AGENT) && node acm-lib/node_modules/vitest/vitest.mjs run __tests__/sec-*.test.ts

pi-tsconfig-test: ## Check tsc sees real pi types in pi extensions (no network)
	@bash $(PI_AGENT)/__tests__/omp-tsconfig.sh

pi-lsp-gen: ## Write lsp.servers in pi settings.json from omp-lib/lsp-servers.toml
	@python3 $(PI_AGENT)/omp-lib/lsp_gen.py --table $(PI_AGENT)/omp-lib/lsp-servers.toml --settings $(PI_AGENT)/settings.json

sk-test: ## Run sk SSH key loader tests (temp HOME, real gopass store untouched)
	@zsh/tests/test_sk.sh

pi-pinentry-test: ## Run tests for the gopass PIN popup of pi (temp HOME and tmux, real gopass store untouched)
	@zsh/tests/test_pi_pinentry.sh

git-ssh-gopass-test: ## Run git-ssh-gopass tests (temp HOME, real gopass store untouched)
	@zsh/tests/test_git_ssh_gopass.sh

runtime-dir-test: ## Check that logins without XDG_RUNTIME_DIR get it (Linux; no change on macOS)
	@zsh/tests/test_runtime_dir.sh

secrets-test: ## Run tests for secrets in pi, opencode, claude, mise (temp HOME)
	@zsh/tests/test_secrets.sh

or-aws-test: ## Run or-aws MFA login tests (temp HOME, no network, real gopass store untouched)
	@zsh/tests/test_or_aws.sh

kk-test: ## Run kk kubeconfig loader and Tab tests (temp HOME, real gopass store untouched)
	@zsh/tests/test_kk.sh

kitty-test: ## Run kitty kitten tests (uses kitty's bundled python)
	@for t in kitty/tests/test_*.py; do kitty +launch $$t || exit 1; done

dotfiles-test: ## Check that `mise dot apply` links the home packages (macOS, temp HOME)
	@zsh/tests/test_dotfiles.sh
