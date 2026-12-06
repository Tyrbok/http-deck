ORCA ?= orca
PLUGIN_DIR := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))
PLUGIN_KEY := local.http-requests
APPROVAL ?=
FILE ?= $(PLUGIN_DIR)/examples/requests.http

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
