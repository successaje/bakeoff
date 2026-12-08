/**
 * Sealed submissions. The transaction is signed by near-cli-rs from the
 * user's keychain, so this server never handles a private key.
 */

import { spawn } from "node:child_process";
import type { Config } from "./config.ts";
import { sha256Hex } from "./evaluator.ts";
import type { Award, EvaluationView, NearRpc, Payout, VaultPrize } from "./near.ts";

/** Matches the contract: 0.025 NEAR for OutLayer and 0.01 NEAR for the record. */
export const SUBMIT_DEPOSIT = "0.035 NEAR";
export const SUBMIT_GAS = "300.0 Tgas";
/** The contract needs 160 Tgas to send an award into NEAR Intents; NEAR needs far less. */
export const CLAIM_GAS = "200.0 Tgas";
/** The contract needs 50 Tgas to send a vault: Bearer's transfer and the callback that records it. */
export const CLAIM_VAULT_GAS = "60.0 Tgas";

export interface CliResult {
  code: number | null;
  output: string;
}

export interface SubmitDeps {
  rpc: NearRpc;
  runCli: (command: string, args: string[]) => Promise<CliResult>;
  sleep: (ms: number) => Promise<void>;
  /** Milliseconds since the epoch. */
  now: () => number;
}

export interface SubmissionResult {
  evaluation_id: number | null;
  status: EvaluationView["status"] | "NotRecorded";
  eligible: boolean | null;
  reasons: string[];
  metrics: Record<string, number> | null;
  config_sha256: string;
  transaction: string | null;
  /** How this submission asked to be paid if it wins. */
  payout: Payout;
  award: (Award & { won_by_this_submission: boolean }) | null;
  /** The challenge's vault prize, when this submission won one. */
  vault?: VaultPrize;
  note?: string;
}

/** Counts the submissions this process has sent, against `maxSubmissions`. */
export class SubmissionBudget {
  readonly limit: number;
  private sent = 0;

  constructor(limit: number) {
    this.limit = limit;
  }

  get remaining(): number {
    return Math.max(0, this.limit - this.sent);
  }
  take(): void {
    if (this.sent >= this.limit) {
      throw new Error(
        `this server has sent its ${this.limit} allowed submissions; raise BAKEOFF_MAX_SUBMISSIONS and restart it to send more`,
      );
    }
    this.sent += 1;
  }
}

export function runCli(command: string, args: string[]): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    child.stderr.on("data", (c: Buffer) => chunks.push(c));
    const timer = setTimeout(() => child.kill("SIGKILL"), 240_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`could not start ${command}: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

const ANSI = /\u001b\[[0-9;]*m/g;

export async function submitCandidate(
  config: Config,
  deps: SubmitDeps,
  budget: SubmissionBudget,
  challengeId: string,
  configJson: string,
  waitSeconds: number,
  payout: Payout = "Near",
): Promise<SubmissionResult> {
  if (!config.account) {
    throw new Error("set BAKEOFF_ACCOUNT to the account that signs submissions");
  }
  try {
    JSON.parse(configJson);
  } catch (error) {
    throw new Error(`config_json is not valid JSON: ${(error as Error).message}`);
  }

  const challenge = await deps.rpc.getChallenge(challengeId);
  const isOwner = config.account === challenge.owner;
  if (challenge.status === "Draft" && !isOwner) {
    throw new Error(`${challengeId} is still a draft; only its owner can submit trial runs`);
  }
  if (challenge.status === "Awarded" || challenge.status === "Closed") {
    throw new Error(`${challengeId} is ${challenge.status.toLowerCase()} and takes no more submissions`);
  }
  if (challenge.closes_at !== null && BigInt(deps.now()) * 1_000_000n >= BigInt(challenge.closes_at)) {
    throw new Error(`the deadline for ${challengeId} has passed`);
  }
  if (payout === "Intents" && !challenge.intents) {
    throw new Error(`${challengeId} cannot pay into NEAR Intents; its winners are paid in NEAR`);
  }

  budget.take();
  const firstId = challenge.evaluations;
  const configSha = sha256Hex(configJson);
  const { code, output } = await deps.runCli(config.nearCli, [
    "contract", "call-function", "as-transaction", challengeId, "submit",
    // Contracts deployed before Intents payouts take config_json alone.
    "json-args", JSON.stringify(payout === "Intents" ? { config_json: configJson, payout } : { config_json: configJson }),
    "prepaid-gas", SUBMIT_GAS, "attached-deposit", SUBMIT_DEPOSIT,
    "sign-as", config.account,
    "network-config", config.network,
    signWith(config),
    "send",
  ]);
  const clean = output.replace(ANSI, "");
  // The transaction stays open until OutLayer answers, which can outlast the
  // RPC node's wait; that timeout is expected and the contract is polled.
  if (code !== 0 && !/408 Request Timeout|TIMEOUT_ERROR/.test(clean)) {
    throw new Error(`the submission was not sent: ${cliError(clean)}`);
  }
  const transaction = /Transaction ID: (\w+)/.exec(clean)?.[1] ?? null;

  // Found by submitter and config hash, not by id: another contributor may
  // submit in the same block.
  const ours = (e: EvaluationView) => e.submitter === config.account && e.config_sha256 === configSha;
  const started = deps.now();
  let evaluation: EvaluationView | undefined;
  while (true) {
    evaluation = (await deps.rpc.getEvaluations(challengeId, firstId, 20)).find(ours);
    if (evaluation && evaluation.status !== "Pending") break;
    const waited = deps.now() - started;
    if (waited >= waitSeconds * 1000) break;
    // An evaluation is recorded in the transaction's first block.
    if (!evaluation && waited >= 60_000) break;
    await deps.sleep(5_000);
  }
  if (!evaluation) {
    return {
      evaluation_id: null, status: "NotRecorded", eligible: null, reasons: [], metrics: null,
      config_sha256: configSha, transaction, payout, award: null,
      note: "near-cli sent the transaction but no evaluation was recorded; check the transaction on the explorer",
    };
  }

  const verdict = evaluation.verdict ? (JSON.parse(evaluation.verdict) as { metrics?: Record<string, number> | null }) : null;
  const result: SubmissionResult = {
    evaluation_id: evaluation.id,
    status: evaluation.status,
    eligible: evaluation.eligible,
    reasons: evaluation.reasons,
    metrics: verdict?.metrics ?? null,
    config_sha256: configSha,
    transaction,
    payout,
    award: null,
  };
  if (evaluation.status === "Pending") {
    result.note = `no verdict within ${waitSeconds} s; call get_evaluations later for evaluation ${evaluation.id}`;
    return result;
  }
  if (evaluation.status === "Passed" && evaluation.eligible) {
    // The payout is its own transfer, a block or two after the verdict.
    let vault: VaultPrize | null | undefined;
    for (let i = 0; i < 6; i++) {
      const view = await deps.rpc.getChallenge(challengeId);
      const award = view.award;
      vault = view.vault;
      if (award) {
        result.award = { ...award, won_by_this_submission: award.evaluation === evaluation.id };
        if (award.evaluation !== evaluation.id) break;
        // A vault prize is its own transfer too: wait for it as for the NEAR.
        if (award.paid && !vault?.in_flight) break;
        // An award into NEAR Intents waits for claim_award rather than going out with the verdict.
        if (award.payout === "Intents" && !award.in_flight) {
          result.note = "This submission won. The bounty goes into your NEAR Intents balance once claim_award is called: use the claim_award tool, or any account may send it.";
          break;
        }
      }
      await deps.sleep(3_000);
    }
    if (vault && result.award?.won_by_this_submission) {
      result.vault = vault;
      if (!vault.delivered && !vault.in_flight) {
        const owed = `This submission also won Bearer vault No. ${vault.token_id.padStart(4, "0")}, which is not sent yet: use the claim_vault tool, or any account may send it.`;
        result.note = result.note ? `${result.note} ${owed}` : owed;
      }
    }
  }
  return result;
}

/**
 * Sends a challenge's vault prize to the account it is owed to: the winner, when the verdict that
 * won it could not send it, or the owner who withdrew it. Any account may sign it; the contract
 * sends the vault only to that account. Returns the vault once Bearer's transfer has settled.
 */
export async function claimVault(config: Config, deps: SubmitDeps, challengeId: string): Promise<VaultPrize> {
  if (!config.account) {
    throw new Error("set BAKEOFF_ACCOUNT to the account that signs the claim");
  }
  const { vault } = await deps.rpc.getChallenge(challengeId);
  if (!vault) throw new Error(`${challengeId} has no vault prize`);
  if (!vault.to) throw new Error(`the vault on ${challengeId} is still the challenge's prize; nobody has won it`);
  if (vault.delivered) throw new Error(`the vault on ${challengeId} has been delivered to ${vault.to}`);
  if (vault.in_flight) throw new Error(`the vault on ${challengeId} is already on its way to ${vault.to}`);

  const { code, output } = await deps.runCli(config.nearCli, [
    "contract", "call-function", "as-transaction", challengeId, "claim_vault",
    "json-args", "{}",
    "prepaid-gas", CLAIM_VAULT_GAS, "attached-deposit", "0 NEAR",
    "sign-as", config.account,
    "network-config", config.network,
    signWith(config),
    "send",
  ]);
  if (code !== 0) throw new Error(`the claim was not sent: ${cliError(output.replace(ANSI, ""))}`);

  // Bearer's transfer and the callback that records it land a few blocks after the claim.
  let latest = vault;
  for (let i = 0; i < 10; i++) {
    latest = (await deps.rpc.getChallenge(challengeId)).vault ?? latest;
    if (!latest.in_flight) break;
    await deps.sleep(2_000);
  }
  return latest;
}

/**
 * Sends a won bounty that is still owed: into the winner's NEAR Intents
 * balance if they asked for that, otherwise as NEAR. Any account may sign it;
 * the contract pays only the winner. Returns the award once the payment settles.
 */
export async function claimAward(config: Config, deps: SubmitDeps, challengeId: string): Promise<Award> {
  if (!config.account) {
    throw new Error("set BAKEOFF_ACCOUNT to the account that signs the claim");
  }
  const { award } = await deps.rpc.getChallenge(challengeId);
  if (!award) throw new Error(`${challengeId} has not awarded its bounty`);
  if (award.paid) throw new Error(`the award on ${challengeId} has been paid`);
  if (award.in_flight) throw new Error(`a payment of the award on ${challengeId} is already on its way`);

  const { code, output } = await deps.runCli(config.nearCli, [
    "contract", "call-function", "as-transaction", challengeId, "claim_award",
    "json-args", "{}",
    "prepaid-gas", CLAIM_GAS, "attached-deposit", "0 NEAR",
    "sign-as", config.account,
    "network-config", config.network,
    signWith(config),
    "send",
  ]);
  if (code !== 0) throw new Error(`the claim was not sent: ${cliError(output.replace(ANSI, ""))}`);

  // The payment and its callback land a few blocks after the claim.
  let latest = award;
  for (let i = 0; i < 10; i++) {
    latest = (await deps.rpc.getChallenge(challengeId)).award ?? latest;
    if (!latest.in_flight) break;
    await deps.sleep(2_000);
  }
  return latest;
}

function signWith(config: Config): string {
  return config.signWith === "keychain" ? "sign-with-keychain" : "sign-with-legacy-keychain";
}

/** The lines of near-cli's output that say what went wrong. */
function cliError(output: string): string {
  const lines = output.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.filter((l) => /error/i.test(l)).slice(-3).join(" | ") || lines.slice(-3).join(" | ");
}
