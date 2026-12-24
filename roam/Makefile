# Node 26 comes from mise. The commands below run in this folder only.
NODE := mise x node@26 --
TEST := $(NODE) node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000

.PHONY: help install test demo

help: ## Show the commands
	@grep -hE '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "%-10s %s\n", $$1, $$2}'

install: ## Install the exact packages of package-lock.json
	$(NODE) npm ci --no-audit --no-fund

test: ## Run all tests (test server and faux model, no network)
	$(TEST) "tui/test/*.test.mjs"

demo: ## Run the terminal in a private tmux and check the screen
	$(NODE) sh tui/test/demo.sh
