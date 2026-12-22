import { useId, useState, type FormEvent, type ReactNode } from "react";
import type { Address } from "viem";
import { ROLES, type RoleName } from "./contracts.ts";
import { useAccountState, useData } from "./data.tsx";
import { explainError } from "./errors.ts";
import { parseAddress, parseAmount, shortAddress } from "./format.ts";
import { holdersOf } from "./indexer.ts";
import { explorerLink } from "./networks.ts";
import { useWallet } from "./wallet.tsx";

export function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

export function Tag({ tone, children }: { tone: "good" | "bad" | "plain"; children: ReactNode }) {
  return <span className={`tag ${tone}`}>{children}</span>;
}

/** A shortened address that shows in full on hover, copies, and links to the explorer. */
export function Addr({ value }: { value: Address }) {
  const { net } = useData();
  const { account } = useWallet();
  const [copied, setCopied] = useState(false);
  const names: Partial<Record<Address, string>> = {
    [net.token]: "Token",
    [net.spender]: "Spender",
    ...(net.timelock && { [net.timelock]: "Timelock" }),
    ...(account && { [account.address]: account.kind === "safe" ? "This Safe" : "You" }),
  };
  const link = explorerLink(net, "address", value);
  const copy = async () => {
    await navigator.clipboard.writeText(value).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <span className="addr">
      <button type="button" className="link mono" title={`${value} (click to copy)`} onClick={() => void copy()}>
        {copied ? "Copied" : shortAddress(value)}
      </button>
      {names[value] && <Tag tone="plain">{names[value]}</Tag>}
      {link && (
        <a href={link} target="_blank" rel="noreferrer" aria-label={`${value} on the explorer`}>
          ↗
        </a>
      )}
    </span>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChange(value: string): void;
  hint?: ReactNode;
}

export function AddressField({ label, value, onChange, hint }: FieldProps) {
  const id = useId();
  const bad = value.trim() !== "" && !parseAddress(value);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="mono"
        placeholder="0x…"
        autoComplete="off"
        spellCheck={false}
        value={value}
        aria-invalid={bad}
        onChange={(event) => onChange(event.target.value)}
      />
      {bad ? <small className="bad">Not a valid address. Check for a typo.</small> : hint && <small>{hint}</small>}
    </div>
  );
}

export function AmountField({ label, value, onChange, hint }: FieldProps) {
  const id = useId();
  const bad = value.trim() !== "" && parseAmount(value) === undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="suffix">
        <input
          id={id}
          inputMode="decimal"
          placeholder="0"
          autoComplete="off"
          value={value}
          aria-invalid={bad}
          onChange={(event) => onChange(event.target.value)}
        />
        <span>LKRC</span>
      </div>
      {bad ? (
        <small className="bad">Enter an amount above zero, such as 1,000.50.</small>
      ) : (
        hint && <small>{hint}</small>
      )}
    </div>
  );
}

const NOT_A: Record<RoleName, string> = {
  admin: "the admin",
  masterMinter: "a master minter",
  minter: "a minter",
  pauser: "a pauser",
  blacklister: "a blacklister",
  whitelister: "a whitelister",
  upgrader: "an upgrader",
  executor: "an executor",
};

/** Whether the connected account can use `role`, and if not, why, as a line to show on hover. */
export function usePermission(role: RoleName, contract: "token" | "spender" = "token") {
  const { index } = useData();
  const { account } = useWallet();
  const { data, failureReason } = useAccountState(account?.address);
  const held = contract === "token" ? data?.tokenRoles : data?.spenderRoles;
  if (!data) {
    const reason = failureReason
      ? "This account's roles could not be read, because the network did not answer. Trying again."
      : "Checking this account's roles…";
    return { allowed: false, reason };
  }
  if (held?.includes(role)) return { allowed: true };

  const who = account?.kind === "safe" ? "This Safe is not" : "You're not";
  const where = contract === "spender" ? " on the spender" : "";
  const holders = index ? holdersOf(contract === "token" ? index.tokenRoles : index.spenderRoles, ROLES[role]) : [];
  const names = holders.slice(0, 3).map(shortAddress).join(", ") + (holders.length > 3 ? " and others" : "");
  return {
    allowed: false,
    reason: `${who} ${NOT_A[role]}${where}.${holders.length > 0 ? ` Held by ${names}.` : ""}`,
  };
}

/** Disables everything inside while there is a `reason`, and shows the reason next to the pointer. */
export function Lock({ reason, children }: { reason?: string; children: ReactNode }) {
  const id = useId();
  const [at, setAt] = useState<{ x: number; y: number }>();
  if (!reason) return children;
  return (
    <div
      className="lock"
      // Disabled controls cannot take focus, so the wrapper does, for people using a keyboard.
      tabIndex={0}
      role="group"
      aria-disabled="true"
      aria-describedby={id}
      onPointerMove={(event) => setAt({ x: event.clientX, y: event.clientY })}
      onPointerLeave={() => setAt(undefined)}
      onFocus={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        setAt({ x: box.left, y: box.top });
      }}
      onBlur={() => setAt(undefined)}
    >
      <fieldset disabled>{children}</fieldset>
      <span
        id={id}
        role="tooltip"
        className="tip"
        hidden={!at}
        // Kept inside the window: 280px is its widest.
        style={at && { left: Math.max(8, Math.min(at.x + 14, window.innerWidth - 296)), top: at.y + 18 }}
      >
        {reason}
      </span>
    </div>
  );
}

export function Form({ onSubmit, locked, children }: { onSubmit(): void; locked?: string; children: ReactNode }) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };
  return (
    <Lock reason={locked}>
      <form onSubmit={submit} noValidate>
        {children}
      </form>
    </Lock>
  );
}

/** A searchable list of addresses. Only the first ones are drawn, so that a long list stays quick. */
export function AddressTable({
  accounts,
  empty,
  children,
}: {
  accounts: Address[];
  empty: string;
  children?: (account: Address) => ReactNode;
}) {
  const [filter, setFilter] = useState("");
  const shown = accounts.filter((account) => account.toLowerCase().includes(filter.trim().toLowerCase()));
  const LIMIT = 100;
  if (accounts.length === 0) return <p className="muted">{empty}</p>;
  return (
    <>
      {accounts.length > 8 && (
        <input
          aria-label="Filter addresses"
          placeholder="Filter by address"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      )}
      <ul className="list">
        {shown.slice(0, LIMIT).map((account) => (
          <li key={account}>
            <Addr value={account} />
            {children?.(account)}
          </li>
        ))}
      </ul>
      {shown.length > LIMIT && (
        <p className="muted">
          Showing {LIMIT} of {shown.length}. Filter to find the rest.
        </p>
      )}
    </>
  );
}

/** Stands in for a list while the first event scan runs, or when it failed. */
export function IndexGate({ children }: { children: ReactNode }) {
  const { index, indexError, progress } = useData();
  if (index) return children;
  if (indexError) {
    return <p className="note">The history could not be read yet. Trying again. {explainError(indexError)}</p>;
  }
  return <p className="muted">Reading the contracts' history… {Math.round(progress * 100)}%</p>;
}
