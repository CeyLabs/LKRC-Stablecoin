import { expect } from "chai";
import { fixture, INITIAL_SUPPLY, units } from "./helpers/fixture.js";
import type { LKRCV3, LKRCV4 } from "../types/ethers-contracts/index.js";

describe("LKRCV4 minter allowances", function () {
  /** The V1 fixture upgraded to V2 and V3, before the V4 upgrade. */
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
    const extra = await ethers.getSigners();
    return { ...base, token, masterMinter: extra[8], minter2: extra[9] };
  }

  /** V3 upgraded to V4: `masterMinter` is the master minter and the V1 minter may mint 100 LKRC. */
  async function v4Fixture() {
    const base = await v3Fixture();
    const { ethers, upgradesApi, proxyAddress, signers, masterMinter } = base;
    const token = (await upgradesApi.upgradeProxy(
      proxyAddress,
      await ethers.getContractFactory("LKRCV4", signers.upgrader),
      {
        kind: "uups",
        call: { fn: "initializeV4", args: [masterMinter.address, [signers.minter.address], [units(100n)]] },
      },
    )) as unknown as LKRCV4;
    return { ...base, token };
  }

  describe("upgrade", function () {
    it("keeps earlier state, sets up the master minter and the first allowances", async function () {
      const { token, signers, masterMinter } = await v4Fixture();
      const { alice, minter, carol } = signers;

      expect(await token.version()).to.equal("4");
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY));
      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n));
      expect(await token.hasRole(await token.WHITELISTER_ROLE(), carol.address)).to.equal(true);
      expect(await token.isWhitelistEnabled()).to.equal(true);

      expect(await token.hasRole(await token.MASTER_MINTER_ROLE(), masterMinter.address)).to.equal(true);
      expect(await token.getRoleAdmin(await token.MINTER_ROLE())).to.equal(await token.MASTER_MINTER_ROLE());
      expect(await token.getRoleAdmin(await token.MASTER_MINTER_ROLE())).to.equal(await token.DEFAULT_ADMIN_ROLE());
      expect(await token.isMinter(minter.address)).to.equal(true);
      expect(await token.minterAllowance(minter.address)).to.equal(units(100n));
    });

    it("leaves a minter that initializeV4 does not configure with no allowance", async function () {
      const { ethers, upgradesApi, proxyAddress, signers, masterMinter } = await v3Fixture();
      const v4 = (await upgradesApi.upgradeProxy(
        proxyAddress,
        await ethers.getContractFactory("LKRCV4", signers.upgrader),
        { kind: "uups", call: { fn: "initializeV4", args: [masterMinter.address, [], []] } },
      )) as unknown as LKRCV4;

      expect(await v4.isMinter(signers.minter.address)).to.equal(true);
      expect(await v4.minterAllowance(signers.minter.address)).to.equal(0n);
      await expect(v4.connect(signers.minter).mint(signers.alice.address, 1n))
        .to.be.revertedWithCustomError(v4, "MinterAllowanceExceeded")
        .withArgs(signers.minter.address, 0n, 1n);
    });

    it("grants MINTER_ROLE to a new minter named in initializeV4", async function () {
      const { ethers, upgradesApi, proxyAddress, signers, masterMinter, minter2 } = await v3Fixture();
      const v4 = (await upgradesApi.upgradeProxy(
        proxyAddress,
        await ethers.getContractFactory("LKRCV4", signers.upgrader),
        { kind: "uups", call: { fn: "initializeV4", args: [masterMinter.address, [minter2.address], [units(5n)]] } },
      )) as unknown as LKRCV4;

      expect(await v4.isMinter(minter2.address)).to.equal(true);
      expect(await v4.minterAllowance(minter2.address)).to.equal(units(5n));
    });

    it("rejects a zero master minter, a zero minter and mismatched arrays", async function () {
      const { ethers, upgradesApi, proxyAddress, signers, masterMinter } = await v3Fixture();
      const factory = await ethers.getContractFactory("LKRCV4", signers.upgrader);
      const token = factory.attach(proxyAddress) as unknown as LKRCV4;
      const cases: [string, string[], bigint[], string][] = [
        [ethers.ZeroAddress, [], [], "ZeroAddress"],
        [masterMinter.address, [ethers.ZeroAddress], [1n], "ZeroAddress"],
        [masterMinter.address, [signers.minter.address], [], "ArrayLengthMismatch"],
      ];
      for (const [master, minters, allowances, error] of cases) {
        await expect(
          upgradesApi.upgradeProxy(proxyAddress, factory, {
            kind: "uups",
            call: { fn: "initializeV4", args: [master, minters, allowances] },
          }),
        ).to.be.revertedWithCustomError(token, error);
      }
    });

    it("initializeV4 runs only once", async function () {
      const { token, signers, masterMinter } = await v4Fixture();
      await expect(
        token.connect(signers.upgrader).initializeV4(masterMinter.address, [], []),
      ).to.be.revertedWithCustomError(token, "InvalidInitialization");
    });
  });

  describe("configureMinter", function () {
    it("adds a minter with an allowance", async function () {
      const { token, masterMinter, minter2, signers } = await v4Fixture();

      await expect(token.connect(masterMinter).configureMinter(minter2.address, units(50n)))
        .to.emit(token, "MinterConfigured")
        .withArgs(minter2.address, units(50n));
      expect(await token.isMinter(minter2.address)).to.equal(true);
      expect(await token.minterAllowance(minter2.address)).to.equal(units(50n));

      await token.connect(minter2).mint(signers.bob.address, units(50n));
      expect(await token.minterAllowance(minter2.address)).to.equal(0n);
    });

    it("replaces the allowance rather than adding to it", async function () {
      const { token, masterMinter, signers } = await v4Fixture();
      const { minter } = signers;

      await token.connect(masterMinter).configureMinter(minter.address, units(7n));
      expect(await token.minterAllowance(minter.address)).to.equal(units(7n));
      await token.connect(masterMinter).configureMinter(minter.address, 0n);
      expect(await token.minterAllowance(minter.address)).to.equal(0n);
      expect(await token.isMinter(minter.address)).to.equal(true);
    });

    it("refuses the zero address", async function () {
      const { token, masterMinter, ethers } = await v4Fixture();
      await expect(token.connect(masterMinter).configureMinter(ethers.ZeroAddress, 1n)).to.be.revertedWithCustomError(
        token,
        "ZeroAddress",
      );
    });

    it("only MASTER_MINTER_ROLE can configure or remove minters", async function () {
      const { token, signers, minter2 } = await v4Fixture();
      const role = await token.MASTER_MINTER_ROLE();

      for (const caller of [signers.admin, signers.minter, signers.upgrader, signers.pauser, signers.alice]) {
        await expect(token.connect(caller).configureMinter(minter2.address, 1n))
          .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
          .withArgs(caller.address, role);
        await expect(token.connect(caller).removeMinter(signers.minter.address))
          .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
          .withArgs(caller.address, role);
      }
    });

    it("the admin can no longer grant MINTER_ROLE directly, but can appoint a master minter", async function () {
      const { token, signers, minter2 } = await v4Fixture();
      const { admin } = signers;

      await expect(token.connect(admin).grantRole(await token.MINTER_ROLE(), minter2.address))
        .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
        .withArgs(admin.address, await token.MASTER_MINTER_ROLE());

      await token.connect(admin).grantRole(await token.MASTER_MINTER_ROLE(), admin.address);
      await token.connect(admin).configureMinter(minter2.address, 1n);
      expect(await token.minterAllowance(minter2.address)).to.equal(1n);
    });
  });

  describe("mint", function () {
    it("takes each mint off the minter's allowance, up to exactly all of it", async function () {
      const { token, signers } = await v4Fixture();
      const { minter, bob } = signers;

      await token.connect(minter).mint(bob.address, units(30n));
      expect(await token.minterAllowance(minter.address)).to.equal(units(70n));
      await token.connect(minter).mint(bob.address, units(70n));
      expect(await token.minterAllowance(minter.address)).to.equal(0n);
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY + 100n));
    });

    it("refuses a mint above the allowance and leaves it unchanged", async function () {
      const { token, signers } = await v4Fixture();
      const { minter, bob } = signers;

      await expect(token.connect(minter).mint(bob.address, units(100n) + 1n))
        .to.be.revertedWithCustomError(token, "MinterAllowanceExceeded")
        .withArgs(minter.address, units(100n), units(100n) + 1n);
      expect(await token.minterAllowance(minter.address)).to.equal(units(100n));
      expect(await token.balanceOf(bob.address)).to.equal(0n);
    });

    it("keeps each minter's allowance separate", async function () {
      const { token, signers, masterMinter, minter2 } = await v4Fixture();
      const { minter, bob } = signers;

      await token.connect(masterMinter).configureMinter(minter2.address, units(10n));
      await token.connect(minter2).mint(bob.address, units(10n));
      expect(await token.minterAllowance(minter2.address)).to.equal(0n);
      expect(await token.minterAllowance(minter.address)).to.equal(units(100n));
    });

    it("burning does not give the allowance back", async function () {
      const { token, signers } = await v4Fixture();
      const { minter } = signers;

      await token.connect(minter).mint(minter.address, units(40n));
      await token.connect(minter).burn(units(40n));
      expect(await token.minterAllowance(minter.address)).to.equal(units(60n));
    });

    it("still needs MINTER_ROLE", async function () {
      const { token, signers } = await v4Fixture();
      await expect(token.connect(signers.alice).mint(signers.alice.address, 1n))
        .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
        .withArgs(signers.alice.address, await token.MINTER_ROLE());
    });

    it("uses no allowance when the mint fails for pause or blacklist", async function () {
      const { token, signers } = await v4Fixture();
      const { minter, pauser, blacklister, bob } = signers;

      await token.connect(blacklister).addToBlacklist(bob.address);
      await expect(token.connect(minter).mint(bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(bob.address);

      await token.connect(pauser).pause();
      await expect(token.connect(minter).mint(signers.alice.address, 1n)).to.be.revertedWithCustomError(
        token,
        "EnforcedPause",
      );
      expect(await token.minterAllowance(minter.address)).to.equal(units(100n));
    });
  });

  describe("removing a minter", function () {
    it("removeMinter takes the role and clears the allowance", async function () {
      const { token, signers, masterMinter } = await v4Fixture();
      const { minter } = signers;

      await expect(token.connect(masterMinter).removeMinter(minter.address))
        .to.emit(token, "MinterRemoved")
        .withArgs(minter.address);
      expect(await token.isMinter(minter.address)).to.equal(false);
      expect(await token.minterAllowance(minter.address)).to.equal(0n);
      await expect(token.connect(minter).mint(minter.address, 1n)).to.be.revertedWithCustomError(
        token,
        "AccessControlUnauthorizedAccount",
      );
    });

    it("removeMinter refuses an account that is not a minter", async function () {
      const { token, masterMinter, minter2 } = await v4Fixture();
      await expect(token.connect(masterMinter).removeMinter(minter2.address))
        .to.be.revertedWithCustomError(token, "NotMinter")
        .withArgs(minter2.address);
    });

    it("a minter added back starts from the new allowance only", async function () {
      const { token, signers, masterMinter } = await v4Fixture();
      const { minter } = signers;

      await token.connect(masterMinter).removeMinter(minter.address);
      await token.connect(masterMinter).configureMinter(minter.address, units(3n));
      expect(await token.minterAllowance(minter.address)).to.equal(units(3n));
    });

    it("revokeRole and renounceRole also clear the allowance", async function () {
      const { token, signers, masterMinter, minter2 } = await v4Fixture();
      const { minter } = signers;
      const minterRole = await token.MINTER_ROLE();

      await expect(token.connect(masterMinter).revokeRole(minterRole, minter.address))
        .to.emit(token, "MinterRemoved")
        .withArgs(minter.address);
      expect(await token.minterAllowance(minter.address)).to.equal(0n);

      await token.connect(masterMinter).configureMinter(minter2.address, units(9n));
      await expect(token.connect(minter2).renounceRole(minterRole, minter2.address))
        .to.emit(token, "MinterRemoved")
        .withArgs(minter2.address);
      expect(await token.minterAllowance(minter2.address)).to.equal(0n);
    });
  });
});
