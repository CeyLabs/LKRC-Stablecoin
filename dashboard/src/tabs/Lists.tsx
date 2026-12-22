import { useId, useState } from "react";
import type { Address } from "viem";
import { tokenCall } from "../contracts.ts";
import { useAccountState, useData } from "../data.tsx";
import { formatAmount, parseAddress, parseAddressList } from "../format.ts";
import { useReview } from "../review.tsx";
import { AddressField, AddressTable, Card, Form, IndexGate, Tag, usePermission } from "../ui.tsx";

const count = (n: number) => `${n} address${n === 1 ? "" : "es"}`;

export function Whitelist() {
  return (
    <div className="grid">
      <ListCard list="whitelist" />
      <WhitelistRule />
    </div>
  );
}

export function Blacklist() {
  return (
    <div className="grid">
      <ListCard list="blacklist" />
      <DestroyFunds />
    </div>
  );
}

function ListCard({ list }: { list: "whitelist" | "blacklist" }) {
  const { net, index } = useData();
  const review = useReview();
  const white = list === "whitelist";
  const { allowed, reason } = usePermission(white ? "whitelister" : "blacklister");
  const id = useId();
  const [text, setText] = useState("");
  const { valid, invalid } = parseAddressList(text);
  const ready = allowed && valid.length > 0 && invalid.length === 0;

  const change = (accounts: Address[], add: boolean, onSent?: () => void) => {
    const name = white
      ? add
        ? "addToWhitelistBatch"
        : "removeFromWhitelistBatch"
      : add
        ? "addToBlacklistBatch"
        : "removeFromBlacklistBatch";
    let warning: string | undefined;
    if (white && !add) warning = "While the whitelist rule is on, they cannot send or receive LKRC.";
    if (!white && add) warning = "They cannot send, receive, approve or mint LKRC until they are removed.";
    const verb = add ? "Add" : "Remove";
    review({
      title: `${verb} ${count(accounts.length)} ${add ? "to" : "from"} the ${list}`,
      calls: [
        tokenCall(net.token, name, [accounts], `${verb} ${accounts.join(", ")} ${add ? "to" : "from"} the ${list}.`),
      ],
      warning,
      onSent,
    });
  };

  const accounts = [...(index?.[list] ?? [])].reverse();
  return (
    <Card
      title={white ? "Whitelisted accounts" : "Blacklisted accounts"}
      action={index && <Tag tone="plain">{accounts.length}</Tag>}
    >
      <Form onSubmit={() => ready && change(valid, true, () => setText(""))}>
        <div className="field">
          <label htmlFor={id}>Addresses</label>
          <textarea
            id={id}
            className="mono"
            rows={3}
            spellCheck={false}
            placeholder="One or more, separated by spaces, commas or new lines"
            value={text}
            aria-invalid={invalid.length > 0}
            onChange={(event) => setText(event.target.value)}
          />
          {invalid.length > 0 && <small className="bad">Not valid: {invalid.join(", ")}</small>}
        </div>
        <div className="row">
          <button type="submit" className={white ? "primary" : "danger"} disabled={!ready}>
            {white ? "Add to whitelist" : "Add to blacklist"}
          </button>
          <button type="button" disabled={!ready} onClick={() => change(valid, false, () => setText(""))}>
            Remove
          </button>
        </div>
        {reason && <p className="muted">{reason}</p>}
      </Form>
      <IndexGate>
        <AddressTable accounts={accounts} empty={`The ${list} is empty.`}>
          {(account) => (
            <button type="button" className="small" disabled={!allowed} onClick={() => change([account], false)}>
              Remove
            </button>
          )}
        </AddressTable>
      </IndexGate>
    </Card>
  );
}

function WhitelistRule() {
  const { net, state } = useData();
  const review = useReview();
  const { allowed, reason } = usePermission("admin");
  const on = state?.whitelistEnabled;
  const toggle = () =>
    review({
      title: `Switch the whitelist rule ${on ? "off" : "on"}`,
      calls: [
        tokenCall(
          net.token,
          "setWhitelistEnabled",
          [!on],
          on ? "Let any account hold and move LKRC." : "Only let whitelisted accounts receive and move LKRC.",
        ),
      ],
      warning: on
        ? "Anyone will be able to receive and send LKRC. Pause and blacklist still apply."
        : "Holders who are not on the whitelist will not be able to move their LKRC.",
    });
  return (
    <Card
      title="Whitelist rule"
      action={on !== undefined && <Tag tone={on ? "good" : "plain"}>{on ? "On" : "Off"}</Tag>}
    >
      <p>
        While the rule is on, both sides of a transfer and the recipient of a mint have to be whitelisted. The list is
        kept when the rule is off.
      </p>
      <button type="button" disabled={!allowed || on === undefined} onClick={toggle}>
        Switch {on ? "off" : "on"}
      </button>
      {reason && <p className="muted">{reason}</p>}
    </Card>
  );
}

function DestroyFunds() {
  const { net } = useData();
  const review = useReview();
  const { allowed, reason } = usePermission("blacklister");
  const [text, setText] = useState("");
  const target = parseAddress(text);
  const { data } = useAccountState(target);
  const ready = allowed && target && data?.blacklisted && data.balance > 0n;

  const submit = () => {
    if (!ready) return;
    const amount = formatAmount(data.balance);
    review({
      title: "Destroy blacklisted funds",
      calls: [
        tokenCall(net.token, "destroyBlackFunds", [target], `Burn the whole balance of ${target}, now ${amount} LKRC.`),
      ],
      warning: "This cannot be undone. Whatever the account holds when this runs is destroyed.",
      onSent: () => setText(""),
    });
  };

  return (
    <Card title="Destroy blacklisted funds">
      <p>Burns everything a blacklisted account holds. It works while the token is paused.</p>
      <Form onSubmit={submit}>
        <AddressField
          label="Blacklisted account"
          value={text}
          onChange={setText}
          hint={
            data &&
            (data.blacklisted ? `Holds ${formatAmount(data.balance)} LKRC.` : "This account is not blacklisted.")
          }
        />
        <button type="submit" className="danger" disabled={!ready}>
          Destroy funds
        </button>
        {reason && <p className="muted">{reason}</p>}
      </Form>
    </Card>
  );
}
