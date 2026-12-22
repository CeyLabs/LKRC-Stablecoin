import { createPublicClient, http, type Address, type Chain, type PublicClient } from "viem";
import { base, baseSepolia, hardhat } from "viem/chains";
import baseSpender from "../../deployments/base.spender.json";
import baseTimelock from "../../deployments/base.timelock.json";
import baseToken from "../../deployments/base.json";
import sepoliaSpender from "../../deployments/baseSepolia.spender.json";
import sepoliaTimelock from "../../deployments/baseSepolia.timelock.json";
import sepoliaToken from "../../deployments/baseSepolia.json";

export interface Network {
  chain: Chain;
  label: string;
  testnet: boolean;
  token: Address;
  spender: Address;
  timelock?: Address;
  /** The admin recorded at deployment. Only used to suggest which Safe to open. */
  adminAtDeployment: Address;
  /** Unix time before which the contracts did not exist, so the event scan can start there. */
  deployedAfter: number;
  /** Safe's short name for the chain, as in `base:0x...`. */
  safePrefix?: string;
  client: PublicClient;
}

interface TokenRecord {
  proxy: string;
  roles: { admin: string };
  deployedAt: string;
}

function network(
  chain: Chain,
  options: { label: string; testnet: boolean; rpcUrl?: string; safePrefix?: string },
  token: TokenRecord,
  spender: { proxy: string },
  timelock?: { proxy: string },
): Network {
  return {
    chain,
    label: options.label,
    testnet: options.testnet,
    safePrefix: options.safePrefix,
    token: token.proxy as Address,
    spender: spender.proxy as Address,
    timelock: timelock?.proxy as Address | undefined,
    adminAtDeployment: token.roles.admin as Address,
    // The record is written just after the deployment, so leave a margin.
    deployedAfter: Math.floor(Date.parse(token.deployedAt) / 1000) - 3600,
    client: createPublicClient({
      chain,
      transport: http(options.rpcUrl || undefined),
      batch: { multicall: true },
    }),
  };
}

export const networks: Network[] = [
  network(
    base,
    { label: "Base", testnet: false, rpcUrl: import.meta.env.VITE_BASE_RPC_URL, safePrefix: "base" },
    baseToken,
    baseSpender,
    baseTimelock,
  ),
  network(
    baseSepolia,
    { label: "Base Sepolia", testnet: true, rpcUrl: import.meta.env.VITE_BASE_SEPOLIA_RPC_URL, safePrefix: "basesep" },
    sepoliaToken,
    sepoliaSpender,
    sepoliaTimelock,
  ),
];

// `npm run dev` only: a local Hardhat node, when the deploy scripts recorded one.
if (import.meta.env.DEV) {
  const local = import.meta.glob("../../deployments/localhost*.json", { eager: true, import: "default" });
  const token = local["../../deployments/localhost.json"] as TokenRecord | undefined;
  const spender = local["../../deployments/localhost.spender.json"] as { proxy: string } | undefined;
  const timelock = local["../../deployments/localhost.timelock.json"] as { proxy: string } | undefined;
  if (token && spender) networks.push(network(hardhat, { label: "Local", testnet: true }, token, spender, timelock));
}

export function explorerLink(net: Network, kind: "address" | "tx", value: string): string | undefined {
  const url = net.chain.blockExplorers?.default.url;
  return url && `${url}/${kind}/${value}`;
}
