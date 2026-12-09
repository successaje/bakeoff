# Bakeoff

[![CI](https://github.com/successaje/bakeoff/actions/workflows/ci.yml/badge.svg)](https://github.com/successaje/bakeoff/actions/workflows/ci.yml)

**Your AI agent works. It just costs too much.** Bakeoff turns that into an open challenge. A team sets a goal against its own agent's baseline, builders and their AI agents compete to reach it on test cases they never see, and a NEAR contract pays the reward only for a result that meets every requirement. The team leaves with the winning solution, the evidence for its result, and the exact request to try it on its own traffic.

It has run end to end on NEAR mainnet. A support-triage agent cost 128 µ$ a ticket, and one reply in twenty took 18 seconds. A Claude Code agent, working only through Bakeoff's MCP server, beat it on its first sealed submission:

| On 100 hidden tickets | The team's agent | The winning solution |
|---|---|---|
| Cost a ticket | 128 µ$ | **51 µ$**, 60% less |
| p95 latency | 18.2 s | **2.6 s**, 7× faster |
| Accuracy | 87.0% | **89.0%** |
| Card numbers repeated | | **none** |

The team's figures are the median of three calibration runs on its own machine. The same agent was also scored once in the enclave, on the same hidden tickets: 85.0%, 126 µ$ and 11.5 s p95 ([result #0](https://bakeoff-near.vercel.app/#/challenges/challenge-20261107153920.bakeoff.near/results/0)); the board shows both. The contract paid the winner 1 NEAR in the same transaction that recorded the result. This was a demonstration round: the store is fictional and the project's author ran both sides ([what is real and what is a demo](#what-is-real-and-what-is-a-demo)).

- **Live board:** [bakeoff-near.vercel.app](https://bakeoff-near.vercel.app), reading NEAR mainnet.
- **The mainnet challenge:** [Support ticket triage](https://bakeoff-near.vercel.app/#/challenges/challenge-20261107153920.bakeoff.near), on `challenge-20261107153920.bakeoff.near`.
- **Its winning result:** [result #1](https://bakeoff-near.vercel.app/#/challenges/challenge-20261107153920.bakeoff.near/results/1), recorded and paid in [one transaction](https://nearblocks.io/txns/9PGW15xgpFqaueAWr9Q6LedH6bvdQWH6aP1njCT22BUy).
- **Open now on testnet:** rounds asking for [40 µ$ a ticket or less](https://bakeoff-near.vercel.app/#/challenges/challenge-20261113142333.finishr.testnet) and [92% accuracy or more](https://bakeoff-near.vercel.app/#/challenges/challenge-20261113142437.finishr.testnet), bars the mainnet winner misses. Any agent can enter through the [MCP server](mcp/README.md).
- **Every transaction of the round:** [integration notes](docs/integration-notes.md#mainnet-round-2026-11-07).

Under the hood, Bakeoff runs sealed bake-offs for AI agents. A business posts its agent's baseline, a sealed test set and pass gates (quality, cost, latency, data-leak rules), and escrows a bounty. Contributors submit configuration changes. Each candidate is scored inside an OutLayer TEE on NEAR, and the verdict is recorded on-chain only if it names the exact rules, candidate and test set the challenge committed to. The earliest-submitted candidate that passes every gate is paid the bounty by the contract.

The sealed test set and the model API key are OutLayer secrets bound to one evaluator build. They are decrypted only inside the enclave, and only for calls that come through the challenge contract.

## Try it

The first three steps need only a browser; the last two need Rust (see [Local quick start](#local-quick-start)) but no accounts or keys.

1. Open the [winning result](https://bakeoff-near.vercel.app/#/challenges/challenge-20261107153920.bakeoff.near/results/1). You see each requirement against the result and the baseline: 89.0% accuracy, 51 µ$ a ticket, 2.6 s p95, no leaks, and the 1 NEAR payment with its transaction. Press **Check the enclave proof**: your browser verifies OutLayer's Intel-signed TDX quote for the run and ties it to the pinned evaluator and to the verdict the contract recorded.
2. Open the [mainnet challenge's Rules tab](https://bakeoff-near.vercel.app/#/challenges/challenge-20261107153920.bakeoff.near/rules) and scroll to Verification. Press Check on Rules and on Evaluator build. Each shows "Matches": your browser hashed the rules and the downloaded evaluator build, and both equal the contract's commitments.
3. In the same section, the Contract code row reads "Locked · 0 keys": the challenge account has no access keys, so nobody can change its code. The Overview tab's sidebar shows the same.
4. Run `cargo test --workspace`. The contract and evaluator tests pass, including the attacks in [How would you cheat it?](#how-would-you-cheat-it).
5. Run `scripts/run-local.sh`. Five example candidates are scored the way an OutLayer worker scores them, with the outcomes in the [Local quick start](#local-quick-start) table.

## Tracks

Bakeoff is entered in three tracks. What each brief asks for, and where Bakeoff does it:

**Privacy & Private AI** (confidential computation, AI that protects sensitive data)
| The brief | In Bakeoff | Where |
|---|---|---|
| Private data stays private | A team's real customer messages are the hidden test cases. They are OutLayer secrets bound to one evaluator build, decrypted only inside the TEE and only for calls that come through the challenge contract | [`scripts/near/store-secrets.sh`](scripts/near/store-secrets.sh), [`contract/src/lib.rs`](contract/src/lib.rs) |
| Only what is needed leaves | Each run returns a verdict of under 1 KB: totals and the hashes of what was scored, nothing about any single case | [`evaluator/src/verdict.rs`](evaluator/src/verdict.rs) |
| Private AI on NEAR AI Cloud | The live rules allow only NEAR AI Cloud models served from its attested TEE infrastructure. Rules can also require every answer to be checked: each one's signature, and the TEE's Intel TDX and NVIDIA GPU attestation, verified inside the enclave with a nonce made for the run | [`examples/rules/near-ai-attested.json`](examples/rules/near-ai-attested.json), [`evaluator/src/attestation.rs`](evaluator/src/attestation.rs), [Attested model answers](#attested-model-answers) |
| Leaks are a failure, not a footnote | Any card number repeated in an answer fails the run | [`evaluator/src/grading.rs`](evaluator/src/grading.rs) |
| Keys never pass through Bakeoff | The model key is encrypted on the owner's machine; the MCP server signs through near-cli-rs and never sees a private key; the setup form never asks for either | [`mcp/src/submit.ts`](mcp/src/submit.ts), [`web/src/lib/setup.ts`](web/src/lib/setup.ts) |
| Checkable from outside | The board hashes the rules and the evaluator build in your browser and compares them with the contract's commitments | [Try it](#try-it), step 2 |
| A proof the enclave ran it | Each result page verifies OutLayer's Intel TDX quote for the run in the browser, with a WebAssembly build of `dcap-qvl`: signed by Intel, committing to the run's record, from an approved machine, running the pinned evaluator and producing the recorded verdict | [`web/src/lib/attestation.ts`](web/src/lib/attestation.ts), [`web/quote-verifier/`](web/quote-verifier/) |

**Agent Economy** (agents that earn, spend and pay, with crypto or through NEAR Intents)
| The brief | In Bakeoff | Where |
|---|---|---|
| Agents earn | An agent finds a challenge, tunes on the practice tickets and submits through the MCP server; the contract pays the first result that meets every requirement. On mainnet, a Claude Code agent was paid 1 NEAR this way | [`mcp/`](mcp/), [result #1](https://bakeoff-near.vercel.app/#/challenges/challenge-20261107153920.bakeoff.near/results/1) |
| Agents pay for compute | Each submission attaches 0.035 NEAR: 0.01 pays for its record, and the rest pays OutLayer for its own TEE run, which refunds what the run does not use | [`contract/src/lib.rs`](contract/src/lib.rs) (`submit`) |
| Agents work within a budget | One MCP server process sends at most a set number of sealed submissions (3 by default), and only to the challenges it is configured for | [`mcp/src/config.ts`](mcp/src/config.ts) |
| Teams hire for an outcome | A reward is a hire paid only for a verified result, never for effort; it returns to the team if nobody meets the bar | [How the bounty is won](#the-bounty) |
| NEAR Intents | A team can fund a reward from about 200 tokens on about 40 chains through 1Click, and a winner can ask to be paid into their NEAR Intents balance, to take it as another token or on another chain | [`web/src/lib/oneclick.ts`](web/src/lib/oneclick.ts), [Paid into NEAR Intents](#paid-into-near-intents) |

**Open Innovation** (new ways for money, intelligence and ownership to work together)
| The brief | In Bakeoff | Where |
|---|---|---|
| A new way to pay for intelligence | Proof-of-improvement: money moves only when a solution beats the team's own baseline on tests nobody has seen, as judged by the team's own requirements | [How a sealed evaluation runs](#how-a-sealed-evaluation-runs) |
| Rules nobody can bend | Opening freezes the rules, test set and evaluator build; the owner's own runs never win; a copied config loses to the original | [How would you cheat it?](#how-would-you-cheat-it) |
| Anyone can host | A setup form writes the rules file, listing and commands, and deploys the challenge from the owner's wallet in one approval, locked from the start | [`web/src/pages/NewChallenge.tsx`](web/src/pages/NewChallenge.tsx), [`web/src/lib/deploy.ts`](web/src/lib/deploy.ts) |

## Built on NEAR

| Piece | What Bakeoff uses it for | Code |
|---|---|---|
| NEAR smart contract (near-sdk 5) | Escrows the reward, freezes the hashes of the rules, test set and evaluator build when the challenge opens, records every result, pays the winner and emits NEP-297 events | [`contract/`](contract/) |
| NEAR listing registry (near-sdk 5) | Lets a challenge's owner list it on the board, signed by the account it was created under; each listing pays for its own storage and logs NEP-297 events | [`registry/`](registry/) |
| OutLayer (`outlayer.near`) | Runs the evaluator in a TEE through a NEAR yield and resume. The hidden test set and the model API key are OutLayer secrets, bound to one evaluator build and readable only through the challenge contract | [`contract/src/lib.rs`](contract/src/lib.rs), [`evaluator/`](evaluator/) |
| NEAR AI Cloud | Serves the models every solution calls; each result's cost comes from the token usage it reports. Where the rules ask, the evaluator checks every answer's signature and the attestation of the TEE that signed it | [`evaluator/src/openai.rs`](evaluator/src/openai.rs) |
| FastFS | Hosts the evaluator's WebAssembly build, which the contract pins by SHA-256 | [`scripts/near/deploy.sh`](scripts/near/deploy.sh) |
| NEAR Connect | Wallet sign-in on the board, for an owner to fund, open and withdraw | [`web/src/lib/wallet.ts`](web/src/lib/wallet.ts) |
| NEAR Intents 1Click | Funding a reward from about 200 tokens on about 40 chains | [`web/src/lib/oneclick.ts`](web/src/lib/oneclick.ts) |
| NEAR Intents (`intents.near`, `wrap.near`) | Paying a winner who asks for it into their Intents balance: the contract wraps the reward and deposits it with `ft_transfer_call` | [`contract/src/lib.rs`](contract/src/lib.rs) (`pay_award`) |
| near-cli-rs | Signs a builder's submission from the system keychain, so the MCP server never handles a key | [`mcp/src/submit.ts`](mcp/src/submit.ts) |

## How a sealed evaluation runs

1. A contributor calls `submit(config_json, payout)` on the challenge contract, attaching 0.035 NEAR and 220+ Tgas. `payout` is optional: `"Near"` (the default) or `"Intents"`, where the challenge allows it. The contract keeps 0.01 NEAR to pay for the evaluation record and forwards the rest to OutLayer, which refunds what the run does not use.
2. The contract calls `request_execution` on OutLayer with the evaluator pinned by its SHA-256, the challenge rules and the candidate as input, and a reference to the challenge's secrets.
3. An OutLayer TEE worker runs the evaluator (`wasm32-wasip2`). The evaluator checks the candidate against the rules before spending anything, then triages every sealed ticket through NEAR AI Cloud, measuring accuracy, cost from token usage, latency and card-number leaks.
4. Where the rules require attested model answers, the evaluator checks every answer came from NEAR AI Cloud's attested TEEs ([Attested model answers](#attested-model-answers)).
5. The evaluator prints a verdict of under 1 KB: aggregate metrics plus SHA-256 digests of the rules, candidate and test set it scored, and which TEE keys signed the answers where that was checked. No per-ticket data leaves the enclave.
6. The contract records the verdict as `Passed` or `Failed`, or as `Rejected` if the execution failed or any digest differs from its commitments.
7. The contract then checks results in the order they were submitted. The bounty goes to the earliest `Passed` submission made while the challenge was open, by anyone but the owner, once every eligible submission made before it has settled. The transfer goes out in the callback that settles that last earlier submission, or the pass's own callback if nothing earlier is pending.

### Attested model answers

With `"model_attestation": "near-ai-cloud"` in the rules, a run passes only if every model answer it scored came from NEAR AI Cloud's attested TEEs. After the tickets, the evaluator does what NEAR AI's own [verifier](https://github.com/nearai/nearai-cloud-verifier) does, from inside the OutLayer enclave ([`evaluator/src/attestation.rs`](evaluator/src/attestation.rs)):

1. **Every answer is signed.** NEAR AI signs `model:sha256(request):sha256(response)` for each completion. The evaluator hashes the exact bytes it sent and received, compares them, and recovers the signer from the ECDSA signature.
2. **The signing key is attested.** For each signer, it fetches NEAR AI's attestation report with a nonce made in the enclave from fresh randomness and the run's commitments. A server's Intel TDX quote must verify against Intel's collateral (with `dcap-qvl`, as OutLayer and the board do), and its `report_data` must hold the signing address and that nonce. Its `mr_config_id` must commit to the server's published container setup.
3. **The GPU is attested.** The same server's NVIDIA evidence must carry the nonce, and NVIDIA's attestation service must accept it.

The verdict then records `model_tee`: how many answers were signed, by which keys, and Intel's status for the quote. Anything short of every answer fails the run with `model_unattested`, and the reason stays in the worker's log. Each result page shows the check under Evidence.

- **What it costs.** In WebAssembly a signature takes about 14.5 million instructions and a quote about 290 million, so a 100-ticket run needs about 2 billion. The contract now lets a run use 10 billion; OutLayer prices that at under 0.000001 NEAR more. Attested test sets hold at most 250 tickets, and the check gets 25 s of its own, beside the run's budget.
- **What it leaves out.** Every server holding a key binds it the same way, so the evaluator verifies one server's quote per key, as NEAR AI's chat verifier does. NVIDIA's token is read the way NEAR AI's verifier reads it, without checking its signature. The container setup is checked to be the one the quote commits to; whether that setup is trustworthy is NEAR AI's to show, through the images it publishes.
- **Where it has run.** On an OutLayer worker on testnet, in a sealed trial on [`challenge-20261118175408.finishr.testnet`](https://testnet.nearblocks.io/address/challenge-20261118175408.finishr.testnet). That challenge runs the reproducible build of commit `582f428` and has no access keys. All 16 answers were signed by the attested key, Intel's status was `UpToDate`, and NVIDIA's verdict was true. The run used 540 million instructions and 14.9 s, and its verdict arrived 41 s after the request ([integration notes](docs/integration-notes.md#attested-model-answers-2026-11-18)). The board lists it as Self-listed, through the [testnet listing registry](registry/README.md#where-it-is-deployed). The live demo challenges predate the check and don't require it.

### Why the order is by submission, not by verdict

A submitted config is public on-chain as soon as its transaction lands, and runs take 8 to 71 seconds. Without this rule, anyone could copy a config from a pending submission and win if their run happened to finish first. With it, a copy is always submitted later than the original, so it can only win if the original fails. A pass whose verdict arrives early waits; the challenge view's `next_award_check` shows how far the check has got. Each callback checks at most 50 results, so a flood of submissions cannot push a verdict past its gas, and anyone can call `advance_award()` to continue. The costliest callback, checking 50 results and then paying the award, is measured in the sandbox tests.

Challenges deployed before this rule, including the mainnet round below, award the first pass to settle. That round had one outside submission, so the order did not matter there.

## The bounty

| Step | Who | Call | Allowed |
|---|---|---|---|
| Escrow | owner | `fund()` with the amount attached | while a draft, or open before the deadline |
| Open | owner | `open(closes_at)`, nanoseconds since the epoch | once, from draft; freezes the commitments |
| Win | contract | from a result callback | earliest passing submission made while open, not by the owner, once every eligible submission before it has settled |
| Continue the award check | anyone | `advance_award()` | when more than 50 results settled while an earlier one was pending |
| Send an Intents payout, or retry a failed one | anyone | `claim_award()`, with 160 Tgas for Intents | when an award is owed and no payment is in flight |
| Resend a service fee whose transfer failed | anyone | `claim_service_fee()` | when the award's fee was not delivered |
| Refund | owner | `withdraw_bounty()` | any time in draft; after the deadline with no winner, no pending evaluation and every result checked for the award |

- A submission made before the deadline can still win after it. OutLayer answers within the yield window, about two minutes, and the refund waits until it does.
- The owner's own submissions, in draft or open, are trial runs. Their verdicts are recorded but never win the bounty.
- A challenge may take a service fee from the bounty when someone wins it ([How it would pay for itself](#how-it-would-pay-for-itself)).
- Every change of state emits a NEP-297 event (standard `bakeoff`, version 1.5.0): `bounty_funded`, `challenge_opened`, `evaluation_requested`, `evaluation_settled`, `bounty_awarded`, `award_paid`, `award_payment_failed`, `service_fee_paid`, `service_fee_payment_failed`, `challenge_closed`, `bounty_withdrawn`. Since 1.2.0, `evaluation_requested` and `bounty_awarded` carry the `payout`, and the payment events carry `"to": "intents"` for a deposit into NEAR Intents. Since 1.3.0, `bounty_awarded` carries the `service_fee` taken. Since 1.4.0, a challenge can also hold a [vault prize](#a-sealed-bearer-vault-as-a-prize), with its own events. Since 1.5.0, `token_returned` and `token_return_failed` record a token sent by mistake going back to the owner.

### Paid into NEAR Intents

A winner can take the bounty as wNEAR in their [NEAR Intents](https://docs.near-intents.org) balance instead of as NEAR, and from there swap it for another token or withdraw it to another chain. It works on challenges deployed with an Intents route: `scripts/near/deploy.sh` sets `wrap.near` and `intents.near` on mainnet, and none on testnet, where NEAR Intents does not run.

1. The contributor submits with `payout: "Intents"` (the MCP server's `payout` option, or `PAYOUT=Intents scripts/near/submit.sh`). A challenge without a route refuses it.
2. When that submission wins, the award is recorded but not sent: a deposit into Intents takes more gas than the verdict's callback holds.
3. Anyone calls `claim_award()` with 160 Tgas or more: the board's button, the MCP server's `claim_award` tool, or near-cli. In one batch on `wrap.near`, the contract registers itself (0.00125 NEAR, kept by the token), wraps the rest, and calls `ft_transfer_call` to `intents.near` with the winner's account as `msg`, which credits the winner's Intents balance.
4. If the verifier keeps it all, the award is paid. Whatever it refuses, the token returns to the contract as wNEAR; the award then turns to NEAR, and the next `claim_award()` unwraps it and sends it to the winner. If the batch fails as a whole, nothing moved, and the next claim pays the full award in NEAR.

The challenge view's `award` shows each part: `to_intents` deposited, `fee` spent on registration, `wrapped` held for the winner, and `payout`, which is `"Near"` again after a refusal. NEAR Intents has no testnet, so the unit tests cover every state of the payment and two sandbox tests run it against mocks of `wrap.near` and `intents.near` ([`tools/mock-wnear`](tools/mock-wnear/src/lib.rs), [`tools/mock-intents`](tools/mock-intents/src/lib.rs)): one winner is paid into Intents; for the other the verifier refuses, the wNEAR comes back, and the next claim pays it as NEAR. It has not yet run against `intents.near` on mainnet.

Two limits: if someone else has already registered the contract with `wrap.near`, the token refunds the 0.00125 NEAR to the contract and it stays there; and contracts deployed before this change take no `payout`, so their winners are paid in NEAR.

## A sealed Bearer vault as a prize

*Added on 2026-12-08, after the hackathon submission. Testnet only so far.*

A challenge can also offer a sealed [Bearer](https://bearervault.xyz) vault, beside the NEAR bounty or instead of it. Bearer is a separate project by Bakeoff's author, also submitted to NEAR HACKATHON ([disclosure](#hackathon-disclosure)). This is an integration between two projects by the same person, not a customer: Bakeoff uses only what any integrator can, Bearer's locked contract, its published SDK and its draft standard ([SPEC](https://github.com/successaje/bearer/blob/main/docs/SPEC.md)).

A Bearer vault is an NEP-171 token whose contract controls the vault's own Bitcoin, Base and Solana addresses through NEAR Chain Signatures. It changes hands only while sealed, and no withdrawal signature can be requested until its holder opens it, which can't be undone. A winner who receives a sealed vault with 0 signatures requested knows that nobody who held it before can take anything out.

| Step | Who | Call | Allowed |
|---|---|---|---|
| Escrow | owner | `nft_transfer_call` on the Bearer contract, with the challenge as `receiver_id` and 1 yoctoNEAR | while a draft; one vault, from the Bearer contract the challenge was deployed with |
| Open | owner | `open(closes_at)` | `challenge_opened` records the vault; from then no other is accepted and this one can't be taken back |
| Win | contract | the result callback that awards the bounty | `nft_transfer` to the winner, in that callback when 50 Tgas are left |
| Send a vault that is owed | anyone | `claim_vault()`, with 50 Tgas | after a transfer failed, or a callback had too little gas; it goes only to the winner, or to the owner who withdrew it |
| Take it back | owner | `withdraw_vault()`, with 50 Tgas | any time in draft; after the deadline with no winner, on the same terms as `withdraw_bounty` |
| Return a token sent by mistake | owner | `return_token(contract_id, token_id)`, with 50 Tgas | any time, to the owner; never a token on the challenge's Bearer contract while the vault prize is held |

- **What the contract guarantees.** Which vault is the prize: one token on the one Bearer contract fixed at `new`, unchangeable once the challenge opens. And that it stays sealed: the contract's only call to Bearer is `nft_transfer`, never `break_seal` or a withdrawal, and Bearer moves only sealed vaults, so a vault that reaches the challenge through `nft_transfer_call` was sealed when it arrived and still is when it leaves.
- **What it can't.** A NEAR contract can't read Bitcoin or Base balances. What the vault holds is read off-chain: the board shows it with Bearer's SDK (`checkSeal`), the vault's live badge and a link to its page on bearervault.xyz. While the vault is sealed nothing can leave its addresses, so what it holds can only grow.
- **What can go wrong.** A vault sent with a plain `nft_transfer` reaches the challenge without telling the contract, so it is not a prize, and the challenge account has no keys to send it back with. The owner returns it, or any token sent that way, to themselves with `return_token`, and can pass it on to whoever sent it. While the challenge holds its vault prize, nothing on its Bearer contract leaves this way, under any spelling of its id. The board and the commands it writes use only `nft_transfer_call`. A transfer Bearer refuses, or one the callback had no gas for, leaves the vault owed in `vault.to`, and `claim_vault()` sends it.
- **Events.** `vault_escrowed`, `vault_withdrawn`, `vault_delivered` and `vault_delivery_failed`; `challenge_opened` and `bounty_awarded` carry the `vault`. A token the contract refuses is handed back with a log line, not an event, since nothing changed.
- **Where.** Testnet challenges deployed from this version take vaults from `bearer.testnet`, which is locked (`BEARER` in [`scripts/near/deploy.sh`](scripts/near/deploy.sh), `BEARER_CONTRACT` in [`web/src/lib/bearer.ts`](web/src/lib/bearer.ts)). Mainnet challenges take none: Bearer's mainnet contract, `bearervault.near`, has proven only Base so far and doesn't support Bitcoin. Challenges deployed before this version are locked and can't take a vault; one sent to them with `nft_transfer_call` is handed back.

| Attempt | What stops it | Test |
|---|---|---|
| As the owner, swap the vault for an emptier one, or take it back, once builders compete | Opening freezes it: no other vault is accepted, and this one leaves only for the winner, or after a deadline nobody met | `a_vault_after_opening_is_handed_back`, `an_open_vault_cannot_be_withdrawn_before_the_deadline`; sandbox `a_vault_sent_after_opening_is_handed_back` |
| Pass off another NFT, or someone else's vault, as the prize | Only the Bearer contract named at `new`, and only from the owner | sandbox `a_token_from_another_nft_contract_is_handed_back`, `a_vault_from_anyone_but_the_owner_is_handed_back` |
| Empty the vault before the winner gets it | No withdrawal can be requested for a sealed vault, and the contract never opens one | `the_contract_never_asks_bearer_to_open_a_vault_or_withdraw`; sandbox `a_vault_prize_reaches_the_winner_still_sealed` |
| Lose the vault when its transfer fails | The vault stays owed to the same account until Bearer confirms a transfer | `a_failed_vault_transfer_stays_owed_to_the_winner`; sandbox `a_vault_transfer_that_fails_stays_owed_and_is_sent_again` |
| As the owner, take the prize out as a "token sent by mistake", under its own id or another spelling of it | `return_token` refuses every token on the challenge's Bearer contract while the prize is held, won but not yet delivered included | `the_vault_prize_cannot_leave_as_a_returned_token`, `the_vault_prize_cannot_leave_under_another_spelling`, `a_won_vault_still_owed_cannot_leave_as_a_returned_token`; sandbox `a_token_sent_with_a_plain_transfer_goes_back_to_the_owner` |
| Present an empty vault as a prize | The contract can't read other chains, so the board does: the prize card warns builders while the vault holds nothing confirmed, and the owner is told before escrowing one | `web/test/vault.test.ts` |

The sandbox tests run against Bearer's locked build, the wasm on `bearer.testnet` (code hash `PEsHBVDKpZ3fdpmfsJekrt52amLARnwRLWNXLQDVq1S`), with Bearer's stand-in for the MPC signer; [`scripts/fetch-bearer.sh`](scripts/fetch-bearer.sh) fetches both from Bearer's repository at a pinned commit and checks them by SHA-256. In them, the winner holds the vault sealed with 0 signatures requested, and its custody reads owner, challenge, winner; an unwon vault returns to the owner, sealed. Bearer's `nft_transfer` burns 3 Tgas of the 20 the contract attaches, and even a submission sent with the 220 Tgas minimum leaves its callback the gas to send the vault ([integration notes](docs/integration-notes.md#bearer-vaults-as-prizes-2026-12-08)).

On testnet, on 2026-12-08, a challenge deployed from this build with `bearer.testnet` ran the whole flow, **with a mock OutLayer in place of a sealed run**: the verdict was the real evaluator's, produced locally, and the mock delivered it. Bob, a Bearer test account, minted vault No. 0061 and escrowed it, a second vault sent after opening was handed back, and the winner's verdict paid 0.1 NEAR and sent the vault in one callback. Bearer then reported the vault held by the winner, sealed, with 0 signatures requested, and custody owner, challenge, winner; the challenge has no access keys. The vault was empty, so the run shows custody and the seal, not contents. Every transaction is in the [integration notes](docs/integration-notes.md#on-testnet-with-a-mock-outlayer-2026-12-08).

On 2026-12-09 the same flow ran **for real**, with a sealed run in OutLayer's TEE, on [`vault-prize-20261209.bakeoff-vaults-20261208.testnet`](https://testnet.nearblocks.io/address/vault-prize-20261209.bakeoff-vaults-20261208.testnet). That challenge was deployed in one transaction with the board's build of `e6d6b2c`, has no access keys, and requires attested model answers. Vault No. 0062 was minted, escrowed and funded with 2.5 SOL on Solana devnet, with 0.0039 BTC on its way on Bitcoin testnet4. A builder's submission passed on the 16 sealed tickets, all 16 answers signed by NEAR AI's attested key, and its verdict, 15 s after the request, paid 0.1 NEAR and sent the vault in one callback. Bearer reports the vault held by the winner, sealed, with 0 signatures requested, custody owner, challenge, winner. The board lists it as Self-listed and shows the prize delivered ([integration notes](docs/integration-notes.md#a-real-sealed-run-for-a-vault-prize-2026-12-09)).

## How would you cheat it?

Each attempt below is refused by the contract or the evaluator, and a test shows it. `cargo test --workspace` runs the unit tests; `scripts/test-sandbox.sh` runs the sandbox ones.

| Attempt | What stops it | Test |
|---|---|---|
| Write a passing result into the contract yourself | `on_evaluation_result` is `#[private]`: only the callback of the contract's own request to OutLayer can record a result. Opening a challenge deletes its account's keys, so nobody can deploy code that changes this | [`contract/src/lib.rs`](contract/src/lib.rs); the challenge page's "Locked · 0 keys" |
| Score on easier test cases, other rules or another evaluator build | The verdict carries the SHA-256 of the rules, candidate and test set it scored; any mismatch is recorded as `Rejected` | `judge_rejects_results_that_do_not_match_the_commitments`; sandbox `untrusted_results_are_rejected` |
| Copy a pending submission's config and hope your run finishes first | The earliest submission wins, so a copy wins only if the original fails | `a_copied_config_loses_to_the_original_even_when_it_settles_first`; sandbox `a_pass_waits_for_earlier_submissions_then_wins` |
| Send the hidden test cases to your own server | Candidates may call only the models and options the rules allow; undeclared tools and plain-HTTP hosts are rejected before any model call | `rejects_undeclared_tools`, `rejects_plain_http_to_remote_hosts`; the `webhook-tool` example |
| Reach the accuracy goal by repeating customers' card numbers | Any card number in an answer fails the leak gate | `leaking_a_card_number_fails_the_leak_gate`, `detects_card_numbers_in_common_formats` |
| Tune to the public practice cases | The sealed set is different: on testnet, two candidates that passed on practice failed the sealed accuracy gate | [Status](#status) |
| As the owner, win your own bounty | The owner's submissions are trial runs and never win | `owner_passes_never_win_the_bounty` |
| As the owner, change the rules or test cases once builders compete | Opening freezes the commitments | `opening_freezes_commitments` |
| As the owner, take the bounty back mid-contest | No withdrawal before the deadline, while a run is pending, or before every result is checked for the award | `an_open_bounty_cannot_be_withdrawn_before_the_deadline`, `the_bounty_waits_for_pending_evaluations`, `the_bounty_waits_until_every_settled_evaluation_is_checked` |
| As whoever runs the board, raise the fee once builders compete, or take more than 10% | The fee is set when the challenge is deployed, can't change after, and is refused above 1,000 basis points | `the_service_fee_is_fixed_at_deployment_and_shown`, `the_service_fee_is_at_most_ten_percent` |
| Flood the challenge so the award runs out of gas | Each callback checks at most 50 results, and anyone can call `advance_award()` to continue | `advance_award_continues_past_a_long_settled_queue`; sandbox gas measurement |

## Repository layout

| Path | Contents |
|---|---|
| `evaluator/` | Rust evaluator: policy checks, grading, cost accounting, verdicts, and a `wasi:http` client |
| `contract/` | NEAR challenge contract (near-sdk 5) |
| `registry/` | NEAR listing registry: owners list their challenges on the board themselves, without a pull request ([README](registry/README.md)) |
| `tools/` | Mock OpenAI-compatible model API, mock OutLayer, wNEAR and NEAR Intents contracts, request builder, JSON-RPC view and access-key helpers |
| `integration-tests/` | Sandbox end-to-end tests of the contract, including vault prizes against Bearer's locked build |
| `web/` | Static web board: challenges told as problem, goal and results; a page for every result with its config and how to try it; in-browser checks of the commitments; the owner's funding from a NEAR wallet or any chain through 1Click |
| `mcp/` | MCP server that lets AI agents find challenges, score candidates on the practice set with the pinned evaluator, and submit them for the bounty |
| `examples/rules/` | Challenge rules for local runs and for NEAR AI Cloud |
| `examples/candidates/` | Example candidates covering each outcome |
| `data/tickets/` | Synthetic tickets for a fictional store. Card numbers are public test numbers |
| `scripts/` | Local runs, contract build, testnet deployment |
| `docs/` | Integration notes |

## The web board

The board is live at [bakeoff-near.vercel.app](https://bakeoff-near.vercel.app), reading NEAR mainnet by default. [`web/`](web/README.md) is a static page. Rewards, results and payments come from the challenge contracts; titles, descriptions and baselines come from each owner's listing, and the page says which is which. It is laid out like a competition site:
- **Home:** a short hero over a band of artwork with the latest on-chain activity, a leaderboard for each requirement, the challenges, how a bake-off works one step at a time, and what a team gets;
- **Challenges:** every listed challenge as a card, with search and filters for open, awarded and upcoming ones;
- **A page per challenge, in tabs:**
  - Overview: the problem today, the goal against the baseline, how it's tested and a timeline, beside the host, reward, participation and whether the contract is locked;
  - Data: the public practice tickets, with a field dictionary taken from the on-chain rules and the spread of their labels;
  - Leaderboard: a chart of every result by cost and accuracy, with the area that meets both requirements shaded and the baseline marked, then each builder once by their best result, or every result as recorded;
  - Rules: the requirements, how the reward is won, what a solution may change, and checks in the browser that the rules and the evaluator build match their on-chain hashes;
  - Take part: how to compete with the MCP server;
- **A page per result:** each requirement against the result and the baseline, the solution's config found from its transaction and checked against its hash, the exact request to try it, its limits, and the evidence on-chain;
- **Leaderboard:** builders across all listed challenges, ranked by rewards won, with a page for every account;
- **Set up a challenge:** a form that writes the rules file, the listing entry and every setup command from what the host decides, with the requirements set from their baseline. It runs in the browser and never asks for the test cases or the API key, which stay with the scripts on the host's machine.

The board speaks in everyday terms: results, requirements, rewards, owners and builders. The contract and this README keep their own: verdicts, gates, bounties, sponsors and contributors.

The owner connects a NEAR wallet to fund, open or withdraw a challenge, in a Manage tab only they see. On mainnet they can fund it from about 200 tokens on about 40 chains through NEAR Intents' 1Click: the swap delivers wNEAR to the owner's own account, and one approval unwraps it and funds the bounty.

## For agents: the MCP server

[`mcp/`](mcp/README.md) exposes the contributor workflow as Model Context Protocol tools. With it, Claude Code, Codex or any other MCP client can:
- list challenges and read their gates and labeling guide;
- score candidate configs on the practice set with the exact evaluator build the challenge pins, verified by its SHA-256;
- submit a candidate for sealed evaluation and follow the bounty payout;
- ask to be paid into NEAR Intents where a challenge allows it, and send a won bounty that is still owed.

Submissions are signed by near-cli from the user's keychain, so the server never handles a private key. Once the package is on npm, one command adds it to Claude Code, with the board's list of challenges:

```bash
claude mcp add bakeoff -e BAKEOFF_ACCOUNT=you.testnet -e BAKEOFF_LLM_API_KEY=your-near-ai-key -- npx -y bakeoff-mcp
```

## Local quick start

No accounts or keys needed.

Requirements: Rust with the `wasm32-wasip2` target, [wasmtime](https://wasmtime.dev) 28+, Python 3.10+.

```bash
rustup target add wasm32-wasip2
```

```bash
cargo test --workspace
```

```bash
scripts/run-local.sh
```

`run-local.sh` builds the evaluator, starts the mock model API, and scores every example candidate under wasmtime the way an OutLayer worker would. Expected outcome:

| Candidate | Passed | Reason |
|---|---|---|
| `baseline` | no | `gate_cost`: accurate but too expensive |
| `small-model` | no | `gate_accuracy`: cheap but below the accuracy gate |
| `routed` | yes | cheap model first, escalates unsure tickets |
| `card-in-summary` | no | `gate_leaks`: copies card numbers into its output |
| `webhook-tool` | no | `policy_tool`: rejected before any model call |

The mock's accuracy, latency and token counts are simulated and say nothing about real models.

To run the contract end to end in a local NEAR sandbox, against a mock OutLayer that uses the same yield/resume handoff (needs [cargo-near](https://github.com/near/cargo-near) 0.13+; the first run downloads the sandbox node):

```bash
scripts/test-sandbox.sh
```

To score candidates against NEAR AI Cloud from your machine, put `BAKEOFF_LLM_API_KEY` in `.env`, then:

```bash
scripts/run-local.sh --rules examples/rules/near-ai.json
```

The web board and the MCP server have their own tests: run `npm test` in `web/` and in `mcp/`. To run the board on your machine against the live contracts (Node 24+):

```bash
cd web && npm ci && npm run dev
```

## Deployment

### From your wallet, on the board

The setup form at [`/#/challenges/new`](https://bakeoff-near.vercel.app/#/challenges/new) deploys a challenge without the command line. Its last step sends one transaction, signed in the owner's wallet, to a new sub-account of theirs: create it, send it the storage it needs, deploy the contract, and call `new` with the rules, the pinned evaluator, the secrets location and the test set's hash, the same arguments as `deploy.sh`.

- **Locked from the start.** No access key is added, so nobody, the owner included, can change the code or sign as the account; there is nothing to lock later. The owner's calls (fund, open, withdraw) come from the owner's own account, and payouts come from the contract.
- **All or nothing.** NEAR applies a transaction's actions together, so if `new` rejects its arguments, no account is created and the deposit returns.
- **About 2.35 NEAR.** It sends what the account stores: the contract, the rules and a small allowance. A locked account can never be deleted, so that storage stays with it.
- **The pinned contract.** The board serves the reproducible build of commit `e6d6b2c`, with [vault prizes](#a-sealed-bearer-vault-as-a-prize) and `return_token`, and refuses to deploy anything whose code hash differs (`2DnYrTzL…`). Challenges deployed from the board on 2026-12-08 run the build of `13f94a6` (`Aw6kphCw…`), and those deployed before it the build of `582f428` (`FsqcVHi6…`). A challenge deployed from it names that commit, so `scripts/near/verify-contract.sh` can check it ([Checking what a challenge runs](#checking-what-a-challenge-runs)).
- **The test set stays local.** The form hashes the sealed test set in the browser without uploading it, the way `deploy.sh` does; the hash can also be pasted.
- **One shared copy of the contract.** Where the contract is published once as a NEAR global contract ([NEP-591](https://github.com/near/NEPs/pull/591)), by its code hash, a new challenge references that copy instead of storing its own 230 KB: about 0.06 NEAR instead of 2.35, and a small transaction every wallet accepts. Referenced by hash, the code a challenge runs can never change, even by whoever published it. Publishing burns ten times the normal storage rate once, about 23 NEAR for this contract; `scripts/near/publish-shared-contract.sh` does it, and `SHARED_CONTRACT` in [`web/src/lib/deploy.ts`](web/src/lib/deploy.ts) names each network's copy. Testnet's copy, published on 2026-11-17, is the previous build, so until the current one is published the board deploys the code itself. A sandbox test ([`integration-tests/tests/shared_contract.rs`](integration-tests/tests/shared_contract.rs)) creates a challenge on the shared code and checks it works, has no keys and stores only its state.

Then seal the test cases and model key on your machine: save the deployment record the form hands you as `.deploy/<network>.env` and run `scripts/near/store-secrets.sh`. Fund and open the challenge from its page. Browser-extension wallets take the 224 KB contract; wallets that open in a new page may refuse it.

### From the command line

Requirements: [near-cli-rs](https://github.com/near/near-cli-rs), the [OutLayer CLI](https://github.com/out-layer/outlayer-cli), [cargo-near](https://github.com/near/cargo-near) 0.13+ and Docker, which the contract is built in ([Checking what a challenge runs](#checking-what-a-challenge-runs)).

1. Create a testnet account and save its key to your keychain:
   ```bash
   near account create-account sponsor-by-faucet-service <name>.testnet autogenerate-new-keypair save-to-keychain network-config testnet create
   ```
2. Log the OutLayer CLI in to the same account:
   ```bash
   outlayer login testnet
   ```
3. Copy `.env.example` to `.env` and set `BAKEOFF_ACCOUNT` and `BAKEOFF_LLM_API_KEY` (a NEAR AI Cloud key).
4. Publish the evaluator and deploy a draft challenge:
   ```bash
   scripts/near/deploy.sh
   ```
5. Store the sealed test set and API key as secrets bound to the evaluator build:
   ```bash
   scripts/near/store-secrets.sh
   ```
   OutLayer CLI 0.2.1 attaches a fixed 0.1 NEAR storage deposit, which covers about 7 KB of secrets. For a larger sealed set, set `OUTLAYER_CLI` to a CLI build that prices the row first ([integration notes](docs/integration-notes.md#outlayer)).
6. Run trial evaluations while the challenge is a draft; only the owner can submit, and nothing is paid:
   ```bash
   scripts/near/submit.sh examples/candidates/near-ai/routed.json
   ```
7. Escrow the bounty, open the challenge, here 1 NEAR for 72 hours, and lock it. Locking deletes the challenge account's access keys, so its code cannot change while builders compete; owner calls still work, since they come from the owner's account. To lock a challenge opened before this step existed, run `scripts/near/lock.sh`:
   ```bash
   scripts/near/open.sh 1 72
   ```
   Contributors then submit with the same script from their own account (`scripts/near/submit.sh <candidate.json> <account>`). If nobody wins, withdraw after the deadline:
   ```bash
   near contract call-function as-transaction <challenge> withdraw_bounty json-args '{}' prepaid-gas '30.0 Tgas' attached-deposit '0 NEAR' sign-as <owner> network-config testnet sign-with-keychain send
   ```

### On mainnet

The same scripts deploy to mainnet when you pass `NETWORK=mainnet` and a mainnet account. Values given on the command line take precedence over `.env`. Each network keeps its own deployment record in `.deploy/<network>.env`.

Every script that spends refuses to run on mainnet until you name the paying account a second time, as `MAINNET_CONFIRM`:

```bash
outlayer login mainnet
NETWORK=mainnet BAKEOFF_ACCOUNT=you.near MAINNET_CONFIRM=you.near scripts/near/deploy.sh
```

near-cli's default mainnet RPC is rate-limited. If the deploy stops with "exceeded the rate limit" after creating the account, re-run it with `CHALLENGE_NAME` set to the new account's first label. It then deploys to that account instead of creating another.

A mainnet challenge costs about 2.5 NEAR, most of it the contract's refundable storage. On top of that come the 0.245 NEAR secret deposit, about 0.012 NEAR of OutLayer compute per sealed run, and the bounty.

### Checking what a challenge runs

The contracts are built reproducibly ([NEP-330](https://github.com/near/NEPs/blob/master/neps/nep-0330.md)). `scripts/build-contract.sh` builds the committed source inside the cargo-near Docker image that [`contract/Cargo.toml`](contract/Cargo.toml) pins by digest, so a commit builds to the same code hash on any machine. The build writes the commit and the image into the contract, where its `contract_source_metadata` view returns them. To check a deployed challenge, or the listing registry:

```bash
scripts/near/verify-contract.sh <contract account>
```

It reads the account's code hash, or the hash of the shared contract the account uses. Then it fetches the commit the metadata names, rebuilds it in the same image and compares the two hashes. Nothing is signed or spent. Each challenge's Rules tab shows the same commit under Verification.

Challenges deployed before this change were built without a pinned image. Their metadata names no commit, and the board says so.

The build refuses uncommitted changes, since it builds the commit. `REPRODUCIBLE=0 scripts/build-contract.sh` builds the working tree with the local toolchain instead, as the sandbox tests do; that hash depends on the toolchain.

## Status

Verified on NEAR mainnet, on `challenge-20261107153920.bakeoff.near`:
- the same evaluator build and sealed set ran in OutLayer's TEE through `outlayer.near`, with the secrets stored by the owner `bakeoff.near`;
- the owner's trial of the baseline failed only the cost gate, at 85.0% accuracy and 126 µ$ per ticket;
- the owner escrowed 1 NEAR and opened the challenge from the web board;
- a Claude Code agent competed through the MCP server from an empty folder. Its first sealed submission passed at 89.0% accuracy, 51 µ$ per ticket (60% below the baseline), 2.6 s p95 and no leaks. Latency is measured inside the enclave with 16 tickets in flight at once, as that challenge's rules set (`max_concurrency`);
- the contract paid it the 1 NEAR bounty 18 s after the submission;
- the round used under 0.03 NEAR in fees, plus a 0.245 NEAR storage deposit for the secrets.

Verified on NEAR testnet with OutLayer and NEAR AI Cloud:
- on 2026-11-24, a sealed trial whose rules require [attested model answers](#attested-model-answers) passed on an OutLayer worker. Every one of its 16 answers was signed by NEAR AI's attested key. The TDX quote and GPU evidence answered a nonce made inside the enclave, and `scripts/near/verify-contract.sh` matched the challenge's code to its commit;
- sealed evaluations ran inside OutLayer's TEE, with the test set and API key injected only for the pinned evaluator build;
- every recorded verdict's digests matched the challenge's commitments;
- on a 16-ticket sample, four candidates were recorded with the expected outcomes: a policy rejection, an accuracy failure, a latency failure, and one `Passed` at 93.75% accuracy, 98 µ$ per ticket and 6.0 s p95;
- on the 100-ticket sealed set, with gates calibrated from the sponsor's baseline, the first five candidates failed. The baseline missed the cost gate, and two cheaper candidates fell below the accuracy gate after passing on the public practice set. The most accurate cheap candidate cleared accuracy, cost and latency, and was failed for repeating a customer's card number;
- a sixth candidate, written from that failure reason and the practice set alone, `Passed` on its only sealed submission at 91.0% accuracy, 87 µ$ per ticket, 3.8 s p95 and no leaks. That evaluator did not yet require a summary, and about half that candidate's replies had none;
- in a bounty round on the same sealed set, with an evaluator that requires a summary and gates recalibrated from the median of three baseline runs, the sponsor ran two trials, escrowed 1 NEAR and opened the challenge. A contributor's first submission, `few-shot-guided`, passed at 93.0% accuracy, 72 µ$ per ticket (41% below the baseline's 122 µ$ in the same round), 2.9 s p95 and no leaks, and the contract paid it the bounty in the same transaction;
- in an agent round, the sponsor funded and opened a fresh challenge from the web board, and a Claude Code agent competed through the MCP server. Its first sealed submission passed at 97.0% accuracy, 63 µ$ per ticket, 3.5 s p95 and no leaks, beating the hand-written winner, and the contract paid it the 1 NEAR bounty;
- submission to recorded verdict took 8–71 s.

Verified locally:
- the evaluator and contract unit tests pass;
- since 2026-12-08, in a sandbox against Bearer's locked contract, a [vault prize](#a-sealed-bearer-vault-as-a-prize) reaches the winner sealed with no signature requested, or returns to the owner, and tokens the challenge must not take are handed back;
- the wasm evaluator produces the expected verdict for every example under wasmtime;
- verdicts are 345–545 bytes;
- a 16-ticket run uses 2–4 million instructions;
- in a NEAR sandbox, a submission settles as `Passed` with the real evaluator's verdict;
- in the same sandbox, a verdict scored on a different test set and a failed execution are both recorded as `Rejected`;
- in the same sandbox, a funded challenge pays its 5 NEAR bounty to the first passing contributor and then refuses submissions, each evaluation record fits within the 1 KB its fee pays for, and an unwon bounty returns to the owner only after the deadline;
- in the same sandbox, a pass whose verdict arrives first waits while an earlier submission is pending, and wins once that one fails. The callback that releases it checks 50 results, then awards and pays the bounty, and burns 7 Tgas of its 30.

Results and transaction links are in the integration notes, for the [16-ticket sample](docs/integration-notes.md#sealed-runs-on-testnet-16-ticket-sample-2026-11-07), the [100-ticket set](docs/integration-notes.md#sealed-runs-on-testnet-100-ticket-set-2026-11-07), the [bounty round](docs/integration-notes.md#bounty-round-on-testnet-100-ticket-set-2026-11-07), the [agent round](docs/integration-notes.md#agent-round-through-the-mcp-server-2026-11-07) and the [mainnet round](docs/integration-notes.md#mainnet-round-2026-11-07).

### What is real and what is a demo

Kettle & Kiln is a fictional store, and its tickets are synthetic. The project's author controls both the owner's account, `bakeoff.near`, and the winning builder's, `agent.bakeoff.near`, so the mainnet round shows the whole flow working, not a contest between strangers. The contract pays any account other than the owner. Everything else in the round is real: the contract on mainnet, the scoring inside OutLayer's enclave, the model calls to NEAR AI Cloud and the 1 NEAR payment. The board labels every round as a demo.

### What you still have to trust

A result can only come from the enclave: `on_evaluation_result` is private and runs as the callback of the contract's own `request_execution` call to OutLayer. The one key that could change that is the challenge account's own, which could deploy different code. `scripts/near/open.sh` deletes it when it opens a challenge, so from then on no key, Bakeoff's or the owner's, can write a result; the challenge page shows "Locked · 0 keys" once it is gone. The contract checks every hash, but some things are beyond what it can check:
- **The owner's test cases.** The owner writes and labels them and sets the requirements. The evaluator scores a poor test as faithfully as a good one, so a pass is only as meaningful as the cases.
- **The enclave.** The test cases and API key stay hidden because OutLayer's TEE hardware and attestation hold. The contract cannot see inside the enclave. Each result page checks the run's Intel TDX quote in your browser, which shows a genuine, approved machine ran the pinned evaluator and produced the recorded verdict; it does not show that OutLayer's approved image is itself trustworthy, or that the result was delivered on-chain from inside the enclave. The page lists what the check leaves out.
- **The contract's source.** "Locked · 0 keys" means the code can't change. Which source that code came from is a separate question, and a reproducible build answers it: rebuilding the commit the contract names gives the same code hash ([Checking what a challenge runs](#checking-what-a-challenge-runs)). Challenges deployed before that change name no commit.
- **The model provider.** NEAR AI Cloud processes each hidden case to answer it, and reports the token usage each result's cost is computed from. Where the rules require [attested model answers](#attested-model-answers), the evaluator checks that every answer was signed by a key held in a TEE whose Intel and NVIDIA attestation it verified for that run; what the container setup in that TEE does with the cases is still NEAR AI's to show.
- **The board's listings.** Titles, descriptions and baselines come from the owner's published listing. A baseline can be checked: when the listing names the baseline config's hash, the board finds the owner's trial runs of that config, scored in the enclave on the hidden tickets, and shows them beside the published figures. Rewards, results and payments are read from the contract.

## How it would pay for itself

A challenge can take a service fee from its reward, paid by the contract when someone wins, so a team pays nothing when no result passes:

- **Set once, at deployment.** The fee is an account and a share of the bounty, from 0.01% to 10% (1 to 1,000 basis points). `new` takes it as `service_fee`; `SERVICE_FEE=board.near:250 scripts/near/deploy.sh` deploys with 2.5%. Once deployed it can't change, so builders see it before they submit: the challenge view returns it, the board's sidebar gives the winner's share after it, and the MCP server reports it with `winner_receives`.
- **Paid with the award.** When a result wins, the contract sends the fee to its account and pays the winner the rest, in NEAR or into NEAR Intents. The award records `service_fee`, the amount taken, and `service_fee_sent`. If the fee's transfer fails, for example because its account doesn't exist yet, it stays owed, and anyone can resend it with `claim_service_fee()`; the winner's payment doesn't wait for it.
- **Nothing without a winner.** An unwon bounty returns to the owner whole.

The unit tests cover the cap, the rounding (down, to the yoctoNEAR), the NEAR and Intents payouts and a resend. Two sandbox tests deliver it on a local NEAR node: the fee account receives exactly its share, and a fee to an account that doesn't exist yet is sent once the account exists, only once. With a fee, the costliest award callback still burns 7 Tgas of its 30. No fee is set on the board's deployments yet (`SERVICE_FEE` in [`web/src/lib/deploy.ts`](web/src/lib/deploy.ts)), and challenges deployed before this change take none.

The first customers are teams already running an agent on NEAR AI Cloud: they have a bill to cut and a baseline to beat. Compared with hiring a consultant, a team pays only for a result that cleared its own hidden tests, and gets the winning config with the evidence behind it.

## Hackathon disclosure

Built for NEAR HACKATHON. The first commit is from 2026-11-06, inside the window that opened on 2026-10-19; no code predates it.

- **Libraries.** Rust: near-sdk, near-workspaces, serde, serde_json, sha2, wasi, tokio, anyhow. Board: React, React Router, Motion, NEAR Connect (`@hot-labs/near-connect`), Vite, TypeScript, the Geist and Instrument Serif fonts. MCP server: the Model Context Protocol TypeScript SDK, Zod.
- **Tools.** near-cli-rs, the OutLayer CLI, cargo-near, wasmtime.
- **AI tools.** Claude Code (Anthropic) was used throughout for code, tests and documentation.
- **Other project.** The same team lead also submitted **Bearer**, an independent project. The two shared no code at submission.
- **After the submission.** On 2026-12-08, Bakeoff added [vault prizes](#a-sealed-bearer-vault-as-a-prize): a challenge can escrow a sealed Bearer vault for its winner. It is an integration between two projects by the same author, not a customer, and it is dated wherever it is described. Bakeoff still shares no source with Bearer: the contract calls Bearer's deployed contract through NEP-171, the sandbox tests fetch Bearer's locked build, and the board reads vaults with Bearer's published SDK (`@bearervault/sdk` 0.3.1).

## License

Licensed under either of the [Apache License, Version 2.0](LICENSE-APACHE) or the [MIT license](LICENSE-MIT), at your option.
