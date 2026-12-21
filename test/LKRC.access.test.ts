import { expect } from "chai";
import { ADMIN_DELAY, connectionPromise, fixture, INITIAL_SUPPLY, units } from "./helpers/fixture.js";
import type { LKRC } from "../types/ethers-contracts/index.js";

describe("LKRC initialization and access control", function () {
  describe("initialize", function () {
    async function deploy(initialSupply: bigint, roles?: string[]) {
      const { ethers, upgradesApi, signers } = await fixture();
      const { admin, masterMinter, pauser, blacklister, whitelister, upgrader } = signers;
      const LKRC = await ethers.getContractFactory("LKRC");
      const token = (await upgradesApi.deployProxy(
        LKRC,
        [
          initialSupply,
          ADMIN_DELAY,
          ...(roles ?? [admin, masterMinter, pauser, blacklister, whitelister, upgrader].map((s) => s.address)),
        ],
        { kind: "uups" },
      )) as unknown as LKRC;
      return { token, signers };
    }

    it("mints nothing when the initial supply is zero", async function () {
      const { token, signers } = await deploy(0n);
      expect(await token.totalSupply()).to.equal(0n);
      expect(await token.balanceOf(signers.admin.address)).to.equal(0n);
    });

    it("treats the initial supply as whole tokens", async function () {
      const { token, signers } = await deploy(7n);
      expect(await token.totalSupply()).to.equal(7n * 10n ** 18n);
      expect(await token.balanceOf(signers.admin.address)).to.equal(7n * 10n ** 18n);
    });

    it("reverts when scaling the initial supply overflows", async function () {
      const { ethers } = await fixture();
      await expect(deploy(ethers.MaxUint256 / 10n ** 18n + 1n)).to.be.revertedWithPanic(0x11);
    });

    it("starts unpaused, with the whitelist on and empty, and no minters", async function () {
      const { token, signers } = await deploy(0n);
      expect(await token.paused()).to.equal(false);
      expect(await token.isWhitelistEnabled()).to.equal(true);
      expect(await token.isWhitelisted(signers.admin.address)).to.equal(false);
      expect(await token.isMinter(signers.minter.address)).to.equal(false);
    });

    it("refuses the zero address for any role", async function () {
      const { ethers, signers, token } = await fixture();
      for (let i = 0; i < 6; i++) {
        const roles = Array.from({ length: 6 }, () => signers.alice.address);
        roles[i] = ethers.ZeroAddress;
        await expect(deploy(0n, roles)).to.be.revertedWithCustomError(token, "ZeroAddress");
      }
    });

    it("accepts one account for every role", async function () {
      const { signers } = await fixture();
      const { token } = await deploy(
        0n,
        Array.from({ length: 6 }, () => signers.alice.address),
      );

      for (const role of [
        await token.DEFAULT_ADMIN_ROLE(),
        await token.MASTER_MINTER_ROLE(),
        await token.PAUSER_ROLE(),
        await token.BLACKLISTER_ROLE(),
        await token.WHITELISTER_ROLE(),
        await token.UPGRADER_ROLE(),
      ]) {
        expect(await token.hasRole(role, signers.alice.address)).to.equal(true);
      }
    });
  });

  describe("role configuration", function () {
    it("uses the keccak256 of the role names as identifiers", async function () {
      const { ethers, token } = await fixture();

      expect(await token.DEFAULT_ADMIN_ROLE()).to.equal(ethers.ZeroHash);
      expect(await token.MINTER_ROLE()).to.equal(ethers.id("MINTER_ROLE"));
      expect(await token.MASTER_MINTER_ROLE()).to.equal(ethers.id("MASTER_MINTER_ROLE"));
      expect(await token.WHITELISTER_ROLE()).to.equal(ethers.id("WHITELISTER_ROLE"));
      expect(await token.PAUSER_ROLE()).to.equal(ethers.id("PAUSER_ROLE"));
      expect(await token.BLACKLISTER_ROLE()).to.equal(ethers.id("BLACKLISTER_ROLE"));
      expect(await token.UPGRADER_ROLE()).to.equal(ethers.id("UPGRADER_ROLE"));
    });

    it("puts MINTER_ROLE under MASTER_MINTER_ROLE, UPGRADER_ROLE under itself and the rest under DEFAULT_ADMIN_ROLE", async function () {
      const { ethers, token } = await fixture();

      for (const name of ["MASTER_MINTER_ROLE", "PAUSER_ROLE", "BLACKLISTER_ROLE", "WHITELISTER_ROLE"]) {
        expect(await token.getRoleAdmin(ethers.id(name)), name).to.equal(ethers.ZeroHash);
      }
      expect(await token.getRoleAdmin(ethers.id("UPGRADER_ROLE"))).to.equal(ethers.id("UPGRADER_ROLE"));
      expect(await token.getRoleAdmin(ethers.ZeroHash)).to.equal(ethers.ZeroHash);
      expect(await token.getRoleAdmin(ethers.id("MINTER_ROLE"))).to.equal(ethers.id("MASTER_MINTER_ROLE"));
    });

    it("gives each account only its own role", async function () {
      const { ethers, token, signers } = await fixture();
      const holders: Record<string, string> = {
        [ethers.ZeroHash]: signers.admin.address,
        [ethers.id("MINTER_ROLE")]: signers.minter.address,
        [ethers.id("MASTER_MINTER_ROLE")]: signers.masterMinter.address,
        [ethers.id("WHITELISTER_ROLE")]: signers.whitelister.address,
        [ethers.id("PAUSER_ROLE")]: signers.pauser.address,
        [ethers.id("BLACKLISTER_ROLE")]: signers.blacklister.address,
        [ethers.id("UPGRADER_ROLE")]: signers.upgrader.address,
      };

      for (const [role, holder] of Object.entries(holders)) {
        for (const [name, signer] of Object.entries(signers)) {
          expect(await token.hasRole(role, signer.address), `${name} / ${role}`).to.equal(signer.address === holder);
        }
      }
    });

    it("advertises ERC165 and AccessControl", async function () {
      const { token } = await fixture();

      expect(await token.supportsInterface("0x01ffc9a7")).to.equal(true); // IERC165
      expect(await token.supportsInterface("0x7965db0b")).to.equal(true); // IAccessControl
      expect(await token.supportsInterface("0xffffffff")).to.equal(false);
    });
  });

  describe("granting, revoking and renouncing", function () {
    it("emits RoleGranted and RoleRevoked once, and nothing on a repeat", async function () {
      const { token, signers } = await fixture();
      const { admin, alice } = signers;
      const role = await token.PAUSER_ROLE();
      const asAdmin = token.connect(admin);

      await expect(asAdmin.grantRole(role, alice.address))
        .to.emit(token, "RoleGranted")
        .withArgs(role, alice.address, admin.address);
      await expect(asAdmin.grantRole(role, alice.address)).to.not.emit(token, "RoleGranted");

      await expect(asAdmin.revokeRole(role, alice.address))
        .to.emit(token, "RoleRevoked")
        .withArgs(role, alice.address, admin.address);
      await expect(asAdmin.revokeRole(role, alice.address)).to.not.emit(token, "RoleRevoked");
    });

    it("does not let role holders grant or revoke their own role, except the upgrader", async function () {
      const { token, signers } = await fixture();
      const adminRole = await token.DEFAULT_ADMIN_ROLE();
      const cases = [
        [signers.minter, await token.MINTER_ROLE(), await token.MASTER_MINTER_ROLE()],
        [signers.masterMinter, await token.MASTER_MINTER_ROLE(), adminRole],
        [signers.pauser, await token.PAUSER_ROLE(), adminRole],
        [signers.blacklister, await token.BLACKLISTER_ROLE(), adminRole],
        [signers.whitelister, await token.WHITELISTER_ROLE(), adminRole],
      ] as const;

      for (const [holder, role, roleAdmin] of cases) {
        for (const tx of [
          token.connect(holder).grantRole(role, signers.alice.address),
          token.connect(holder).revokeRole(role, holder.address),
        ]) {
          await expect(tx)
            .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
            .withArgs(holder.address, roleAdmin);
        }
      }
    });

    it("lets a holder renounce its own role, but not someone else's", async function () {
      const { token, signers } = await fixture();
      const { admin, minter, bob } = signers;
      const role = await token.MINTER_ROLE();

      await expect(token.connect(admin).renounceRole(role, minter.address)).to.be.revertedWithCustomError(
        token,
        "AccessControlBadConfirmation",
      );

      await expect(token.connect(minter).renounceRole(role, minter.address))
        .to.emit(token, "RoleRevoked")
        .withArgs(role, minter.address, minter.address);
      await expect(token.connect(minter).mint(bob.address, 1n)).to.be.revertedWithCustomError(
        token,
        "AccessControlUnauthorizedAccount",
      );
    });

    it("keeps UPGRADER_ROLE out of the admin's reach", async function () {
      const { token, signers } = await fixture();
      const { admin, upgrader, carol } = signers;
      const role = await token.UPGRADER_ROLE();

      // The admin cannot hand itself the role, or take it from the timelock.
      for (const tx of [
        token.connect(admin).grantRole(role, admin.address),
        token.connect(admin).revokeRole(role, upgrader.address),
      ]) {
        await expect(tx)
          .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
          .withArgs(admin.address, role);
      }

      // Only a holder can pass it on.
      await token.connect(upgrader).grantRole(role, carol.address);
      await token.connect(carol).revokeRole(role, upgrader.address);
      expect(await token.hasRole(role, carol.address)).to.equal(true);
      expect(await token.hasRole(role, upgrader.address)).to.equal(false);
    });

    it("hands the admin role over in two steps, after the delay", async function () {
      const { token, signers } = await fixture();
      const { admin, carol, alice } = signers;
      const { networkHelpers } = await connectionPromise;
      const adminRole = await token.DEFAULT_ADMIN_ROLE();
      const pauserRole = await token.PAUSER_ROLE();
      expect(await token.defaultAdmin()).to.equal(admin.address);
      expect(await token.defaultAdminDelay()).to.equal(ADMIN_DELAY);

      // A second admin cannot simply be granted.
      await expect(token.connect(admin).grantRole(adminRole, carol.address)).to.be.revertedWithCustomError(
        token,
        "AccessControlEnforcedDefaultAdminRules",
      );

      await token.connect(admin).beginDefaultAdminTransfer(carol.address);
      // Too early, and only the new admin can accept.
      await expect(token.connect(carol).acceptDefaultAdminTransfer()).to.be.revertedWithCustomError(
        token,
        "AccessControlEnforcedDefaultAdminDelay",
      );
      await networkHelpers.time.increase(ADMIN_DELAY + 1n);
      await expect(token.connect(alice).acceptDefaultAdminTransfer()).to.be.revertedWithCustomError(
        token,
        "AccessControlInvalidDefaultAdmin",
      );
      await token.connect(carol).acceptDefaultAdminTransfer();

      expect(await token.defaultAdmin()).to.equal(carol.address);
      expect(await token.hasRole(adminRole, admin.address)).to.equal(false);
      await expect(token.connect(admin).grantRole(pauserRole, alice.address)).to.be.revertedWithCustomError(
        token,
        "AccessControlUnauthorizedAccount",
      );
      await token.connect(carol).grantRole(pauserRole, alice.address);
      expect(await token.hasRole(pauserRole, alice.address)).to.equal(true);
    });

    it("lets the admin call off a handover to a wrong address", async function () {
      const { token, signers } = await fixture();
      const { admin, carol } = signers;
      const { networkHelpers } = await connectionPromise;

      await token.connect(admin).beginDefaultAdminTransfer(carol.address);
      await token.connect(admin).cancelDefaultAdminTransfer();
      await networkHelpers.time.increase(ADMIN_DELAY + 1n);
      await expect(token.connect(carol).acceptDefaultAdminTransfer()).to.be.revertedWithCustomError(
        token,
        "AccessControlInvalidDefaultAdmin",
      );
      expect(await token.defaultAdmin()).to.equal(admin.address);
    });

    it("does not let the admin renounce in one step", async function () {
      const { token, signers } = await fixture();
      const { admin, minter, bob } = signers;
      const { networkHelpers } = await connectionPromise;
      const adminRole = await token.DEFAULT_ADMIN_ROLE();

      await expect(token.connect(admin).renounceRole(adminRole, admin.address)).to.be.revertedWithCustomError(
        token,
        "AccessControlEnforcedDefaultAdminDelay",
      );
      expect(await token.defaultAdmin()).to.equal(admin.address);

      // Giving the role up for good takes a handover to the zero address and the same wait.
      await token.connect(admin).beginDefaultAdminTransfer("0x0000000000000000000000000000000000000000");
      await networkHelpers.time.increase(ADMIN_DELAY + 1n);
      await token.connect(admin).renounceRole(adminRole, admin.address);
      expect(await token.defaultAdmin()).to.equal("0x0000000000000000000000000000000000000000");

      // The other roles keep working.
      await token.connect(minter).mint(bob.address, 1n);
      expect(await token.balanceOf(bob.address)).to.equal(1n);
    });
  });

  it("rejects every caller except the role holder, for every privileged function", async function () {
    const { ethers, token, signers } = await fixture();
    const target = signers.alice.address;
    const { minter, masterMinter, pauser, blacklister, whitelister, upgrader, admin } = signers;

    const cases: [string, string, string, (t: LKRC) => Promise<unknown>][] = [
      ["mint", "MINTER_ROLE", minter.address, (t) => t.mint(target, 1n)],
      ["burn", "MINTER_ROLE", minter.address, (t) => t.burn(0n)],
      ["pause", "PAUSER_ROLE", pauser.address, (t) => t.pause()],
      ["unpause", "PAUSER_ROLE", pauser.address, (t) => t.unpause()],
      ["addToBlacklist", "BLACKLISTER_ROLE", blacklister.address, (t) => t.addToBlacklist(target)],
      ["removeFromBlacklist", "BLACKLISTER_ROLE", blacklister.address, (t) => t.removeFromBlacklist(target)],
      ["addToBlacklistBatch", "BLACKLISTER_ROLE", blacklister.address, (t) => t.addToBlacklistBatch([target])],
      ["removeFromBlacklistBatch", "BLACKLISTER_ROLE", blacklister.address, (t) => t.removeFromBlacklistBatch([])],
      ["destroyBlackFunds", "BLACKLISTER_ROLE", blacklister.address, (t) => t.destroyBlackFunds(target)],
      ["configureMinter", "MASTER_MINTER_ROLE", masterMinter.address, (t) => t.configureMinter(target, 1n)],
      ["removeMinter", "MASTER_MINTER_ROLE", masterMinter.address, (t) => t.removeMinter(minter.address)],
      ["addToWhitelist", "WHITELISTER_ROLE", whitelister.address, (t) => t.addToWhitelist(target)],
      ["removeFromWhitelist", "WHITELISTER_ROLE", whitelister.address, (t) => t.removeFromWhitelist(target)],
      ["addToWhitelistBatch", "WHITELISTER_ROLE", whitelister.address, (t) => t.addToWhitelistBatch([target])],
      ["removeFromWhitelistBatch", "WHITELISTER_ROLE", whitelister.address, (t) => t.removeFromWhitelistBatch([])],
      ["setWhitelistEnabled", "DEFAULT_ADMIN_ROLE", admin.address, (t) => t.setWhitelistEnabled(false)],
      ["upgradeToAndCall", "UPGRADER_ROLE", upgrader.address, (t) => t.upgradeToAndCall(target, "0x")],
    ];

    for (const [name, role, holder, call] of cases) {
      for (const [who, signer] of Object.entries(signers)) {
        if (signer.address === holder) continue;
        await expect(call(token.connect(signer)), `${who} calling ${name}`)
          .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
          .withArgs(signer.address, role === "DEFAULT_ADMIN_ROLE" ? ethers.ZeroHash : ethers.id(role));
      }
    }

    expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY));
    expect(await token.paused()).to.equal(false);
    expect(await token.isBlacklisted(target)).to.equal(false);
    expect(await token.isWhitelisted(target)).to.equal(true);
    expect(await token.isWhitelistEnabled()).to.equal(true);
  });
});
