import { expect } from "chai";
import hre from "hardhat";
import { upgrades } from "@openzeppelin/hardhat-upgrades";
import type { LKRC, LKRCV2Mock } from "../types/ethers-contracts/index.js";

const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const INITIAL_SUPPLY = 1_000_000n;

describe("LKRC", function () {
  const connectionPromise = hre.network.create();

  async function deployFixture() {
    const connection = await connectionPromise;
    const { ethers } = connection;
    const upgradesApi = await upgrades(hre, connection);
    const [admin, minter, pauser, blacklister, upgrader, alice, bob, carol] = await ethers.getSigners();

    const LKRC = await ethers.getContractFactory("LKRC");
    const token = (await upgradesApi.deployProxy(
      LKRC,
      [INITIAL_SUPPLY, admin.address, minter.address, pauser.address, blacklister.address, upgrader.address],
      { kind: "uups" },
    )) as unknown as LKRC;
    await token.waitForDeployment();

    const units = (n: bigint) => n * 10n ** 18n;
    await token.connect(admin).transfer(alice.address, units(1_000n));

    return {
      ethers,
      upgradesApi,
      token,
      proxyAddress: await token.getAddress(),
      units,
      signers: { admin, minter, pauser, blacklister, upgrader, alice, bob, carol },
    };
  }

  async function fixture() {
    const { networkHelpers } = await connectionPromise;
    return networkHelpers.loadFixture(deployFixture);
  }

  describe("proxy and initialization", function () {
    it("sets metadata, supply and roles through the proxy", async function () {
      const { token, units, signers } = await fixture();

      expect(await token.name()).to.equal("LKRC Token");
      expect(await token.symbol()).to.equal("LKRC");
      expect(await token.decimals()).to.equal(18n);
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY));
      expect(await token.balanceOf(signers.admin.address)).to.equal(units(INITIAL_SUPPLY - 1_000n));

      expect(await token.hasRole(await token.DEFAULT_ADMIN_ROLE(), signers.admin.address)).to.equal(true);
      expect(await token.hasRole(await token.MINTER_ROLE(), signers.minter.address)).to.equal(true);
      expect(await token.hasRole(await token.PAUSER_ROLE(), signers.pauser.address)).to.equal(true);
      expect(await token.hasRole(await token.BLACKLISTER_ROLE(), signers.blacklister.address)).to.equal(true);
      expect(await token.hasRole(await token.UPGRADER_ROLE(), signers.upgrader.address)).to.equal(true);
      expect(await token.hasRole(await token.MINTER_ROLE(), signers.admin.address)).to.equal(false);
    });

    it("is an ERC1967 proxy pointing at a UUPS implementation", async function () {
      const { ethers, upgradesApi, token, proxyAddress } = await fixture();

      const implementationAddress = await upgradesApi.erc1967.getImplementationAddress(proxyAddress);
      const slot = await ethers.provider.getStorage(proxyAddress, IMPLEMENTATION_SLOT);
      expect(ethers.getAddress(ethers.dataSlice(slot, 12))).to.equal(implementationAddress);
      expect(implementationAddress).to.not.equal(proxyAddress);

      const implementation = await ethers.getContractAt("LKRC", implementationAddress);
      expect(await implementation.proxiableUUID()).to.equal(IMPLEMENTATION_SLOT);
      await expect(token.proxiableUUID()).to.be.revertedWithCustomError(token, "UUPSUnauthorizedCallContext");
    });

    it("cannot be initialized twice", async function () {
      const { token, signers } = await fixture();
      const a = signers.alice.address;

      await expect(token.connect(signers.alice).initialize(1n, a, a, a, a, a)).to.be.revertedWithCustomError(
        token,
        "InvalidInitialization",
      );
    });

    it("locks the implementation contract against direct initialization", async function () {
      const { ethers, upgradesApi, proxyAddress, signers } = await fixture();
      const a = signers.alice.address;

      const implementation = await ethers.getContractAt(
        "LKRC",
        await upgradesApi.erc1967.getImplementationAddress(proxyAddress),
      );
      await expect(implementation.initialize(1n, a, a, a, a, a)).to.be.revertedWithCustomError(
        implementation,
        "InvalidInitialization",
      );
      expect(await implementation.totalSupply()).to.equal(0n);
    });

    it("rejects zero addresses for any role", async function () {
      const { ethers, upgradesApi, signers } = await fixture();
      const a = signers.alice.address;
      const LKRC = await ethers.getContractFactory("LKRC");

      for (let i = 0; i < 5; i++) {
        const roles = [a, a, a, a, a];
        roles[i] = ethers.ZeroAddress;
        await expect(upgradesApi.deployProxy(LKRC, [1n, ...roles], { kind: "uups" })).to.be.revertedWithCustomError(
          LKRC,
          "ZeroAddress",
        );
      }
    });
  });

  describe("roles", function () {
    it("lets the admin grant and revoke roles, and nobody else", async function () {
      const { token, signers } = await fixture();
      const MINTER_ROLE = await token.MINTER_ROLE();

      await expect(token.connect(signers.alice).grantRole(MINTER_ROLE, signers.alice.address))
        .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
        .withArgs(signers.alice.address, await token.DEFAULT_ADMIN_ROLE());

      await token.connect(signers.admin).grantRole(MINTER_ROLE, signers.alice.address);
      await token.connect(signers.alice).mint(signers.bob.address, 1n);

      await token.connect(signers.admin).revokeRole(MINTER_ROLE, signers.alice.address);
      await expect(token.connect(signers.alice).mint(signers.bob.address, 1n)).to.be.revertedWithCustomError(
        token,
        "AccessControlUnauthorizedAccount",
      );
    });

    it("keeps each privileged function behind its own role", async function () {
      const { token, signers } = await fixture();
      const { admin, alice } = signers;
      const expectUnauthorized = async (tx: Promise<unknown>, role: string) =>
        expect(tx)
          .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
          .withArgs(admin.address, role);

      const asAdmin = token.connect(admin);
      await expectUnauthorized(asAdmin.mint(alice.address, 1n), await token.MINTER_ROLE());
      await expectUnauthorized(asAdmin.burn(1n), await token.MINTER_ROLE());
      await expectUnauthorized(asAdmin.pause(), await token.PAUSER_ROLE());
      await expectUnauthorized(asAdmin.unpause(), await token.PAUSER_ROLE());
      await expectUnauthorized(asAdmin.addToBlacklist(alice.address), await token.BLACKLISTER_ROLE());
      await expectUnauthorized(asAdmin.removeFromBlacklist(alice.address), await token.BLACKLISTER_ROLE());
      await expectUnauthorized(asAdmin.addToBlacklistBatch([alice.address]), await token.BLACKLISTER_ROLE());
      await expectUnauthorized(asAdmin.removeFromBlacklistBatch([alice.address]), await token.BLACKLISTER_ROLE());
      await expectUnauthorized(asAdmin.destroyBlackFunds(alice.address), await token.BLACKLISTER_ROLE());
      await expectUnauthorized(asAdmin.upgradeToAndCall(alice.address, "0x"), await token.UPGRADER_ROLE());
    });
  });

  describe("mint and burn", function () {
    it("mints to any account that is not blacklisted", async function () {
      const { ethers, token, signers } = await fixture();

      await expect(token.connect(signers.minter).mint(signers.bob.address, 500n))
        .to.emit(token, "Transfer")
        .withArgs(ethers.ZeroAddress, signers.bob.address, 500n);
      expect(await token.balanceOf(signers.bob.address)).to.equal(500n);

      await token.connect(signers.blacklister).addToBlacklist(signers.bob.address);
      await expect(token.connect(signers.minter).mint(signers.bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(signers.bob.address);
    });

    it("burns from the minter's own balance", async function () {
      const { token, units, signers } = await fixture();

      await token.connect(signers.minter).mint(signers.minter.address, 500n);
      await token.connect(signers.minter).burn(200n);

      expect(await token.balanceOf(signers.minter.address)).to.equal(300n);
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY) + 300n);
    });
  });

  describe("pause", function () {
    it("blocks transfers, mints and burns while paused and resumes after unpause", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, minter, pauser, blacklister } = signers;

      await token.connect(alice).approve(bob.address, 100n);
      await token.connect(minter).mint(minter.address, 10n);
      await token.connect(blacklister).addToBlacklist(signers.carol.address);
      await expect(token.connect(pauser).pause()).to.emit(token, "Paused").withArgs(pauser.address);
      expect(await token.paused()).to.equal(true);

      await expect(token.connect(alice).transfer(bob.address, 1n)).to.be.revertedWithCustomError(
        token,
        "EnforcedPause",
      );
      await expect(token.connect(bob).transferFrom(alice.address, bob.address, 1n)).to.be.revertedWithCustomError(
        token,
        "EnforcedPause",
      );
      await expect(token.connect(minter).mint(bob.address, 1n)).to.be.revertedWithCustomError(token, "EnforcedPause");
      await expect(token.connect(minter).burn(1n)).to.be.revertedWithCustomError(token, "EnforcedPause");
      await expect(token.connect(blacklister).destroyBlackFunds(signers.carol.address)).to.be.revertedWithCustomError(
        token,
        "EnforcedPause",
      );

      // Approvals and blacklist management stay available.
      await token.connect(alice).approve(bob.address, 5n);
      await token.connect(blacklister).removeFromBlacklist(signers.carol.address);

      await token.connect(pauser).unpause();
      await token.connect(alice).transfer(bob.address, 1n);
      await token.connect(bob).transferFrom(alice.address, bob.address, 5n);
      expect(await token.balanceOf(bob.address)).to.equal(6n);
    });
  });

  describe("blacklist", function () {
    it("adds and removes single accounts", async function () {
      const { token, signers } = await fixture();
      const { alice, blacklister } = signers;
      const asBlacklister = token.connect(blacklister);

      await expect(asBlacklister.addToBlacklist(alice.address))
        .to.emit(token, "AddedToBlacklist")
        .withArgs(alice.address);
      expect(await token.isBlacklisted(alice.address)).to.equal(true);
      expect(await token.blacklist(alice.address)).to.equal(true);
      await expect(asBlacklister.addToBlacklist(alice.address))
        .to.be.revertedWithCustomError(token, "AccountAlreadyBlacklisted")
        .withArgs(alice.address);

      await expect(asBlacklister.removeFromBlacklist(alice.address))
        .to.emit(token, "RemovedFromBlacklist")
        .withArgs(alice.address);
      expect(await token.isBlacklisted(alice.address)).to.equal(false);
      await expect(asBlacklister.removeFromBlacklist(alice.address))
        .to.be.revertedWithCustomError(token, "AccountNotBlacklisted")
        .withArgs(alice.address);
    });

    it("handles batches and skips accounts already in the target state", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, carol, blacklister } = signers;
      const asBlacklister = token.connect(blacklister);

      await asBlacklister.addToBlacklist(alice.address);
      const addTx = await asBlacklister.addToBlacklistBatch([alice.address, bob.address, carol.address]);
      const addReceipt = await addTx.wait();
      expect(addReceipt!.logs.length).to.equal(2);
      for (const s of [alice, bob, carol]) expect(await token.isBlacklisted(s.address)).to.equal(true);

      await asBlacklister.removeFromBlacklist(alice.address);
      const removeTx = await asBlacklister.removeFromBlacklistBatch([alice.address, bob.address, carol.address]);
      const removeReceipt = await removeTx.wait();
      expect(removeReceipt!.logs.length).to.equal(2);
      for (const s of [alice, bob, carol]) expect(await token.isBlacklisted(s.address)).to.equal(false);
    });

    it("blocks a blacklisted sender, recipient or spender", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, carol, blacklister } = signers;
      await token.connect(alice).approve(carol.address, 100n);

      await token.connect(blacklister).addToBlacklist(alice.address);
      await expect(token.connect(alice).transfer(bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(alice.address);
      await expect(token.connect(carol).transferFrom(alice.address, bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(alice.address);
      await token.connect(blacklister).removeFromBlacklist(alice.address);

      await token.connect(blacklister).addToBlacklist(bob.address);
      await expect(token.connect(alice).transfer(bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(bob.address);
      await token.connect(blacklister).removeFromBlacklist(bob.address);

      await token.connect(blacklister).addToBlacklist(carol.address);
      await expect(token.connect(carol).transferFrom(alice.address, bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(carol.address);
    });

    it("blocks approvals from or to a blacklisted account", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, blacklister } = signers;

      await token.connect(blacklister).addToBlacklist(bob.address);
      await expect(token.connect(alice).approve(bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(bob.address);
      await expect(token.connect(bob).approve(alice.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(bob.address);
    });

    it("destroys the funds of a blacklisted account only", async function () {
      const { token, units, signers } = await fixture();
      const { alice, blacklister } = signers;
      const asBlacklister = token.connect(blacklister);

      await expect(asBlacklister.destroyBlackFunds(alice.address))
        .to.be.revertedWithCustomError(token, "AccountNotBlacklisted")
        .withArgs(alice.address);

      await asBlacklister.addToBlacklist(alice.address);
      await expect(asBlacklister.destroyBlackFunds(alice.address))
        .to.emit(token, "DestroyedBlackFunds")
        .withArgs(alice.address, units(1_000n));
      expect(await token.balanceOf(alice.address)).to.equal(0n);
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY - 1_000n));
    });
  });

  describe("upgrades", function () {
    it("keeps the address, balances, roles, blacklist and pause state across an upgrade", async function () {
      const { ethers, upgradesApi, token, proxyAddress, units, signers } = await fixture();
      const { alice, bob, blacklister, pauser, upgrader, minter } = signers;

      await token.connect(alice).approve(bob.address, 42n);
      await token.connect(blacklister).addToBlacklist(bob.address);
      await token.connect(pauser).pause();
      const implementationBefore = await upgradesApi.erc1967.getImplementationAddress(proxyAddress);

      const LKRCV2 = await ethers.getContractFactory("LKRCV2Mock", upgrader);
      const upgraded = (await upgradesApi.upgradeProxy(proxyAddress, LKRCV2, {
        call: { fn: "initializeV2", args: [units(5_000_000n)] },
      })) as unknown as LKRCV2Mock;

      expect(await upgraded.getAddress()).to.equal(proxyAddress);
      expect(await upgradesApi.erc1967.getImplementationAddress(proxyAddress)).to.not.equal(implementationBefore);
      expect(await upgraded.version()).to.equal("2");
      expect(await upgraded.mintCap()).to.equal(units(5_000_000n));

      expect(await upgraded.name()).to.equal("LKRC Token");
      expect(await upgraded.totalSupply()).to.equal(units(INITIAL_SUPPLY));
      expect(await upgraded.balanceOf(alice.address)).to.equal(units(1_000n));
      expect(await upgraded.allowance(alice.address, bob.address)).to.equal(42n);
      expect(await upgraded.isBlacklisted(bob.address)).to.equal(true);
      expect(await upgraded.paused()).to.equal(true);
      expect(await upgraded.hasRole(await upgraded.MINTER_ROLE(), minter.address)).to.equal(true);
      expect(await upgraded.hasRole(await upgraded.UPGRADER_ROLE(), upgrader.address)).to.equal(true);

      // Existing behaviour still works on the new implementation.
      await upgraded.connect(pauser).unpause();
      await upgraded.connect(alice).transfer(signers.carol.address, 1n);
      await expect(upgraded.connect(alice).transfer(bob.address, 1n)).to.be.revertedWithCustomError(
        upgraded,
        "AccountBlacklisted",
      );
    });

    it("runs the V2 initializer only once", async function () {
      const { ethers, upgradesApi, proxyAddress, signers } = await fixture();

      const LKRCV2 = await ethers.getContractFactory("LKRCV2Mock", signers.upgrader);
      const upgraded = (await upgradesApi.upgradeProxy(proxyAddress, LKRCV2, {
        call: { fn: "initializeV2", args: [1n] },
      })) as unknown as LKRCV2Mock;

      await expect(upgraded.connect(signers.upgrader).initializeV2(2n)).to.be.revertedWithCustomError(
        upgraded,
        "InvalidInitialization",
      );
    });

    it("rejects upgrades from accounts without UPGRADER_ROLE, including the admin", async function () {
      const { ethers, upgradesApi, token, proxyAddress, signers } = await fixture();
      const implementationBefore = await upgradesApi.erc1967.getImplementationAddress(proxyAddress);

      for (const signer of [signers.admin, signers.minter, signers.alice]) {
        const LKRCV2 = await ethers.getContractFactory("LKRCV2Mock", signer);
        await expect(upgradesApi.upgradeProxy(proxyAddress, LKRCV2))
          .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
          .withArgs(signer.address, await token.UPGRADER_ROLE());
      }
      expect(await upgradesApi.erc1967.getImplementationAddress(proxyAddress)).to.equal(implementationBefore);
    });

    it("lets a newly granted upgrader upgrade and a revoked one not", async function () {
      const { ethers, upgradesApi, token, proxyAddress, signers } = await fixture();
      const UPGRADER_ROLE = await token.UPGRADER_ROLE();

      await token.connect(signers.admin).grantRole(UPGRADER_ROLE, signers.carol.address);
      await token.connect(signers.admin).revokeRole(UPGRADER_ROLE, signers.upgrader.address);

      const asOld = await ethers.getContractFactory("LKRCV2Mock", signers.upgrader);
      await expect(upgradesApi.upgradeProxy(proxyAddress, asOld)).to.be.revertedWithCustomError(
        token,
        "AccessControlUnauthorizedAccount",
      );

      const asNew = await ethers.getContractFactory("LKRCV2Mock", signers.carol);
      const upgraded = (await upgradesApi.upgradeProxy(proxyAddress, asNew)) as unknown as LKRCV2Mock;
      expect(await upgraded.version()).to.equal("2");
    });

    it("refuses to upgrade to a contract that is not a UUPS implementation", async function () {
      const { token, signers } = await fixture();

      await expect(token.connect(signers.upgrader).upgradeToAndCall(signers.alice.address, "0x")).to.be.revert(
        (await connectionPromise).ethers,
      );
    });

    it("cannot be upgraded by calling the implementation directly", async function () {
      const { ethers, upgradesApi, proxyAddress, signers } = await fixture();
      const implementationAddress = await upgradesApi.erc1967.getImplementationAddress(proxyAddress);
      const implementation = await ethers.getContractAt("LKRC", implementationAddress);

      await expect(
        implementation.connect(signers.upgrader).upgradeToAndCall(implementationAddress, "0x"),
      ).to.be.revertedWithCustomError(implementation, "UUPSUnauthorizedCallContext");
    });

    it("passes the storage layout check for a compatible upgrade", async function () {
      const { ethers, upgradesApi, proxyAddress } = await fixture();

      await upgradesApi.validateUpgrade(proxyAddress, await ethers.getContractFactory("LKRCV2Mock"), { kind: "uups" });
      await upgradesApi.validateImplementation(await ethers.getContractFactory("LKRC"), { kind: "uups" });
    });

    it("fails the storage layout check for an incompatible upgrade", async function () {
      const { ethers, upgradesApi, proxyAddress } = await fixture();
      const Bad = await ethers.getContractFactory("LKRCBadStorageMock");

      let error: Error | undefined;
      try {
        await upgradesApi.validateUpgrade(proxyAddress, Bad, { kind: "uups" });
      } catch (e) {
        error = e as Error;
      }
      expect(error, "validateUpgrade should have thrown").to.not.equal(undefined);
      expect(error!.message).to.match(/New storage layout is incompatible/);
      expect(error!.message).to.match(/Deleted namespace/);
    });
  });
});
