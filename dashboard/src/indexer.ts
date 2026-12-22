// The contracts cannot list who is whitelisted, blacklisted or holds a role: they only answer for
// one address at a time. This rebuilds those lists from the contracts' events, straight from the
// RPC, and keeps the result in localStorage so later visits only read new blocks.
import { decodeEventLog, isAddressEqual, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { roleLabel, spenderAbi, tokenAbi } from "./contracts.ts";
import { formatAmount } from "./format.ts";

export interface RawLog {
  address: Address;
  topics: [] | [Hex, ...Hex[]];
  data: Hex;
  blockNumber: bigint;
  transactionHash: Hex;
  blockTimestamp?: bigint | Hex | null;
}

export interface Activity {
  title: string;
  account?: Address;
  detail?: string;
  block: string;
  time?: number;
  tx: Hex;
}

/** JSON-safe, so that it can be stored as it is. Amounts are wei as decimal strings. */
export interface Index {
  /** First block that has not been read yet. */
  nextBlock: string;
  /** Accounts per role id, oldest first. */
  tokenRoles: Record<Hex, Address[]>;
  spenderRoles: Record<Hex, Address[]>;
  whitelist: Address[];
  blacklist: Address[];
  balances: Record<Address, string>;
  minted: string;
  burned: string;
  /** Newest first. Plain transfers are left out. */
  activity: Activity[];
}

const ACTIVITY_KEPT = 100;

export function emptyIndex(fromBlock: bigint): Index {
  return {
    nextBlock: String(fromBlock),
    tokenRoles: {},
    spenderRoles: {},
    whitelist: [],
    blacklist: [],
    balances: {},
    minted: "0",
    burned: "0",
    activity: [],
  };
}

const eventsAbi = [...tokenAbi, ...spenderAbi].filter((item) => item.type === "event");

/** Applies `logs`, in chain order, to a copy of `index`. */
export function applyLogs(index: Index, logs: RawLog[], token: Address): Index {
  const next = structuredClone(index);
  const whitelist = new Set(next.whitelist);
  const blacklist = new Set(next.blacklist);

  for (const log of logs) {
    let event;
    try {
      event = decodeEventLog({ abi: eventsAbi, topics: log.topics, data: log.data });
    } catch {
      continue; // An event the dashboard does not use, such as Approval.
    }
    const isToken = isAddressEqual(log.address, token);
    const roles = isToken ? next.tokenRoles : next.spenderRoles;
    const record = (title: string, account?: Address, detail?: string) => {
      next.activity.unshift({
        title: isToken ? title : `Spender: ${title}`,
        account,
        detail,
        block: String(log.blockNumber),
        time: log.blockTimestamp == null ? undefined : Number(log.blockTimestamp),
        tx: log.transactionHash,
      });
    };

    switch (event.eventName) {
      case "Transfer": {
        const { from, to, value } = event.args;
        const move = (account: Address, change: bigint) => {
          const balance = BigInt(next.balances[account] ?? "0") + change;
          if (balance === 0n) delete next.balances[account];
          else next.balances[account] = String(balance);
        };
        if (from === zeroAddress) {
          next.minted = String(BigInt(next.minted) + value);
          record("Minted", to, `${formatAmount(value)} LKRC`);
        } else move(from, -value);
        if (to === zeroAddress) {
          next.burned = String(BigInt(next.burned) + value);
          record("Burned", from, `${formatAmount(value)} LKRC`);
        } else move(to, value);
        break;
      }
      case "RoleGranted": {
        const { role, account } = event.args;
        const holders = (roles[role] ??= []);
        if (!holders.includes(account)) holders.push(account);
        record(`${roleLabel(role)} role granted`, account);
        break;
      }
      case "RoleRevoked": {
        const { role, account } = event.args;
        roles[role] = (roles[role] ?? []).filter((holder) => holder !== account);
        record(`${roleLabel(role)} role revoked`, account);
        break;
      }
      case "AddedToWhitelist":
        whitelist.add(event.args.account);
        record("Added to whitelist", event.args.account);
        break;
      case "RemovedFromWhitelist":
        whitelist.delete(event.args.account);
        record("Removed from whitelist", event.args.account);
        break;
      case "WhitelistEnabledUpdated":
        record(event.args.enabled ? "Whitelist rule switched on" : "Whitelist rule switched off");
        break;
      case "AddedToBlacklist":
        blacklist.add(event.args.account);
        record("Added to blacklist", event.args.account);
        break;
      case "RemovedFromBlacklist":
        blacklist.delete(event.args.account);
        record("Removed from blacklist", event.args.account);
        break;
      case "DestroyedBlackFunds":
        record("Blacklisted funds destroyed", event.args.blackListedUser, `${formatAmount(event.args.balance)} LKRC`);
        break;
      case "MinterConfigured":
        record("Minter allowance set", event.args.minter, `${formatAmount(event.args.minterAllowedAmount)} LKRC`);
        break;
      case "MinterAllowanceIncremented":
        record("Minter allowance raised", event.args.minter, `+${formatAmount(event.args.increment)} LKRC`);
        break;
      case "MinterAllowanceDecremented":
        record("Minter allowance lowered", event.args.minter, `-${formatAmount(event.args.decrement)} LKRC`);
        break;
      case "Paused":
        record("Paused", event.args.account);
        break;
      case "Unpaused":
        record("Unpaused", event.args.account);
        break;
      case "Upgraded":
        record("Implementation set", event.args.implementation);
        break;
      case "DefaultAdminTransferScheduled":
        record("Admin handover started", event.args.newAdmin);
        break;
      case "DefaultAdminTransferCanceled":
        record("Admin handover cancelled");
        break;
      case "ExecutorLimitUpdated":
        record("Executor limit set", undefined, `${formatAmount(event.args.limit)} LKRC`);
        break;
      case "MinterRemoved":
        break; // Always comes with a RoleRevoked.
    }
  }

  next.whitelist = [...whitelist];
  next.blacklist = [...blacklist];
  next.activity.length = Math.min(next.activity.length, ACTIVITY_KEPT);
  return next;
}

/** How far before the wanted time a start block may be. Reading a few more blocks is cheap. */
const START_SLACK_SECONDS = 600;

/**
 * A block at or shortly before `time`. Block times are regular, so guessing from the timestamps at
 * both ends usually takes one try. Every other guess halves the range, in case they are not.
 */
export async function blockAtTime(client: PublicClient, time: number, latest: bigint): Promise<bigint> {
  const timeOf = async (blockNumber: bigint) => Number((await client.getBlock({ blockNumber })).timestamp);
  let low = 0n;
  let high = latest;
  let [lowTime, highTime] = await Promise.all([timeOf(low), timeOf(high)]);
  if (highTime <= time) return high;
  for (let guess = 0; high - low > 1n && time - lowTime > START_SLACK_SECONDS; guess++) {
    const share = guess % 2 === 0 ? (time - lowTime) / (highTime - lowTime) : 0.5;
    let middle = low + BigInt(Math.floor(Number(high - low) * share));
    if (middle <= low) middle = low + 1n;
    if (middle >= high) middle = high - 1n;
    const middleTime = await timeOf(middle);
    if (middleTime <= time) [low, lowTime] = [middle, middleTime];
    else [high, highTime] = [middle, middleTime];
  }
  return low;
}

export interface Snapshot extends Index {
  scannedTo: bigint;
  /** False when minted minus burned is not the token's supply, so the RPC left events out. */
  complete: boolean;
}

interface ScanOptions {
  client: PublicClient;
  token: Address;
  spender: Address;
  deployedAfter: number;
  storage: Pick<Storage, "getItem" | "setItem">;
  onProgress?: (fraction: number) => void;
  /** First wait after the RPC asks to slow down, in milliseconds. It doubles each time. */
  retryDelay?: number;
}

/** Blocks this close to the tip may still be reorganised, so they are read again every time. */
const UNSETTLED_BLOCKS = 1000n;
/** Base's documentation asks for ranges below 2,000 blocks. Other RPCs allow more, so it is tried. */
const START_RANGE = 1_900n;
const MAX_RANGE = 10_000n;
const MIN_RANGE = 100n;
const PARALLEL = 3;
const RATE_LIMIT_RETRIES = 5;

/** Whether an RPC refused because of too many requests, and not because of what was asked. */
function isRateLimit(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 12; depth++) {
    const { status, message, cause } = current as { status?: number; message?: string; cause?: unknown };
    if (status === 429 || /rate limit|too many requests/i.test(message ?? "")) return true;
    current = cause;
  }
  return false;
}

export async function scan(options: ScanOptions): Promise<Snapshot> {
  const { client, token, spender, storage, onProgress, retryDelay = 1000 } = options;
  const chainId = await client.getChainId();
  const key = `lkrc-index-v1:${chainId}:${token}:${spender}`;
  const latest = await client.getBlockNumber({ cacheTime: 0 });
  const settled = latest > UNSETTLED_BLOCKS ? latest - UNSETTLED_BLOCKS : -1n;

  let index = readStored(storage, key);
  // A stored index ahead of the chain can only come from a local node that was restarted.
  if (!index || BigInt(index.nextBlock) > latest + 1n) {
    index = emptyIndex(await blockAtTime(client, options.deployedAfter, latest));
  }

  const first = BigInt(index.nextBlock);
  let range = START_RANGE;
  let largest = MAX_RANGE;
  let rateLimited = 0;

  const read = async (from: bigint, to: bigint): Promise<RawLog[]> => {
    const logs = await client.getLogs({ address: [token, spender], fromBlock: from, toBlock: to });
    return logs as RawLog[];
  };

  /** Reads everything up to and including `end`, saving after each step when `save` is set. */
  const advance = async (current: Index, end: bigint, save: boolean): Promise<Index> => {
    let from = BigInt(current.nextBlock);
    while (from <= end) {
      const parts: [bigint, bigint][] = [];
      for (let start = from; parts.length < PARALLEL && start <= end; start += range) {
        const stop = start + range - 1n;
        parts.push([start, stop < end ? stop : end]);
      }
      let results: RawLog[][];
      try {
        results = await Promise.all(parts.map(([start, stop]) => read(start, stop)));
      } catch (error) {
        if (isRateLimit(error)) {
          if (++rateLimited > RATE_LIMIT_RETRIES) throw error;
          await new Promise((resolve) => setTimeout(resolve, retryDelay * 2 ** (rateLimited - 1)));
          continue;
        }
        // RPCs cap the block range or the number of results, each with its own error.
        if (range <= MIN_RANGE) throw error;
        range = range / 2n > MIN_RANGE ? range / 2n : MIN_RANGE;
        largest = range;
        rateLimited = 0;
        continue;
      }
      from = parts.at(-1)![1] + 1n;
      rateLimited = 0;
      range = range * 2n < largest ? range * 2n : largest;
      current = { ...applyLogs(current, results.flat(), token), nextBlock: String(from) };
      if (save) store(storage, key, current);
      if (latest > first) onProgress?.(Number(from - first) / Number(latest - first + 1n));
    }
    return current;
  };

  index = await advance(index, settled, true);
  const full = await advance(index, latest, false);

  const supply = await client.readContract({
    address: token,
    abi: tokenAbi,
    functionName: "totalSupply",
    blockNumber: latest,
  });
  return { ...full, scannedTo: latest, complete: BigInt(full.minted) - BigInt(full.burned) === supply };
}

function readStored(storage: ScanOptions["storage"], key: string): Index | undefined {
  try {
    const text = storage.getItem(key);
    return text ? (JSON.parse(text) as Index) : undefined;
  } catch {
    return undefined;
  }
}

function store(storage: ScanOptions["storage"], key: string, index: Index) {
  try {
    storage.setItem(key, JSON.stringify(index));
  } catch {
    // Storage is full or blocked. The next visit reads the chain again.
  }
}

export const holdersOf = (roles: Record<Hex, Address[]>, role: Hex): Address[] => roles[role] ?? [];
