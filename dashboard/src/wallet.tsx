// Two ways to sign. Opened inside Safe{Wallet} as a Safe App, the Safe is the account and every
// action is proposed to its queue. Opened on its own, it uses a browser wallet (EIP-6963).
import SafeAppsSDK, { TransactionStatus } from "@safe-global/safe-apps-sdk";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  createWalletClient,
  custom,
  getAddress,
  numberToHex,
  type Address,
  type EIP1193Provider,
  type Hex,
} from "viem";
import type { Call } from "./contracts.ts";
import { networks, type Network } from "./networks.ts";

export interface BrowserWallet {
  info: { rdns: string; name: string; icon: string };
  provider: EIP1193Provider;
}

export interface Account {
  kind: "safe" | "browser";
  address: Address;
  /** Set for a Safe, which lives on one chain. A browser wallet is switched when it sends. */
  chainId?: number;
  threshold?: number;
  /**
   * Safe says the wallet connected to it can neither sign nor propose. Only good for a hint: it is
   * also true for a moment while Safe is still reconnecting the wallet, and Safe refuses by itself.
   */
  readOnly?: boolean;
}

export type SendUpdate =
  | { stage: "queued" } // In the Safe's queue, waiting for signatures or execution.
  | { stage: "sent"; hash: Hex; step: number }
  | { stage: "done"; hash?: Hex };

interface WalletValue {
  account?: Account;
  /** Still finding out whether a Safe is hosting the page. */
  detecting: boolean;
  wallets: BrowserWallet[];
  connect(wallet: BrowserWallet): Promise<void>;
  disconnect(): void;
  /** Resolves once everything is confirmed. Throws when it is refused or fails. */
  send(net: Network, calls: Call[], onUpdate: (update: SendUpdate) => void): Promise<void>;
}

const WalletContext = createContext<WalletValue | undefined>(undefined);

export function useWallet(): WalletValue {
  const value = useContext(WalletContext);
  if (!value) throw new Error("useWallet needs WalletProvider");
  return value;
}

const LAST_WALLET = "lkrc-last-wallet";
const framed = window.parent !== window;
// Only this origin may answer as a Safe. The SDK drops messages from any other.
const sdk = framed ? new SafeAppsSDK({ allowedDomains: [/^https:\/\/app\.safe\.global$/] }) : undefined;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadSafe(): Promise<Account | undefined> {
  if (!sdk) return undefined;
  // getInfo never settles when the parent page is not a Safe.
  const info = await Promise.race([sdk.safe.getInfo(), wait(5000).then(() => undefined)]);
  if (!info) return undefined;
  return {
    kind: "safe",
    address: getAddress(info.safeAddress),
    chainId: info.chainId,
    threshold: info.threshold,
    readOnly: info.isReadOnly,
  };
}

async function sendFromSafe(calls: Call[], onUpdate: (update: SendUpdate) => void) {
  // Several calls become one Safe transaction, which runs completely or not at all.
  const { safeTxHash } = await sdk!.txs.send({ txs: calls.map(({ to, data }) => ({ to, data, value: "0" })) });
  onUpdate({ stage: "queued" });
  for (;;) {
    await wait(5000);
    // The Safe service can take a moment to know a new transaction, so a failed lookup is not fatal.
    const tx = await sdk!.txs.getBySafeTxHash(safeTxHash).catch(() => undefined);
    if (tx?.txStatus === TransactionStatus.SUCCESS) {
      onUpdate({ stage: "done", hash: (tx.txHash as Hex | null) ?? undefined });
      return;
    }
    if (tx?.txStatus === TransactionStatus.CANCELLED) throw new Error("The Safe transaction was replaced or rejected.");
    if (tx?.txStatus === TransactionStatus.FAILED) throw new Error("The Safe transaction failed on chain.");
  }
}

async function switchChain(provider: EIP1193Provider, net: Network) {
  const chainId = numberToHex(net.chain.id);
  if ((await provider.request({ method: "eth_chainId" })) === chainId) return;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (error) {
    if ((error as { code?: number }).code !== 4902) throw error; // 4902: the wallet does not know the chain.
    await createWalletClient({ transport: custom(provider) }).addChain({ chain: net.chain });
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  }
}

async function sendFromBrowser(
  wallet: BrowserWallet,
  address: Address,
  net: Network,
  calls: Call[],
  onUpdate: (update: SendUpdate) => void,
) {
  await switchChain(wallet.provider, net);
  // Passing the chain makes viem refuse to send if the wallet is on another one.
  const client = createWalletClient({ account: address, chain: net.chain, transport: custom(wallet.provider) });
  let hash: Hex | undefined;
  for (const [step, { to, data }] of calls.entries()) {
    // Each step can depend on the one before, so it is only checked once that one is confirmed.
    if (step > 0) await net.client.call({ account: address, to, data });
    hash = await client.sendTransaction({ to, data });
    onUpdate({ stage: "sent", hash, step });
    const receipt = await net.client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
  }
  onUpdate({ stage: "done", hash });
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Account>();
  const [active, setActive] = useState<BrowserWallet>();
  const [wallets, setWallets] = useState<BrowserWallet[]>([]);
  const [detecting, setDetecting] = useState(framed);

  useEffect(() => {
    if (!framed) return;
    loadSafe()
      .then((safe) => safe && setAccount(safe))
      .catch(() => undefined)
      .finally(() => setDetecting(false));
  }, []);

  // The wallet can connect to Safe after this page has loaded, and Safe does not announce it.
  const readOnly = account?.kind === "safe" && account.readOnly;
  useEffect(() => {
    if (!readOnly) return;
    const timer = setInterval(() => {
      loadSafe()
        .then((safe) => safe && !safe.readOnly && setAccount(safe))
        .catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [readOnly]);

  useEffect(() => {
    // Browser wallets do not belong inside the Safe frame.
    if (framed) return;
    const onAnnounce = (event: Event) => {
      const found = (event as CustomEvent<BrowserWallet>).detail;
      setWallets((known) => (known.some((w) => w.info.rdns === found.info.rdns) ? known : [...known, found]));
      if (found.info.rdns !== localStorage.getItem(LAST_WALLET)) return;
      // Reconnects without a prompt, if the wallet still allows this site.
      void found.provider.request({ method: "eth_accounts" }).then(([address]) => {
        if (!address) return;
        setActive(found);
        setAccount({ kind: "browser", address: getAddress(address) });
      });
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    return () => window.removeEventListener("eip6963:announceProvider", onAnnounce);
  }, []);

  const disconnect = useCallback(() => {
    localStorage.removeItem(LAST_WALLET);
    setActive(undefined);
    setAccount(undefined);
  }, []);

  useEffect(() => {
    if (!active) return;
    const onAccounts = ([address]: Address[]) => {
      if (address) setAccount({ kind: "browser", address: getAddress(address) });
      else disconnect();
    };
    active.provider.on("accountsChanged", onAccounts);
    return () => active.provider.removeListener("accountsChanged", onAccounts);
  }, [active, disconnect]);

  const connect = useCallback(async (wallet: BrowserWallet) => {
    const [address] = await wallet.provider.request({ method: "eth_requestAccounts" });
    if (!address) return;
    localStorage.setItem(LAST_WALLET, wallet.info.rdns);
    setActive(wallet);
    setAccount({ kind: "browser", address: getAddress(address) });
  }, []);

  const send = useCallback<WalletValue["send"]>(
    async (net, calls, onUpdate) => {
      if (!account) throw new Error("Connect a wallet first.");
      if (account.kind === "browser") return sendFromBrowser(active!, account.address, net, calls, onUpdate);
      if (account.chainId !== net.chain.id) throw new Error(`This Safe is not on ${net.label}.`);
      return sendFromSafe(calls, onUpdate);
    },
    [account, active],
  );

  const value = useMemo(
    () => ({ account, detecting, wallets, connect, disconnect, send }),
    [account, detecting, wallets, connect, disconnect, send],
  );
  return <WalletContext value={value}>{children}</WalletContext>;
}

/** Networks the account can act on: a Safe's own, or all of them. */
export const usableNetworks = (account?: Account) =>
  account?.chainId === undefined ? networks : networks.filter((net) => net.chain.id === account.chainId);
