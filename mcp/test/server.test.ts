import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Config } from "../src/config.ts";
import { type RunOptions, sha256Hex } from "../src/evaluator.ts";
import { createServer } from "../src/server.ts";
import { CHALLENGE, challengeView, config, FakeChain, FakeCli, FakeClock } from "./fakes.ts";
import { BUILT_IN } from "../src/registry.ts";

const WASM = new TextEncoder().encode("\0asm pinned build");

async function connect(overrides: Partial<Config> = {}, listedBy?: string) {
  const dir = await mkdtemp(join(tmpdir(), "bakeoff-mcp-"));
  const practice = join(dir, "practice.json");
  await writeFile(practice, JSON.stringify([
    { id: "p1", text: "Charged twice", label: { category: "billing", priority: "high" } },
    { id: "p2", text: "Where is it, no rush", label: { category: "shipping", priority: "low" } },
  ]));
  const chain = new FakeChain();
  chain.challenges = [challengeView({ evaluator: { url: "https://fastfs.example/e.wasm", sha256: sha256Hex(WASM) } })];
  const runs: RunOptions[] = [];
  const fetched: string[] = [];
  const clock = new FakeClock();
  const server = createServer(
    config({ challenges: [{ id: CHALLENGE, practiceSet: practice, ...(listedBy ? { listedBy } : {}) }], cacheDir: join(dir, "cache"), ...overrides }),
    {
      rpc: chain.asRpc(),
      runCli: new FakeCli().run,
      sleep: clock.sleep,
      now: clock.now,
      fetchImpl: ((url: string) => { fetched.push(url); return Promise.resolve(new Response(WASM)); }) as unknown as typeof fetch,
      runEvaluator: (options) => {
        runs.push(options);
        return Promise.resolve({
          verdict: { passed: true, reasons: [], metrics: { accuracy_bp: 10000 }, rules_sha256: "", config_sha256: "", test_set_sha256: "" },
          log: [],
        });
      },
    },
  );
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    return { isError: Boolean(result.isError), text, json: () => JSON.parse(text) };
  };
  return { client, call, runs, chain, fetched };
}

test("the server offers the contributor workflow as tools and a prompt", async () => {
  const { client } = await connect();
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name), [
    "list_challenges", "get_challenge", "get_evaluations", "get_practice_tickets",
    "get_labeling_guide", "score_on_practice", "submit_candidate", "claim_award", "claim_vault",
  ]);
  assert.equal(tools.find((t) => t.name === "list_challenges")?.annotations?.readOnlyHint, true);
  assert.equal(tools.find((t) => t.name === "submit_candidate")?.annotations?.readOnlyHint, false);
  const prompts = (await client.listPrompts()).prompts;
  assert.deepEqual(prompts.map((p) => p.name), ["compete"]);
});

test("challenges are summarised with the bounty and deadline people read", async () => {
  const { call } = await connect();
  const { challenges } = (await call("list_challenges")).json();
  assert.equal(challenges[0].bounty, "1 NEAR");
  assert.equal(challenges[0].accepting_submissions, true);
  assert.equal(challenges[0].gates.min_accuracy_bp, 8500);
});

test("a challenge with a service fee says what the winner receives after it", async () => {
  const { call, chain } = await connect();
  chain.challenges = [challengeView({ bounty: "5000000000000000000000000", service_fee: { account: "board.testnet", bps: 250 } })];
  const { challenges } = (await call("list_challenges")).json();
  assert.deepEqual(challenges[0].service_fee, { account: "board.testnet", percent: 2.5, winner_receives: "4.875 NEAR" });
  chain.challenges = [challengeView()];
  const plain = (await call("list_challenges")).json();
  assert.equal(plain.challenges[0].service_fee, undefined);
});

test("a vault prize is shown with its state, its page and whether anyone may send it", async () => {
  const { call, chain } = await connect();
  const vault = { token_id: "61", escrowed_at: "1", to: null, in_flight: false, delivered: false };
  chain.challenges = [challengeView({ bearer: "bearer.testnet", vault })];
  const held = (await call("list_challenges")).json().challenges[0].vault_prize;
  assert.equal(held.name, "Bearer vault No. 0061");
  assert.equal(held.state, "held_by_the_challenge");
  assert.equal(held.page, "https://bearervault.xyz/v/61");
  assert.equal(held.owed, undefined);
  assert.match(held.note, /separate project by Bakeoff's author/);

  chain.challenges = [challengeView({ status: "Awarded", bearer: "bearer.testnet", vault: { ...vault, to: "agent.testnet" } })];
  const owed = (await call("get_challenge", { challenge_id: CHALLENGE })).json();
  assert.equal(owed.vault_prize.state, "owed");
  assert.equal(owed.vault_prize.to, "agent.testnet");
  assert.match(owed.vault_prize.owed, /claim_vault/);
  assert.ok(owed.how_to_win.some((line: string) => /vault_prize/.test(line)));

  // Another Bearer contract: the vault is named, but Bearer's site doesn't show it.
  chain.challenges = [challengeView({ bearer: "another-bearer.testnet", vault: { ...vault, to: "agent.testnet", delivered: true } })];
  const elsewhere = (await call("list_challenges")).json().challenges[0].vault_prize;
  assert.equal(elsewhere.state, "delivered");
  assert.equal(elsewhere.page, null);

  // Challenges without one, or deployed before vault prizes, show nothing.
  chain.challenges = [challengeView({ bearer: "bearer.testnet", vault: null })];
  assert.equal((await call("list_challenges")).json().challenges[0].vault_prize, undefined);
  chain.challenges = [challengeView()];
  assert.equal((await call("list_challenges")).json().challenges[0].vault_prize, undefined);
});

test("get_challenge fills in the evaluator's defaults for limits the rules leave out", async () => {
  const { call } = await connect();
  const challenge = (await call("get_challenge", { challenge_id: CHALLENGE })).json();
  assert.equal(challenge.rules.max_examples, 8);
  assert.equal(challenge.rules.max_tokens_cap, 400);
  assert.equal(challenge.practice_tickets, 2);
  assert.equal(challenge.submissions_left, 3);
  assert.ok(challenge.how_to_win.length > 0);
});

test("only configured challenges are served", async () => {
  const { call } = await connect();
  for (const name of ["get_challenge", "get_evaluations", "get_practice_tickets", "score_on_practice", "submit_candidate", "claim_award", "claim_vault"]) {
    const result = await call(name, { challenge_id: "elsewhere.testnet", config_json: "{}" });
    assert.ok(result.isError, name);
    assert.match(result.text, /not a challenge this server offers/);
  }
});

test("practice scoring runs the verified pinned build on the chosen tickets with the challenge's rules", async () => {
  const { call, runs } = await connect();
  const candidate = '{"version":1,"model":"z-ai/glm-5.3-flash","system_prompt":"Triage."}';
  const result = (await call("score_on_practice", { challenge_id: CHALLENGE, config_json: candidate, ticket_limit: 1 })).json();
  assert.equal(result.passed, true);
  assert.equal(result.tickets, 1);
  assert.equal(result.config_sha256, sha256Hex(candidate));
  assert.equal(runs.length, 1);
  assert.match(runs[0]!.wasmPath, new RegExp(`${sha256Hex(WASM)}\\.wasm$`));
  assert.equal(JSON.parse(runs[0]!.testSetJson).length, 1);
  assert.equal(runs[0]!.configJson, candidate);
  assert.equal(runs[0]!.apiKey, "test-key");
});

test("practice scoring needs the contributor's own model API key", async () => {
  const { call } = await connect({ llmApiKey: undefined });
  const result = await call("score_on_practice", { challenge_id: CHALLENGE, config_json: "{}" });
  assert.ok(result.isError);
  assert.match(result.text, /BAKEOFF_LLM_API_KEY/);
});

test("a self-listed challenge is marked, and is not practised with your key on an evaluator Bakeoff does not know", async () => {
  const { call, runs, fetched } = await connect({}, "owner.testnet");
  const listed = (await call("list_challenges")).json() as { challenges: { id: string; self_listed?: { listed_by: string } }[] };
  assert.equal(listed.challenges[0]?.self_listed?.listed_by, "owner.testnet");
  const detail = (await call("get_challenge", { challenge_id: CHALLENGE })).json() as { self_listed?: { note: string } };
  assert.match(detail.self_listed?.note ?? "", /Bakeoff has not reviewed it/);

  const scored = await call("score_on_practice", { challenge_id: CHALLENGE, config_json: "{}" });
  assert.ok(scored.isError);
  assert.match(scored.text, /self-listed and pins evaluator [0-9a-f]{64}, which is not a Bakeoff build/);
  assert.deepEqual(runs, []);
  assert.deepEqual(fetched, []);
});

test("a challenge from the board is not marked as self-listed", async () => {
  const { call } = await connect();
  const listed = (await call("list_challenges")).json() as { challenges: Record<string, unknown>[] };
  assert.ok(!("self_listed" in listed.challenges[0]!));
});

test("a self-listed challenge is practised on an evaluator build the board names", async () => {
  const accepted = { ...BUILT_IN, evaluators: [...BUILT_IN.evaluators, sha256Hex(WASM)] };
  const { call, runs } = await connect({ accepted }, "owner.testnet");
  const scored = await call("score_on_practice", { challenge_id: CHALLENGE, config_json: "{}" });
  assert.ok(!scored.isError, scored.text);
  assert.equal(runs.length, 1);
});
