import {
  encodeFunctionData,
  keccak256,
  parseAbi,
  toBytes,
  zeroHash,
  type Address,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type Hex,
} from "viem";
import { spenderAbiText, tokenAbiText } from "./abi.ts";

export const tokenAbi = parseAbi(tokenAbiText);
export const spenderAbi = parseAbi(spenderAbiText);

const role = (name: string) => keccak256(toBytes(name));

export const ROLES = {
  admin: zeroHash,
  masterMinter: role("MASTER_MINTER_ROLE"),
  minter: role("MINTER_ROLE"),
  pauser: role("PAUSER_ROLE"),
  blacklister: role("BLACKLISTER_ROLE"),
  whitelister: role("WHITELISTER_ROLE"),
  upgrader: role("UPGRADER_ROLE"),
  executor: role("EXECUTOR_ROLE"),
} as const;

export type RoleName = keyof typeof ROLES;

export const ROLE_LABELS: Record<RoleName, string> = {
  admin: "Admin",
  masterMinter: "Master minter",
  minter: "Minter",
  pauser: "Pauser",
  blacklister: "Blacklister",
  whitelister: "Whitelister",
  upgrader: "Upgrader",
  executor: "Executor",
};

export function roleLabel(id: Hex): string {
  const name = (Object.keys(ROLES) as RoleName[]).find((key) => ROLES[key] === id);
  return name ? ROLE_LABELS[name] : id;
}

/** One contract call, ready to send, with what it does in plain words for the review dialog. */
export interface Call {
  to: Address;
  data: Hex;
  /** For example `mint(0x..., 1000)`. */
  signature: string;
  summary: string;
}

type Write<abi extends typeof tokenAbi | typeof spenderAbi> = ContractFunctionName<abi, "nonpayable">;

function build(to: Address, abi: unknown, functionName: string, args: readonly unknown[], summary: string): Call {
  const data = encodeFunctionData({ abi, functionName, args } as Parameters<typeof encodeFunctionData>[0]);
  const shown = args.map((arg) => (Array.isArray(arg) ? `[${arg.join(", ")}]` : String(arg)));
  return { to, data, signature: `${functionName}(${shown.join(", ")})`, summary };
}

export function tokenCall<name extends Write<typeof tokenAbi>>(
  to: Address,
  functionName: name,
  args: ContractFunctionArgs<typeof tokenAbi, "nonpayable", name>,
  summary: string,
): Call {
  return build(to, tokenAbi, functionName, args as readonly unknown[], summary);
}

export function spenderCall<name extends Write<typeof spenderAbi>>(
  to: Address,
  functionName: name,
  args: ContractFunctionArgs<typeof spenderAbi, "nonpayable", name>,
  summary: string,
): Call {
  return build(to, spenderAbi, functionName, args as readonly unknown[], summary);
}
