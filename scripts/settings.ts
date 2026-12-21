// Helpers the deploy scripts share for reading settings and for looking at the upgrader.
import { getAddress, isAddress } from "ethers";

/** The checksummed address in an environment variable, or undefined when the variable is empty. */
export function addressFromEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  if (value === undefined || value === "") return undefined;
  if (!isAddress(value)) throw new Error(`${name} is not a valid address: ${value}`);
  return getAddress(value);
}

/** The comma separated addresses in an environment variable, or undefined when it is empty. */
export function addressesFromEnv(name: string): string[] | undefined {
  const value = process.env[name]?.trim();
  if (value === undefined || value === "") return undefined;
  return value.split(",").map((part) => {
    const address = part.trim();
    if (!isAddress(address)) throw new Error(`${name} holds an invalid address: ${address}`);
    return getAddress(address);
  });
}

/** A whole number of at least zero from the environment, or `fallback` when the variable is empty. */
export function uintFromEnv(name: string, fallback: bigint): bigint {
  const value = process.env[name]?.trim();
  if (value === undefined || value === "") return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a whole number, got "${value}"`);
  return BigInt(value);
}

/** The least a provider needs to offer for `readMinDelay`. */
export interface CallProvider {
  call(tx: { to: string; data: string }): Promise<string>;
}

/** Selector of `getMinDelay()`, which OpenZeppelin's TimelockController answers. */
const GET_MIN_DELAY = "0xf27a0c92";

/**
 * The delay of the timelock at `address` in seconds, or undefined when the address does not
 * answer `getMinDelay()` with one word: an account without code, or a contract that is not a timelock.
 */
export async function readMinDelay(provider: CallProvider, address: string): Promise<bigint | undefined> {
  try {
    const result = await provider.call({ to: address, data: GET_MIN_DELAY });
    if (result.length !== 66) return undefined;
    return BigInt(result);
  } catch {
    return undefined;
  }
}
