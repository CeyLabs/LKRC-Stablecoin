import { expect } from "chai";
import { fixture, units } from "./helpers/fixture.js";
import type { LKRCV2, LKRCV3 } from "../types/ethers-contracts/index.js";

describe("LKRCV3 whitelist switch", function () {
  /**
   * The V1 fixture upgraded to V2 (carol whitelists; admin, alice and bob are whitelisted, carol
   * is not), then to V3.
   */
  async function v3Fixture() {
    const base = await fixture();
    const { ethers, upgradesApi, proxyAddress, signers } = base;
    const { admin, alice, bob, carol, upgrader } = signers;
    await upgradesApi.upgradeProxy(proxyAddress, await ethers.getContractFactory("LKRCV2", upgrader), {
      kind: "uups",
      call: { fn: "initializeV2", args: [carol.address, [admin.address, alice.address, bob.address]] },
    });
    const token = (await upgradesApi.upgradeProxy(proxyAddress, await ethers.getContractFactory("LKRCV3", upgrader), {
      kind: "uups",
      call: { fn: "initializeV3", args: [] },
    })) as unknown as LKRCV3;
    return { ...base, token };
  }

  it("starts on, so the upgrade changes nothing for transfers", async function () {
    const { token, signers } = await v3Fixture();
    const { alice, bob, carol } = signers;

    expect(await token.isWhitelistEnabled()).to.equal(true);
    await token.connect(alice).transfer(bob.address, units(1n));
    await expect(token.connect(alice).transfer(carol.address, units(1n)))
      .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
      .withArgs(carol.address);
  });

  it("only DEFAULT_ADMIN_ROLE can switch it", async function () {
    const { token, signers } = await v3Fixture();
    const adminRole = await token.DEFAULT_ADMIN_ROLE();

    for (const caller of [signers.carol, signers.upgrader, signers.minter, signers.pauser, signers.alice]) {
      await expect(token.connect(caller).setWhitelistEnabled(false))
        .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
        .withArgs(caller.address, adminRole);
    }
    expect(await token.isWhitelistEnabled()).to.equal(true);
  });

  it("lets anyone transfer while off, and restores the same list when back on", async function () {
    const { token, signers } = await v3Fixture();
    const { admin, alice, carol } = signers;

    await expect(token.connect(admin).setWhitelistEnabled(false))
      .to.emit(token, "WhitelistEnabledUpdated")
      .withArgs(false);
    expect(await token.isWhitelistEnabled()).to.equal(false);

    // Neither side whitelisted: carol is not, and alice -> carol -> alice both work.
    await token.connect(alice).transfer(carol.address, units(5n));
    expect(await token.balanceOf(carol.address)).to.equal(units(5n));
    await token.connect(carol).approve(alice.address, units(2n));
    await token.connect(alice).transferFrom(carol.address, alice.address, units(2n));

    // The list is untouched by the switch.
    expect(await token.isWhitelisted(alice.address)).to.equal(true);
    expect(await token.isWhitelisted(carol.address)).to.equal(false);

    await expect(token.connect(admin).setWhitelistEnabled(true))
      .to.emit(token, "WhitelistEnabledUpdated")
      .withArgs(true);
    await expect(token.connect(carol).transfer(alice.address, units(1n)))
      .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
      .withArgs(carol.address);
  });

  it("keeps the whitelist editable while off", async function () {
    const { token, signers } = await v3Fixture();
    const { admin, alice, carol } = signers;

    await token.connect(admin).setWhitelistEnabled(false);
    await token.connect(carol).addToWhitelist(carol.address);
    await token.connect(admin).setWhitelistEnabled(true);

    await token.connect(alice).transfer(carol.address, units(1n));
  });

  it("refuses a switch to the state it is already in", async function () {
    const { token, signers } = await v3Fixture();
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
    const { token, signers } = await v3Fixture();
    const { admin, alice, carol, pauser, blacklister } = signers;
    await token.connect(admin).setWhitelistEnabled(false);

    await token.connect(blacklister).addToBlacklist(carol.address);
    await expect(token.connect(alice).transfer(carol.address, units(1n)))
      .to.be.revertedWithCustomError(token, "AccountBlacklisted")
      .withArgs(carol.address);
    await token.connect(blacklister).removeFromBlacklist(carol.address);

    await token.connect(pauser).pause();
    await expect(token.connect(alice).transfer(carol.address, units(1n))).to.be.revertedWithCustomError(
      token,
      "EnforcedPause",
    );
  });

  it("keeps mints working either way", async function () {
    const { token, signers } = await v3Fixture();
    const { admin, minter, carol } = signers;

    await token.connect(minter).mint(carol.address, units(3n));
    await token.connect(admin).setWhitelistEnabled(false);
    await token.connect(minter).mint(carol.address, units(3n));
    expect(await token.balanceOf(carol.address)).to.equal(units(6n));
  });

  it("keeps the switch across a later upgrade to the same implementation", async function () {
    const { token, ethers, upgradesApi, proxyAddress, signers } = await v3Fixture();
    await token.connect(signers.admin).setWhitelistEnabled(false);

    const again = (await upgradesApi.upgradeProxy(
      proxyAddress,
      await ethers.getContractFactory("LKRCV3", signers.upgrader),
      { kind: "uups", redeployImplementation: "always" },
    )) as unknown as LKRCV3;
    expect(await again.isWhitelistEnabled()).to.equal(false);
  });

  it("leaves V2 itself enforcing the whitelist", async function () {
    const base = await fixture();
    const { ethers, upgradesApi, proxyAddress, signers } = base;
    const token = (await upgradesApi.upgradeProxy(
      proxyAddress,
      await ethers.getContractFactory("LKRCV2", signers.upgrader),
      { kind: "uups", call: { fn: "initializeV2", args: [signers.carol.address, [signers.alice.address]] } },
    )) as unknown as LKRCV2;
    await expect(token.connect(signers.alice).transfer(signers.bob.address, units(1n)))
      .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
      .withArgs(signers.bob.address);
  });
});
