#!/usr/bin/env bash
# Shared `.env` helpers for the sandbox scripts. Sourced, never executed.
#
# The sandbox `.env` lives on the host and outlives a code change: it is created once
# from `.env.example` and then edited by the operator and by `sandbox-up.sh`. When a key
# is retired, the stale line keeps overriding the compose default long after the file
# that documented it is gone, so the scripts prune it on every boot instead of asking
# the operator to remember.

if [ -n "${SANDBOX_ENV_SH:-}" ]; then
	return 0
fi
SANDBOX_ENV_SH=1

# Drop one `KEY=...` line from an env file.
#
# Returns 0 when a line was removed (the caller logs it), 1 when the key was absent
# (idempotent re-run), and still leaves every other key and comment untouched.
sandbox_drop_env_key() {
	local file="$1" key="$2"
	[ -f "$file" ] || return 1
	grep -q "^${key}=" "$file" || return 1
	sed -i "/^${key}=/d" "$file"
	return 0
}
