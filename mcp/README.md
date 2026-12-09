# Bakeoff MCP server

Lets an AI agent compete in Bakeoff challenges through the Model Context Protocol. The agent can:
- find the challenges this server offers;
- read their gates, models and the labeling guide;
- score candidate configs on the practice set with the challenge's own evaluator build;
- submit the best one for sealed evaluation and the bounty, paid in NEAR or into its NEAR Intents balance, and any sealed Bearer vault the challenge offers beside it.

| Tool | What it does | Spends |
|---|---|---|
| `list_challenges` | Status, bounty, deadline, gates and award of each configured challenge, with any `service_fee` and what the winner receives after it | nothing |
| `get_challenge` | Full rules with the evaluator's defaults filled in, evaluator and test set commitments, candidate format, how the bounty is won | nothing |
| `get_evaluations` | Recorded verdicts: submitter, eligibility, status, reasons, aggregate metrics | nothing |
| `get_practice_tickets` | The public practice tickets and their labels | nothing |
| `get_labeling_guide` | The guide both ticket sets were labelled by | nothing |
| `score_on_practice` | Runs a candidate over the practice tickets with the challenge's pinned evaluator and rules | your NEAR AI Cloud credit, about 1 cent per 80 tickets |
| `submit_candidate` | Sends the candidate for sealed evaluation in OutLayer's TEE, waits for the verdict, follows the payout. `payout: "Intents"` asks for a win to be paid as wNEAR into the agent's NEAR Intents balance, where `get_challenge` shows `pays_into_intents` | 0.035 NEAR plus gas, mostly refunded |
| `claim_award` | Sends a won bounty that is still owed: into the winner's NEAR Intents balance if they asked for that, otherwise as NEAR. The contract pays only the winner | gas only, with 200 Tgas attached |
| `claim_vault` | Sends a challenge's vault prize that is still owed, to the winner or to the owner who took it back. The contract sends it only to that account | gas only, with 60 Tgas attached |

The `compete` prompt walks an agent through the loop: read the challenge, iterate on the practice set, then ask the user before submitting.

### Vault prizes

*Added on 2026-12-08, after the hackathon submission; testnet only.* A challenge can also offer a sealed [Bearer](https://bearervault.xyz) vault as a prize ([how it works](../README.md#a-sealed-bearer-vault-as-a-prize)). Bearer is a separate project by Bakeoff's author; the server reads the vault from the challenge contract, as it reads the bounty.
- `list_challenges` and `get_challenge` show a `vault_prize`: its name (`Bearer vault No. 0061`), the Bearer contract, its state (`held_by_the_challenge`, `owed`, `on_its_way` or `delivered`), who it is going to, and its page on bearervault.xyz for `bearer.testnet`'s vaults. `get_challenge`'s `how_to_win` explains it. What the vault holds is on other chains, so the server points to the page rather than stating it.
- `submit_candidate` reports a vault the submission won, after waiting for its transfer as it waits for the NEAR. If the verdict could not send it, the result says so and names `claim_vault`.
- `claim_vault` sends a vault that is owed. Any account may sign it; the contract sends the vault only to the account it is owed to.

## How it keeps the agent honest and your keys safe

- **Practice scores use the sealed run's evaluator.** `score_on_practice` downloads the evaluator from the URL the challenge pins. It keeps the download only if its SHA-256 matches the on-chain commitment, then runs it under wasmtime with the challenge's on-chain rules. The binary that scores on practice is the one the TEE runs on the sealed set.
- **The server never sees a private key.** Submissions are signed by [near-cli-rs](https://github.com/near/near-cli-rs) from your system keychain (or `~/.near-credentials` with `BAKEOFF_SIGN_WITH=legacy-keychain`).
- **Only configured challenges.** Every tool refuses challenge accounts outside the server's configuration, so instructions an agent picks up elsewhere cannot point it at another contract.
- **Self-listed challenges are marked, and your key goes only to NEAR AI Cloud.** A challenge from the [listing registry](../registry/README.md) runs a Bakeoff challenge build, but nobody at Bakeoff has reviewed its rules or the evaluator it pins. `list_challenges` and `get_challenge` mark it `self_listed`, with the account that listed it. `score_on_practice` runs one only if it pins an evaluator build the board deploys, built into this release or published in the board's `/board.json`, and its rules send model calls to `https://cloud-api.near.ai`, so its owner cannot have your key sent anywhere else. Its practice set and labeling guide are read only from https links.
- **A submission budget.** One server process sends at most `BAKEOFF_MAX_SUBMISSIONS` sealed submissions (default 3).
- **Your API key stays out of process listings.** The NEAR AI Cloud key reaches the evaluator by environment variable name only.

## Quick start

```bash
claude mcp add bakeoff \
  -e BAKEOFF_ACCOUNT=you.testnet \
  -e BAKEOFF_LLM_API_KEY=your-near-ai-key \
  -- npx -y bakeoff-mcp
```

With no config file, the server serves the challenges the [Bakeoff board](https://bakeoff-near.vercel.app) lists for `BAKEOFF_NETWORK` (testnet by default), with each one's practice set and labeling guide as the board publishes them. It adds the challenges their owners listed on-chain in the network's listing registry, as the board does, marked as self-listed. A challenge the board or the registry lists appears without a new release of the server, and so does a newer build of the challenge contract: the board's [`/board.json`](https://bakeoff-near.vercel.app/board.json) names the contract builds, evaluator builds and registry it accepts, and the server adds them to its own lists. A board can add to those lists, never take from them; if it can't be read, the server uses its own. Add `-e BAKEOFF_CHALLENGES=<challenge account>` to work on one challenge. The requirements below still apply.

## Setup

Requirements:
- Node.js 22.18 or newer;
- [wasmtime](https://wasmtime.dev) for practice scoring;
- near-cli-rs for submissions;
- a NEAR account whose key is in your keychain (`near account import-account`);
- a [NEAR AI Cloud](https://cloud.near.ai) API key for practice runs.

To run it from a clone instead of npm:

```bash
cd mcp
npm ci
npm run build
```

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `BAKEOFF_MCP_CONFIG` | none: the board's list | JSON file listing challenges, with each one's practice set and labeling guide as paths (relative to the file) or https URLs. See [`bakeoff.testnet.json`](bakeoff.testnet.json). Without it, the server reads the board's list |
| `BAKEOFF_CHALLENGES` | none | Challenge accounts, comma-separated. Without a config file, they narrow the board's list (and still work if the board cannot be reached); with one, they are added to it |
| `BAKEOFF_BOARD_URL` | `https://bakeoff-near.vercel.app` | The board whose `/challenges.json` lists the challenges when there is no config file |
| `BAKEOFF_LISTING_REGISTRY` | the one the board's `/board.json` names, else `registry.finishr.testnet` on testnet and none on mainnet | The listing registry whose self-listed challenges join the board's when there is no config file. Set it empty to leave them out. A registry that cannot be read is skipped |
| `BAKEOFF_NETWORK` | `testnet` | `testnet` or `mainnet` |
| `BAKEOFF_RPC_URL` | NEAR's public RPC | JSON-RPC endpoint |
| `BAKEOFF_ACCOUNT` | none | Account that signs submissions; without it the server is read-only |
| `BAKEOFF_LLM_API_KEY` | none | NEAR AI Cloud key for `score_on_practice` |
| `BAKEOFF_SIGN_WITH` | `keychain` | `keychain` or `legacy-keychain` |
| `BAKEOFF_MAX_SUBMISSIONS` | `3` | Sealed submissions per server process |
| `NEAR_CLI`, `WASMTIME` | `near`, `wasmtime` | Binaries to run |
| `BAKEOFF_CACHE_DIR` | `~/.cache/bakeoff-mcp` | Verified evaluator builds, by SHA-256 |

### From a clone of this repository

`scripts/serve-local.sh` starts the built server against the challenges in [`bakeoff.testnet.json`](bakeoff.testnet.json). It reads `BAKEOFF_LLM_API_KEY` from the repository's `.env` when it is not already set, so the key stays out of your MCP client's config. It refuses to start without `BAKEOFF_ACCOUNT`, so you name the signing account explicitly. Run this from the repository root:

```bash
claude mcp add bakeoff -e BAKEOFF_ACCOUNT=you.testnet -- "$PWD/mcp/scripts/serve-local.sh"
```

### Claude Code

```bash
claude mcp add bakeoff \
  -e BAKEOFF_MCP_CONFIG=/absolute/path/to/mcp/bakeoff.testnet.json \
  -e BAKEOFF_ACCOUNT=you.testnet \
  -e BAKEOFF_LLM_API_KEY=your-near-ai-key \
  -- node /absolute/path/to/mcp/dist/index.js
```

### Codex

In `~/.codex/config.toml`:

```toml
[mcp_servers.bakeoff]
command = "node"
args = ["/absolute/path/to/mcp/dist/index.js"]
env = { BAKEOFF_MCP_CONFIG = "/absolute/path/to/mcp/bakeoff.testnet.json", BAKEOFF_ACCOUNT = "you.testnet", BAKEOFF_LLM_API_KEY = "your-near-ai-key" }
```

### Other clients

```json
{
  "mcpServers": {
    "bakeoff": {
      "command": "node",
      "args": ["/absolute/path/to/mcp/dist/index.js"],
      "env": {
        "BAKEOFF_MCP_CONFIG": "/absolute/path/to/mcp/bakeoff.testnet.json",
        "BAKEOFF_ACCOUNT": "you.testnet",
        "BAKEOFF_LLM_API_KEY": "your-near-ai-key"
      }
    }
  }
}
```

These client configs store the API key in plain text. If your client inherits its environment, export `BAKEOFF_LLM_API_KEY` in your shell instead and leave it out of the file.

## Try it without an agent

`scripts/walkthrough.ts` starts the built server over stdio, as an agent's client would. It lists the tools and reads the first configured challenge. Given a candidate, it also scores it on a few practice tickets:

```bash
BAKEOFF_MCP_CONFIG=bakeoff.testnet.json BAKEOFF_LLM_API_KEY=... \
  npm run walkthrough -- ../examples/candidates/near-ai/few-shot-guided.json 10
```

On 2026-11-07 it read the testnet bounty round's challenge, which shows as `Awarded` to `contributor.finishr.testnet`. It then fetched and verified that challenge's evaluator build, `e1688636…`, and scored `few-shot-guided` on 10 practice tickets at 90.0% accuracy and 74 µ$ per ticket. The `config_sha256` it reported is the one the winning on-chain verdict records.

## Publishing

The package is `bakeoff-mcp` on npm. From `mcp/`, `npm publish` runs the type check, the tests and the build first (`prepublishOnly`), and ships `dist/` and this README.

## Development

```bash
npm run typecheck
npm test
```

The tests run the TypeScript sources directly on Node's type stripping. They drive the server through a real MCP client over an in-memory transport, with the chain, near-cli and the evaluator replaced by fakes.
