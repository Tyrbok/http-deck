#!/bin/sh

# Only a person at a terminal may approve an access request interactively.
# Explicit fingerprints are passed through unchanged, never refreshed silently.
set -u

orca=${1:-orca}
plugin_dir=${2:-.}
approval=${3:-}

set -- "$orca" plugin dev load "$plugin_dir"
if [ -n "$approval" ]; then
	set -- "$@" --approve "$approval"
fi

if output=$("$@" 2>&1); then
	printf '%s\n' "$output"
	exit 0
else
	status=$?
fi
printf '%s\n' "$output"

if [ "$status" -ne 3 ] || [ -n "$approval" ]; then
	exit "$status"
fi

if ! test -t 0 || ! test -t 1; then
	printf '%s\n' 'Approval pending. Run make dev/install in your terminal or approve in Orca Settings.' >&2
	exit 3
fi

# Orca's human-readable output prints one fingerprint on its own line.
# Refuse to approve if that output changes or contains ambiguous fingerprints.
fingerprint=$(printf '%s\n' "$output" | awk '
	$1 == "Fingerprint:" && NF == 2 && $2 ~ /^ap1-[[:xdigit:]]+$/ {
		fingerprint = $2
		count++
	}
	END { if (count == 1) print fingerprint }
')
if [ -z "$fingerprint" ]; then
	printf '%s\n' 'Could not identify a unique approval fingerprint. Use Orca Settings to review and approve.' >&2
	exit 3
fi

printf '\nApprove and load this plugin with the permissions shown above? [y/N] '
if ! IFS= read -r answer; then
	printf '\n%s\n' 'Not approved. The plugin remains pending approval.'
	exit 3
fi
case "$answer" in
	y|Y|yes|Yes|YES)
		exec "$orca" plugin dev load "$plugin_dir" --approve "$fingerprint"
		;;
	*)
		printf '%s\n' 'Not approved. The plugin remains pending approval.'
		exit 3
		;;
esac
