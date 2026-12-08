#!/usr/bin/env bash
# Builds the challenge contract, the listing registry and the mocks of
# OutLayer, wrap.near and intents.near, fetches Bearer's locked contract for
# the vault-prize tests, then runs the sandbox end-to-end tests against a local
# NEAR node.
#
# Needs cargo-near 0.13+ (set CARGO_NEAR to use a specific binary). The first
# run downloads the NEAR sandbox binary.
set -euo pipefail
cd "$(dirname "$0")/.."

CARGO_NEAR="${CARGO_NEAR:-cargo-near}"
# The working tree as it is, with the local toolchain: the tests need no Docker or commit.
REPRODUCIBLE=0 scripts/build-contract.sh
REPRODUCIBLE=0 scripts/build-contract.sh registry
for mock in mock-outlayer mock-wnear mock-intents; do
  "$CARGO_NEAR" near build non-reproducible-wasm \
    --manifest-path "tools/$mock/Cargo.toml" \
    --out-dir target/near
done

scripts/fetch-bearer.sh

cargo test -p bakeoff-integration-tests -- --ignored --test-threads 1 "$@"
