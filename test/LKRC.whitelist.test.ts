import { expect } from "chai";
import { units, whitelistOnly } from "./helpers/fixture.js";

describe("LKRC transfer whitelist", function () {
  /** The fixture with only admin and alice whitelisted. */
  async function whitelistFixture() {
    return whitelistOnly((s) => [s.admin, s.alice]);
  }

  it("starts on, with only the accounts the whitelister added", async function () {
    const { token, signers } = await whitelistFixture();
    const { admin, alice, bob, whitelister } = signers;

    expect(await token.isWhitelistEnabled()).to.equal(true);
    expect(await token.hasRole(await token.WHITELISTER_ROLE(), whitelister.address)).to.equal(true);
    expect(await token.isWhitelisted(admin.address)).to.equal(true);
    expect(await token.isWhitelisted(alice.address)).to.equal(true);
    expect(await token.isWhitelisted(bob.address)).to.equal(false);
  });

  describe("transfers", function () {
    it("go through when both sides are whitelisted", async function () {
      const { token, signers } = await whitelistFixture();
      const { admin, alice } = signers;

      const before = await token.balanceOf(admin.address);

      await token.connect(alice).transfer(admin.address, 5n);
      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n) - 5n);
      expect(await token.balanceOf(admin.address)).to.equal(before + 5n);
    });

    it("revert when the recipient is not whitelisted", async function () {
      const { token, signers } = await whitelistFixture();
      const { alice, bob } = signers;

      await expect(token.connect(alice).transfer(bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(bob.address);
    });

    it("revert when the sender is not whitelisted", async function () {
      const { token, signers, asWhitelister } = await whitelistFixture();
      const { alice, bob } = signers;
      await asWhitelister.addToWhitelist(bob.address);
      await token.connect(alice).transfer(bob.address, 10n);
      await asWhitelister.removeFromWhitelist(bob.address);

      await expect(token.connect(bob).transfer(alice.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(bob.address);
    });

    it("apply to transferFrom on from and to, not on the spender", async function () {
      const { token, signers } = await whitelistFixture();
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
      const { token, signers } = await whitelistFixture();
      const { admin, alice, blacklister } = signers;
      await token.connect(blacklister).addToBlacklist(admin.address);

      await expect(token.connect(alice).transfer(admin.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(admin.address);
    });

    it("still stop while paused", async function () {
      const { token, signers } = await whitelistFixture();
      await token.connect(signers.pauser).pause();

      await expect(token.connect(signers.alice).transfer(signers.admin.address, 1n)).to.be.revertedWithCustomError(
        token,
        "EnforcedPause",
      );
    });

    it("block a mint to an account that is not whitelisted", async function () {
      const { token, asWhitelister, signers } = await whitelistFixture();
      const { bob, minter } = signers;

      await expect(token.connect(minter).mint(bob.address, 7n))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(bob.address);
      // A refused mint does not use up the minter's allowance.
      const allowance = await token.minterAllowance(minter.address);

      await asWhitelister.addToWhitelist(bob.address);
      await token.connect(minter).mint(bob.address, 7n);
      expect(await token.balanceOf(bob.address)).to.equal(7n);
      expect(await token.minterAllowance(minter.address)).to.equal(allowance - 7n);
    });

    it("do not need the minter itself to be whitelisted", async function () {
      const { token, signers } = await whitelistFixture();
      const { alice, minter } = signers;
      expect(await token.isWhitelisted(minter.address)).to.equal(false);
      await token.connect(minter).mint(alice.address, 5n);
    });

    it("do not limit burns or destroyBlackFunds", async function () {
      const { token, asWhitelister, signers } = await whitelistFixture();
      const { bob, minter, blacklister } = signers;

      // Mint while listed, then take both accounts off the list again.
      await asWhitelister.addToWhitelistBatch([bob.address, minter.address]);
      await token.connect(minter).mint(bob.address, 7n);
      await token.connect(minter).mint(minter.address, 3n);
      await asWhitelister.removeFromWhitelistBatch([bob.address, minter.address]);
      await token.connect(minter).burn(3n);
      await token.connect(blacklister).addToBlacklist(bob.address);
      await expect(token.connect(blacklister).destroyBlackFunds(bob.address))
        .to.emit(token, "DestroyedBlackFunds")
        .withArgs(bob.address, 7n);
    });
  });

  describe("whitelist management", function () {
    it("adds and removes single accounts with events", async function () {
      const { token, signers, asWhitelister } = await whitelistFixture();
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
      const { token, signers, asWhitelister } = await whitelistFixture();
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
      const { token, signers } = await whitelistFixture();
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
      const { token, signers, asWhitelister } = await whitelistFixture();
      await token.connect(signers.pauser).pause();

      await asWhitelister.addToWhitelistBatch([signers.bob.address]);
      expect(await token.isWhitelisted(signers.bob.address)).to.equal(true);
    });
  });
});
