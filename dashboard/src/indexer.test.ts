import assert from "node:assert/strict";
import { test } from "node:test";
import {
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { ROLES, tokenAbi } from "./contracts.ts";
import { blockAtTime, scan, type RawLog } from "./indexer.ts";

const account = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
const token = account(0xa0);
const spender = account(0xb0);
const [alice, bob] = [account(1), account(2)];

const tx = `0x${"11".repeat(32)}` as Hex;
const log = (blockNumber: bigint, topics: unknown, data: Hex = "0x", address = token) =>
  ({ address, topics, data, blockNumber, transactionHash: tx }) as RawLog;
const transfer = (block: bigint, from: Address, to: Address, value: bigint) =>
  log(
    block,
    encodeEventTopics({ abi: tokenAbi, eventName: "Transfer", args: { from, to } }),
    encodeAbiParameters([{ type: "uint256" }], [value]),
  );
const role = (block: bigint, eventName: "RoleGranted" | "RoleRevoked", id: Hex, who: Address, address = token) =>
  log(
    block,
    encodeEventTopics({ abi: tokenAbi, eventName, args: { role: id, account: who, sender: alice } }),
    "0x",
    address,
  );
const listed = (block: bigint, eventName: "AddedToWhitelist" | "RemovedFromWhitelist", who: Address) =>
  log(block, encodeEventTopics({ abi: tokenAbi, eventName, args: { account: who } }));

const DEPLOYED_AT_BLOCK = 5_000n;
const logs = [
  role(DEPLOYED_AT_BLOCK, "RoleGranted", ROLES.pauser, alice),
  role(6_000n, "RoleGranted", ROLES.pauser, bob),
  role(6_001n, "RoleGranted", ROLES.pauser, bob, spender),
  listed(6_002n, "AddedToWhitelist", alice),
  listed(6_003n, "AddedToWhitelist", bob),
  transfer(7_000n, zeroAddress, alice, 100n),
  transfer(20_000n, alice, bob, 40n),
  role(21_000n, "RoleRevoked", ROLES.pauser, alice),
  transfer(29_900n, bob, zeroAddress, 40n),
  listed(29_950n, "RemovedFromWhitelist", bob),
];

/** A chain with 2 second blocks from time 0, whose RPC refuses to read more than `maxRange` blocks. */
function chain(options: { latest: bigint; maxRange: bigint; supply?: bigint; events?: RawLog[] }) {
  const requests: [bigint, bigint][] = [];
  const events = options.events ?? logs;
  const client = {
    getChainId: async () => 8453,
    getBlockNumber: async () => options.latest,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: blockNumber * 2n }),
    readContract: async () => options.supply ?? 60n,
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      if (toBlock - fromBlock + 1n > options.maxRange) throw new Error("block range too large");
      requests.push([fromBlock, toBlock]);
      return events.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
    },
  } as unknown as PublicClient;
  return { client, requests };
}

function memory() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

const deployedAfter = Number(DEPLOYED_AT_BLOCK * 2n);

test("rebuilds the lists, whatever range the RPC allows", async () => {
  for (const maxRange of [10_000n, 2_000n, 100n]) {
    const { client, requests } = chain({ latest: 30_000n, maxRange });
    const index = await scan({ client, token, spender, deployedAfter, storage: memory() });
    assert.deepEqual(index.tokenRoles[ROLES.pauser], [bob]);
    assert.deepEqual(index.spenderRoles[ROLES.pauser], [bob]);
    assert.deepEqual(index.whitelist, [alice]);
    assert.deepEqual(index.balances, { [alice]: "60" });
    assert.equal(index.minted, "100");
    assert.equal(index.burned, "40");
    assert.equal(index.activity[0]!.title, "Removed from whitelist");
    assert.equal(index.complete, true);
    // Every block from the deployment to the tip is read exactly once.
    let next = DEPLOYED_AT_BLOCK;
    for (const [from, to] of requests) {
      assert.equal(from, next);
      next = to + 1n;
    }
    assert.equal(next, 30_001n);
  }
});

test("a later scan starts from what was stored and forgets reorganised blocks", async () => {
  const storage = memory();
  const options = { token, spender, deployedAfter, storage };
  await scan({ ...options, client: chain({ latest: 30_000n, maxRange: 10_000n }).client });
  // The burn and the removal near the tip are gone after a reorg.
  const later = chain({ latest: 30_010n, maxRange: 10_000n, supply: 100n, events: logs.slice(0, -2) });
  const index = await scan({ ...options, client: later.client });
  assert.deepEqual(later.requests, [
    [29_001n, 29_010n],
    [29_011n, 30_010n],
  ]);
  assert.deepEqual(index.whitelist, [alice, bob]);
  assert.deepEqual(index.balances, { [alice]: "60", [bob]: "40" });
  assert.equal(index.complete, true);
});

test("reports events the RPC left out", async () => {
  const { client } = chain({
    latest: 30_000n,
    maxRange: 10_000n,
    events: logs.filter((l) => l.blockNumber !== 7_000n),
  });
  const index = await scan({ client, token, spender, deployedAfter, storage: memory() });
  assert.equal(index.complete, false);
});

test("gives up when the RPC keeps failing", async () => {
  const { client } = chain({ latest: 30_000n, maxRange: 1n });
  await assert.rejects(scan({ client, token, spender, deployedAfter, storage: memory() }), /range too large/);
});

test("finds a start block when block times are uneven", async () => {
  // Ten second blocks at first, then one second blocks after a long halt.
  const timeOf = (block: bigint) => (block < 400_000n ? Number(block) * 10 : 9_000_000 + Number(block - 400_000n));
  let requests = 0;
  const client = {
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => {
      requests++;
      return { timestamp: BigInt(timeOf(blockNumber)) };
    },
  } as unknown as PublicClient;
  for (const time of [5, 1_234_567, 3_999_990, 6_000_000, 9_000_500, 9_400_000]) {
    const block = await blockAtTime(client, time, 900_000n);
    assert.ok(timeOf(block) <= time, "not after the wanted time");
    assert.ok(time - timeOf(block) <= 600 || timeOf(block + 1n) > time, "close to the wanted time");
  }
  assert.ok(requests < 300, `${requests} requests`);
});

test("waits when the RPC asks it to slow down, without shrinking the range", async () => {
  const { client, requests } = chain({ latest: 30_000n, maxRange: 2_000n });
  const { getLogs } = client;
  let calls = 0;
  client.getLogs = (async (args: Parameters<typeof getLogs>[0]) => {
    if (++calls % 4 === 0) throw new Error("request failed", { cause: { status: 429 } });
    return getLogs(args);
  }) as typeof getLogs;
  const index = await scan({ client, token, spender, deployedAfter, storage: memory(), retryDelay: 1 });
  assert.equal(index.complete, true);
  assert.deepEqual(index.whitelist, [alice]);
  assert.ok(requests.every(([from, to]) => to - from + 1n >= 950n || to === 29_000n));
});
