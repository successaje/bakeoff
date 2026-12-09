import assert from "node:assert/strict";
import { test } from "node:test";
import { canEscrowVault, contentsLine, emptyVaultWarning, escrowProblem, isBearerTestnet, type SealCheck, vaultBadge, vaultFill, vaultId, vaultName, vaultPage, vaultStage } from "../src/lib/bearer.ts";
import type { ChallengeView, VaultPrize } from "../src/lib/near.ts";
import { commandsOf, emptyDraft, issuesOf } from "../src/lib/setup.ts";
import * as tx from "../src/lib/transactions.ts";

const OWNER = "kettle.testnet";
const prize = (fields: Partial<VaultPrize> = {}): VaultPrize => ({ token_id: "46", escrowed_at: "1", to: null, in_flight: false, delivered: false, ...fields });
const view = (fields: Partial<ChallengeView>) => ({ owner: OWNER, status: "Draft", bearer: "bearer.testnet", vault: null, ...fields }) as ChallengeView;

test("a vault prize is held, then owed, on its way and delivered, to the winner or back to the owner", () => {
  assert.equal(vaultStage(view({})), null);
  assert.deepEqual(vaultStage(view({ status: "Open", vault: prize() })), { stage: "escrowed" });
  assert.deepEqual(vaultStage(view({ status: "Awarded", vault: prize({ to: "builder.testnet" }) })), { stage: "owed", to: "builder.testnet", winner: true });
  assert.deepEqual(vaultStage(view({ status: "Awarded", vault: prize({ to: "builder.testnet", in_flight: true }) })), { stage: "sending", to: "builder.testnet", winner: true });
  assert.deepEqual(vaultStage(view({ status: "Awarded", vault: prize({ to: "builder.testnet", delivered: true }) })), { stage: "delivered", to: "builder.testnet", winner: true });
  assert.deepEqual(vaultStage(view({ status: "Closed", vault: prize({ to: OWNER, delivered: true }) })), { stage: "delivered", to: OWNER, winner: false });
});

test("a vault can be escrowed only in a draft that takes vaults and holds none", () => {
  assert.equal(canEscrowVault(view({})), true);
  assert.equal(canEscrowVault(view({ status: "Open" })), false);
  assert.equal(canEscrowVault(view({ vault: prize() })), false);
  // Deployed before vault prizes, or without a Bearer contract.
  assert.equal(canEscrowVault(view({ bearer: undefined, vault: undefined })), false);
  assert.equal(canEscrowVault(view({ bearer: null })), false);
});

test("the owner escrows a vault with nft_transfer_call and 1 yoctoNEAR; anyone sends one that is owed", () => {
  assert.deepEqual(tx.escrowVault("bearer.testnet", "c.kettle.testnet", "46"), {
    receiverId: "bearer.testnet",
    actions: [{ type: "FunctionCall", params: { methodName: "nft_transfer_call", args: { receiver_id: "c.kettle.testnet", token_id: "46", msg: "" }, gas: String(100n * 10n ** 12n), deposit: "1" } }],
  });
  // The contract asks 50 Tgas to send a vault.
  for (const call of [tx.withdrawVault("c.testnet"), tx.claimVault("c.testnet")]) {
    assert.ok(BigInt(call.actions[0]!.params.gas) >= 50n * 10n ** 12n);
    assert.equal(call.actions[0]!.params.deposit, "0");
  }
});

const check = (fields: Partial<SealCheck>): SealCheck => ({
  version: 1, vault: "46", contract: "bearer.testnet", network: "testnet", verdict: "pass", summary: "", reasons: [], exists: true, sealed: true,
  signaturesRequested: 0, withdrawals: 0, holder: { account: OWNER, kind: "account", label: "", locked: null, since: null }, holdersSoFar: 1,
  contractLocked: true, addresses: null, contents: null, checkedAt: "", sources: { near: "" }, pageUrl: null, ...fields,
});

test("only a sealed, never-signed vault the owner holds is offered for escrow", () => {
  assert.equal(escrowProblem(check({}), OWNER), null);
  assert.match(escrowProblem(check({ sealed: false }), OWNER)!, /opened/);
  assert.match(escrowProblem(check({ signaturesRequested: 1 }), OWNER)!, /signature/);
  assert.match(escrowProblem(check({ holder: { account: "someone.testnet", kind: "account", label: "", locked: null, since: null } }), OWNER)!, /someone\.testnet/);
  assert.match(escrowProblem(check({ contractLocked: false }), OWNER)!, /access keys/);
  assert.match(escrowProblem(check({ exists: false, summary: "There is no vault No. 0046 on bearer.testnet." }), OWNER)!, /no vault/);
});

test("contents are named by what is confirmed, and empty chains are left out", () => {
  const coin = (asset: string, confirmed: string) => ({ chain: "btc" as const, asset, network: "", address: "", confirmed, pending: "0", confirmedBase: confirmed === "0" ? "0" : "1", source: "", explorerUrl: "" });
  assert.equal(contentsLine(check({ contents: [coin("BTC", "0.00684666"), coin("ETH", "0"), coin("SOL", "0.5")] })), "0.00684666 BTC · 0.5 SOL");
  assert.equal(contentsLine(check({ contents: [coin("BTC", "0")] })), "Nothing confirmed yet");
  assert.equal(contentsLine(check({ contents: null })), "Contents not read");
});

test("an empty vault prize is called out to builders and to the owner escrowing it", () => {
  const chain = (confirmedBase: string, pending = "0", error?: string) => ({ chain: "btc" as const, asset: "BTC", network: "", address: "", confirmed: confirmedBase, pending, confirmedBase, source: "", explorerUrl: "", ...(error ? { error } : {}) });
  assert.equal(vaultFill(check({ contents: [chain("0"), chain("684666")] })), "holds");
  assert.equal(vaultFill(check({ contents: [chain("684666"), chain("0", "0", "timeout")] })), "holds");
  assert.equal(vaultFill(check({ contents: [chain("0"), chain("0", "0.01")] })), "arriving");
  assert.equal(vaultFill(check({ contents: [chain("0"), chain("0")] })), "empty");
  assert.equal(vaultFill(check({ contents: [chain("0"), chain("0", "0", "timeout")] })), "unknown");
  assert.equal(vaultFill(check({ contents: null })), "unknown");

  const empty = check({ contents: [chain("0"), chain("0")] });
  assert.match(emptyVaultWarning(empty, "builders")!, /holds nothing yet.*worth only what its addresses hold/);
  assert.match(emptyVaultWarning(empty, "owner")!, /holds nothing yet.*fund its addresses afterwards/);
  assert.match(emptyVaultWarning(check({ contents: [chain("0", "0.01")] }), "builders")!, /on their way and can still fail/);
  assert.equal(emptyVaultWarning(check({ contents: [chain("684666")] }), "builders"), null);
  assert.equal(emptyVaultWarning(check({ contents: null }), "builders"), null);
});

test("vaults are named and linked the way Bearer names them", () => {
  assert.equal(vaultName("46"), "No. 0046");
  assert.equal(vaultId("No. 0046"), "46");
  assert.equal(vaultId("forty-six"), null);
  assert.equal(vaultPage("46"), "https://bearervault.xyz/v/46");
  assert.equal(vaultBadge("46"), "https://bearervault.xyz/badge/46.svg");
  assert.equal(isBearerTestnet("bearer.testnet"), true);
  assert.equal(isBearerTestnet("bearervault.near"), false);
});

test("the setup form's vault prize is checked, and escrowed from the owner's account before opening", () => {
  const draft = { ...emptyDraft("testnet", OWNER, new Date("2026-12-08")), vault: "46" };
  assert.ok(!issuesOf(draft).some((i) => i.section === "reward"));
  assert.match(commandsOf(draft), /near contract call-function as-transaction bearer\.testnet \\\n  nft_transfer_call json-args '\{"receiver_id":"challenge-20261208\.kettle\.testnet","token_id":"46","msg":""\}'/);
  assert.match(commandsOf(draft), /attached-deposit '1 yoctoNEAR'/);
  assert.doesNotMatch(commandsOf({ ...draft, vault: "" }), /nft_transfer_call/);
  assert.ok(issuesOf({ ...draft, vault: "forty-six" }).some((i) => i.section === "reward"));
  const mainnet = { ...emptyDraft("mainnet", "kettle.near", new Date("2026-12-08")), vault: "46" };
  assert.ok(issuesOf(mainnet).some((i) => i.section === "reward" && /testnet only/.test(i.text)));
});
