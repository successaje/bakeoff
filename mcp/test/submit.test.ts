import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256Hex } from "../src/evaluator.ts";
import { claimAward, claimVault, SubmissionBudget, submitCandidate } from "../src/submit.ts";
import { CHALLENGE, challengeView, config, evaluation, FakeChain, FakeCli, FakeClock, NOW } from "./fakes.ts";

const CANDIDATE = '{"version":1,"model":"z-ai/glm-5.3-flash","system_prompt":"Triage."}';
const SHA = sha256Hex(CANDIDATE);
const VERDICT = JSON.stringify({ passed: true, reasons: [], metrics: { accuracy_bp: 9300, cost_per_ticket_uusd: 72 } });

function setup() {
  const chain = new FakeChain();
  const cli = new FakeCli();
  const clock = new FakeClock();
  const deps = { rpc: chain.asRpc(), runCli: cli.run, sleep: clock.sleep, now: clock.now };
  return { chain, cli, clock, deps };
}

test("a passing submission reports its verdict and the award it won", async () => {
  const { chain, cli, deps } = setup();
  const award = { evaluation: 3, winner: "agent.testnet", amount: "1000000000000000000000000", paid: true, in_flight: false };
  chain.challenges = [challengeView({ evaluations: 3 }), challengeView({ status: "Awarded", award })];
  chain.evaluationPages = [
    [],
    [evaluation({ id: 3, config_sha256: SHA })],
    [evaluation({ id: 3, config_sha256: SHA, status: "Passed", verdict: VERDICT })],
  ];

  const result = await submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150);

  assert.equal(result.status, "Passed");
  assert.equal(result.evaluation_id, 3);
  assert.equal(result.transaction, "7xTxHash");
  assert.deepEqual(result.metrics, { accuracy_bp: 9300, cost_per_ticket_uusd: 72 });
  assert.equal(result.award?.won_by_this_submission, true);
  assert.equal(result.config_sha256, SHA);
  // Polling starts at the id the challenge would assign next.
  assert.ok(chain.calls.includes(`get_evaluations ${CHALLENGE} 3 20`));
});

test("near-cli is run without a shell, with the contract's deposit and keychain signing", async () => {
  const { chain, cli, deps } = setup();
  chain.evaluationPages = [[evaluation({ config_sha256: SHA, status: "Failed", reasons: ["gate_cost"] })]];
  await submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150);

  const [call] = cli.invocations;
  assert.equal(call?.command, "near");
  assert.deepEqual(call?.args, [
    "contract", "call-function", "as-transaction", CHALLENGE, "submit",
    "json-args", JSON.stringify({ config_json: CANDIDATE }),
    "prepaid-gas", "300.0 Tgas", "attached-deposit", "0.035 NEAR",
    "sign-as", "agent.testnet", "network-config", "testnet", "sign-with-keychain", "send",
  ]);
});

test("another submitter's evaluation in the same range is not mistaken for ours", async () => {
  const { chain, deps } = setup();
  chain.evaluationPages = [[
    evaluation({ id: 0, submitter: "rival.testnet", config_sha256: SHA, status: "Passed", verdict: VERDICT }),
    evaluation({ id: 1, config_sha256: "f".repeat(64), status: "Passed", verdict: VERDICT }),
    evaluation({ id: 2, config_sha256: SHA, status: "Failed", reasons: ["gate_accuracy"] }),
  ]];
  const result = await submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150);
  assert.equal(result.evaluation_id, 2);
  assert.equal(result.status, "Failed");
  assert.deepEqual(result.reasons, ["gate_accuracy"]);
});

test("an RPC timeout is expected and the contract is polled", async () => {
  const { chain, cli, deps } = setup();
  cli.result = { code: 1, output: "\u001b[91mJSON RPC server responded with an unexpected status code: 408 Request Timeout\u001b[0m" };
  chain.evaluationPages = [[evaluation({ config_sha256: SHA, status: "Failed", reasons: ["gate_cost"] })]];
  const result = await submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150);
  assert.equal(result.status, "Failed");
  assert.equal(result.transaction, null);
});

test("any other near-cli failure is reported at once", async () => {
  const { cli, chain, deps } = setup();
  cli.result = { code: 1, output: "Error: Account <agent.testnet> does not have enough balance (0.3 NEAR) to cover TX cost\n" };
  await assert.rejects(
    submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150),
    /not sent: Error: Account <agent.testnet> does not have enough balance/,
  );
  assert.ok(!chain.calls.some((c) => c.startsWith("get_evaluations")));
});

test("a verdict that does not arrive in time is returned as pending", async () => {
  const { chain, clock, deps } = setup();
  chain.evaluationPages = [[evaluation({ id: 5, config_sha256: SHA })]];
  const result = await submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 30);
  assert.equal(result.status, "Pending");
  assert.match(result.note ?? "", /evaluation 5/);
  assert.ok(clock.ms - NOW >= 30_000);
});

test("a sent transaction with no recorded evaluation is reported, not waited on forever", async () => {
  const { deps } = setup();
  const result = await submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 240);
  assert.equal(result.status, "NotRecorded");
});

test("submissions are refused when the challenge cannot take them", async () => {
  const cases: [Partial<Parameters<typeof challengeView>[0]>, RegExp][] = [
    [{ status: "Draft" }, /still a draft/],
    [{ status: "Awarded" }, /awarded and takes no more submissions/],
    [{ status: "Closed" }, /closed and takes no more submissions/],
    [{ closes_at: String(BigInt(NOW) * 1_000_000n) }, /deadline .* has passed/],
  ];
  for (const [overrides, message] of cases) {
    const { chain, cli, deps } = setup();
    chain.challenges = [challengeView(overrides)];
    await assert.rejects(submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150), message);
    assert.equal(cli.invocations.length, 0);
  }
});

test("the owner may send trial runs to a draft", async () => {
  const { chain, deps } = setup();
  chain.challenges = [challengeView({ status: "Draft", closes_at: null })];
  chain.evaluationPages = [[evaluation({ submitter: "sponsor.testnet", config_sha256: SHA, eligible: false, status: "Failed", reasons: ["gate_cost"] })]];
  const result = await submitCandidate(config({ account: "sponsor.testnet" }), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150);
  assert.equal(result.eligible, false);
});

test("the submission budget caps how many transactions a server sends", async () => {
  const { chain, cli, deps } = setup();
  chain.evaluationPages = [[evaluation({ config_sha256: SHA, status: "Failed" })]];
  const budget = new SubmissionBudget(1);
  await submitCandidate(config(), deps, budget, CHALLENGE, CANDIDATE, 150);
  await assert.rejects(submitCandidate(config(), deps, budget, CHALLENGE, CANDIDATE, 150), /sent its 1 allowed submissions/);
  assert.equal(cli.invocations.length, 1);
});

test("a submission needs an account and valid JSON", async () => {
  const { deps } = setup();
  await assert.rejects(submitCandidate(config({ account: undefined }), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150), /BAKEOFF_ACCOUNT/);
  await assert.rejects(submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, "{not json", 150), /not valid JSON/);
});

const ONE_NEAR = "1000000000000000000000000";
const ROUTE = { wrap: "wrap.testnet", verifier: "intents.testnet" };

test("an Intents payout is asked for in the submit call", async () => {
  const { chain, cli, deps } = setup();
  chain.challenges = [challengeView({ intents: ROUTE })];
  chain.evaluationPages = [[evaluation({ config_sha256: SHA, status: "Failed", reasons: ["gate_cost"] })]];
  const result = await submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150, "Intents");

  assert.equal(result.payout, "Intents");
  assert.equal(cli.invocations[0]?.args[6], JSON.stringify({ config_json: CANDIDATE, payout: "Intents" }));
});

test("a challenge without an Intents route refuses an Intents payout before anything is sent", async () => {
  const { cli, deps } = setup();
  const budget = new SubmissionBudget(3);
  await assert.rejects(
    submitCandidate(config(), deps, budget, CHALLENGE, CANDIDATE, 150, "Intents"),
    /cannot pay into NEAR Intents/,
  );
  assert.equal(cli.invocations.length, 0);
  assert.equal(budget.remaining, 3);
});

test("a win into NEAR Intents says how the bounty is sent, without waiting for it", async () => {
  const { chain, clock, deps } = setup();
  const award = { evaluation: 3, winner: "agent.testnet", amount: ONE_NEAR, paid: false, in_flight: false, payout: "Intents" as const };
  chain.challenges = [challengeView({ evaluations: 3, intents: ROUTE }), challengeView({ status: "Awarded", award, intents: ROUTE })];
  chain.evaluationPages = [[evaluation({ id: 3, config_sha256: SHA, status: "Passed", verdict: VERDICT })]];
  const started = clock.ms;
  const result = await submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150, "Intents");

  assert.equal(result.award?.won_by_this_submission, true);
  assert.match(result.note ?? "", /claim_award/);
  assert.equal(clock.ms, started);
});

test("claim_award signs a claim with the gas an Intents deposit needs and waits for it to settle", async () => {
  const { chain, cli, deps } = setup();
  const owed = { evaluation: 3, winner: "agent.testnet", amount: ONE_NEAR, paid: false, in_flight: false, payout: "Intents" as const };
  chain.challenges = [
    challengeView({ status: "Awarded", award: owed }),
    challengeView({ status: "Awarded", award: { ...owed, in_flight: true } }),
    challengeView({ status: "Awarded", award: { ...owed, paid: true, to_intents: "998750000000000000000000", fee: "1250000000000000000000" } }),
  ];
  const award = await claimAward(config({ account: "anyone.testnet" }), deps, CHALLENGE);

  assert.equal(award.paid, true);
  assert.equal(award.to_intents, "998750000000000000000000");
  assert.deepEqual(cli.invocations[0]?.args, [
    "contract", "call-function", "as-transaction", CHALLENGE, "claim_award",
    "json-args", "{}", "prepaid-gas", "200.0 Tgas", "attached-deposit", "0 NEAR",
    "sign-as", "anyone.testnet", "network-config", "testnet", "sign-with-keychain", "send",
  ]);
});

test("claim_award refuses when nothing is owed", async () => {
  const award = { evaluation: 3, winner: "agent.testnet", amount: ONE_NEAR, paid: false, in_flight: false };
  const cases: [Parameters<typeof challengeView>[0], RegExp][] = [
    [{}, /has not awarded its bounty/],
    [{ status: "Awarded", award: { ...award, paid: true } }, /has been paid/],
    [{ status: "Awarded", award: { ...award, in_flight: true } }, /already on its way/],
  ];
  for (const [view, message] of cases) {
    const { chain, cli, deps } = setup();
    chain.challenges = [challengeView(view)];
    await assert.rejects(claimAward(config(), deps, CHALLENGE), message);
    assert.equal(cli.invocations.length, 0);
  }
});

const VAULT = { token_id: "61", escrowed_at: "1", to: null, in_flight: false, delivered: false };
const WON = { evaluation: 3, winner: "agent.testnet", amount: ONE_NEAR, paid: true, in_flight: false };

test("a win that comes with a vault prize waits for the vault and reports it", async () => {
  const { chain, deps } = setup();
  const sending = { ...VAULT, to: "agent.testnet", in_flight: true };
  chain.challenges = [
    challengeView({ evaluations: 3, bearer: "bearer.testnet", vault: VAULT }),
    challengeView({ status: "Awarded", award: WON, bearer: "bearer.testnet", vault: sending }),
    challengeView({ status: "Awarded", award: WON, bearer: "bearer.testnet", vault: { ...sending, in_flight: false, delivered: true } }),
  ];
  chain.evaluationPages = [[evaluation({ id: 3, config_sha256: SHA, status: "Passed", verdict: VERDICT })]];
  const result = await submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150);

  assert.equal(result.award?.won_by_this_submission, true);
  assert.equal(result.vault?.delivered, true);
  assert.equal(result.note, undefined);
});

test("a won vault the verdict could not send is reported as owed, with claim_vault", async () => {
  const { chain, deps } = setup();
  chain.challenges = [
    challengeView({ evaluations: 3, bearer: "bearer.testnet", vault: VAULT }),
    challengeView({ status: "Awarded", award: WON, bearer: "bearer.testnet", vault: { ...VAULT, to: "agent.testnet" } }),
  ];
  chain.evaluationPages = [[evaluation({ id: 3, config_sha256: SHA, status: "Passed", verdict: VERDICT })]];
  const result = await submitCandidate(config(), deps, new SubmissionBudget(3), CHALLENGE, CANDIDATE, 150);

  assert.equal(result.vault?.to, "agent.testnet");
  assert.match(result.note ?? "", /Bearer vault No\. 0061.*claim_vault/);
});

test("claim_vault signs a claim with the gas the contract asks and waits for the transfer to settle", async () => {
  const { chain, cli, deps } = setup();
  const owed = { ...VAULT, to: "agent.testnet" };
  chain.challenges = [
    challengeView({ status: "Awarded", vault: owed }),
    challengeView({ status: "Awarded", vault: { ...owed, in_flight: true } }),
    challengeView({ status: "Awarded", vault: { ...owed, delivered: true } }),
  ];
  const vault = await claimVault(config({ account: "anyone.testnet" }), deps, CHALLENGE);

  assert.equal(vault.delivered, true);
  assert.deepEqual(cli.invocations[0]?.args, [
    "contract", "call-function", "as-transaction", CHALLENGE, "claim_vault",
    "json-args", "{}", "prepaid-gas", "60.0 Tgas", "attached-deposit", "0 NEAR",
    "sign-as", "anyone.testnet", "network-config", "testnet", "sign-with-keychain", "send",
  ]);
});

test("claim_vault refuses when no vault is owed", async () => {
  const cases: [Parameters<typeof challengeView>[0], RegExp][] = [
    [{}, /has no vault prize/],
    [{ vault: null }, /has no vault prize/],
    [{ vault: VAULT }, /still the challenge's prize/],
    [{ vault: { ...VAULT, to: "agent.testnet", delivered: true } }, /has been delivered/],
    [{ vault: { ...VAULT, to: "agent.testnet", in_flight: true } }, /already on its way/],
  ];
  for (const [view, message] of cases) {
    const { chain, cli, deps } = setup();
    chain.challenges = [challengeView(view)];
    await assert.rejects(claimVault(config(), deps, CHALLENGE), message);
    assert.equal(cli.invocations.length, 0);
  }
});
