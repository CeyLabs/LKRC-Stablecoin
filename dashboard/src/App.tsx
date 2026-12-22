import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { DataProvider, useAccountState, useData } from "./data.tsx";
import { explainError } from "./errors.ts";
import { networks, type Network } from "./networks.ts";
import { ReviewProvider } from "./review.tsx";
import { Blacklist, Whitelist } from "./tabs/Lists.tsx";
import { Mint } from "./tabs/Mint.tsx";
import { Overview } from "./tabs/Overview.tsx";
import { Roles } from "./tabs/Roles.tsx";
import { Spender } from "./tabs/Spender.tsx";
import { Addr } from "./ui.tsx";
import { usableNetworks, useWallet } from "./wallet.tsx";

const TABS = {
  overview: { label: "Overview", view: Overview },
  mint: { label: "Mint and burn", view: Mint },
  whitelist: { label: "Whitelist", view: Whitelist },
  blacklist: { label: "Blacklist", view: Blacklist },
  roles: { label: "Roles", view: Roles },
  spender: { label: "Spender", view: Spender },
};
type Tab = keyof typeof TABS;

function useTab(): Tab {
  const read = () => {
    const name = window.location.hash.slice(1);
    return name in TABS ? (name as Tab) : "overview";
  };
  const [tab, setTab] = useState(read);
  useEffect(() => {
    const onChange = () => {
      const next = read();
      // Slides the underline and fades the page. Browsers without view transitions just switch.
      if (document.startViewTransition) document.startViewTransition(() => flushSync(() => setTab(next)));
      else setTab(next);
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return tab;
}

const NETWORK_KEY = "lkrc-network";

export function App() {
  const { account, detecting } = useWallet();
  const [chainId, setChainId] = useState(() => Number(localStorage.getItem(NETWORK_KEY)) || networks[0]!.chain.id);
  const usable = usableNetworks(account);
  const net = usable.find((candidate) => candidate.chain.id === chainId) ?? usable[0];

  if (detecting) return <p className="center muted">Connecting to the Safe…</p>;
  if (!net) {
    return (
      <p className="center">
        LKRC is not deployed on this Safe's network. Open it from a Safe on {networks[0]!.label}.
      </p>
    );
  }
  if (!account) {
    return (
      <main className="welcome">
        <ConnectMenu net={net} />
      </main>
    );
  }
  const select = (id: number) => {
    localStorage.setItem(NETWORK_KEY, String(id));
    setChainId(id);
  };
  // The key drops every form when the network changes, so nothing typed for one is sent on another.
  return (
    <DataProvider key={net.chain.id} net={net}>
      <ReviewProvider>
        <Page usable={usable} onSelect={select} />
      </ReviewProvider>
    </DataProvider>
  );
}

function Page({ usable, onSelect }: { usable: Network[]; onSelect(chainId: number): void }) {
  const { net, state, stateError, index, indexError } = useData();
  const tab = useTab();
  const View = TABS[tab].view;
  return (
    <>
      <header className="top">
        <h1>LKRC Dashboard</h1>
        <select aria-label="Network" value={net.chain.id} onChange={(event) => onSelect(Number(event.target.value))}>
          {usable.map(({ chain, label }) => (
            <option key={chain.id} value={chain.id}>
              {label}
            </option>
          ))}
        </select>
        <Connection />
      </header>
      <nav aria-label="Sections">
        {(Object.keys(TABS) as Tab[]).map((name) => (
          <a key={name} href={`#${name}`} aria-current={name === tab ? "page" : undefined}>
            {TABS[name].label}
          </a>
        ))}
      </nav>
      <main>
        {net.testnet && <p className="note">This is {net.label}, a test network. Nothing here has real value.</p>}
        {state?.paused && <p className="note danger">The token is paused. Nobody can transfer or mint LKRC.</p>}
        {stateError && (
          <p className="note danger">
            {state
              ? "These numbers may be out of date, because the network did not answer."
              : "The contracts could not be read."}{" "}
            {explainError(stateError)}
          </p>
        )}
        {index && indexError && (
          <p className="note">The lists may be out of date. The dashboard will try again shortly.</p>
        )}
        {index && !index.complete && (
          <p className="note danger">
            The network left out some events, so the lists and totals here may be missing entries. Look up an address to
            check it directly.
          </p>
        )}
        <RoleHint />
        <div className="view" key={tab}>
          <View />
        </div>
      </main>
    </>
  );
}

/** The usual mistake: connecting an owner's own wallet when the roles belong to the Safe. */
function RoleHint() {
  const { net } = useData();
  const { account } = useWallet();
  const { data } = useAccountState(account?.address);
  if (account?.readOnly) {
    return (
      <p className="note">
        Safe says the wallet connected to it is not an owner of this Safe, so it may refuse to send what you do here.
        Connect an owner's wallet in Safe.
      </p>
    );
  }
  if (account?.kind !== "browser" || !data || data.tokenRoles.length + data.spenderRoles.length > 0) return null;
  return (
    <p className="note">
      This wallet holds no LKRC role, so everything here is locked. If you are an owner of the Safe that does, open the
      dashboard from the Safe. {net.safePrefix && <a href={safeAppLink(net)}>Open in Safe</a>}
    </p>
  );
}

function safeAppLink(net: Network): string {
  const app = window.location.origin + window.location.pathname.replace(/\/$/, "");
  const params = new URLSearchParams({ safe: `${net.safePrefix}:${net.adminAtDeployment}`, appUrl: app });
  return `https://app.safe.global/apps/open?${params}`;
}

function Connection() {
  const { account, disconnect } = useWallet();
  if (!account) return null;
  return (
    <div className="row">
      <Addr value={account.address} />
      {account.kind === "browser" && (
        <button type="button" className="small" onClick={disconnect}>
          Disconnect
        </button>
      )}
    </div>
  );
}

function ConnectMenu({ net }: { net: Network }) {
  const { wallets, connect } = useWallet();
  const [error, setError] = useState<string>();
  return (
    <details className="menu">
      <summary>Connect</summary>
      <div>
        {net.safePrefix && (
          <a className="option" href={safeAppLink(net)}>
            Open in Safe
          </a>
        )}
        {wallets.map((wallet) => (
          <button
            key={wallet.info.rdns}
            type="button"
            className="option"
            onClick={() => {
              setError(undefined);
              connect(wallet).catch((reason: unknown) => setError(explainError(reason)));
            }}
          >
            <img src={wallet.info.icon} alt="" width={20} height={20} /> {wallet.info.name}
          </button>
        ))}
        {wallets.length === 0 && <p className="muted">No browser wallet found.</p>}
        {error && <p className="note danger">{error}</p>}
      </div>
    </details>
  );
}
