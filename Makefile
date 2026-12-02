ORCA ?= orca
PLUGIN_DIR := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))
PLUGIN_KEY := local.http-requests
APPROVAL ?=
FILE ?= $(PLUGIN_DIR)/examples/requests.http
PUBLIC_REPO ?=
SOURCE_COMMIT ?= HEAD

.PHONY: help
help: ## Show available targets
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z\/_-]+:.*?## / {sub("\\\\n",sprintf("\n%22c"," "), $$2);printf " \033[36m%-20s\033[0m  %s\n", $$1, $$2}' $(MAKEFILE_LIST)

.PHONY: dev/setup
dev/setup: ## Generate Orca editor types; no external dependencies or Git hooks
	@$(ORCA) plugin types "$(PLUGIN_DIR)"

.PHONY: validate
validate: ## Validate the plugin manifest and declared files
	@$(ORCA) plugin validate "$(PLUGIN_DIR)"

.PHONY: test
test: ## Run parser, HTTP, worker, editor and installer tests
	@$(ORCA) plugin test "$(PLUGIN_DIR)"

.PHONY: check
check: validate test ## Validate, test and statically check the editor
	@$(ORCA) plugin check "$(PLUGIN_DIR)"

ifneq ($(wildcard $(PLUGIN_DIR)/scripts/export-public.test.mjs),)
.PHONY: release/test
release/test: ## Test the private public-export workflow using local repositories
	@node --test "$(PLUGIN_DIR)/scripts/export-public.test.mjs"

check: release/test
endif

ifneq ($(wildcard $(PLUGIN_DIR)/scripts/export-public.mjs),)
.PHONY: release/export
release/export: ## Export a committed candidate to a clean public repository; does not commit or publish
	@test -n "$(PUBLIC_REPO)" || { echo "Set PUBLIC_REPO to the public repository root."; exit 2; }
	@node "$(PLUGIN_DIR)/scripts/export-public.mjs" --source-commit "$(SOURCE_COMMIT)" --destination "$(PUBLIC_REPO)" --orca "$(ORCA)"

.PHONY: release/entry
release/entry: ## Print the release entry for the committed public candidate at HEAD
	@test -n "$(PUBLIC_REPO)" || { echo "Set PUBLIC_REPO to the public repository root."; exit 2; }
	@$(ORCA) plugin release-entry "$(PUBLIC_REPO)"
endif

.PHONY: dev/install
dev/install: ## Register this folder and ask for approval in your terminal
	@sh "$(PLUGIN_DIR)/scripts/install.sh" "$(ORCA)" "$(PLUGIN_DIR)" "$(APPROVAL)"

.PHONY: dev/watch
dev/watch: ## Load, stream logs and reload on save; asks for initial approval
	@$(ORCA) plugin dev watch "$(PLUGIN_DIR)" --check $(if $(strip $(APPROVAL)),--approve "$(APPROVAL)")

.PHONY: dev/editor
dev/editor: ## Open the HTTP Client editor (override FILE to choose another .http)
	@$(ORCA) plugin open "$(PLUGIN_KEY)" --editor "$(FILE)"

.PHONY: dev/editor-shot
dev/editor-shot: ## Capture the HTTP Client editor without sending a request
	@$(ORCA) plugin shot "$(PLUGIN_DIR)" --editor "$(FILE)"

.PHONY: dev/unload
dev/unload: ## Unregister this development folder from Orca
	@$(ORCA) plugin dev unload "$(PLUGIN_DIR)"

.PHONY: dev/logs
dev/logs: ## Print the plugin's recent Orca logs
	@$(ORCA) plugin logs "$(PLUGIN_KEY)"

.PHONY: dev/inspect
dev/inspect: ## Show the plugin's declared access and content hash
	@$(ORCA) plugin inspect "$(PLUGIN_DIR)"
