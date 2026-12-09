import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CONTRACT, EVALUATOR } from "../src/lib/deploy.ts";
import { CHALLENGE_CODE_HASHES, LISTING_REGISTRY } from "../src/lib/registry.ts";

const board = JSON.parse(readFileSync(new URL("../public/board.json", import.meta.url), "utf8")) as {
  challenge_code_hashes: string[];
  evaluator_sha256: string[];
  listing_registry: Record<string, string>;
};

test("board.json publishes exactly the builds and registries the board accepts", () => {
  assert.deepEqual(board.challenge_code_hashes, CHALLENGE_CODE_HASHES);
  assert.ok(board.challenge_code_hashes.includes(CONTRACT.codeHash), "the build the board deploys is accepted");
  assert.deepEqual(board.evaluator_sha256, Object.values(EVALUATOR).map((e) => e.sha256));
  assert.deepEqual(board.listing_registry, LISTING_REGISTRY);
});
