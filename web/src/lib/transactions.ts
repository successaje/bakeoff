/**
 * The transactions a sponsor signs, built as NEAR Connect expects them.
 * Gas covers each call and the callbacks it schedules.
 */

export interface FunctionCall {
  type: "FunctionCall";
  params: { methodName: string; args: object; gas: string; deposit: string };
}

/** The actions that create a challenge account: create it, fund its storage, deploy the contract. */
export interface CreateAccount { type: "CreateAccount" }
export interface Transfer { type: "Transfer"; params: { deposit: string } }
export interface DeployContract { type: "DeployContract"; params: { code: Uint8Array } }
/** Runs code published once as a NEAR global contract (NEP-591), by its base58 code hash. */
export interface UseGlobalContract { type: "UseGlobalContract"; params: { contractIdentifier: { codeHash: string } } }

export type Action = FunctionCall | CreateAccount | Transfer | DeployContract | UseGlobalContract;

export interface Transaction {
  receiverId: string;
  actions: Action[];
}

/** A transaction of function calls only: every helper below except the challenge deploy. */
export interface CallTransaction extends Transaction {
  actions: FunctionCall[];
}

const TGAS = 1_000_000_000_000n;
/** wrap.near and wrap.testnet ask for this much to register an account. */
export const WNEAR_STORAGE_DEPOSIT = 1_250_000_000_000_000_000_000n;

function call(receiverId: string, methodName: string, args: object, tgas: bigint, deposit: bigint): CallTransaction {
  return {
    receiverId,
    actions: [{ type: "FunctionCall", params: { methodName, args, gas: String(tgas * TGAS), deposit: String(deposit) } }],
  };
}

export const fund = (challenge: string, yocto: bigint) => call(challenge, "fund", {}, 30n, yocto);

/** `closesAt` in milliseconds since the epoch; the contract takes nanoseconds. */
export const open = (challenge: string, closesAt: number) =>
  call(challenge, "open", { closes_at: String(BigInt(closesAt) * 1_000_000n) }, 30n, 0n);

export const withdrawBounty = (challenge: string) => call(challenge, "withdraw_bounty", {}, 50n, 0n);

/** `tgas` from `claimTgas`: sending into NEAR Intents takes more than a NEAR transfer. */
export const claimAward = (challenge: string, tgas = 50n) => call(challenge, "claim_award", {}, tgas, 0n);

/**
 * Escrows a Bearer vault as the challenge's prize: the owner sends it to the challenge with
 * NEP-171's `nft_transfer_call`, attaching the 1 yoctoNEAR it requires. The challenge keeps it
 * only from its Bearer contract, from its owner, while it is a draft with no vault; anything else
 * Bearer hands straight back.
 */
export const escrowVault = (bearer: string, challenge: string, tokenId: string) =>
  call(bearer, "nft_transfer_call", { receiver_id: challenge, token_id: tokenId, msg: "" }, 100n, 1n);

/** The contract asks for 50 Tgas to send a vault: Bearer's transfer and the callback that records it. */
export const withdrawVault = (challenge: string) => call(challenge, "withdraw_vault", {}, 60n, 0n);

/** Sends a vault owed to the winner or the owner. Anyone may call it; the vault goes only to that account. */
export const claimVault = (challenge: string) => call(challenge, "claim_vault", {}, 60n, 0n);

/** Registers `accountId` with the wNEAR contract so it can receive wNEAR. */
export const registerWnear = (wrap: string, accountId: string) =>
  call(wrap, "storage_deposit", { account_id: accountId, registration_only: true }, 10n, WNEAR_STORAGE_DEPOSIT);

/**
 * Turns wNEAR the sponsor holds, such as a 1Click delivery, into bounty:
 * unwrap it to NEAR, then fund the challenge with it. One wallet approval.
 */
export const unwrapAndFund = (wrap: string, challenge: string, yocto: bigint): CallTransaction[] => [
  call(wrap, "near_withdraw", { amount: String(yocto) }, 10n, 1n),
  fund(challenge, yocto),
];
