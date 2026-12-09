/**
 * A challenge's vault prize: a sealed Bearer vault the contract holds beside the NEAR reward, or
 * instead of it. The card reads the seal from the Bearer contract and, on testnet, what the vault
 * holds through Bearer's SDK, and links to the vault's own page. The owner's controls escrow a
 * vault from their wallet, or take it back; sending a vault owed to the winner is open to anyone.
 *
 * Bearer is a separate project by Bakeoff's author; the card says so.
 */

import { useState } from "react";
import { Link } from "react-router";
import { rpcFor } from "../lib/data.ts";
import { useAsync } from "../lib/hooks.ts";
import { type ChallengeView, type Network, nsToDate } from "../lib/near.ts";
import { canEscrowVault, contentsLine, emptyVaultWarning, escrowProblem, isBearerTestnet, readVault, sealCheck, vaultBadge, vaultId, vaultName, vaultPage, vaultStage } from "../lib/bearer.ts";
import { useSession } from "../lib/session.tsx";
import * as tx from "../lib/transactions.ts";
import { External, Lock, Shield } from "./Icons.tsx";
import { ActionButton } from "./ui.tsx";

/** One line on where the prize stands, for the sidebar and the cards. */
export function vaultStatusText(view: ChallengeView): string {
  const stage = vaultStage(view);
  if (!stage) return "";
  switch (stage.stage) {
    case "escrowed":
      return view.status === "Draft"
        ? "Held by the contract. It stays there once the challenge opens"
        : view.status === "Open"
          ? "Held by the contract, sealed, until a result meets every requirement"
          : "Held by the contract, sealed";
    case "sending":
      return stage.winner ? `On its way to ${stage.to}` : "On its way back to the owner";
    case "owed":
      return stage.winner ? `Won by ${stage.to}; not sent yet` : "Owed back to the owner; not sent yet";
    case "delivered":
      return stage.winner ? `Delivered to ${stage.to}, still sealed` : "Returned to the owner";
  }
}

/** The vault as the sidebar lists it, under the NEAR reward. */
export function VaultSideLine({ view }: { view: ChallengeView }) {
  if (!view.vault) return null;
  const id = view.vault.token_id;
  return (
    <p className="side-vault">
      <Lock /> <span>+ Bearer vault {isBearerTestnet(view.bearer) ? <a href={vaultPage(id)} target="_blank" rel="noopener noreferrer">{vaultName(id)}</a> : vaultName(id)}, sealed</span>
    </p>
  );
}

/** The prize card on the Overview tab: seal, contents, where it stands, and the button that sends it if it is owed. */
export function VaultPrizeCard({ id, network, view, onChanged }: { id: string; network: Network; view: ChallengeView; onChanged: () => void }) {
  const vault = view.vault;
  const bearer = view.bearer;
  const tokenId = vault?.token_id ?? "";
  const testnetBearer = isBearerTestnet(bearer);
  const onChain = useAsync(() => (vault && bearer ? readVault(rpcFor(network), bearer, tokenId) : Promise.resolve(null)), `vault:${network}:${bearer}:${tokenId}`);
  const seal = useAsync(() => (vault && testnetBearer ? sealCheck(tokenId) : Promise.resolve(null)), `seal:${tokenId}:${testnetBearer}`);
  if (!vault || !bearer) return null;
  const stage = vaultStage(view);
  const sealed = onChain.data ? onChain.data.state.kind === "sealed" : null;
  const signatures = onChain.data?.signatures_requested;
  const holder = onChain.data?.owner_id;
  // Shown until the vault is delivered: after that, what it holds is its new holder's business.
  const empty = seal.data && stage?.stage !== "delivered" ? emptyVaultWarning(seal.data, "builders") : null;
  return (
    <div className="card card-pad vault-card">
      <div className="vault-head">
        <div>
          <h3>Bearer vault {vaultName(tokenId)}</h3>
          <p className="muted small">{vaultStatusText(view)}</p>
          <p className="side-chips">
            {sealed === true && <span className="chip chip-green">Sealed</span>}
            {sealed === false && <span className="chip chip-coral">Opened</span>}
            {signatures !== undefined && <span className={`chip ${signatures === 0 ? "chip-green" : "chip-coral"}`}>{signatures} {signatures === 1 ? "signature" : "signatures"} requested</span>}
            <span className="chip chip-grey">{network}</span>
          </p>
          {/* Bearer's live badge: its site draws the seal from the chain on each request. */}
          {testnetBearer && <img className="vault-badge" src={vaultBadge(tokenId)} alt={`Bearer's badge for vault ${vaultName(tokenId)}`} height={20} loading="lazy" />}
        </div>
      </div>
      <dl className="vault-facts">
        <div><dt>Holds</dt><dd>{testnetBearer ? (seal.data ? contentsLine(seal.data) : seal.error ? "Could not read the balances" : "Reading the balances…") : "Read on Bearer's site"}</dd></div>
        <div><dt>Held by</dt><dd className="mono small break">{holder ?? (onChain.error ? "Could not read" : "…")}{holder === id && " (this challenge)"}</dd></div>
        <div><dt>Escrowed</dt><dd className="small">{nsToDate(vault.escrowed_at)?.toUTCString().replace(" GMT", " UTC") ?? "–"}</dd></div>
        <div><dt>Bearer contract</dt><dd className="mono small break">{bearer}</dd></div>
      </dl>
      {empty && <p className="notice vault-empty" role="note">{empty}</p>}
      {seal.data?.contents && (
        <ul className="vault-contents">
          {seal.data.contents.map((c) => (
            <li key={c.chain}><span className="mono small">{c.error ? "?" : c.confirmed} {c.asset}</span> <span className="muted small">on {c.network}</span> <a className="small vault-address" href={c.explorerUrl} target="_blank" rel="noopener noreferrer">address <External /></a></li>
          ))}
        </ul>
      )}
      <p className="muted small">
        The contract fixes which vault is the prize and keeps it sealed: it never opens it or asks for a withdrawal, and Bearer moves only sealed vaults. What the vault holds is on other chains, read here from their public endpoints; while it is sealed, nothing can leave, so it can only grow. {testnetBearer && <a href={vaultPage(tokenId)} target="_blank" rel="noopener noreferrer">See the vault on Bearer <External /></a>}
      </p>
      <p className="muted small"><Shield /> Bearer is a separate project by Bakeoff's author. Bakeoff integrates it through Bearer's public contract and SDK, as any other app could.</p>
      {stage?.stage === "owed" && <SendVault id={id} to={stage.to} onChanged={onChanged} />}
    </div>
  );
}

/** Sends a vault owed to the winner, or back to the owner. Any account can; the contract sends it only to them. */
function SendVault({ id, to, onChanged }: { id: string; to: string; onChanged: () => void }) {
  const { account, signIn, send } = useSession();
  if (!account) return <button type="button" className="btn btn-sm" onClick={() => void signIn()}>Connect a wallet to send the vault</button>;
  return (
    <ActionButton label={`Send the vault to ${to}`} run={async () => {
      await send([tx.claimVault(id)]);
      onChanged();
      return "The vault is on its way.";
    }} />
  );
}

/**
 * The owner's control to escrow a vault: they name it, the board checks its seal and that they
 * hold it, and their wallet sends it to the challenge with `nft_transfer_call`.
 */
export function EscrowVault({ challenge, network, bearer, owner, initial = "", onEscrowed }: { challenge: string; network: Network; bearer: string; owner: string; initial?: string; onEscrowed: () => void }) {
  const { account, send } = useSession();
  const [text, setText] = useState(initial);
  const [checked, setChecked] = useState<{ id: string; problem: string | null; warning: string | null } | null>(null);
  const id = vaultId(text);
  const testnetBearer = isBearerTestnet(bearer);
  /** Bearer's SDK on bearer.testnet, with the vault's coins; another Bearer contract's own view elsewhere. */
  const check = async (id: string): Promise<{ problem: string | null; warning: string | null; ok: string }> => {
    if (testnetBearer) {
      const seal = await sealCheck(id);
      return { problem: escrowProblem(seal, owner), warning: emptyVaultWarning(seal, "owner"), ok: `Sealed, 0 signatures, and yours. It holds ${contentsLine(seal).toLowerCase()}.` };
    }
    const vault = await readVault(rpcFor(network), bearer, id);
    const problem = !vault ? `There is no vault ${vaultName(id)} on ${bearer}.`
      : vault.state.kind !== "sealed" ? "It's opened. An opened vault can never change hands, so it can't be a prize."
      : vault.signatures_requested > 0 ? "A withdrawal signature was requested for it."
      : vault.owner_id !== owner ? `It's held by ${vault.owner_id}, not by the challenge owner, ${owner}.`
      : null;
    return { problem, warning: null, ok: "Sealed, 0 signatures, and yours." };
  };
  return (
    <div className="vault-escrow">
      <div className="row">
        <input className="input mono" value={text} onChange={(e) => { setText(e.target.value); setChecked(null); }} placeholder="Vault number, such as 46" aria-label="Vault number" spellCheck={false} />
        <ActionButton label="Check the seal" disabled={!id} run={async () => {
          if (!id) throw new Error("enter the vault's number");
          const { problem, warning, ok } = await check(id);
          setChecked({ id, problem, warning });
          if (problem) throw new Error(problem);
          return ok;
        }} />
      </div>
      {checked?.warning && !checked.problem && <p className="notice vault-empty" role="note">{checked.warning}</p>}
      {checked && !checked.problem && (
        <ActionButton primary label={`Escrow vault ${vaultName(checked.id)} as a prize`} run={async () => {
          if (account !== owner) throw new Error(`connect ${owner}'s wallet: the challenge takes a vault only from its owner`);
          await send([tx.escrowVault(bearer, challenge, checked.id)]);
          // The transaction succeeds even when the challenge hands the vault back, so read the challenge to know.
          const rpc = rpcFor(network);
          for (let i = 0; i < 6; i++) {
            const view = await rpc.getChallenge(challenge).catch(() => null);
            if (view?.vault?.token_id === checked.id) {
              onEscrowed();
              return `Vault ${vaultName(checked.id)} is escrowed. It goes to the winner, or back to you if nobody wins.`;
            }
            await new Promise((r) => setTimeout(r, 1500));
          }
          onEscrowed();
          throw new Error(`the challenge has not recorded vault ${vaultName(checked.id)}; if it handed it back, it is in your account again. Check the transaction in your wallet.`);
        }} />
      )}
      <p className="muted small">Your wallet sends the vault to the challenge with <span className="mono">nft_transfer_call</span> on {bearer}, attaching 1 yoctoNEAR. The contract keeps it only from you, before the challenge opens, and only one; anything else goes straight back. Send it this way only: a vault sent with a plain transfer isn't a prize, and comes back only when you return it to yourself with the contract's <span className="mono">return_token</span>. {testnetBearer && <>Don't have one? <a href="https://bearervault.xyz" target="_blank" rel="noopener noreferrer">Make a vault on Bearer <External /></a>.</>}</p>
    </div>
  );
}

/** The vault part of the owner's Manage tab. */
export function ManageVault({ id, network, view, onChanged }: { id: string; network: Network; view: ChallengeView; onChanged: () => void }) {
  const { send } = useSession();
  const stage = vaultStage(view);
  const closes = nsToDate(view.closes_at);
  const ended = closes !== null && Date.now() >= closes.getTime();
  if (!view.bearer) return null;
  if (canEscrowVault(view)) {
    return (
      <div className="funding-step">
        <h4>Add a vault prize</h4>
        <p className="muted small">A sealed Bearer vault, beside the NEAR reward or instead of it: the winner receives it still sealed, and it comes back to you if nobody wins. It can only be added before you open the challenge.</p>
        <EscrowVault challenge={id} network={network} bearer={view.bearer} owner={view.owner} onEscrowed={onChanged} />
      </div>
    );
  }
  if (!view.vault || stage === null) return null;
  const withdrawable = stage.stage === "escrowed" && (view.status === "Draft" || view.status === "Closed" || (view.status === "Open" && ended && (view.pending ?? 0) === 0));
  return (
    <div className="funding-step">
      <h4>Vault prize: Bearer vault {vaultName(view.vault.token_id)}</h4>
      <p className="muted small">{vaultStatusText(view)}.</p>
      {withdrawable && (
        <ActionButton label="Take the vault back" run={async () => {
          await send([tx.withdrawVault(id)]);
          onChanged();
          return "The vault is on its way back to you, still sealed.";
        }} />
      )}
      {stage.stage === "escrowed" && view.status === "Open" && !withdrawable && (
        <p className="notice">{ended ? "You can take the vault back once the pending evaluations settle; any of them can still win it." : "If nobody wins, you can take the vault back after the deadline."}</p>
      )}
      {stage.stage === "owed" && (
        <ActionButton label={stage.winner ? `Send the vault to ${stage.to}` : "Send the vault back to you"} run={async () => {
          await send([tx.claimVault(id)]);
          onChanged();
          return "The vault is on its way.";
        }} />
      )}
      {isBearerTestnet(view.bearer) && <p className="small"><Link to={`/challenges/${id}`}>See the prize card</Link> · <a href={vaultPage(view.vault.token_id)} target="_blank" rel="noopener noreferrer">The vault on Bearer <External /></a></p>}
    </div>
  );
}
