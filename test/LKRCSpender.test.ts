import { expect } from "chai";
import { connectionPromise } from "./helpers/fixture.js";
import { spenderFixture } from "./helpers/spenderFixture.js";
import type { LKRCSpender } from "../types/ethers-contracts/index.js";

const ZERO = "0x0000000000000000000000000000000000000000";
const NO_REF = "0x" + "00".repeat(32);
const DAY = 24n * 60n * 60n;

describe("LKRCSpender", function () {
  async function increaseTime(seconds: bigint) {
    const { networkHelpers } = await connectionPromise;
    await networkHelpers.time.increase(seconds);
  }

  async function latest() {
    const { networkHelpers } = await connectionPromise;
    return BigInt(await networkHelpers.time.latest());
  }

  /**
   * Alice delegates to `executor` (or the platform when executor is ZERO), paying `payee`.
   * Defaults: 100 LKRC per spend, 200 LKRC per day, no expiry.
   */
  async function withDelegation(
    opts: {
      executor?: string;
      payee?: string;
      maxPerSpend?: bigint;
      periodLimit?: bigint;
      period?: bigint;
      /** Seconds from now. Unset means no expiry. */
      expiresIn?: bigint;
    } = {},
  ) {
    const f = await spenderFixture();
    const { spender, units, signers } = f;
    const executor = opts.executor ?? signers.executor.address;
    const payee = opts.payee ?? signers.merchant.address;
    await spender
      .connect(signers.alice)
      .createDelegation(
        executor,
        payee,
        opts.maxPerSpend ?? units(100n),
        opts.periodLimit ?? units(200n),
        opts.period ?? DAY,
        opts.expiresIn === undefined ? 0n : (await latest()) + opts.expiresIn,
      );
    return { ...f, id: 1n };
  }

  describe("initialize", function () {
    it("sets the token and roles, and starts ids at 1", async function () {
      const { spender, proxyAddress, signers } = await spenderFixture();
      expect(await spender.token()).to.equal(proxyAddress);
      expect(await spender.nextDelegationId()).to.equal(1n);
      expect(await spender.hasRole(await spender.DEFAULT_ADMIN_ROLE(), signers.admin.address)).to.equal(true);
      expect(await spender.hasRole(await spender.PAUSER_ROLE(), signers.pauser.address)).to.equal(true);
      expect(await spender.hasRole(await spender.UPGRADER_ROLE(), signers.upgrader.address)).to.equal(true);
      expect(await spender.paused()).to.equal(false);
    });

    it("rejects zero addresses", async function () {
      const { ethers, upgradesApi, proxyAddress, signers } = await spenderFixture();
      const Spender = await ethers.getContractFactory("LKRCSpender");
      const a = signers.admin.address;
      for (const args of [
        [ZERO, a, a, a, 0n, 0n, 0n],
        [proxyAddress, ZERO, a, a, 0n, 0n, 0n],
        [proxyAddress, a, ZERO, a, 0n, 0n, 0n],
        [proxyAddress, a, a, ZERO, 0n, 0n, 0n],
      ]) {
        await expect(upgradesApi.deployProxy(Spender, args, { kind: "uups" })).to.be.revertedWithCustomError(
          Spender,
          "ZeroAddress",
        );
      }
    });

    it("cannot be initialized twice, and the implementation cannot be initialized at all", async function () {
      const { ethers, spender, upgradesApi, spenderAddress, proxyAddress, signers } = await spenderFixture();
      const a = signers.admin.address;
      await expect(spender.initialize(proxyAddress, a, a, a, 0n, 0n, 0n)).to.be.revertedWithCustomError(
        spender,
        "InvalidInitialization",
      );
      const impl = (await ethers.getContractAt(
        "LKRCSpender",
        await upgradesApi.erc1967.getImplementationAddress(spenderAddress),
      )) as unknown as LKRCSpender;
      await expect(impl.initialize(proxyAddress, a, a, a, 0n, 0n, 0n)).to.be.revertedWithCustomError(
        impl,
        "InvalidInitialization",
      );
    });
  });

  describe("createDelegation", function () {
    it("stores the delegation and emits DelegationCreated", async function () {
      const { spender, units, signers } = await spenderFixture();
      const { alice, executor, merchant } = signers;
      const validUntil = (await latest()) + 30n * DAY;

      await expect(
        spender
          .connect(alice)
          .createDelegation(executor.address, merchant.address, units(10n), units(50n), DAY, validUntil),
      )
        .to.emit(spender, "DelegationCreated")
        .withArgs(1n, alice.address, executor.address, merchant.address, units(10n), units(50n), DAY, validUntil);

      const d = await spender.getDelegation(1n);
      expect(d.owner).to.equal(alice.address);
      expect(d.executor).to.equal(executor.address);
      expect(d.payee).to.equal(merchant.address);
      expect(d.maxPerSpend).to.equal(units(10n));
      expect(d.periodLimit).to.equal(units(50n));
      expect(d.period).to.equal(DAY);
      expect(d.validUntil).to.equal(validUntil);
      expect(d.periodStart).to.equal(await latest());
      expect(d.revoked).to.equal(false);
      expect(d.spentInPeriod).to.equal(0n);
      expect(await spender.nextDelegationId()).to.equal(2n);
    });

    it("hands out increasing ids across owners", async function () {
      const { spender, signers } = await spenderFixture();
      await spender.connect(signers.alice).createDelegation(ZERO, ZERO, 0n, 1n, 0n, 0n);
      await spender.connect(signers.bob).createDelegation(ZERO, ZERO, 0n, 1n, 0n, 0n);
      expect((await spender.getDelegation(1n)).owner).to.equal(signers.alice.address);
      expect((await spender.getDelegation(2n)).owner).to.equal(signers.bob.address);
    });

    it("rejects a zero period limit and a per-spend limit above the period limit", async function () {
      const { spender, signers } = await spenderFixture();
      const s = spender.connect(signers.alice);
      await expect(s.createDelegation(ZERO, ZERO, 0n, 0n, DAY, 0n)).to.be.revertedWithCustomError(
        spender,
        "InvalidLimits",
      );
      await expect(s.createDelegation(ZERO, ZERO, 11n, 10n, DAY, 0n)).to.be.revertedWithCustomError(
        spender,
        "InvalidLimits",
      );
    });

    it("rejects an expiry that is not in the future", async function () {
      const { spender, signers } = await spenderFixture();
      const now = await latest();
      await expect(
        spender.connect(signers.alice).createDelegation(ZERO, ZERO, 0n, 1n, DAY, now),
      ).to.be.revertedWithCustomError(spender, "InvalidExpiry");
    });

    it("works while paused", async function () {
      const { spender, signers } = await spenderFixture();
      await spender.connect(signers.pauser).pause();
      await expect(spender.connect(signers.alice).createDelegation(ZERO, ZERO, 0n, 1n, DAY, 0n)).to.emit(
        spender,
        "DelegationCreated",
      );
    });
  });

  describe("spend", function () {
    it("moves tokens from the owner to the payee and emits Spent", async function () {
      const { spender, token, units, signers, id } = await withDelegation();
      const { alice, executor, merchant } = signers;
      const ref = "0x" + "ab".repeat(32);

      await expect(spender.connect(executor).spend(id, signers.alice.address, merchant.address, units(40n), ref))
        .to.emit(spender, "Spent")
        .withArgs(id, alice.address, merchant.address, executor.address, units(40n), ref)
        .and.to.emit(token, "Transfer")
        .withArgs(alice.address, merchant.address, units(40n));

      expect(await token.balanceOf(alice.address)).to.equal(units(960n));
      expect(await token.balanceOf(merchant.address)).to.equal(units(40n));
      expect(await token.allowance(alice.address, await spender.getAddress())).to.equal(units(460n));
      expect((await spender.getDelegation(id)).spentInPeriod).to.equal(units(40n));
    });

    it("never holds tokens itself", async function () {
      const { spender, spenderAddress, token, units, signers, id } = await withDelegation();
      await spender
        .connect(signers.executor)
        .spend(id, signers.alice.address, signers.merchant.address, units(40n), NO_REF);
      expect(await token.balanceOf(spenderAddress)).to.equal(0n);
    });

    it("reverts for an unknown delegation", async function () {
      const { spender, signers } = await spenderFixture();
      await expect(
        spender.connect(signers.executor).spend(1n, signers.alice.address, signers.merchant.address, 1n, NO_REF),
      )
        .to.be.revertedWithCustomError(spender, "DelegationNotFound")
        .withArgs(1n);
    });

    describe("owner check", function () {
      it("reverts when the delegation belongs to someone other than the named owner", async function () {
        const { spender, token, signers, id } = await withDelegation();
        const { alice, bob, executor, merchant } = signers;
        await expect(spender.connect(executor).spend(id, bob.address, merchant.address, 1n, NO_REF))
          .to.be.revertedWithCustomError(spender, "OwnerMismatch")
          .withArgs(id, bob.address, alice.address);
        expect(await token.balanceOf(merchant.address)).to.equal(0n);
      });

      it("is checked before the delegation's other rules", async function () {
        const { spender, signers, id } = await withDelegation();
        const { alice, bob, executor, merchant } = signers;
        await spender.connect(alice).revokeDelegation(id);
        await expect(spender.connect(executor).spend(id, bob.address, merchant.address, 1n, NO_REF))
          .to.be.revertedWithCustomError(spender, "OwnerMismatch")
          .withArgs(id, bob.address, alice.address);
      });

      it("does not charge another holder when delegations land in a different order than expected", async function () {
        const { spender, token, units, signers } = await spenderFixture();
        const { admin, alice, bob, executor, merchant } = signers;
        await token.connect(admin).transfer(bob.address, units(1_000n));
        await token.connect(bob).approve(await spender.getAddress(), units(500n));

        // The caller expects alice's delegation to get this id, but bob's is created first.
        const expected = await spender.nextDelegationId();
        await spender.connect(bob).createDelegation(ZERO, ZERO, 0n, units(200n), DAY, 0n);
        await spender.connect(alice).createDelegation(ZERO, ZERO, 0n, units(200n), DAY, 0n);

        await expect(spender.connect(executor).spend(expected, alice.address, merchant.address, units(50n), NO_REF))
          .to.be.revertedWithCustomError(spender, "OwnerMismatch")
          .withArgs(expected, alice.address, bob.address);
        expect(await token.balanceOf(bob.address)).to.equal(units(1_000n));

        // Alice's real id still works.
        await spender.connect(executor).spend(expected + 1n, alice.address, merchant.address, units(50n), NO_REF);
        expect(await token.balanceOf(merchant.address)).to.equal(units(50n));
      });
    });

    describe("who may call", function () {
      it("only the named executor, not EXECUTOR_ROLE holders or the owner", async function () {
        const { spender, signers } = await spenderFixture();
        const { alice, bob, executor, merchant } = signers;
        await spender.connect(alice).createDelegation(bob.address, merchant.address, 0n, 10n, 0n, 0n);
        const id = 1n;

        for (const caller of [executor, alice]) {
          await expect(spender.connect(caller).spend(id, signers.alice.address, merchant.address, 1n, NO_REF))
            .to.be.revertedWithCustomError(spender, "NotExecutor")
            .withArgs(id, caller.address);
        }
        await expect(spender.connect(bob).spend(id, signers.alice.address, merchant.address, 1n, NO_REF)).to.emit(
          spender,
          "Spent",
        );
        expect(await spender.isExecutor(id, bob.address)).to.equal(true);
        expect(await spender.isExecutor(id, executor.address)).to.equal(false);
      });

      it("any EXECUTOR_ROLE holder when the delegation names no executor, following role changes", async function () {
        const { spender, signers, id } = await withDelegation({ executor: ZERO });
        const { admin, bob, executor, merchant } = signers;
        const role = await spender.EXECUTOR_ROLE();

        await expect(spender.connect(executor).spend(id, signers.alice.address, merchant.address, 1n, NO_REF)).to.emit(
          spender,
          "Spent",
        );
        await expect(spender.connect(bob).spend(id, signers.alice.address, merchant.address, 1n, NO_REF))
          .to.be.revertedWithCustomError(spender, "NotExecutor")
          .withArgs(id, bob.address);

        // Key rotation: the platform swaps executors without the holder doing anything.
        await spender.connect(admin).revokeRole(role, executor.address);
        await spender.connect(admin).grantRole(role, bob.address);
        await expect(
          spender.connect(executor).spend(id, signers.alice.address, merchant.address, 1n, NO_REF),
        ).to.be.revertedWithCustomError(spender, "NotExecutor");
        await expect(spender.connect(bob).spend(id, signers.alice.address, merchant.address, 1n, NO_REF)).to.emit(
          spender,
          "Spent",
        );
      });
    });

    describe("recipient", function () {
      it("must be the payee when one is set", async function () {
        const { spender, signers, id } = await withDelegation();
        await expect(
          spender.connect(signers.executor).spend(id, signers.alice.address, signers.bob.address, 1n, NO_REF),
        )
          .to.be.revertedWithCustomError(spender, "PayeeNotAllowed")
          .withArgs(id, signers.bob.address);
      });

      it("is the executor's choice when no payee is set", async function () {
        const { spender, token, signers, id } = await withDelegation({ payee: ZERO });
        await spender.connect(signers.executor).spend(id, signers.alice.address, signers.bob.address, 5n, NO_REF);
        await spender.connect(signers.executor).spend(id, signers.alice.address, signers.carol.address, 7n, NO_REF);
        expect(await token.balanceOf(signers.bob.address)).to.equal(5n);
        expect(await token.balanceOf(signers.carol.address)).to.equal(7n);
      });

      it("cannot be the zero address", async function () {
        const { spender, signers, id } = await withDelegation({ payee: ZERO });
        await expect(
          spender.connect(signers.executor).spend(id, signers.alice.address, ZERO, 1n, NO_REF),
        ).to.be.revertedWithCustomError(spender, "ZeroAddress");
      });
    });

    describe("limits", function () {
      it("rejects a zero amount", async function () {
        const { spender, signers, id } = await withDelegation();
        await expect(
          spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 0n, NO_REF),
        ).to.be.revertedWithCustomError(spender, "ZeroAmount");
      });

      it("enforces the per-spend limit", async function () {
        const { spender, units, signers, id } = await withDelegation();
        const s = spender.connect(signers.executor);
        await expect(s.spend(id, signers.alice.address, signers.merchant.address, units(100n) + 1n, NO_REF))
          .to.be.revertedWithCustomError(spender, "PerSpendLimitExceeded")
          .withArgs(id, units(100n) + 1n, units(100n));
        await expect(s.spend(id, signers.alice.address, signers.merchant.address, units(100n), NO_REF)).to.emit(
          spender,
          "Spent",
        );
      });

      it("treats a zero per-spend limit as no per-spend limit", async function () {
        const { spender, units, signers, id } = await withDelegation({ maxPerSpend: 0n });
        await expect(
          spender
            .connect(signers.executor)
            .spend(id, signers.alice.address, signers.merchant.address, units(200n), NO_REF),
        ).to.emit(spender, "Spent");
      });

      it("enforces the period limit across spends", async function () {
        const { spender, units, signers, id } = await withDelegation();
        const s = spender.connect(signers.executor);
        await s.spend(id, signers.alice.address, signers.merchant.address, units(100n), NO_REF);
        await s.spend(id, signers.alice.address, signers.merchant.address, units(60n), NO_REF);
        await expect(s.spend(id, signers.alice.address, signers.merchant.address, units(41n), NO_REF))
          .to.be.revertedWithCustomError(spender, "PeriodLimitExceeded")
          .withArgs(id, units(41n), units(40n));
        await s.spend(id, signers.alice.address, signers.merchant.address, units(40n), NO_REF);
      });

      it("starts a fresh window once the period has passed", async function () {
        const { spender, units, signers, id } = await withDelegation();
        const s = spender.connect(signers.executor);
        await s.spend(id, signers.alice.address, signers.merchant.address, units(100n), NO_REF);
        await s.spend(id, signers.alice.address, signers.merchant.address, units(100n), NO_REF);
        await expect(
          s.spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF),
        ).to.be.revertedWithCustomError(spender, "PeriodLimitExceeded");

        await increaseTime(DAY);
        await s.spend(id, signers.alice.address, signers.merchant.address, units(100n), NO_REF);
        expect((await spender.getDelegation(id)).spentInPeriod).to.equal(units(100n));
      });

      it("keeps windows aligned to the creation time, skipping idle periods", async function () {
        const { spender, units, signers, id } = await withDelegation();
        const s = spender.connect(signers.executor);
        const created = (await spender.getDelegation(id)).periodStart;

        // Idle for 3.5 periods, then spend: the window is the 4th one, not one starting now.
        await increaseTime((7n * DAY) / 2n);
        await s.spend(id, signers.alice.address, signers.merchant.address, units(100n), NO_REF);
        expect((await spender.getDelegation(id)).periodStart).to.equal(created + 3n * DAY);

        // Half a period later the next window opens and the limit is fresh again.
        await s.spend(id, signers.alice.address, signers.merchant.address, units(100n), NO_REF);
        await increaseTime(DAY / 2n);
        await s.spend(id, signers.alice.address, signers.merchant.address, units(100n), NO_REF);
        expect((await spender.getDelegation(id)).periodStart).to.equal(created + 4n * DAY);
      });

      it("makes the period limit a lifetime cap when the period is zero", async function () {
        const { spender, units, signers, id } = await withDelegation({ period: 0n, maxPerSpend: 0n });
        const s = spender.connect(signers.executor);
        await s.spend(id, signers.alice.address, signers.merchant.address, units(200n), NO_REF);
        await increaseTime(365n * DAY);
        await expect(
          s.spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF),
        ).to.be.revertedWithCustomError(spender, "PeriodLimitExceeded");
      });

      it("is capped by the token allowance, and a failed spend uses none of the limit", async function () {
        const { spender, spenderAddress, token, units, signers, id } = await withDelegation();
        await token.connect(signers.alice).approve(spenderAddress, units(30n));
        const s = spender.connect(signers.executor);

        await expect(s.spend(id, signers.alice.address, signers.merchant.address, units(31n), NO_REF))
          .to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance")
          .withArgs(spenderAddress, units(30n), units(31n));
        expect((await spender.getDelegation(id)).spentInPeriod).to.equal(0n);
        await s.spend(id, signers.alice.address, signers.merchant.address, units(30n), NO_REF);
      });

      it("is capped by the owner's balance", async function () {
        const { spender, token, units, signers, id } = await withDelegation();
        await token.connect(signers.alice).transfer(signers.bob.address, units(990n));
        await expect(
          spender
            .connect(signers.executor)
            .spend(id, signers.alice.address, signers.merchant.address, units(11n), NO_REF),
        ).to.be.revertedWithCustomError(token, "ERC20InsufficientBalance");
      });
    });

    describe("expiry", function () {
      it("allows spends up to and including validUntil, and none after", async function () {
        const { spender, signers, id } = await withDelegation({ expiresIn: 10n * DAY });
        const { validUntil } = await spender.getDelegation(id);
        const { networkHelpers } = await connectionPromise;

        await networkHelpers.time.setNextBlockTimestamp(validUntil);
        await expect(
          spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF),
        ).to.emit(spender, "Spent");
        await expect(
          spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF),
        )
          .to.be.revertedWithCustomError(spender, "DelegationExpired")
          .withArgs(id);
      });
    });

    describe("payment references", function () {
      it("rejects a reference already used on the same delegation", async function () {
        const { spender, signers, id } = await withDelegation();
        const ref = "0x" + "01".repeat(32);
        const s = spender.connect(signers.executor);
        expect(await spender.isPaymentRefUsed(signers.alice.address, ref)).to.equal(false);
        await s.spend(id, signers.alice.address, signers.merchant.address, 1n, ref);
        expect(await spender.isPaymentRefUsed(signers.alice.address, ref)).to.equal(true);
        await expect(s.spend(id, signers.alice.address, signers.merchant.address, 1n, ref))
          .to.be.revertedWithCustomError(spender, "PaymentRefAlreadyUsed")
          .withArgs(signers.alice.address, ref);
      });

      it("allows the zero reference any number of times", async function () {
        const { spender, signers, id } = await withDelegation();
        const s = spender.connect(signers.executor);
        await s.spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF);
        await s.spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF);
        expect(await spender.isPaymentRefUsed(signers.alice.address, NO_REF)).to.equal(false);
      });

      it("rejects a reference the owner already paid on another delegation", async function () {
        const { spender, token, signers, id } = await withDelegation();
        await spender
          .connect(signers.alice)
          .createDelegation(signers.executor.address, signers.merchant.address, 0n, 10n, 0n, 0n);
        const ref = "0x" + "02".repeat(32);
        await spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, ref);
        await expect(
          spender.connect(signers.executor).spend(2n, signers.alice.address, signers.merchant.address, 1n, ref),
        )
          .to.be.revertedWithCustomError(spender, "PaymentRefAlreadyUsed")
          .withArgs(signers.alice.address, ref);
        expect(await token.balanceOf(signers.merchant.address)).to.equal(1n);
      });

      it("lets another owner use the same reference", async function () {
        const { spender, spenderAddress, token, signers, id } = await withDelegation();
        const ref = "0x" + "04".repeat(32);
        await spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, ref);

        await token.connect(signers.admin).approve(spenderAddress, 10n);
        await spender
          .connect(signers.admin)
          .createDelegation(signers.executor.address, signers.merchant.address, 0n, 10n, 0n, 0n);
        await spender.connect(signers.executor).spend(2n, signers.admin.address, signers.merchant.address, 1n, ref);
        expect(await spender.isPaymentRefUsed(signers.admin.address, ref)).to.equal(true);
      });

      it("does not burn a reference on a spend that fails", async function () {
        const { spender, units, signers, id } = await withDelegation();
        const ref = "0x" + "03".repeat(32);
        await expect(
          spender
            .connect(signers.executor)
            .spend(id, signers.alice.address, signers.merchant.address, units(201n), ref),
        ).to.be.revertedWithCustomError(spender, "PerSpendLimitExceeded");
        expect(await spender.isPaymentRefUsed(signers.alice.address, ref)).to.equal(false);
      });
    });

    describe("token side rules", function () {
      it("fails while the token is paused", async function () {
        const { spender, token, signers, id } = await withDelegation();
        await token.connect(signers.pauser).pause();
        await expect(
          spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF),
        ).to.be.revertedWithCustomError(token, "EnforcedPause");
      });

      it("fails when the owner, the payee or the spender contract is blacklisted", async function () {
        const { spender, spenderAddress, token, signers, id } = await withDelegation();
        for (const account of [signers.alice.address, signers.merchant.address, spenderAddress]) {
          await token.connect(signers.blacklister).addToBlacklist(account);
          await expect(
            spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF),
          )
            .to.be.revertedWithCustomError(token, "AccountBlacklisted")
            .withArgs(account);
          await token.connect(signers.blacklister).removeFromBlacklist(account);
        }
      });

      it("fails when the executor is blacklisted, and works again once it is removed", async function () {
        const { spender, token, signers, id } = await withDelegation();
        await token.connect(signers.blacklister).addToBlacklist(signers.executor.address);
        await expect(
          spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF),
        )
          .to.be.revertedWithCustomError(spender, "CallerBlacklisted")
          .withArgs(signers.executor.address);
        expect(await token.balanceOf(signers.merchant.address)).to.equal(0n);

        await token.connect(signers.blacklister).removeFromBlacklist(signers.executor.address);
        await spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF);
        expect(await token.balanceOf(signers.merchant.address)).to.equal(1n);
      });
    });
  });

  describe("revokeDelegation", function () {
    it("lets the owner stop a delegation for good", async function () {
      const { spender, signers, id } = await withDelegation();
      await expect(spender.connect(signers.alice).revokeDelegation(id))
        .to.emit(spender, "DelegationRevoked")
        .withArgs(id, signers.alice.address);
      expect((await spender.getDelegation(id)).revoked).to.equal(true);
      await expect(
        spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF),
      )
        .to.be.revertedWithCustomError(spender, "DelegationIsRevoked")
        .withArgs(id);
      await expect(spender.connect(signers.alice).revokeDelegation(id)).to.be.revertedWithCustomError(
        spender,
        "DelegationIsRevoked",
      );
    });

    it("cannot be done by anyone but the owner, including the executor and the admin", async function () {
      const { spender, signers, id } = await withDelegation();
      for (const caller of [signers.executor, signers.admin, signers.bob]) {
        await expect(spender.connect(caller).revokeDelegation(id))
          .to.be.revertedWithCustomError(spender, "NotDelegationOwner")
          .withArgs(id, caller.address);
      }
    });

    it("works while paused", async function () {
      const { spender, signers, id } = await withDelegation();
      await spender.connect(signers.pauser).pause();
      await expect(spender.connect(signers.alice).revokeDelegation(id)).to.emit(spender, "DelegationRevoked");
    });

    it("reverts for an unknown delegation", async function () {
      const { spender, signers } = await spenderFixture();
      await expect(spender.connect(signers.alice).revokeDelegation(9n))
        .to.be.revertedWithCustomError(spender, "DelegationNotFound")
        .withArgs(9n);
    });
  });

  describe("pause", function () {
    it("blocks spends until unpaused", async function () {
      const { spender, signers, id } = await withDelegation();
      await spender.connect(signers.pauser).pause();
      await expect(
        spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF),
      ).to.be.revertedWithCustomError(spender, "EnforcedPause");
      await spender.connect(signers.pauser).unpause();
      await expect(
        spender.connect(signers.executor).spend(id, signers.alice.address, signers.merchant.address, 1n, NO_REF),
      ).to.emit(spender, "Spent");
    });

    it("can only be toggled by PAUSER_ROLE", async function () {
      const { spender, signers } = await spenderFixture();
      const role = await spender.PAUSER_ROLE();
      for (const caller of [signers.admin, signers.executor, signers.alice]) {
        await expect(spender.connect(caller).pause())
          .to.be.revertedWithCustomError(spender, "AccessControlUnauthorizedAccount")
          .withArgs(caller.address, role);
        await expect(spender.connect(caller).unpause())
          .to.be.revertedWithCustomError(spender, "AccessControlUnauthorizedAccount")
          .withArgs(caller.address, role);
      }
    });
  });

  describe("spendable", function () {
    it("is the smallest of the per-spend limit, what is left in the window, the allowance and the balance", async function () {
      const { spender, spenderAddress, token, units, signers, id } = await withDelegation();
      const s = spender.connect(signers.executor);

      expect(await spender.spendable(id)).to.equal(units(100n)); // per-spend limit
      await s.spend(id, signers.alice.address, signers.merchant.address, units(100n), NO_REF);
      await s.spend(id, signers.alice.address, signers.merchant.address, units(70n), NO_REF);
      expect(await spender.spendable(id)).to.equal(units(30n)); // left in the window

      await increaseTime(DAY);
      expect(await spender.spendable(id)).to.equal(units(100n)); // new window

      await token.connect(signers.alice).approve(spenderAddress, units(20n));
      expect(await spender.spendable(id)).to.equal(units(20n)); // allowance

      await token.connect(signers.alice).transfer(signers.bob.address, units(825n));
      expect(await spender.spendable(id)).to.equal(units(5n)); // balance
    });

    it("is zero when revoked, expired or paused", async function () {
      const { spender, signers, id } = await withDelegation({ expiresIn: DAY });
      await spender
        .connect(signers.alice)
        .createDelegation(signers.executor.address, signers.merchant.address, 0n, 10n, 0n, 0n);

      await spender.connect(signers.pauser).pause();
      expect(await spender.spendable(id)).to.equal(0n);
      await spender.connect(signers.pauser).unpause();

      await spender.connect(signers.alice).revokeDelegation(2n);
      expect(await spender.spendable(2n)).to.equal(0n);

      expect(await spender.spendable(id)).to.not.equal(0n);
      await increaseTime(DAY + 1n);
      expect(await spender.spendable(id)).to.equal(0n);
    });
  });

  describe("upgrades", function () {
    it("can only be upgraded by UPGRADER_ROLE", async function () {
      const { ethers, spender, signers } = await spenderFixture();
      const impl = await (await ethers.getContractFactory("LKRCSpender")).deploy();
      const implAddress = await impl.getAddress();
      const role = await spender.UPGRADER_ROLE();

      for (const caller of [signers.admin, signers.executor, signers.alice]) {
        await expect(spender.connect(caller).upgradeToAndCall(implAddress, "0x"))
          .to.be.revertedWithCustomError(spender, "AccessControlUnauthorizedAccount")
          .withArgs(caller.address, role);
      }
      await expect(spender.connect(signers.upgrader).upgradeToAndCall(implAddress, "0x"))
        .to.emit(spender, "Upgraded")
        .withArgs(implAddress);
    });

    it("keeps delegations and spent amounts across an upgrade", async function () {
      const { ethers, spender, units, signers, id } = await withDelegation();
      await spender
        .connect(signers.executor)
        .spend(id, signers.alice.address, signers.merchant.address, units(50n), NO_REF);
      const impl = await (await ethers.getContractFactory("LKRCSpender")).deploy();
      await spender.connect(signers.upgrader).upgradeToAndCall(await impl.getAddress(), "0x");

      const d = await spender.getDelegation(id);
      expect(d.owner).to.equal(signers.alice.address);
      expect(d.spentInPeriod).to.equal(units(50n));
      expect(await spender.nextDelegationId()).to.equal(2n);
    });

    it("passes the upgrades plugin's implementation checks", async function () {
      const { ethers, upgradesApi } = await spenderFixture();
      await upgradesApi.validateImplementation(await ethers.getContractFactory("LKRCSpender"), { kind: "uups" });
    });
  });
});
