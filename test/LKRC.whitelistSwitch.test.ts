import { expect } from "chai";
import { fixture, units } from "./helpers/fixture.js";
import type { LKRC } from "../types/ethers-contracts/index.js";

describe("LKRC whitelist switch", function () {
  /** The fixture: everyone but `outsider` is whitelisted. */
  async function switchFixture() {
    return fixture();
  }

  it("starts on", async function () {
    const { token, signers } = await switchFixture();
    const { alice, bob, outsider } = signers;

    expect(await token.isWhitelistEnabled()).to.equal(true);
    await token.connect(alice).transfer(bob.address, units(1n));
    await expect(token.connect(alice).transfer(outsider.address, units(1n)))
      .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
      .withArgs(outsider.address);
  });

  it("only DEFAULT_ADMIN_ROLE can switch it", async function () {
    const { token, signers } = await switchFixture();
    const adminRole = await token.DEFAULT_ADMIN_ROLE();

    for (const caller of [signers.whitelister, signers.upgrader, signers.minter, signers.pauser, signers.alice]) {
      await expect(token.connect(caller).setWhitelistEnabled(false))
        .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
        .withArgs(caller.address, adminRole);
    }
    expect(await token.isWhitelistEnabled()).to.equal(true);
  });

  it("lets anyone transfer while off, and restores the same list when back on", async function () {
    const { token, signers } = await switchFixture();
    const { admin, alice, outsider } = signers;

    await expect(token.connect(admin).setWhitelistEnabled(false))
      .to.emit(token, "WhitelistEnabledUpdated")
      .withArgs(false);
    expect(await token.isWhitelistEnabled()).to.equal(false);

    // Neither side whitelisted: outsider is not, and alice -> outsider -> alice both work.
    await token.connect(alice).transfer(outsider.address, units(5n));
    expect(await token.balanceOf(outsider.address)).to.equal(units(5n));
    await token.connect(outsider).approve(alice.address, units(2n));
    await token.connect(alice).transferFrom(outsider.address, alice.address, units(2n));

    // The list is untouched by the switch.
    expect(await token.isWhitelisted(alice.address)).to.equal(true);
    expect(await token.isWhitelisted(outsider.address)).to.equal(false);

    await expect(token.connect(admin).setWhitelistEnabled(true))
      .to.emit(token, "WhitelistEnabledUpdated")
      .withArgs(true);
    await expect(token.connect(outsider).transfer(alice.address, units(1n)))
      .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
      .withArgs(outsider.address);
  });

  it("keeps the whitelist editable while off", async function () {
    const { token, signers } = await switchFixture();
    const { admin, alice, outsider } = signers;

    await token.connect(admin).setWhitelistEnabled(false);
    await token.connect(signers.whitelister).addToWhitelist(outsider.address);
    await token.connect(admin).setWhitelistEnabled(true);

    await token.connect(alice).transfer(outsider.address, units(1n));
  });

  it("refuses a switch to the state it is already in", async function () {
    const { token, signers } = await switchFixture();
    const { admin } = signers;

    await expect(token.connect(admin).setWhitelistEnabled(true))
      .to.be.revertedWithCustomError(token, "WhitelistEnabledUnchanged")
      .withArgs(true);
    await token.connect(admin).setWhitelistEnabled(false);
    await expect(token.connect(admin).setWhitelistEnabled(false))
      .to.be.revertedWithCustomError(token, "WhitelistEnabledUnchanged")
      .withArgs(false);
  });

  it("still applies the pause and the blacklist while off", async function () {
    const { token, signers } = await switchFixture();
    const { admin, alice, outsider, pauser, blacklister } = signers;
    await token.connect(admin).setWhitelistEnabled(false);

    await token.connect(blacklister).addToBlacklist(outsider.address);
    await expect(token.connect(alice).transfer(outsider.address, units(1n)))
      .to.be.revertedWithCustomError(token, "AccountBlacklisted")
      .withArgs(outsider.address);
    await token.connect(blacklister).removeFromBlacklist(outsider.address);

    await token.connect(pauser).pause();
    await expect(token.connect(alice).transfer(outsider.address, units(1n))).to.be.revertedWithCustomError(
      token,
      "EnforcedPause",
    );
  });

  it("applies to the recipient of a mint only while it is on", async function () {
    const { token, signers } = await switchFixture();
    const { admin, minter, outsider } = signers;

    await expect(token.connect(minter).mint(outsider.address, units(3n)))
      .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
      .withArgs(outsider.address);
    await token.connect(admin).setWhitelistEnabled(false);
    await token.connect(minter).mint(outsider.address, units(3n));
    expect(await token.balanceOf(outsider.address)).to.equal(units(3n));

    await token.connect(admin).setWhitelistEnabled(true);
    await expect(token.connect(minter).mint(outsider.address, units(3n)))
      .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
      .withArgs(outsider.address);
  });

  it("keeps the switch across a later upgrade to the same implementation", async function () {
    const { token, ethers, upgradesApi, proxyAddress, signers } = await switchFixture();
    await token.connect(signers.admin).setWhitelistEnabled(false);

    const again = (await upgradesApi.upgradeProxy(
      proxyAddress,
      await ethers.getContractFactory("LKRC", signers.upgrader),
      { kind: "uups", redeployImplementation: "always" },
    )) as unknown as LKRC;
    expect(await again.isWhitelistEnabled()).to.equal(false);
  });
});
