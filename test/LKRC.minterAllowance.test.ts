import { expect } from "chai";
import { fixture, INITIAL_SUPPLY, units } from "./helpers/fixture.js";

describe("LKRC minter allowances", function () {
  /** The fixture with the minter's allowance set to 100 LKRC. `minter2` is not a minter. */
  async function allowanceFixture() {
    const base = await fixture();
    const { ethers, token, signers } = base;
    const masterMinter = signers.masterMinter;
    const minter2 = (await ethers.getSigners())[9]!;
    await token.connect(masterMinter).configureMinter(signers.minter.address, units(100n));
    return { ...base, masterMinter, minter2 };
  }

  it("makes MASTER_MINTER_ROLE the admin of MINTER_ROLE", async function () {
    const { token } = await allowanceFixture();
    expect(await token.getRoleAdmin(await token.MINTER_ROLE())).to.equal(await token.MASTER_MINTER_ROLE());
    expect(await token.getRoleAdmin(await token.MASTER_MINTER_ROLE())).to.equal(await token.DEFAULT_ADMIN_ROLE());
  });

  describe("configureMinter", function () {
    it("adds a minter with an allowance", async function () {
      const { token, masterMinter, minter2, signers } = await allowanceFixture();

      await expect(token.connect(masterMinter).configureMinter(minter2.address, units(50n)))
        .to.emit(token, "MinterConfigured")
        .withArgs(minter2.address, units(50n));
      expect(await token.isMinter(minter2.address)).to.equal(true);
      expect(await token.minterAllowance(minter2.address)).to.equal(units(50n));

      await token.connect(minter2).mint(signers.bob.address, units(50n));
      expect(await token.minterAllowance(minter2.address)).to.equal(0n);
    });

    it("replaces the allowance rather than adding to it", async function () {
      const { token, masterMinter, signers } = await allowanceFixture();
      const { minter } = signers;

      await token.connect(masterMinter).configureMinter(minter.address, units(7n));
      expect(await token.minterAllowance(minter.address)).to.equal(units(7n));
      await token.connect(masterMinter).configureMinter(minter.address, 0n);
      expect(await token.minterAllowance(minter.address)).to.equal(0n);
      expect(await token.isMinter(minter.address)).to.equal(true);
    });

    it("refuses the zero address", async function () {
      const { token, masterMinter, ethers } = await allowanceFixture();
      await expect(token.connect(masterMinter).configureMinter(ethers.ZeroAddress, 1n)).to.be.revertedWithCustomError(
        token,
        "ZeroAddress",
      );
    });

    it("only MASTER_MINTER_ROLE can configure or remove minters", async function () {
      const { token, signers, minter2 } = await allowanceFixture();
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
      const { token, signers, minter2 } = await allowanceFixture();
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
      const { token, signers } = await allowanceFixture();
      const { minter, bob } = signers;

      await token.connect(minter).mint(bob.address, units(30n));
      expect(await token.minterAllowance(minter.address)).to.equal(units(70n));
      await token.connect(minter).mint(bob.address, units(70n));
      expect(await token.minterAllowance(minter.address)).to.equal(0n);
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY + 100n));
    });

    it("refuses a mint above the allowance and leaves it unchanged", async function () {
      const { token, signers } = await allowanceFixture();
      const { minter, bob } = signers;

      await expect(token.connect(minter).mint(bob.address, units(100n) + 1n))
        .to.be.revertedWithCustomError(token, "MinterAllowanceExceeded")
        .withArgs(minter.address, units(100n), units(100n) + 1n);
      expect(await token.minterAllowance(minter.address)).to.equal(units(100n));
      expect(await token.balanceOf(bob.address)).to.equal(0n);
    });

    it("keeps each minter's allowance separate", async function () {
      const { token, signers, masterMinter, minter2 } = await allowanceFixture();
      const { minter, bob } = signers;

      await token.connect(masterMinter).configureMinter(minter2.address, units(10n));
      await token.connect(minter2).mint(bob.address, units(10n));
      expect(await token.minterAllowance(minter2.address)).to.equal(0n);
      expect(await token.minterAllowance(minter.address)).to.equal(units(100n));
    });

    it("burning does not give the allowance back", async function () {
      const { token, signers } = await allowanceFixture();
      const { minter } = signers;

      await token.connect(minter).mint(minter.address, units(40n));
      await token.connect(minter).burn(units(40n));
      expect(await token.minterAllowance(minter.address)).to.equal(units(60n));
    });

    it("still needs MINTER_ROLE", async function () {
      const { token, signers } = await allowanceFixture();
      await expect(token.connect(signers.alice).mint(signers.alice.address, 1n))
        .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
        .withArgs(signers.alice.address, await token.MINTER_ROLE());
    });

    it("uses no allowance when the mint fails for pause or blacklist", async function () {
      const { token, signers } = await allowanceFixture();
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

    it("refuses a blacklisted minter, which keeps its role and allowance until removed", async function () {
      const { token, signers } = await allowanceFixture();
      const { minter, blacklister, alice } = signers;
      const before = await token.totalSupply();

      await token.connect(blacklister).addToBlacklist(minter.address);
      await expect(token.connect(minter).mint(alice.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(minter.address);
      expect(await token.totalSupply()).to.equal(before);
      expect(await token.isMinter(minter.address)).to.equal(true);
      expect(await token.minterAllowance(minter.address)).to.equal(units(100n));

      await token.connect(blacklister).removeFromBlacklist(minter.address);
      await token.connect(minter).mint(alice.address, 1n);
      expect(await token.totalSupply()).to.equal(before + 1n);
    });
  });

  describe("incrementMinterAllowance and decrementMinterAllowance", function () {
    it("adds to what is left", async function () {
      const { token, masterMinter, signers } = await allowanceFixture();
      const { minter, alice } = signers;
      await token.connect(minter).mint(alice.address, units(30n));

      await expect(token.connect(masterMinter).incrementMinterAllowance(minter.address, units(5n)))
        .to.emit(token, "MinterAllowanceIncremented")
        .withArgs(minter.address, units(5n), units(75n));
      expect(await token.minterAllowance(minter.address)).to.equal(units(75n));
    });

    it("takes off what is left, stopping at zero", async function () {
      const { token, masterMinter, signers } = await allowanceFixture();
      const { minter } = signers;

      await expect(token.connect(masterMinter).decrementMinterAllowance(minter.address, units(40n)))
        .to.emit(token, "MinterAllowanceDecremented")
        .withArgs(minter.address, units(40n), units(60n));
      expect(await token.minterAllowance(minter.address)).to.equal(units(60n));

      // More than is left takes it to zero, and the event says how much was really taken.
      await expect(token.connect(masterMinter).decrementMinterAllowance(minter.address, units(1_000n)))
        .to.emit(token, "MinterAllowanceDecremented")
        .withArgs(minter.address, units(60n), 0n);
      expect(await token.minterAllowance(minter.address)).to.equal(0n);
      expect(await token.isMinter(minter.address)).to.equal(true);
    });

    it("a minter that mints first cannot end up above its old allowance, unlike with configureMinter", async function () {
      const { token, masterMinter, minter2, signers } = await allowanceFixture();
      const { minter, alice } = signers;
      const before = await token.totalSupply();

      // The master minter means to lower 100 to 10. The minter gets its mint in first.
      await token.connect(minter).mint(alice.address, units(100n));
      await token.connect(masterMinter).decrementMinterAllowance(minter.address, units(90n));
      await expect(token.connect(minter).mint(alice.address, 1n)).to.be.revertedWithCustomError(
        token,
        "MinterAllowanceExceeded",
      );
      expect(await token.totalSupply()).to.equal(before + units(100n));

      // The same with configureMinter leaves the minter 10 more to mint: 110 in total.
      await token.connect(masterMinter).configureMinter(minter2.address, units(100n));
      await token.connect(minter2).mint(alice.address, units(100n));
      await token.connect(masterMinter).configureMinter(minter2.address, units(10n));
      await token.connect(minter2).mint(alice.address, units(10n));
      expect(await token.totalSupply()).to.equal(before + units(210n));
    });

    it("refuses an account that is not a minter, and a change of zero", async function () {
      const { token, masterMinter, minter2, signers } = await allowanceFixture();
      const asMaster = token.connect(masterMinter);

      for (const call of [asMaster.incrementMinterAllowance, asMaster.decrementMinterAllowance]) {
        await expect(call(minter2.address, 1n))
          .to.be.revertedWithCustomError(token, "NotMinter")
          .withArgs(minter2.address);
        await expect(call(signers.minter.address, 0n)).to.be.revertedWithCustomError(token, "ZeroAllowanceChange");
      }
      expect(await token.isMinter(minter2.address)).to.equal(false);
      expect(await token.minterAllowance(minter2.address)).to.equal(0n);
    });

    it("refuses an increment past the largest number", async function () {
      const { token, masterMinter, ethers, signers } = await allowanceFixture();
      await expect(
        token.connect(masterMinter).incrementMinterAllowance(signers.minter.address, ethers.MaxUint256),
      ).to.be.revertedWithPanic(0x11);
      expect(await token.minterAllowance(signers.minter.address)).to.equal(units(100n));
    });

    it("only MASTER_MINTER_ROLE can call them", async function () {
      const { token, signers } = await allowanceFixture();
      const role = await token.MASTER_MINTER_ROLE();
      for (const caller of [signers.admin, signers.minter, signers.alice]) {
        await expect(token.connect(caller).incrementMinterAllowance(signers.minter.address, 1n))
          .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
          .withArgs(caller.address, role);
        await expect(token.connect(caller).decrementMinterAllowance(signers.minter.address, 1n))
          .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
          .withArgs(caller.address, role);
      }
    });

    it("work while paused, like configureMinter", async function () {
      const { token, masterMinter, signers } = await allowanceFixture();
      await token.connect(signers.pauser).pause();
      await token.connect(masterMinter).decrementMinterAllowance(signers.minter.address, units(1n));
      await token.connect(masterMinter).incrementMinterAllowance(signers.minter.address, units(2n));
      expect(await token.minterAllowance(signers.minter.address)).to.equal(units(101n));
    });
  });

  describe("removing a minter", function () {
    it("removeMinter takes the role and clears the allowance", async function () {
      const { token, signers, masterMinter } = await allowanceFixture();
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
      const { token, masterMinter, minter2 } = await allowanceFixture();
      await expect(token.connect(masterMinter).removeMinter(minter2.address))
        .to.be.revertedWithCustomError(token, "NotMinter")
        .withArgs(minter2.address);
    });

    it("a minter added back starts from the new allowance only", async function () {
      const { token, signers, masterMinter } = await allowanceFixture();
      const { minter } = signers;

      await token.connect(masterMinter).removeMinter(minter.address);
      await token.connect(masterMinter).configureMinter(minter.address, units(3n));
      expect(await token.minterAllowance(minter.address)).to.equal(units(3n));
    });

    it("revokeRole and renounceRole also clear the allowance", async function () {
      const { token, signers, masterMinter, minter2 } = await allowanceFixture();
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
