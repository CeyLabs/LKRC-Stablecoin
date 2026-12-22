import { useState } from "react";
import type { Address } from "viem";
import { ROLES, tokenCall, type Call } from "../contracts.ts";
import { useAccountState, useData, useMinterAllowances } from "../data.tsx";
import { formatAmount, parseAddress, parseAmount } from "../format.ts";
import { holdersOf } from "../indexer.ts";
import { useReview } from "../review.tsx";
import { AddressField, AddressTable, AmountField, Card, Form, IndexGate, usePermission } from "../ui.tsx";
import { useWallet } from "../wallet.tsx";

export function Mint() {
  return (
    <div className="grid">
      <MintCard />
      <BurnCard />
      <MintersCard />
    </div>
  );
}

function MintCard() {
  const { net, state } = useData();
  const { account } = useWallet();
  const review = useReview();
  const [toText, setTo] = useState("");
  const [amountText, setAmount] = useState("");
  const [addToWhitelist, setAddToWhitelist] = useState(false);
  const [raiseAllowance, setRaiseAllowance] = useState(false);

  const to = parseAddress(toText);
  const amount = parseAmount(amountText);
  const me = useAccountState(account?.address).data;
  const recipient = useAccountState(to).data;
  const minter = usePermission("minter");
  const masterMinter = usePermission("masterMinter");
  const whitelister = usePermission("whitelister");

  const needsWhitelist = Boolean(state?.whitelistEnabled && recipient && !recipient.whitelisted);
  const allowance = me?.mintAllowance ?? 0n;
  const isMinter = Boolean(me?.tokenRoles.includes("minter"));
  const shortfall = amount !== undefined && amount > allowance ? amount - allowance : 0n;

  let blocked: string | undefined;
  if (state?.paused) blocked = "The token is paused, so nothing can be minted.";
  else if (me?.blacklisted) blocked = "This account is blacklisted, so it cannot mint.";
  else if (recipient?.blacklisted) blocked = "The recipient is blacklisted.";
  else if (needsWhitelist && !whitelister.allowed) {
    blocked = "The recipient is not whitelisted. Someone with the whitelister role has to add it first.";
  } else if (isMinter && shortfall > 0n && !masterMinter.allowed) {
    blocked = "This is more than the mint allowance left. The master minter has to raise it first.";
  }

  const canMint = minter.allowed || masterMinter.allowed;
  const ready =
    canMint &&
    to &&
    amount &&
    recipient &&
    !blocked &&
    (!needsWhitelist || addToWhitelist) &&
    (shortfall === 0n || raiseAllowance);

  const submit = () => {
    if (!ready || !account) return;
    const calls: Call[] = [];
    if (needsWhitelist) {
      calls.push(tokenCall(net.token, "addToWhitelistBatch", [[to]], `Whitelist ${to}.`));
    }
    if (shortfall > 0n) {
      calls.push(
        isMinter
          ? tokenCall(
              net.token,
              "incrementMinterAllowance",
              [account.address, shortfall],
              `Raise this account's mint allowance by ${formatAmount(shortfall)} LKRC.`,
            )
          : tokenCall(
              net.token,
              "configureMinter",
              [account.address, amount],
              `Make this account a minter that may mint ${formatAmount(amount)} LKRC.`,
            ),
      );
    }
    calls.push(tokenCall(net.token, "mint", [to, amount], `Mint ${formatAmount(amount)} LKRC to ${to}.`));
    review({
      title: `Mint ${formatAmount(amount)} LKRC`,
      calls,
      onSent: () => {
        setTo("");
        setAmount("");
        setAddToWhitelist(false);
        setRaiseAllowance(false);
      },
    });
  };

  return (
    <Card title="Mint">
      <Form onSubmit={submit}>
        <AddressField
          label="Recipient"
          value={toText}
          onChange={(value) => {
            setTo(value);
            setAddToWhitelist(false);
          }}
        />
        <AmountField
          label="Amount"
          value={amountText}
          onChange={(value) => {
            setAmount(value);
            setRaiseAllowance(false);
          }}
          hint={isMinter ? `This account may still mint ${formatAmount(allowance)} LKRC.` : undefined}
        />
        {blocked && <p className="note">{blocked}</p>}
        {!blocked && needsWhitelist && (
          <label className="check">
            <input
              type="checkbox"
              checked={addToWhitelist}
              onChange={(event) => setAddToWhitelist(event.target.checked)}
            />
            The recipient is not whitelisted. Whitelist it first.
          </label>
        )}
        {!blocked && canMint && shortfall > 0n && (
          <label className="check">
            <input
              type="checkbox"
              checked={raiseAllowance}
              onChange={(event) => setRaiseAllowance(event.target.checked)}
            />
            {isMinter
              ? `This is ${formatAmount(shortfall)} LKRC over the mint allowance. Raise it by that much first.`
              : "This account is not a minter yet. Make it one first, with an allowance of exactly this amount."}
          </label>
        )}
        <button type="submit" className="primary" disabled={!ready}>
          Mint
        </button>
        {!canMint && minter.reason && <p className="muted">{minter.reason}</p>}
      </Form>
    </Card>
  );
}

function BurnCard() {
  const { net } = useData();
  const { account } = useWallet();
  const review = useReview();
  const { allowed, reason } = usePermission("minter");
  const [text, setText] = useState("");
  const amount = parseAmount(text);
  const balance = useAccountState(account?.address).data?.balance;
  const tooMuch = amount !== undefined && balance !== undefined && amount > balance;

  const submit = () => {
    if (!allowed || !amount || tooMuch) return;
    review({
      title: `Burn ${formatAmount(amount)} LKRC`,
      calls: [
        tokenCall(net.token, "burn", [amount], `Burn ${formatAmount(amount)} LKRC from this account's own balance.`),
      ],
      warning: "Burned tokens are gone. The mint allowance is not given back.",
      onSent: () => setText(""),
    });
  };

  return (
    <Card title="Burn">
      <Form onSubmit={submit}>
        <AmountField
          label="Amount"
          value={text}
          onChange={setText}
          hint={balance !== undefined ? `Only from this account's own ${formatAmount(balance)} LKRC.` : undefined}
        />
        {tooMuch && <p className="note">This is more than the account holds.</p>}
        <button type="submit" className="danger" disabled={!allowed || !amount || tooMuch}>
          Burn
        </button>
        {reason && <p className="muted">{reason}</p>}
      </Form>
    </Card>
  );
}

function MintersCard() {
  const { net, index } = useData();
  const review = useReview();
  const { allowed, reason } = usePermission("masterMinter");
  const minters = index ? holdersOf(index.tokenRoles, ROLES.minter) : [];
  const allowances = useMinterAllowances(minters).data;
  const [minterText, setMinter] = useState("");
  const [amountText, setAmount] = useState("");
  const minter = parseAddress(minterText);
  const amount = parseAmount(amountText);
  const current = useAccountState(minter).data;
  const existing = Boolean(current?.tokenRoles.includes("minter"));

  const sent = () => {
    setMinter("");
    setAmount("");
  };
  const ready = allowed && minter && amount && current;

  const change = (direction: "raise" | "lower") => {
    if (!ready) return;
    const text = `${formatAmount(amount)} LKRC`;
    const call = !existing
      ? tokenCall(net.token, "configureMinter", [minter, amount], `Make ${minter} a minter that may mint ${text}.`)
      : direction === "raise"
        ? tokenCall(net.token, "incrementMinterAllowance", [minter, amount], `Let ${minter} mint ${text} more.`)
        : tokenCall(
            net.token,
            "decrementMinterAllowance",
            [minter, amount],
            `Lower what ${minter} may mint by ${text}, stopping at zero.`,
          );
    review({ title: existing ? "Change a mint allowance" : "Add a minter", calls: [call], onSent: sent });
  };

  const remove = (target: Address) =>
    review({
      title: "Remove a minter",
      calls: [tokenCall(net.token, "removeMinter", [target], `Take the minter role from ${target}.`)],
      warning: "It can no longer mint or burn, and its allowance is cleared.",
    });

  return (
    <Card title="Minters">
      <IndexGate>
        <AddressTable accounts={minters} empty="There are no minters yet.">
          {(account) => (
            <span className="row">
              <span className="num">
                {allowances ? `${formatAmount(allowances.get(account) ?? 0n)} LKRC left` : "…"}
              </span>
              <button type="button" className="small" disabled={!allowed} onClick={() => remove(account)}>
                Remove
              </button>
            </span>
          )}
        </AddressTable>
      </IndexGate>
      <Form onSubmit={() => change("raise")}>
        <AddressField
          label="Minter"
          value={minterText}
          onChange={setMinter}
          hint={existing ? `Already a minter with ${formatAmount(current!.mintAllowance)} LKRC left.` : undefined}
        />
        <AmountField label={existing ? "Change by" : "Allowance"} value={amountText} onChange={setAmount} />
        <div className="row">
          <button type="submit" className="primary" disabled={!ready}>
            {existing ? "Raise allowance" : "Add minter"}
          </button>
          {existing && (
            <button type="button" disabled={!ready} onClick={() => change("lower")}>
              Lower allowance
            </button>
          )}
        </div>
        {reason && <p className="muted">{reason}</p>}
      </Form>
    </Card>
  );
}
