import { useState } from "react";
import { ROLE_LABELS, spenderCall, tokenCall } from "../contracts.ts";
import { useAccountState, useData } from "../data.tsx";
import { formatAmount, formatTime, parseAddress } from "../format.ts";
import { explorerLink } from "../networks.ts";
import { useReview } from "../review.tsx";
import { Addr, AddressField, Card, IndexGate, Lock, Tag, usePermission } from "../ui.tsx";

export function Overview() {
  const { state, index } = useData();
  const holders = index && Object.keys(index.balances).length;
  const loading = "…";
  return (
    <>
      <div className="tiles">
        <div className="tile hero">
          <h2>In circulation</h2>
          <strong key={String(state?.supply)}>{state ? formatAmount(state.supply) : loading}</strong>
          <span>LKRC</span>
        </div>
        <div className="tile">
          <h2>Minted, all time</h2>
          <strong>{index ? formatAmount(BigInt(index.minted)) : loading}</strong>
        </div>
        <div className="tile">
          <h2>Burned, all time</h2>
          <strong>{index ? formatAmount(BigInt(index.burned)) : loading}</strong>
        </div>
        <div className="tile">
          <h2>Holders</h2>
          <strong>{holders ?? loading}</strong>
        </div>
        <div className="tile">
          <h2>Whitelisted</h2>
          <strong>{index?.whitelist.length ?? loading}</strong>
        </div>
        <div className="tile">
          <h2>Blacklisted</h2>
          <strong>{index?.blacklist.length ?? loading}</strong>
        </div>
      </div>
      <div className="grid">
        <PauseCard contract="token" />
        <Lookup />
        <TopHolders />
        <ActivityCard />
      </div>
    </>
  );
}

export function PauseCard({ contract }: { contract: "token" | "spender" }) {
  const { net, state } = useData();
  const review = useReview();
  const { allowed, reason } = usePermission("pauser", contract);
  const isToken = contract === "token";
  const paused = isToken ? state?.paused : state?.spenderPaused;
  const what = isToken ? "Transfers and mints" : "Delegated and signed payments";

  const toggle = () => {
    const name = paused ? "unpause" : "pause";
    const summary = paused ? `Resume. ${what} work again.` : `Pause. ${what} stop for everyone.`;
    review({
      title: `${paused ? "Unpause" : "Pause"} the ${contract}`,
      calls: [isToken ? tokenCall(net.token, name, [], summary) : spenderCall(net.spender, name, [], summary)],
      warning: paused ? undefined : `${what} stop for every holder until it is unpaused.`,
    });
  };

  return (
    <Card
      title={isToken ? "Token status" : "Spender status"}
      action={paused !== undefined && <Tag tone={paused ? "bad" : "good"}>{paused ? "Paused" : "Running"}</Tag>}
    >
      <dl>
        <dt>Address</dt>
        <dd>
          <Addr value={isToken ? net.token : net.spender} />
        </dd>
        {isToken && (
          <>
            <dt>Whitelist rule</dt>
            <dd>
              {state && (state.whitelistEnabled ? "On, only whitelisted accounts can hold and move LKRC" : "Off")}
            </dd>
          </>
        )}
      </dl>
      <Lock reason={reason}>
        <button type="button" className={paused ? "primary" : "danger"} disabled={!allowed || !state} onClick={toggle}>
          {paused ? "Unpause" : "Pause"}
        </button>
      </Lock>
    </Card>
  );
}

function Lookup() {
  const [text, setText] = useState("");
  const { data, error } = useAccountState(parseAddress(text));
  return (
    <Card title="Look up an address">
      <AddressField label="Address" value={text} onChange={setText} />
      {error && <p className="note danger">The address could not be read. Try again in a moment.</p>}
      {data && (
        <dl>
          <dt>Balance</dt>
          <dd>{formatAmount(data.balance)} LKRC</dd>
          <dt>Whitelist</dt>
          <dd>{data.whitelisted ? <Tag tone="good">Whitelisted</Tag> : <Tag tone="plain">Not whitelisted</Tag>}</dd>
          <dt>Blacklist</dt>
          <dd>{data.blacklisted ? <Tag tone="bad">Blacklisted</Tag> : "Not blacklisted"}</dd>
          <dt>Token roles</dt>
          <dd>{data.tokenRoles.map((role) => ROLE_LABELS[role]).join(", ") || "None"}</dd>
          {data.tokenRoles.includes("minter") && (
            <>
              <dt>May still mint</dt>
              <dd>{formatAmount(data.mintAllowance)} LKRC</dd>
            </>
          )}
        </dl>
      )}
    </Card>
  );
}

function TopHolders() {
  const { index, state } = useData();
  const top = Object.entries(index?.balances ?? {})
    .map(([account, balance]) => ({ account: account as `0x${string}`, balance: BigInt(balance) }))
    .sort((a, b) => (a.balance < b.balance ? 1 : -1))
    .slice(0, 10);
  const share = (balance: bigint) =>
    state && state.supply > 0n ? `${(Number((balance * 10_000n) / state.supply) / 100).toFixed(2)}%` : "";
  return (
    <Card title="Largest holders">
      <IndexGate>
        {top.length === 0 && <p className="muted">Nobody holds LKRC yet.</p>}
        <ul className="list">
          {top.map(({ account, balance }) => (
            <li key={account}>
              <Addr value={account} />
              <span className="num">
                {formatAmount(balance)} <small>{share(balance)}</small>
              </span>
            </li>
          ))}
        </ul>
      </IndexGate>
    </Card>
  );
}

function ActivityCard() {
  const { index, net } = useData();
  const [all, setAll] = useState(false);
  const shown = index?.activity.slice(0, all ? undefined : 10) ?? [];
  return (
    <Card title="Recent activity">
      <IndexGate>
        {shown.length === 0 && <p className="muted">Nothing yet.</p>}
        <ul className="list">
          {shown.map((item, i) => (
            <li key={`${item.tx}-${item.title}-${item.account}-${i}`}>
              <span>
                {item.title} {item.account && <Addr value={item.account} />} {item.detail}
              </span>
              <a href={explorerLink(net, "tx", item.tx)} target="_blank" rel="noreferrer" className="when">
                {item.time ? formatTime(item.time) : `Block ${item.block}`}
              </a>
            </li>
          ))}
        </ul>
        {index && index.activity.length > 10 && (
          <button type="button" className="link" onClick={() => setAll(!all)}>
            {all ? "Show less" : "Show more"}
          </button>
        )}
      </IndexGate>
    </Card>
  );
}
