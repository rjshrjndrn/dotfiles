# Node 26 comes from mise. The commands below run in this folder only.
NODE := mise x node@26 --
# pi and Roam get an empty home, so no test can read or change the user's files.
CLEAN := home=$$(mktemp -d) && trap 'rm -rf "$$home"' EXIT && $(NODE) env HOME="$$home" PI_CODING_AGENT_DIR="$$home/agent"
TEST := node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000

.PHONY: help install test demo page install-check model

help: ## Show the commands
	@grep -hE '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "%-14s %s\n", $$1, $$2}'

install: ## Install the exact packages, and the language servers for the tests
	$(NODE) npm ci --no-audit --no-fund
	$(NODE) npm ci --no-audit --no-fund --prefix ../pi/.pi/agent/tla-gate-lib
	mise install node@24 npm:typescript@7.0.2 pipx:basedpyright@1.40.2 aqua:astral-sh/ruff@0.17.7

test: ## Run all tests (test server and faux model, no network)
	@$(CLEAN) $(TEST) "ext/test/*.test.ts" "tree/test/*.test.ts" "tla-gate/test/*.test.ts" "machines/test/*.test.*" "tui/test/*.test.mjs"

demo: ## Run the terminal in a private tmux and check the screen, also that of acm
	@$(CLEAN) bash -c "bash tui/test/demo.sh && bash tui/test/acm.sh"

page: ## Check Roam's web page: it follows a move, and it shows acm (needs Firefox and tmux)
	@$(CLEAN) $(TEST) tui/test/page.mjs tui/test/acm-page.mjs

install-check: ## Install the 3 plugins with the real pi-roam in a new home, with its own server
	@$(CLEAN) bash tui/test/install.sh

model: ## Check the models (model/check.sh all: also the large ones)
	@tla-gate/model/check.sh && ext/model/check.sh && tree/model/check.sh && machines/model/check.sh && model/check.sh
