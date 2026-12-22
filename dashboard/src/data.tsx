import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { ROLES, spenderAbi, tokenAbi, type RoleName } from "./contracts.ts";
import { scan, type Snapshot } from "./indexer.ts";
import type { Network } from "./networks.ts";

export interface AdminState {
  admin: Address;
  delay: number;
  /** `acceptAfter` is 0 when no handover is under way. */
  pending: { newAdmin: Address; acceptAfter: number };
}

async function readAdmin(client: Network["client"], address: Address): Promise<AdminState> {
  // The access control part is the same in both contracts.
  const contract = { address, abi: tokenAbi } as const;
  const [admin, delay, [newAdmin, acceptAfter]] = await Promise.all([
    client.readContract({ ...contract, functionName: "defaultAdmin" }),
    client.readContract({ ...contract, functionName: "defaultAdminDelay" }),
    client.readContract({ ...contract, functionName: "pendingDefaultAdmin" }),
  ]);
  return { admin, delay, pending: { newAdmin, acceptAfter } };
}

async function readContracts({ client, token, spender }: Network) {
  const t = { address: token, abi: tokenAbi } as const;
  const s = { address: spender, abi: spenderAbi } as const;
  const [supply, paused, whitelistEnabled, tokenAdmin, spenderPaused, executorLimit, spenderAdmin] = await Promise.all([
    client.readContract({ ...t, functionName: "totalSupply" }),
    client.readContract({ ...t, functionName: "paused" }),
    client.readContract({ ...t, functionName: "isWhitelistEnabled" }),
    readAdmin(client, token),
    client.readContract({ ...s, functionName: "paused" }),
    client.readContract({ ...s, functionName: "executorLimit" }),
    readAdmin(client, spender),
  ]);
  const [limit, period, available] = executorLimit;
  return {
    supply,
    paused,
    whitelistEnabled,
    tokenAdmin,
    spenderPaused,
    executorLimit: { limit, period: Number(period), available },
    spenderAdmin,
  };
}

export type ContractState = Awaited<ReturnType<typeof readContracts>>;

const TOKEN_ROLES = ["admin", "masterMinter", "minter", "pauser", "blacklister", "whitelister"] as const;
const SPENDER_ROLES = ["admin", "pauser"] as const;

async function readAccount({ client, token, spender }: Network, account: Address) {
  const t = { address: token, abi: tokenAbi } as const;
  const has = (address: Address, role: RoleName) =>
    client.readContract({ address, abi: tokenAbi, functionName: "hasRole", args: [ROLES[role], account] });
  const [balance, whitelisted, blacklisted, mintAllowance, tokenRoles, spenderRoles] = await Promise.all([
    client.readContract({ ...t, functionName: "balanceOf", args: [account] }),
    client.readContract({ ...t, functionName: "isWhitelisted", args: [account] }),
    client.readContract({ ...t, functionName: "isBlacklisted", args: [account] }),
    client.readContract({ ...t, functionName: "minterAllowance", args: [account] }),
    Promise.all(TOKEN_ROLES.map((role) => has(token, role))),
    Promise.all(SPENDER_ROLES.map((role) => has(spender, role))),
  ]);
  return {
    balance,
    whitelisted,
    blacklisted,
    mintAllowance,
    tokenRoles: TOKEN_ROLES.filter((_, i) => tokenRoles[i]) as RoleName[],
    spenderRoles: SPENDER_ROLES.filter((_, i) => spenderRoles[i]) as RoleName[],
  };
}

export type AccountState = Awaited<ReturnType<typeof readAccount>>;

interface DataValue {
  net: Network;
  state?: ContractState;
  stateError: Error | null;
  /** Lists rebuilt from events. Undefined until the first scan is through. */
  index?: Snapshot;
  indexError: Error | null;
  /** 0 to 1, while the first scan runs. */
  progress: number;
  refresh(): Promise<void>;
}

const DataContext = createContext<DataValue | undefined>(undefined);

export function useData(): DataValue {
  const value = useContext(DataContext);
  if (!value) throw new Error("useData needs DataProvider");
  return value;
}

export function DataProvider({ net, children }: { net: Network; children: ReactNode }) {
  const queries = useQueryClient();
  const [progress, setProgress] = useState(0);
  const id = net.chain.id;
  const state = useQuery({ queryKey: [id, "state"], queryFn: () => readContracts(net), refetchInterval: 15_000 });
  const index = useQuery({
    queryKey: [id, "index"],
    queryFn: () => scan({ ...net, storage: localStorage, onProgress: setProgress }),
    refetchInterval: 30_000,
  });
  return (
    <DataContext
      value={{
        net,
        state: state.data,
        stateError: state.error,
        index: index.data,
        // Also while it is being retried, so that a failing RPC shows at once.
        indexError: index.error ?? index.failureReason,
        progress,
        refresh: () => queries.invalidateQueries({ queryKey: [id] }),
      }}
    >
      {children}
    </DataContext>
  );
}

/** What the contracts say about one address right now, read directly and not from events. */
export function useAccountState(account: Address | undefined) {
  const { net } = useData();
  return useQuery({
    queryKey: [net.chain.id, "account", account],
    queryFn: () => readAccount(net, account!),
    enabled: account !== undefined,
    refetchInterval: 15_000,
  });
}

export function useMinterAllowances(minters: Address[]) {
  const { net } = useData();
  return useQuery({
    queryKey: [net.chain.id, "allowances", ...minters],
    queryFn: async () => {
      const values = await Promise.all(
        minters.map((minter) =>
          net.client.readContract({
            address: net.token,
            abi: tokenAbi,
            functionName: "minterAllowance",
            args: [minter],
          }),
        ),
      );
      return new Map(minters.map((minter, i) => [minter, values[i]!]));
    },
    refetchInterval: 15_000,
  });
}
