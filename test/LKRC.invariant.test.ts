import { expect } from "chai";
import { fixture, INITIAL_SUPPLY, units } from "./helpers/fixture.js";

const SEEDS = [1, 2, 3, 4, 5];
const STEPS = 150;

/** mulberry32: a tiny seeded PRNG, so a failing run can be replayed from its seed. */
function prng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("LKRC invariants", function () {
  // Runs random operations against both the contract and a small model of it. Each call must
  // succeed or revert exactly as the model predicts, and all balances must match afterwards.
  for (const seed of SEEDS) {
    it(`matches the model over ${STEPS} random operations (seed ${seed})`, async function () {
      this.timeout(60_000);
      const { token, signers } = await fixture();
      const { admin, minter, pauser, blacklister, alice, bob, carol } = signers;
      const actors = [minter, alice, bob, carol];

      const random = prng(seed);
      const int = (n: number) => Math.floor(random() * n);
      const actor = () => actors[int(actors.length)];

      const balances = new Map<string, bigint>(actors.map((s) => [s.address, 0n]));
      balances.set(alice.address, 1_000n);
      balances.set(admin.address, units(INITIAL_SUPPLY - 1_000n));
      // Small balances make insufficient-balance and insufficient-allowance cases common.
      await token.connect(blacklister).addToBlacklist(alice.address);
      await token.connect(blacklister).destroyBlackFunds(alice.address);
      await token.connect(blacklister).removeFromBlacklist(alice.address);
      await token.connect(minter).mint(alice.address, 1_000n);

      const allowances = new Map<string, bigint>();
      const listed = new Set<string>();
      let paused = false;

      const balance = (a: string) => balances.get(a)!;
      const move = (from: string | null, to: string | null, value: bigint) => {
        if (from !== null) balances.set(from, balance(from) - value);
        if (to !== null) balances.set(to, balance(to) + value);
      };
      const transferError = (caller: string, from: string, to: string, value: bigint) => {
        if (paused) return "EnforcedPause";
        if ([to, from, caller].some((a) => listed.has(a))) return "AccountBlacklisted";
        if (balance(from) < value) return "ERC20InsufficientBalance";
        return undefined;
      };

      const outcomes = { succeeded: 0, reverted: 0 };
      for (let step = 0; step < STEPS; step++) {
        const value = BigInt(int(400));
        const [x, y, z] = [actor(), actor(), actor()];
        let label: string;
        let error: string | undefined;
        let send: () => Promise<unknown>;
        let apply: () => void;

        const roll = int(100);
        if (roll < 25) {
          label = "transfer";
          error = transferError(x.address, x.address, y.address, value);
          send = () => token.connect(x).transfer(y.address, value);
          apply = () => move(x.address, y.address, value);
        } else if (roll < 40) {
          label = "approve";
          error = listed.has(x.address) || listed.has(y.address) ? "AccountBlacklisted" : undefined;
          send = () => token.connect(x).approve(y.address, value);
          apply = () => allowances.set(`${x.address}:${y.address}`, value);
        } else if (roll < 60) {
          label = "transferFrom";
          const key = `${x.address}:${y.address}`;
          const allowed = allowances.get(key) ?? 0n;
          error =
            allowed < value ? "ERC20InsufficientAllowance" : transferError(y.address, x.address, z.address, value);
          send = () => token.connect(y).transferFrom(x.address, z.address, value);
          apply = () => {
            allowances.set(key, allowed - value);
            move(x.address, z.address, value);
          };
        } else if (roll < 70) {
          label = "mint";
          // A blacklisted minter is refused first, before the pause and the recipient are looked at.
          error = listed.has(minter.address)
            ? "AccountBlacklisted"
            : paused
              ? "EnforcedPause"
              : listed.has(x.address)
                ? "AccountBlacklisted"
                : undefined;
          send = () => token.connect(minter).mint(x.address, value);
          apply = () => move(null, x.address, value);
        } else if (roll < 78) {
          label = "burn";
          error = paused ? "EnforcedPause" : balance(minter.address) < value ? "ERC20InsufficientBalance" : undefined;
          send = () => token.connect(minter).burn(value);
          apply = () => move(minter.address, null, value);
        } else if (roll < 83 || (paused && roll < 88)) {
          const next = !paused;
          label = next ? "pause" : "unpause";
          send = () => (next ? token.connect(pauser).pause() : token.connect(pauser).unpause());
          apply = () => {
            paused = next;
          };
        } else if (roll < 96) {
          const isListed = listed.has(x.address);
          label = isListed ? "removeFromBlacklist" : "addToBlacklist";
          send = () =>
            isListed
              ? token.connect(blacklister).removeFromBlacklist(x.address)
              : token.connect(blacklister).addToBlacklist(x.address);
          apply = () => {
            if (isListed) listed.delete(x.address);
            else listed.add(x.address);
          };
        } else {
          label = "destroyBlackFunds";
          error = !listed.has(x.address) ? "AccountNotBlacklisted" : paused ? "EnforcedPause" : undefined;
          send = () => token.connect(blacklister).destroyBlackFunds(x.address);
          apply = () => move(x.address, null, balance(x.address));
        }

        const context = `seed ${seed}, step ${step}, ${label}`;
        if (error === undefined) {
          await send();
          apply();
          outcomes.succeeded++;
        } else {
          await expect(send(), context).to.be.revertedWithCustomError(token, error);
          outcomes.reverted++;
        }

        let sum = 0n;
        for (const [account, expected] of balances) {
          expect(await token.balanceOf(account), `${context}: balance of ${account}`).to.equal(expected);
          sum += expected;
        }
        expect(await token.totalSupply(), `${context}: total supply`).to.equal(sum);
      }

      for (const [key, expected] of allowances) {
        const [owner, spender] = key.split(":");
        expect(await token.allowance(owner, spender), `allowance ${key}`).to.equal(expected);
      }
      // Guards against a sequence that only ever exercises one side.
      expect(outcomes.succeeded).to.be.greaterThan(20);
      expect(outcomes.reverted).to.be.greaterThan(20);
    });
  }
});
