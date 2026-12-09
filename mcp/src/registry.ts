/**
 * Challenges their owners listed on-chain in the Bakeoff listing registry (registry/ in the
 * repository), as the board shows them. Bakeoff has not reviewed them: the registry only checks
 * that the caller is the account a challenge was created under, and this server only that the
 * account runs a Bakeoff challenge build. Their rules and evaluator build are the owner's choice,
 * so practice runs on them are limited to builds and endpoints Bakeoff knows (`practiceRunRefusal`).
 */

import type { ChallengeConfig, Network } from "./config.ts";
import type { ChallengeView, NearRpc } from "./near.ts";

/**
 * What this release knows: the listing registry on each network, as the board reads it. The board's
 * /board.json can name newer ones without a release (`boardAccepted`).
 */
export const LISTING_REGISTRY: Partial<Record<Network, string>> = {
  testnet: "registry.finishr.testnet",
};

/** Builds of the Bakeoff challenge contract this release knows, by NEAR code hash. The board can add newer ones. */
export const CHALLENGE_CODE_HASHES = [
  "BRtk1Lbh4vHb92f97678AbwyXpS92XS6sKPDJqmbRrDF",
  "HeXPDJmQgPDfBfYvedbTL3iVyFvX7yZ84NH3s5n3tTGU",
  "FsqcVHi64uFDznY3Vycqo2DgfZtMt9TYGumbNhx3XPu7",
  // The reproducible build of 13f94a6, with vault prizes, which the board deployed from 2026-12-08.
  "Aw6kphCwySJodTHMeKbY3evTqW1iR6NkujkDh1GTUe4x",
  // The reproducible build of e6d6b2c, which adds return_token, deployed from 2026-12-09.
  "2DnYrTzLgmeC24bcWJv4t7ZUEAHghuurSpCqeNGaJ1Ab",
];

/**
 * Evaluator builds the board deploys challenges with, by SHA-256. Each sends the NEAR AI key only to
 * the endpoint the rules name, and to that endpoint's host for attestation.
 */
export const KNOWN_EVALUATORS = [
  "c4d75cb773a251f83a5f519c8bf496ba3933d75ee56ed985f45216d6da7e43b0",
  "e168863655d99382a4ab5e6fd1d112d47cbfe57c827d44530610eddfab5e4081",
];

/** What a board accepts: challenge builds by code hash, evaluator builds by SHA-256, and registries by network. */
export interface Accepted {
  challengeCodeHashes: readonly string[];
  evaluators: readonly string[];
  listingRegistry: Partial<Record<Network, string>>;
}

/** What this release knows, used alone when the board's list can't be read. */
export const BUILT_IN: Accepted = { challengeCodeHashes: CHALLENGE_CODE_HASHES, evaluators: KNOWN_EVALUATORS, listingRegistry: LISTING_REGISTRY };

const CODE_HASH = /^[1-9A-HJ-NP-Za-km-z]{43,44}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ACCOUNT = /^(?=.{2,64}$)(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/;

/**
 * What the board at `boardUrl` accepts, from its /board.json, so a new contract build, evaluator
 * build or registry reaches this server without a new release. Entries that are not well-formed are
 * left out, and a registry must be an account on its own network.
 */
export async function boardAccepted(boardUrl: string, fetchImpl: typeof fetch = fetch): Promise<Accepted> {
  const response = await fetchImpl(`${boardUrl}/board.json`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`the board answered HTTP ${response.status}`);
  const body = (await response.json()) as { challenge_code_hashes?: unknown; evaluator_sha256?: unknown; listing_registry?: unknown };
  const strings = (value: unknown, pattern: RegExp) =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && pattern.test(v)) : [];
  const named = (body.listing_registry && typeof body.listing_registry === "object" ? body.listing_registry : {}) as Record<string, unknown>;
  const listingRegistry: Partial<Record<Network, string>> = {};
  for (const network of ["testnet", "mainnet"] as const) {
    const account = named[network];
    if (typeof account === "string" && ACCOUNT.test(account) && account.endsWith(".testnet") === (network === "testnet")) {
      listingRegistry[network] = account;
    }
  }
  return { challengeCodeHashes: strings(body.challenge_code_hashes, CODE_HASH), evaluators: strings(body.evaluator_sha256, SHA256), listingRegistry };
}

/**
 * This release's lists with the board's added. A board can extend what this server accepts, never
 * narrow it; where it names a registry for a network, that one is read.
 */
export function withBuiltIns(board: Accepted | null): Accepted {
  if (!board) return BUILT_IN;
  return {
    challengeCodeHashes: [...new Set([...BUILT_IN.challengeCodeHashes, ...board.challengeCodeHashes])],
    evaluators: [...new Set([...BUILT_IN.evaluators, ...board.evaluators])],
    listingRegistry: { ...BUILT_IN.listingRegistry, ...board.listingRegistry },
  };
}

/** Where a self-listed challenge's practice run may send the contributor's key. */
export const NEAR_AI_ORIGIN = "https://cloud-api.near.ai";

interface RegistryListing {
  challenge: string;
  owner: string;
  listing: { practice_set: string | null; labeling_guide: string | null };
}

/** The challenges listed in `registry` whose accounts run a Bakeoff challenge build, in listing order. */
export async function selfListedChallenges(
  registry: string,
  rpc: Pick<NearRpc, "view" | "codeHash">,
  codeHashes: readonly string[] = CHALLENGE_CODE_HASHES,
): Promise<ChallengeConfig[]> {
  const listed: RegistryListing[] = [];
  for (let from = 0; ; from += 100) {
    const page = await rpc.view<RegistryListing[]>(registry, "get_listings", { from_index: from, limit: 100 });
    listed.push(...page);
    if (page.length < 100) break;
  }
  const genuine = await Promise.all(
    listed.map(async (l) => (codeHashes.includes(await rpc.codeHash(l.challenge).catch(() => "")) ? l : null)),
  );
  return genuine
    .filter((l): l is RegistryListing => l !== null)
    .map(({ challenge, owner, listing }) => ({
      id: challenge,
      practiceSet: httpsOnly(listing.practice_set),
      labelingGuide: httpsOnly(listing.labeling_guide),
      listedBy: owner,
    }));
}

/**
 * The registry contract accepts only https links. Anything else is dropped, so a registry named
 * with BAKEOFF_LISTING_REGISTRY cannot point this server at a file on the contributor's machine.
 */
function httpsOnly(link: string | null): string | undefined {
  return link && /^https:\/\//.test(link) ? link : undefined;
}

/** The board's challenges first; a self-listed challenge is added unless the board lists it. */
export function mergeChallenges(board: ChallengeConfig[], selfListed: ChallengeConfig[]): ChallengeConfig[] {
  const known = new Set(board.map((c) => c.id));
  return [...board, ...selfListed.filter((c) => !known.has(c.id))];
}

/**
 * Why a practice run on a self-listed challenge would not be safe with the contributor's key, or
 * null when it is: the challenge must pin an evaluator build Bakeoff knows, built in or named by the
 * board, and its rules must send model calls to NEAR AI Cloud.
 */
export function practiceRunRefusal(challenge: ChallengeConfig, view: ChallengeView, evaluators: readonly string[] = KNOWN_EVALUATORS): string | null {
  if (!challenge.listedBy) return null;
  if (!evaluators.includes(view.evaluator.sha256)) {
    return `${challenge.id} is self-listed and pins evaluator ${view.evaluator.sha256}, which is not a Bakeoff build, so it will not be run with your NEAR AI key`;
  }
  let endpoint: string;
  try {
    endpoint = (JSON.parse(view.rules_json) as { endpoint?: string }).endpoint ?? "";
  } catch {
    endpoint = "";
  }
  if (!URL.canParse(endpoint) || new URL(endpoint).origin !== NEAR_AI_ORIGIN) {
    return `${challenge.id} is self-listed and its rules send model calls to ${endpoint || "an unreadable endpoint"}, not ${NEAR_AI_ORIGIN}, so it will not be run with your NEAR AI key`;
  }
  return null;
}
