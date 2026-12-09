/**
 * Vault prizes: a sealed Bearer vault a challenge escrows beside its NEAR reward, or instead of it.
 *
 * Bearer (bearervault.xyz) is a separate project by Bakeoff's author. A vault is an NEP-171 token
 * whose contract controls Bitcoin, Base and Solana addresses through NEAR Chain Signatures, and it
 * changes hands only while sealed: no withdrawal signature can be asked for until its holder opens
 * it, for good. The challenge contract holds the vault, never opens it, and hands it to the winner,
 * or back to the owner if nobody wins.
 *
 * What a vault holds lives on other chains, where the contract can't read. The board reads it the
 * way any receiver would, with Bearer's SDK: the seal and the signature count from the Bearer
 * contract, and the balances at the vault's addresses from public endpoints. While the vault is
 * sealed, nothing can leave those addresses, so what it holds can only grow.
 */

import { checkSeal, normalizeVaultId, type SealCheck } from "@bearervault/sdk/seal";
import type { ChallengeView, NearRpc, Network, VaultPrize } from "./near.ts";

/**
 * The Bearer contract a challenge deployed from the board takes vault prizes from, by network.
 * bearer.testnet is locked and holds testnet coins (Bitcoin testnet4, Base Sepolia, Solana
 * devnet). Mainnet's contract is not offered yet.
 */
export const BEARER_CONTRACT: Partial<Record<Network, string>> = { testnet: "bearer.testnet" };

const SITE = "https://bearervault.xyz";

/** The vault's public page on Bearer's site, for bearer.testnet's vaults. */
export const vaultPage = (tokenId: string) => `${SITE}/v/${encodeURIComponent(tokenId)}`;

/** A live picture of the vault's seal, drawn from the chain on each request (cached 30 s). */
export const vaultBadge = (tokenId: string) => `${SITE}/badge/${encodeURIComponent(tokenId)}.svg`;

/** "46" as Bearer names it: "No. 0046". */
export const vaultName = (tokenId: string) => `No. ${tokenId.padStart(4, "0")}`;

/** Bearer's site and SDK read bearer.testnet; another Bearer contract gets the chain's facts only. */
export const isBearerTestnet = (contract: string | null | undefined) => contract === BEARER_CONTRACT.testnet;

/** The vault as Bearer's `vault` view returns it: the fields the board reads. */
export interface VaultView {
  token_id: string;
  owner_id: string;
  state: { kind: "sealed" } | { kind: "opened"; at_ns: string; by: string };
  signatures_requested: number;
  btc_address: string | null;
  evm_address: string | null;
  sol_address: string | null;
}

export function readVault(rpc: NearRpc, contract: string, tokenId: string): Promise<VaultView | null> {
  return rpc.view<VaultView | null>(contract, "vault", { token_id: tokenId });
}

/** The SDK's seal check, with the vault's coins. bearer.testnet only, as the SDK is today. */
export function sealCheck(tokenId: string): Promise<SealCheck> {
  return checkSeal(tokenId, { contractId: BEARER_CONTRACT.testnet });
}

export type { SealCheck };

/** "46", "0046" and "No. 0046" all mean vault 46; anything else is null. */
export const vaultId = (text: string): string | null => normalizeVaultId(text);

/** Where a challenge's vault prize stands. */
export type VaultStage =
  /** Held by the challenge as its prize. */
  | { stage: "escrowed" }
  /** Owed to `to`: the verdict that won it had too little gas left, or its transfer failed. Anyone can send it. */
  | { stage: "owed"; to: string; winner: boolean }
  | { stage: "sending"; to: string; winner: boolean }
  | { stage: "delivered"; to: string; winner: boolean };

export function vaultStage(view: ChallengeView): VaultStage | null {
  const vault: VaultPrize | null | undefined = view.vault;
  if (!vault) return null;
  if (!vault.to) return { stage: "escrowed" };
  const winner = vault.to !== view.owner;
  if (vault.delivered) return { stage: "delivered", to: vault.to, winner };
  if (vault.in_flight) return { stage: "sending", to: vault.to, winner };
  return { stage: "owed", to: vault.to, winner };
}

/**
 * Whether the owner may escrow a vault now: the challenge takes vaults from a Bearer contract, is
 * still a draft, and holds none. The contract hands back anything sent otherwise.
 */
export function canEscrowVault(view: ChallengeView): boolean {
  return Boolean(view.bearer) && view.status === "Draft" && !view.vault;
}

/**
 * Why a vault can't be escrowed as it stands, from a seal check made for `owner`, or null if it can.
 * The contract checks who sends it and when; this catches the rest before the wallet opens.
 */
export function escrowProblem(check: SealCheck, owner: string): string | null {
  if (check.exists === false) return check.summary;
  if (check.exists === null) return `Couldn't read the vault: ${check.summary}`;
  if (check.sealed === false) return "It's opened. An opened vault can never change hands, so it can't be a prize.";
  if ((check.signaturesRequested ?? 0) > 0) return "A withdrawal signature was requested for it, so it can't be offered as a clean seal.";
  if (check.holder?.account !== owner) return `It's held by ${check.holder?.account ?? "someone else"}, not by the challenge owner, ${owner}.`;
  if (check.contractLocked === false) return `The Bearer contract has access keys, so its rules could change.`;
  return null;
}

/**
 * How full the vault is: "holds" when any chain shows a confirmed balance, "arriving" when nothing
 * is confirmed but deposits are on their way, "empty" when every chain was read and shows nothing,
 * and "unknown" when the balances could not all be read.
 */
export type VaultFill = "holds" | "arriving" | "empty" | "unknown";

export function vaultFill(check: SealCheck): VaultFill {
  const contents = check.contents ?? [];
  if (contents.length === 0) return "unknown";
  const read = contents.filter((c) => !c.error);
  if (read.some((c) => c.confirmedBase !== "0")) return "holds";
  if (read.length < contents.length) return "unknown";
  return read.some((c) => Number(c.pending) > 0) ? "arriving" : "empty";
}

/**
 * The warning a vault prize needs when it holds nothing yet, or null. The contract fixes which
 * vault is the prize, not what it holds, so an empty vault must not pass for a prize.
 */
export function emptyVaultWarning(check: SealCheck, audience: "builders" | "owner"): string | null {
  const fill = vaultFill(check);
  if (fill !== "empty" && fill !== "arriving") return null;
  const now = fill === "empty"
    ? "This vault holds nothing yet."
    : "Nothing at this vault's addresses is confirmed yet: deposits are on their way and can still fail.";
  return audience === "builders"
    ? `${now} The contract fixes which vault is the prize, not what is in it, so the prize is worth only what its addresses hold when it is delivered.`
    : `${now} You can still escrow it and fund its addresses afterwards, since a sealed vault can only gain. Until then the challenge page warns builders that the prize is empty.`;
}

/** What the vault holds, as "0.0068 BTC · 0.01 ETH", leaving out empty chains. */
export function contentsLine(check: SealCheck): string {
  const held = (check.contents ?? []).filter((c) => !c.error && c.confirmedBase !== "0");
  if (held.length === 0) return check.contents ? "Nothing confirmed yet" : "Contents not read";
  return held.map((c) => `${c.confirmed} ${c.asset}`).join(" · ");
}
