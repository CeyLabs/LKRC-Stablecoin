import { formatUnits, getAddress, isAddress, parseUnits, zeroAddress, type Address } from "viem";

const DECIMALS = 18;

/** Wei as LKRC with thousands separators. Every decimal is kept, since these are real amounts. */
export function formatAmount(wei: bigint): string {
  const [whole, fraction] = formatUnits(wei, DECIMALS).split(".");
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction ? `${grouped}.${fraction}` : grouped;
}

/** LKRC typed by a person, in wei. Undefined unless it is a plain positive number. */
export function parseAmount(text: string): bigint | undefined {
  const clean = text.trim();
  // Commas are only accepted as thousands separators, so "1,5" is not read as 15.
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,18})?$/.test(clean)) return undefined;
  const wei = parseUnits(clean.replaceAll(",", ""), DECIMALS);
  return wei > 0n ? wei : undefined;
}

/** A checksummed address, or undefined. A mixed-case address with a wrong checksum is refused. */
export function parseAddress(text: string): Address | undefined {
  const clean = text.trim();
  if (!isAddress(clean)) return undefined;
  const address = getAddress(clean);
  return address === zeroAddress ? undefined : address;
}

/** Splits pasted text on spaces, commas, semicolons and new lines. */
export function parseAddressList(text: string): { valid: Address[]; invalid: string[] } {
  const valid = new Set<Address>();
  const invalid: string[] = [];
  for (const part of text.split(/[\s,;]+/).filter(Boolean)) {
    const address = parseAddress(part);
    if (address) valid.add(address);
    else invalid.push(part);
  }
  return { valid: [...valid], invalid };
}

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

export function formatDuration(seconds: number): string {
  for (const [size, unit] of [
    [86400, "day"],
    [3600, "hour"],
    [60, "minute"],
  ] as const) {
    if (seconds >= size && seconds % size === 0) {
      const count = seconds / size;
      return `${count} ${unit}${count === 1 ? "" : "s"}`;
    }
  }
  return `${seconds} seconds`;
}

export const formatTime = (unix: number) =>
  new Date(unix * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
