import { expect } from "chai";
import { fixture, INITIAL_SUPPLY, units } from "./helpers/fixture.js";
import type { LKRCV2 } from "../types/ethers-contracts/index.js";

describe("LKRCV2 transfer whitelist", function () {
  /** Upgrades the V1 fixture to LKRCV2, gives carol WHITELISTER_ROLE and whitelists admin and alice. */
  async function upgradedFixture() {
    const base = await fixture();
    const { ethers, upgradesApi, proxyAddress, signers } = base;
    const LKRCV2 = await ethers.getContractFactory("LKRCV2", signers.upgrader);
    const token = (await upgradesApi.upgradeProxy(proxyAddress, LKRCV2, {
      kind: "uups",
      call: { fn: "initializeV2", args: [signers.carol.address, [signers.admin.address, signers.alice.address]] },
    })) as unknown as LKRCV2;
    return { ...base, token, asWhitelister: token.connect(signers.carol) };
  }

  describe("upgrade", function () {
    it("keeps V1 state and sets up the whitelist in the same call", async function () {
      const { token, signers } = await upgradedFixture();
      const { admin, alice, bob, carol, minter } = signers;

      expect(await token.version()).to.equal("2");
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY));
      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n));
      expect(await token.hasRole(await token.MINTER_ROLE(), minter.address)).to.equal(true);
      expect(await token.hasRole(await token.WHITELISTER_ROLE(), carol.address)).to.equal(true);
      expect(await token.isWhitelisted(admin.address)).to.equal(true);
      expect(await token.isWhitelisted(alice.address)).to.equal(true);
      expect(await token.isWhitelisted(bob.address)).to.equal(false);
    });

    it("passes the storage layout check against V1", async function () {
      const { ethers, upgradesApi, proxyAddress } = await fixture();
      await upgradesApi.validateUpgrade(proxyAddress, await ethers.getContractFactory("LKRCV2"), { kind: "uups" });
    });

    it("runs initializeV2 only once, and only from UPGRADER_ROLE", async function () {
      const { ethers, upgradesApi, proxyAddress, signers } = await fixture();
      const LKRCV2 = await ethers.getContractFactory("LKRCV2", signers.upgrader);
      const token = (await upgradesApi.upgradeProxy(proxyAddress, LKRCV2, { kind: "uups" })) as unknown as LKRCV2;

      await expect(token.connect(signers.admin).initializeV2(signers.carol.address, []))
        .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
        .withArgs(signers.admin.address, await token.UPGRADER_ROLE());
      await expect(token.connect(signers.upgrader).initializeV2(ethers.ZeroAddress, [])).to.be.revertedWithCustomError(
        token,
        "ZeroAddress",
      );

      await token.connect(signers.upgrader).initializeV2(signers.carol.address, []);
      await expect(
        token.connect(signers.upgrader).initializeV2(signers.carol.address, []),
      ).to.be.revertedWithCustomError(token, "InvalidInitialization");
    });

    it("locks the implementation against direct initialization", async function () {
      const { ethers, signers } = await fixture();
      const impl = await (await ethers.getContractFactory("LKRCV2")).deploy();
      await expect(impl.initializeV2(signers.alice.address, [])).to.be.revertedWithCustomError(
        impl,
        "InvalidInitialization",
      );
    });
  });

  describe("transfers", function () {
    it("go through when both sides are whitelisted", async function () {
      const { token, signers } = await upgradedFixture();
      const { admin, alice } = signers;

      const before = await token.balanceOf(admin.address);

      await token.connect(alice).transfer(admin.address, 5n);
      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n) - 5n);
      expect(await token.balanceOf(admin.address)).to.equal(before + 5n);
    });

    it("revert when the recipient is not whitelisted", async function () {
      const { token, signers } = await upgradedFixture();
      const { alice, bob } = signers;

      await expect(token.connect(alice).transfer(bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(bob.address);
    });

    it("revert when the sender is not whitelisted", async function () {
      const { token, signers, asWhitelister } = await upgradedFixture();
      const { alice, bob } = signers;
      await asWhitelister.addToWhitelist(bob.address);
      await token.connect(alice).transfer(bob.address, 10n);
      await asWhitelister.removeFromWhitelist(bob.address);

      await expect(token.connect(bob).transfer(alice.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(bob.address);
    });

    it("apply to transferFrom on from and to, not on the spender", async function () {
      const { token, signers } = await upgradedFixture();
      const { admin, alice, bob } = signers;
      await token.connect(alice).approve(bob.address, 10n);

      // bob (not whitelisted) can move alice's tokens to admin: both ends are whitelisted.
      await token.connect(bob).transferFrom(alice.address, admin.address, 4n);
      expect(await token.allowance(alice.address, bob.address)).to.equal(6n);

      await expect(token.connect(bob).transferFrom(alice.address, bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(bob.address);
      expect(await token.allowance(alice.address, bob.address)).to.equal(6n);
    });

    it("still enforce the blacklist for whitelisted accounts", async function () {
      const { token, signers } = await upgradedFixture();
      const { admin, alice, blacklister } = signers;
      await token.connect(blacklister).addToBlacklist(admin.address);

      await expect(token.connect(alice).transfer(admin.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(admin.address);
    });

    it("still stop while paused", async function () {
      const { token, signers } = await upgradedFixture();
      await token.connect(signers.pauser).pause();

      await expect(token.connect(signers.alice).transfer(signers.admin.address, 1n)).to.be.revertedWithCustomError(
        token,
        "EnforcedPause",
      );
    });

    it("do not limit mints, burns or destroyBlackFunds", async function () {
      const { token, signers } = await upgradedFixture();
      const { bob, minter, blacklister } = signers;

      await token.connect(minter).mint(bob.address, 7n);
      await token.connect(minter).mint(minter.address, 3n);
      await token.connect(minter).burn(3n);
      await token.connect(blacklister).addToBlacklist(bob.address);
      await expect(token.connect(blacklister).destroyBlackFunds(bob.address))
        .to.emit(token, "DestroyedBlackFunds")
        .withArgs(bob.address, 7n);
    });
  });

  describe("whitelist management", function () {
    it("adds and removes single accounts with events", async function () {
      const { token, signers, asWhitelister } = await upgradedFixture();
      const { bob } = signers;

      await expect(asWhitelister.addToWhitelist(bob.address)).to.emit(token, "AddedToWhitelist").withArgs(bob.address);
      await expect(asWhitelister.addToWhitelist(bob.address))
        .to.be.revertedWithCustomError(token, "AccountAlreadyWhitelisted")
        .withArgs(bob.address);
      await expect(asWhitelister.removeFromWhitelist(bob.address))
        .to.emit(token, "RemovedFromWhitelist")
        .withArgs(bob.address);
      await expect(asWhitelister.removeFromWhitelist(bob.address))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(bob.address);
    });

    it("adds and removes arrays of accounts, skipping ones already in that state", async function () {
      const { token, signers, asWhitelister } = await upgradedFixture();
      const { alice, bob, pauser } = signers;

      const add = asWhitelister.addToWhitelistBatch([alice.address, bob.address, pauser.address]);
      await expect(add).to.emit(token, "AddedToWhitelist").withArgs(bob.address);
      await expect(add).to.emit(token, "AddedToWhitelist").withArgs(pauser.address);
      expect(await token.isWhitelisted(bob.address)).to.equal(true);
      expect(await token.isWhitelisted(pauser.address)).to.equal(true);

      await asWhitelister.removeFromWhitelistBatch([bob.address, pauser.address, signers.minter.address]);
      expect(await token.isWhitelisted(bob.address)).to.equal(false);
      expect(await token.isWhitelisted(pauser.address)).to.equal(false);
      expect(await token.isWhitelisted(alice.address)).to.equal(true);
    });

    it("is restricted to WHITELISTER_ROLE, including for the admin", async function () {
      const { token, signers } = await upgradedFixture();
      const { admin, bob } = signers;
      const role = await token.WHITELISTER_ROLE();
      const asAdmin = token.connect(admin);

      for (const call of [
        asAdmin.addToWhitelist(bob.address),
        asAdmin.removeFromWhitelist(bob.address),
        asAdmin.addToWhitelistBatch([bob.address]),
        asAdmin.removeFromWhitelistBatch([bob.address]),
      ]) {
        await expect(call)
          .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
          .withArgs(admin.address, role);
      }

      await asAdmin.grantRole(role, admin.address);
      await asAdmin.addToWhitelist(bob.address);
      expect(await token.isWhitelisted(bob.address)).to.equal(true);
    });

    it("keeps working while paused", async function () {
      const { token, signers, asWhitelister } = await upgradedFixture();
      await token.connect(signers.pauser).pause();

      await asWhitelister.addToWhitelistBatch([signers.bob.address]);
      expect(await token.isWhitelisted(signers.bob.address)).to.equal(true);
    });
  });
});
