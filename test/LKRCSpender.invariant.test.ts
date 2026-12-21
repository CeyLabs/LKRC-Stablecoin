import { expect } from "chai";
import { connectionPromise } from "./helpers/fixture.js";
import { spenderFixture } from "./helpers/spenderFixture.js";

const SEEDS = [1, 2, 3, 4, 5];
const STEPS = 150;
const ZERO = "0x0000000000000000000000000000000000000000";
const HOUR = 3600n;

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

interface Model {
  owner: string;
  executor: string;
  payee: string;
  validUntil: bigint;
  period: bigint;
  periodStart: bigint;
  revoked: boolean;
  maxPerSpend: bigint;
  periodLimit: bigint;
  spentInPeriod: bigint;
}

describe("LKRCSpender invariants", function () {
  // Runs random operations against the spender and a small model of it. Each call must succeed
  // or revert exactly as the model predicts. After every step the balances, the stored
  // delegations and `spendable` must match the model, and the spender must hold no tokens.
  for (const seed of SEEDS) {
    it(`matches the model over ${STEPS} random operations (seed ${seed})`, async function () {
      this.timeout(120_000);
      const { networkHelpers } = await connectionPromise;
      const { token, spender, spenderAddress, units, signers } = await spenderFixture();
      const { admin, pauser, alice, bob, carol, executor, merchant } = signers;

      const random = prng(seed);
      const int = (n: number) => Math.floor(random() * n);
      const pick = <T>(items: T[]) => items[int(items.length)]!;

      // Alice starts with 1,000 LKRC and a 500 allowance (from the fixture). Give bob less of both.
      await token.connect(admin).transfer(bob.address, units(400n));
      await token.connect(bob).approve(spenderAddress, units(300n));

      const owners = [alice, bob];
      const callers = [executor, carol, bob];
      const recipients = [merchant.address, carol.address, ZERO];
      const balances = new Map<string, bigint>([
        [alice.address, units(1_000n)],
        [bob.address, units(400n)],
        [merchant.address, 0n],
        [carol.address, 0n],
      ]);
      const allowances = new Map<string, bigint>([
        [alice.address, units(500n)],
        [bob.address, units(300n)],
      ]);
      const delegations: Model[] = [];
      /** Payment references are paid once per owner, across all of the owner's delegations. */
      const usedRefs = new Map<string, Set<string>>();
      let paused = false;
      let now = BigInt(await networkHelpers.time.latest());

      /** The window as it will be once a spend at `now` rolls it forward. */
      const windowSpent = (d: Model) => (d.period !== 0n && now - d.periodStart >= d.period ? 0n : d.spentInPeriod);
      const min = (...values: bigint[]) => values.reduce((a, b) => (b < a ? b : a));

      const outcomes = { succeeded: 0, reverted: 0 };
      for (let step = 0; step < STEPS; step++) {
        // Every transaction gets an explicit timestamp, so the model and the chain agree on time.
        now += pick([1n, 1n, 60n, HOUR / 2n, HOUR, 5n * HOUR]);
        await networkHelpers.time.setNextBlockTimestamp(now);

        let label: string;
        let error: { from: "spender" | "token"; name: string } | undefined;
        let send: () => Promise<unknown>;
        let apply: () => void = () => {};

        const roll = int(100);
        if (roll < 15 || delegations.length === 0) {
          label = "createDelegation";
          const owner = pick(owners);
          const periodLimit = units(BigInt(1 + int(200)));
          const maxPerSpend = pick([0n, periodLimit, periodLimit / 2n, units(BigInt(1 + int(60)))]);
          const d: Model = {
            owner: owner.address,
            executor: pick([ZERO, ZERO, bob.address]),
            payee: pick([ZERO, merchant.address, merchant.address]),
            validUntil: pick([0n, 0n, now + 2n * HOUR, now + 20n * HOUR]),
            period: pick([0n, HOUR, 4n * HOUR]),
            periodStart: now,
            revoked: false,
            maxPerSpend,
            periodLimit,
            spentInPeriod: 0n,
          };
          if (maxPerSpend > periodLimit) error = { from: "spender", name: "InvalidLimits" };
          send = () =>
            spender
              .connect(owner)
              .createDelegation(d.executor, d.payee, d.maxPerSpend, d.periodLimit, d.period, d.validUntil);
          apply = () => delegations.push(d);
        } else if (roll < 80) {
          label = "spend";
          // Sometimes an id that does not exist, and sometimes the wrong owner.
          const id = int(20) === 0 ? delegations.length + 1 : 1 + int(delegations.length);
          const d = delegations[id - 1];
          const owner = d !== undefined && int(10) > 0 ? d.owner : pick(owners).address;
          const caller = pick(callers);
          const to = pick(recipients);
          const amount = units(BigInt(int(120)));
          const ref = int(3) === 0 ? "0x" + "00".repeat(32) : "0x" + (1 + int(6)).toString(16).padStart(64, "0");
          const isExecutor =
            d !== undefined &&
            (d.executor === ZERO ? caller.address === executor.address : caller.address === d.executor);

          if (paused) error = { from: "spender", name: "EnforcedPause" };
          else if (d === undefined) error = { from: "spender", name: "DelegationNotFound" };
          else if (d.owner !== owner) error = { from: "spender", name: "OwnerMismatch" };
          else if (d.revoked) error = { from: "spender", name: "DelegationIsRevoked" };
          else if (!isExecutor) error = { from: "spender", name: "NotExecutor" };
          else if (d.validUntil !== 0n && now > d.validUntil) error = { from: "spender", name: "DelegationExpired" };
          else if (to === ZERO) error = { from: "spender", name: "ZeroAddress" };
          else if (d.payee !== ZERO && to !== d.payee) error = { from: "spender", name: "PayeeNotAllowed" };
          else if (amount === 0n) error = { from: "spender", name: "ZeroAmount" };
          else if (d.maxPerSpend !== 0n && amount > d.maxPerSpend)
            error = { from: "spender", name: "PerSpendLimitExceeded" };
          else if (BigInt(ref) !== 0n && usedRefs.get(d.owner)?.has(ref))
            error = { from: "spender", name: "PaymentRefAlreadyUsed" };
          else if (amount > d.periodLimit - windowSpent(d)) error = { from: "spender", name: "PeriodLimitExceeded" };
          else if (allowances.get(d.owner)! < amount) error = { from: "token", name: "ERC20InsufficientAllowance" };
          else if (balances.get(d.owner)! < amount) error = { from: "token", name: "ERC20InsufficientBalance" };

          send = () => spender.connect(caller).spend(id, owner, to, amount, ref);
          apply = () => {
            const m = d!;
            if (m.period !== 0n && now - m.periodStart >= m.period) {
              const elapsed = now - m.periodStart;
              m.periodStart += elapsed - (elapsed % m.period);
              m.spentInPeriod = 0n;
            }
            m.spentInPeriod += amount;
            if (BigInt(ref) !== 0n) {
              if (!usedRefs.has(m.owner)) usedRefs.set(m.owner, new Set());
              usedRefs.get(m.owner)!.add(ref);
            }
            balances.set(m.owner, balances.get(m.owner)! - amount);
            balances.set(to, balances.get(to)! + amount);
            allowances.set(m.owner, allowances.get(m.owner)! - amount);
          };
        } else if (roll < 86) {
          label = "revokeDelegation";
          const id = 1 + int(delegations.length);
          const d = delegations[id - 1]!;
          const caller = pick(owners);
          if (d.owner !== caller.address) error = { from: "spender", name: "NotDelegationOwner" };
          else if (d.revoked) error = { from: "spender", name: "DelegationIsRevoked" };
          send = () => spender.connect(caller).revokeDelegation(id);
          apply = () => {
            d.revoked = true;
          };
        } else if (roll < 93) {
          label = "approve";
          const owner = pick(owners);
          const value = units(BigInt(int(500)));
          send = () => token.connect(owner).approve(spenderAddress, value);
          apply = () => allowances.set(owner.address, value);
        } else {
          const next = !paused;
          label = next ? "pause" : "unpause";
          send = () => (next ? spender.connect(pauser).pause() : spender.connect(pauser).unpause());
          apply = () => {
            paused = next;
          };
        }

        const context = `seed ${seed}, step ${step}, ${label}`;
        if (error === undefined) {
          await send();
          apply();
          outcomes.succeeded++;
        } else {
          await expect(send(), context).to.be.revertedWithCustomError(
            error.from === "token" ? token : spender,
            error.name,
          );
          outcomes.reverted++;
        }

        // A call that reverts mines no block. Mine one, so the views below read the chain at `now`.
        if (BigInt(await networkHelpers.time.latest()) < now) await networkHelpers.mine();

        // The spender never holds tokens, and tokens only move as the model says.
        expect(await token.balanceOf(spenderAddress), `${context}: spender balance`).to.equal(0n);
        for (const [account, expected] of balances) {
          expect(await token.balanceOf(account), `${context}: balance of ${account}`).to.equal(expected);
        }
        for (const [owner, expected] of allowances) {
          expect(await token.allowance(owner, spenderAddress), `${context}: allowance of ${owner}`).to.equal(expected);
        }

        expect(await spender.nextDelegationId(), `${context}: next id`).to.equal(BigInt(delegations.length + 1));
        for (const [index, d] of delegations.entries()) {
          const id = BigInt(index + 1);
          const stored = await spender.getDelegation(id);
          expect(stored.owner, `${context}: owner of ${id}`).to.equal(d.owner);
          expect(stored.revoked, `${context}: revoked of ${id}`).to.equal(d.revoked);
          expect(stored.periodStart, `${context}: periodStart of ${id}`).to.equal(d.periodStart);
          expect(stored.spentInPeriod, `${context}: spentInPeriod of ${id}`).to.equal(d.spentInPeriod);
          // No window is ever overspent.
          expect(stored.spentInPeriod <= stored.periodLimit, `${context}: window of ${id} overspent`).to.equal(true);

          let spendable = 0n;
          if (!paused && !d.revoked && !(d.validUntil !== 0n && now > d.validUntil)) {
            spendable = d.periodLimit - windowSpent(d);
            if (d.maxPerSpend !== 0n) spendable = min(spendable, d.maxPerSpend);
            spendable = min(spendable, allowances.get(d.owner)!, balances.get(d.owner)!);
          }
          expect(await spender.spendable(id), `${context}: spendable of ${id}`).to.equal(spendable);
        }
      }

      // Guards against a sequence that only ever exercises one side.
      expect(outcomes.succeeded).to.be.greaterThan(20);
      expect(outcomes.reverted).to.be.greaterThan(20);
    });
  }
});
