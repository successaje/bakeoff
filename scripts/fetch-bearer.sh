#!/usr/bin/env bash
# Fetches Bearer's locked contract and its sandbox signer to target/near/, for the sandbox tests
# of vault prizes.
#
# Bearer (github.com/successaje/bearer) is a separate project by the same author. bearer.wasm is
# the build locked on bearer.testnet (code hash PEsHBVDKpZ3fdpmfsJekrt52amLARnwRLWNXLQDVq1S), and
# mock_signer.wasm stands in for NEAR's MPC signer in a sandbox. Both come from that repository at
# a pinned commit and are checked by SHA-256, so the tests run against exactly the code deployed.
# BEARER_RES copies them from a checkout's contracts/res instead; the hashes are checked either way.
set -euo pipefail
cd "$(dirname "$0")/.."

COMMIT=a5c0264cbf20c15231eced9ab6db78d65a36d623
BASE="https://raw.githubusercontent.com/successaje/bearer/$COMMIT/contracts/res"
mkdir -p target/near

sha256() {
  python3 -I -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$1"
}

while read -r name out expected; do
  dest="target/near/$out.wasm"
  if [ -f "$dest" ] && [ "$(sha256 "$dest")" = "$expected" ]; then
    continue
  fi
  if [ -n "${BEARER_RES:-}" ]; then
    cp "$BEARER_RES/$name.wasm" "$dest.part"
  else
    curl -fsSL -o "$dest.part" "$BASE/$name.wasm"
  fi
  actual=$(sha256 "$dest.part")
  if [ "$actual" != "$expected" ]; then
    rm -f "$dest.part"
    echo "$name.wasm hashes to $actual, not the pinned $expected" >&2
    exit 1
  fi
  mv "$dest.part" "$dest"
done <<'EOF'
bearer bearer 05b2750673387a0328157935c7238cc810016bb081a1bf639782a50e59248619
mock_signer bearer_mock_signer 8313f0b701d5ed4f18048641f335e7da005ea6541e5c3469f0645a671f9dddcf
EOF
echo "target/near/bearer.wasm: Bearer's locked build, code hash $(scripts/code-hash.sh target/near/bearer.wasm)"
