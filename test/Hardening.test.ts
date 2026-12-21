import { expect } from "chai";
import { ADMIN_DELAY, connectionPromise, fixture } from "./helpers/fixture.js";
import { spenderFixture } from "./helpers/spenderFixture.js";
import type { LKRCV2Mock } from "../types/ethers-contracts/index.js";

const ZERO = "0x0000000000000000000000000000000000000000";
const DAY = 24n * 60n * 60n;
const ref = (byte: string) => "0x" + byte.repeat(32);

describe("LKRC zero value transfers", function () {
  it("refuses a zero transferFrom by anyone but the sender, with or without an allowance", async function () {
    const { token, units, signers } = await fixture();
    const { alice, bob, carol, outsider } = signers;

    // No allowance is needed for zero, so without the rule anyone could write this event.
    for (const caller of [outsider, carol]) {
      await expect(token.connect(caller).transferFrom(alice.address, bob.address, 0n))
        .to.be.revertedWithCustomError(token, "ZeroValueTransferByThirdParty")
        .withArgs(caller.address, alice.address);
    }
    await token.connect(alice).approve(carol.address, units(10n));
    await expect(token.connect(carol).transferFrom(alice.address, bob.address, 0n))
      .to.be.revertedWithCustomError(token, "ZeroValueTransferByThirdParty")
      .withArgs(carol.address, alice.address);

    // A real amount still goes through.
    await token.connect(carol).transferFrom(alice.address, bob.address, 1n);
    expect(await token.balanceOf(bob.address)).to.equal(1n);
  });

  it("still lets a holder send zero themselves", async function () {
    const { token, signers } = await fixture();
    const { alice, bob } = signers;
    await expect(token.connect(alice).transfer(bob.address, 0n))
      .to.emit(token, "Transfer")
      .withArgs(alice.address, bob.address, 0n);
    await expect(token.connect(alice).transferFrom(alice.address, bob.address, 0n))
      .to.emit(token, "Transfer")
      .withArgs(alice.address, bob.address, 0n);
  });
});

describe("LKRC zero value authorizations", function () {
  it("refuses a relayed authorization for zero, and accepts it from the holder", async function () {
    const { ethers, token, proxyAddress, signers } = await fixture();
    const { alice, bob, carol } = signers;
    const { networkHelpers } = await connectionPromise;
    const { chainId } = await ethers.provider.getNetwork();
    const domain = { name: await token.name(), version: "1", chainId, verifyingContract: proxyAddress };
    const types = {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    };
    const message = {
      from: alice.address,
      to: bob.address,
      value: 0n,
      validAfter: 0n,
      validBefore: BigInt(await networkHelpers.time.latest()) + 3600n,
      nonce: ref("e1"),
    };
    const signature = await alice.signTypedData(domain, types, message);
    const send = (caller: typeof alice) =>
      token
        .connect(caller)
        ["transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)"](
          message.from,
          message.to,
          message.value,
          message.validAfter,
          message.validBefore,
          message.nonce,
          signature,
        );

    await expect(send(carol))
      .to.be.revertedWithCustomError(token, "ZeroValueTransferByThirdParty")
      .withArgs(carol.address, alice.address);
    // Rolled back with its nonce, so the holder can still submit it.
    expect(await token.authorizationState(alice.address, message.nonce)).to.equal(false);
    await expect(send(alice)).to.emit(token, "Transfer").withArgs(alice.address, bob.address, 0n);
  });
});

describe("LKRC admin delay", function () {
  it("changes the handover delay only after a wait, and lets the admin take the change back", async function () {
    const { token, signers } = await fixture();
    const { admin, alice } = signers;
    const { networkHelpers } = await connectionPromise;
    const shorter = ADMIN_DELAY / 2n;

    await expect(token.connect(alice).changeDefaultAdminDelay(shorter)).to.be.revertedWithCustomError(
      token,
      "AccessControlUnauthorizedAccount",
    );
    await token.connect(admin).changeDefaultAdminDelay(shorter);
    // Not yet: shortening waits out the difference.
    expect(await token.defaultAdminDelay()).to.equal(ADMIN_DELAY);
    await token.connect(admin).rollbackDefaultAdminDelay();
    await networkHelpers.time.increase(ADMIN_DELAY);
    expect(await token.defaultAdminDelay()).to.equal(ADMIN_DELAY);

    await token.connect(admin).changeDefaultAdminDelay(shorter);
    await networkHelpers.time.increase(ADMIN_DELAY - shorter + 1n);
    expect(await token.defaultAdminDelay()).to.equal(shorter);
  });
});

describe("LKRCSpender admin and upgrader rules", function () {
  it("keeps UPGRADER_ROLE out of the admin's reach", async function () {
    const { spender, signers } = await spenderFixture();
    const { admin, upgrader, carol } = signers;
    const role = await spender.UPGRADER_ROLE();
    expect(await spender.getRoleAdmin(role)).to.equal(role);

    for (const tx of [
      spender.connect(admin).grantRole(role, admin.address),
      spender.connect(admin).revokeRole(role, upgrader.address),
    ]) {
      await expect(tx)
        .to.be.revertedWithCustomError(spender, "AccessControlUnauthorizedAccount")
        .withArgs(admin.address, role);
    }
    await spender.connect(upgrader).grantRole(role, carol.address);
    expect(await spender.hasRole(role, carol.address)).to.equal(true);
  });

  it("hands the admin role over in two steps, after the delay", async function () {
    const { spender, signers } = await spenderFixture();
    const { admin, carol } = signers;
    const { networkHelpers } = await connectionPromise;
    expect(await spender.defaultAdmin()).to.equal(admin.address);
    expect(await spender.defaultAdminDelay()).to.equal(ADMIN_DELAY);

    await expect(
      spender.connect(admin).grantRole(await spender.DEFAULT_ADMIN_ROLE(), carol.address),
    ).to.be.revertedWithCustomError(spender, "AccessControlEnforcedDefaultAdminRules");

    await spender.connect(admin).beginDefaultAdminTransfer(carol.address);
    await expect(spender.connect(carol).acceptDefaultAdminTransfer()).to.be.revertedWithCustomError(
      spender,
      "AccessControlEnforcedDefaultAdminDelay",
    );
    await networkHelpers.time.increase(ADMIN_DELAY + 1n);
    await spender.connect(carol).acceptDefaultAdminTransfer();
    expect(await spender.defaultAdmin()).to.equal(carol.address);
  });
});

describe("LKRCSpender executor limit", function () {
  /** Two holders with a generous platform managed delegation each, and a cap of 100 a day. */
  async function capped() {
    const f = await spenderFixture();
    const { spender, token, units, signers } = f;
    const { admin, alice, bob } = signers;
    await token.connect(admin).transfer(bob.address, units(1_000n));
    await token.connect(bob).approve(f.spenderAddress, units(500n));
    await spender.connect(alice).createDelegation(ZERO, ZERO, 0n, units(400n), DAY, 0n);
    await spender.connect(bob).createDelegation(ZERO, ZERO, 0n, units(400n), DAY, 0n);
    await spender.connect(admin).setExecutorLimit(units(100n), DAY);
    return f;
  }

  it("starts as set at initialization, and only the admin can change it", async function () {
    const { ethers, upgradesApi, spender, proxyAddress, units, signers } = await spenderFixture();
    const { admin, executor } = signers;
    expect(await spender.executorLimit()).to.deep.equal([0n, 0n, ethers.MaxUint256]);

    const Spender = await ethers.getContractFactory("LKRCSpender");
    const a = admin.address;
    const other = await upgradesApi.deployProxy(Spender, [proxyAddress, a, a, a, 0n, units(50n), DAY], {
      kind: "uups",
    });
    expect(await other.getFunction("executorLimit")()).to.deep.equal([units(50n), DAY, units(50n)]);

    // A cap without a window is refused at initialization too.
    await expect(
      upgradesApi.deployProxy(Spender, [proxyAddress, a, a, a, 0n, units(50n), 0n], { kind: "uups" }),
    ).to.be.revertedWithCustomError(Spender, "InvalidLimits");

    await expect(spender.connect(executor).setExecutorLimit(units(1n), DAY))
      .to.be.revertedWithCustomError(spender, "AccessControlUnauthorizedAccount")
      .withArgs(executor.address, ethers.ZeroHash);
    await expect(spender.connect(admin).setExecutorLimit(units(1n), DAY))
      .to.emit(spender, "ExecutorLimitUpdated")
      .withArgs(units(1n), DAY);
    // A cap needs a window, and a window needs a cap.
    for (const [limit, period] of [
      [units(1n), 0n],
      [0n, DAY],
    ] as const) {
      await expect(spender.connect(admin).setExecutorLimit(limit, period)).to.be.revertedWithCustomError(
        spender,
        "InvalidLimits",
      );
    }
  });

  it("bounds what EXECUTOR_ROLE holders move across all holders in one window", async function () {
    const { spender, token, units, signers } = await capped();
    const { alice, bob, executor, merchant } = signers;
    const { networkHelpers } = await connectionPromise;

    await spender.connect(executor).spend(1n, alice.address, merchant.address, units(60n), ref("01"));
    expect((await spender.executorLimit()).available).to.equal(units(40n));
    expect(await spender.spendable(2n)).to.equal(units(40n));

    // Each delegation allows far more, but together they are held to the cap.
    await expect(spender.connect(executor).spend(2n, bob.address, merchant.address, units(41n), ref("02")))
      .to.be.revertedWithCustomError(spender, "ExecutorLimitExceeded")
      .withArgs(units(41n), units(40n));
    await spender.connect(executor).spend(2n, bob.address, merchant.address, units(40n), ref("02"));
    await expect(spender.connect(executor).spend(1n, alice.address, merchant.address, 1n, ref("03")))
      .to.be.revertedWithCustomError(spender, "ExecutorLimitExceeded")
      .withArgs(1n, 0n);
    expect(await spender.spendable(1n)).to.equal(0n);
    expect(await token.balanceOf(merchant.address)).to.equal(units(100n));

    // A new window gives the cap back.
    await networkHelpers.time.increase(DAY);
    expect((await spender.executorLimit()).available).to.equal(units(100n));
    await spender.connect(executor).spend(1n, alice.address, merchant.address, units(100n), ref("04"));
    expect(await token.balanceOf(merchant.address)).to.equal(units(200n));
  });

  it("does not count a failed spend or a delegation with its own executor", async function () {
    const { spender, token, units, signers } = await capped();
    const { alice, bob, executor, merchant } = signers;

    // Above bob's allowance of 500: the token refuses, and nothing is counted.
    await spender.connect(bob).createDelegation(ZERO, ZERO, 0n, units(10_000n), 0n, 0n);
    await spender.connect(signers.admin).setExecutorLimit(units(1_000n), DAY);
    await expect(
      spender.connect(executor).spend(3n, bob.address, merchant.address, units(600n), ref("05")),
    ).to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance");
    expect((await spender.executorLimit()).available).to.equal(units(1_000n));

    // A delegation that names its executor is that holder's own arrangement.
    await spender.connect(signers.admin).setExecutorLimit(units(10n), DAY);
    await spender.connect(alice).createDelegation(bob.address, ZERO, 0n, units(400n), DAY, 0n);
    await spender.connect(bob).spend(4n, alice.address, merchant.address, units(200n), ref("06"));
    expect((await spender.executorLimit()).available).to.equal(units(10n));
    expect(await token.balanceOf(merchant.address)).to.equal(units(200n));
  });

  it("starts a fresh window whenever it is set, also after spends", async function () {
    const { spender, units, signers } = await capped();
    const { admin, alice, executor, merchant } = signers;

    await spender.connect(executor).spend(1n, alice.address, merchant.address, units(80n), ref("08"));
    // Lowered below what was already spent: the new limit counts from now.
    await spender.connect(admin).setExecutorLimit(units(30n), DAY);
    expect((await spender.executorLimit()).available).to.equal(units(30n));
    await spender.connect(executor).spend(1n, alice.address, merchant.address, units(30n), ref("09"));
    expect((await spender.executorLimit()).available).to.equal(0n);
    await expect(spender.connect(executor).spend(1n, alice.address, merchant.address, 1n, ref("0a")))
      .to.be.revertedWithCustomError(spender, "ExecutorLimitExceeded")
      .withArgs(1n, 0n);
  });

  it("can be lowered at once and removed by the admin", async function () {
    const { spender, units, signers } = await capped();
    const { admin, alice, executor, merchant } = signers;

    await spender.connect(admin).setExecutorLimit(units(5n), DAY);
    await expect(spender.connect(executor).spend(1n, alice.address, merchant.address, units(6n), ref("07")))
      .to.be.revertedWithCustomError(spender, "ExecutorLimitExceeded")
      .withArgs(units(6n), units(5n));

    await spender.connect(admin).setExecutorLimit(0n, 0n);
    await spender.connect(executor).spend(1n, alice.address, merchant.address, units(300n), ref("07"));
  });
});

describe("LKRCSpender payment proof", function () {
  it("tells a real payment of an order from a reference that was merely used up", async function () {
    const { spender, units, signers } = await spenderFixture();
    const { alice, executor, merchant } = signers;
    const order = ref("c1");
    await spender.connect(alice).createDelegation(ZERO, ZERO, 0n, units(100n), 0n, 0n);
    await spender.connect(alice).createDelegation(alice.address, ZERO, 0n, units(100n), 0n, 0n);

    // The holder uses the order's reference up with 1 wei to themselves.
    await spender.connect(alice).spend(2n, alice.address, alice.address, 1n, order);
    expect(await spender.isPaymentRefUsed(alice.address, order)).to.equal(true);
    expect(await spender.isPaymentRefPaid(alice.address, order, merchant.address, units(50n))).to.equal(false);
    await expect(
      spender.connect(executor).spend(1n, alice.address, merchant.address, units(50n), order),
    ).to.be.revertedWithCustomError(spender, "PaymentRefAlreadyUsed");

    // A real payment is confirmed only for its own recipient and amount.
    const paid = ref("c2");
    await spender.connect(executor).spend(1n, alice.address, merchant.address, units(50n), paid);
    expect(await spender.isPaymentRefPaid(alice.address, paid, merchant.address, units(50n))).to.equal(true);
    expect(await spender.isPaymentRefPaid(alice.address, paid, merchant.address, units(49n))).to.equal(false);
    expect(await spender.isPaymentRefPaid(alice.address, paid, alice.address, units(50n))).to.equal(false);
    expect(await spender.isPaymentRefPaid(merchant.address, paid, merchant.address, units(50n))).to.equal(false);
    // An unused or zero reference proves nothing.
    expect(await spender.isPaymentRefPaid(alice.address, ref("c3"), merchant.address, units(50n))).to.equal(false);
    expect(await spender.isPaymentRefPaid(alice.address, ref("00"), merchant.address, units(50n))).to.equal(false);
  });
});

describe("LKRCTimelock", function () {
  it("makes an upgrade wait out the delay, and lets a proposer cancel it", async function () {
    const { ethers, upgradesApi, token, proxyAddress, signers } = await fixture();
    const { admin, upgrader, carol, alice } = signers;
    const { networkHelpers } = await connectionPromise;
    const role = await token.UPGRADER_ROLE();

    // carol stands in for the Safe: she proposes, cancels and executes.
    const Timelock = await ethers.getContractFactory("LKRCTimelock");
    const timelock = await Timelock.deploy(DAY, [carol.address], [carol.address]);
    const timelockAddress = await timelock.getAddress();
    expect(await timelock.getMinDelay()).to.equal(DAY);
    // Nobody administers the timelock but itself.
    expect(await timelock.hasRole(await timelock.DEFAULT_ADMIN_ROLE(), admin.address)).to.equal(false);

    await token.connect(upgrader).grantRole(role, timelockAddress);
    await token.connect(upgrader).renounceRole(role, upgrader.address);

    const V2 = await ethers.getContractFactory("LKRCV2Mock");
    const implementation = (await upgradesApi.prepareUpgrade(proxyAddress, V2, { kind: "uups" })) as string;
    const data = token.interface.encodeFunctionData("upgradeToAndCall", [implementation, "0x"]);
    const op = [proxyAddress, 0n, data, ethers.ZeroHash, ethers.id("upgrade-1")] as const;

    // Nobody can upgrade directly any more, the Safe and the admin included.
    for (const caller of [carol, admin, upgrader]) {
      await expect(token.connect(caller).upgradeToAndCall(implementation, "0x")).to.be.revertedWithCustomError(
        token,
        "AccessControlUnauthorizedAccount",
      );
    }
    await expect(timelock.connect(alice).schedule(...op, DAY)).to.be.revertedWithCustomError(
      timelock,
      "AccessControlUnauthorizedAccount",
    );
    // A shorter wait than the minimum is refused.
    await expect(timelock.connect(carol).schedule(...op, DAY - 1n)).to.be.revertedWithCustomError(
      timelock,
      "TimelockInsufficientDelay",
    );

    await timelock.connect(carol).schedule(...op, DAY);
    await expect(timelock.connect(carol).execute(...op)).to.be.revertedWithCustomError(
      timelock,
      "TimelockUnexpectedOperationState",
    );

    // Cancelled in time: it can never be executed.
    await timelock.connect(carol).cancel(await timelock.hashOperation(...op));
    await networkHelpers.time.increase(DAY);
    await expect(timelock.connect(carol).execute(...op)).to.be.revertedWithCustomError(
      timelock,
      "TimelockUnexpectedOperationState",
    );

    // Proposed again and left alone: it goes through after the delay.
    await timelock.connect(carol).schedule(...op, DAY);
    await networkHelpers.time.increase(DAY);
    await timelock.connect(carol).execute(...op);
    const upgraded = (await ethers.getContractAt("LKRCV2Mock", proxyAddress)) as unknown as LKRCV2Mock;
    expect(await upgraded.version()).to.equal("2");
  });
});
