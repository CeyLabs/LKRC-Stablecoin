import { expect } from "chai";
import { fixture } from "./helpers/fixture.js";

// Low level upgradeToAndCall cases. The upgrades plugin flow is covered in LKRC.test.ts.
describe("LKRC upgradeToAndCall", function () {
  async function withV2() {
    const base = await fixture();
    const v2 = await (await base.ethers.getContractFactory("LKRCV2Mock")).deploy();
    await v2.waitForDeployment();
    return {
      ...base,
      v2,
      v2Address: await v2.getAddress(),
      implementation: () => base.upgradesApi.erc1967.getImplementationAddress(base.proxyAddress),
    };
  }

  it("switches the implementation and emits Upgraded", async function () {
    const { token, v2Address, implementation, signers } = await withV2();

    await expect(token.connect(signers.upgrader).upgradeToAndCall(v2Address, "0x"))
      .to.emit(token, "Upgraded")
      .withArgs(v2Address);
    expect(await implementation()).to.equal(v2Address);
  });

  it("cannot re-run initialize as part of an upgrade, and rolls the upgrade back", async function () {
    const { token, v2Address, implementation, signers } = await withV2();
    const before = await implementation();
    const a = signers.upgrader.address;
    const data = token.interface.encodeFunctionData("initialize", [1n, 0n, a, a, a, a, a, a]);

    await expect(token.connect(signers.upgrader).upgradeToAndCall(v2Address, data)).to.be.revertedWithCustomError(
      token,
      "InvalidInitialization",
    );
    expect(await implementation()).to.equal(before);
    expect(await token.hasRole(await token.DEFAULT_ADMIN_ROLE(), a)).to.equal(false);
  });

  it("rejects a contract that does not expose a valid proxiableUUID", async function () {
    const { token, proxyAddress, implementation, signers } = await withV2();
    const before = await implementation();

    // The proxy itself has code, but its proxiableUUID reverts when reached through delegatecall.
    await expect(token.connect(signers.upgrader).upgradeToAndCall(proxyAddress, "0x"))
      .to.be.revertedWithCustomError(token, "ERC1967InvalidImplementation")
      .withArgs(proxyAddress);
    expect(await implementation()).to.equal(before);
  });

  it("rejects ETH sent along without a call", async function () {
    const { token, v2Address, signers } = await withV2();

    await expect(
      token.connect(signers.upgrader).upgradeToAndCall(v2Address, "0x", { value: 1n }),
    ).to.be.revertedWithCustomError(token, "ERC1967NonPayable");
  });

  it("locks the new implementation against direct initialization", async function () {
    const { v2, signers } = await withV2();
    const a = signers.alice.address;

    await expect(v2.initialize(1n, 0n, a, a, a, a, a, a)).to.be.revertedWithCustomError(v2, "InvalidInitialization");
    await expect(v2.initializeV2(1n)).to.be.revertedWithCustomError(v2, "InvalidInitialization");
  });
});
