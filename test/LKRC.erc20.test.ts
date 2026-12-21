import { expect } from "chai";
import { fixture, INITIAL_SUPPLY, units } from "./helpers/fixture.js";

const PANIC_OVERFLOW = 0x11;

describe("LKRC ERC20 behaviour", function () {
  describe("transfer", function () {
    it("moves the exact amount, emits Transfer and leaves the supply alone", async function () {
      const { token, signers } = await fixture();
      const { alice, bob } = signers;

      await expect(token.connect(alice).transfer(bob.address, 123n))
        .to.emit(token, "Transfer")
        .withArgs(alice.address, bob.address, 123n);
      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n) - 123n);
      expect(await token.balanceOf(bob.address)).to.equal(123n);
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY));
    });

    it("returns true", async function () {
      const { token, signers } = await fixture();
      expect(await token.connect(signers.alice).transfer.staticCall(signers.bob.address, 1n)).to.equal(true);
    });

    it("can move the whole balance but not one wei more", async function () {
      const { token, signers } = await fixture();
      const { alice, bob } = signers;
      const balance = await token.balanceOf(alice.address);

      await expect(token.connect(alice).transfer(bob.address, balance + 1n))
        .to.be.revertedWithCustomError(token, "ERC20InsufficientBalance")
        .withArgs(alice.address, balance, balance + 1n);

      await token.connect(alice).transfer(bob.address, balance);
      expect(await token.balanceOf(alice.address)).to.equal(0n);
      expect(await token.balanceOf(bob.address)).to.equal(balance);
    });

    it("allows zero amounts, even from an empty account", async function () {
      const { token, signers } = await fixture();
      const { alice, bob } = signers;

      await expect(token.connect(bob).transfer(alice.address, 0n))
        .to.emit(token, "Transfer")
        .withArgs(bob.address, alice.address, 0n);
    });

    it("does not create or lose funds on a self transfer", async function () {
      const { token, signers } = await fixture();
      const { alice } = signers;
      const balance = await token.balanceOf(alice.address);

      await token.connect(alice).transfer(alice.address, balance);
      expect(await token.balanceOf(alice.address)).to.equal(balance);
    });

    it("rejects the zero address, so a transfer cannot be used as a burn", async function () {
      const { ethers, token, signers } = await fixture();

      await expect(token.connect(signers.alice).transfer(ethers.ZeroAddress, 1n))
        .to.be.revertedWithCustomError(token, "ERC20InvalidReceiver")
        .withArgs(ethers.ZeroAddress);
    });
  });

  describe("approve", function () {
    it("sets the allowance, emits Approval and returns true", async function () {
      const { token, signers } = await fixture();
      const { alice, bob } = signers;

      expect(await token.connect(alice).approve.staticCall(bob.address, 50n)).to.equal(true);
      await expect(token.connect(alice).approve(bob.address, 50n))
        .to.emit(token, "Approval")
        .withArgs(alice.address, bob.address, 50n);
      expect(await token.allowance(alice.address, bob.address)).to.equal(50n);
      expect(await token.allowance(bob.address, alice.address)).to.equal(0n);
    });

    it("overwrites the previous allowance instead of adding to it, and can clear it", async function () {
      const { token, signers } = await fixture();
      const { alice, bob } = signers;

      await token.connect(alice).approve(bob.address, 50n);
      await token.connect(alice).approve(bob.address, 20n);
      expect(await token.allowance(alice.address, bob.address)).to.equal(20n);

      await token.connect(alice).approve(bob.address, 0n);
      await expect(token.connect(bob).transferFrom(alice.address, bob.address, 1n))
        .to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance")
        .withArgs(bob.address, 0n, 1n);
    });

    it("rejects the zero address as spender", async function () {
      const { ethers, token, signers } = await fixture();

      await expect(token.connect(signers.alice).approve(ethers.ZeroAddress, 1n))
        .to.be.revertedWithCustomError(token, "ERC20InvalidSpender")
        .withArgs(ethers.ZeroAddress);
    });
  });

  describe("transferFrom", function () {
    it("spends the allowance down to zero and no further", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, carol } = signers;
      await token.connect(alice).approve(bob.address, 100n);

      await expect(token.connect(bob).transferFrom(alice.address, carol.address, 60n))
        .to.emit(token, "Transfer")
        .withArgs(alice.address, carol.address, 60n);
      expect(await token.allowance(alice.address, bob.address)).to.equal(40n);

      await expect(token.connect(bob).transferFrom(alice.address, carol.address, 41n))
        .to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance")
        .withArgs(bob.address, 40n, 41n);

      await token.connect(bob).transferFrom(alice.address, carol.address, 40n);
      expect(await token.allowance(alice.address, bob.address)).to.equal(0n);
      expect(await token.balanceOf(carol.address)).to.equal(100n);
      expect(await token.balanceOf(bob.address)).to.equal(0n);
    });

    it("does not decrease an unlimited allowance", async function () {
      const { ethers, token, signers } = await fixture();
      const { alice, bob, carol } = signers;

      await token.connect(alice).approve(bob.address, ethers.MaxUint256);
      await token.connect(bob).transferFrom(alice.address, carol.address, 100n);
      expect(await token.allowance(alice.address, bob.address)).to.equal(ethers.MaxUint256);
    });

    it("keeps the allowance when the owner's balance is too low", async function () {
      const { token, signers } = await fixture();
      const { alice, bob } = signers;
      const balance = await token.balanceOf(alice.address);
      await token.connect(alice).approve(bob.address, balance + 1n);

      await expect(token.connect(bob).transferFrom(alice.address, bob.address, balance + 1n))
        .to.be.revertedWithCustomError(token, "ERC20InsufficientBalance")
        .withArgs(alice.address, balance, balance + 1n);
      expect(await token.allowance(alice.address, bob.address)).to.equal(balance + 1n);
    });

    it("needs an allowance even when the owner is the caller or the caller holds a role", async function () {
      const { token, signers } = await fixture();
      const { alice, bob } = signers;

      for (const caller of [alice, signers.admin, signers.minter, signers.blacklister]) {
        await expect(token.connect(caller).transferFrom(alice.address, bob.address, 1n))
          .to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance")
          .withArgs(caller.address, 0n, 1n);
      }
    });

    it("rejects the zero address as recipient", async function () {
      const { ethers, token, signers } = await fixture();
      const { alice, bob } = signers;
      await token.connect(alice).approve(bob.address, 1n);

      await expect(
        token.connect(bob).transferFrom(alice.address, ethers.ZeroAddress, 1n),
      ).to.be.revertedWithCustomError(token, "ERC20InvalidReceiver");
    });
  });

  describe("mint", function () {
    it("takes the amount in wei and raises the supply by exactly that", async function () {
      const { token, signers } = await fixture();

      await token.connect(signers.minter).mint(signers.bob.address, 1n);
      expect(await token.balanceOf(signers.bob.address)).to.equal(1n);
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY) + 1n);
    });

    it("rejects the zero address", async function () {
      const { ethers, token, signers } = await fixture();

      // The zero address is never whitelisted, so the whitelist refuses it first.
      await expect(token.connect(signers.minter).mint(ethers.ZeroAddress, 1n))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(ethers.ZeroAddress);

      await token.connect(signers.admin).setWhitelistEnabled(false);
      await expect(token.connect(signers.minter).mint(ethers.ZeroAddress, 1n))
        .to.be.revertedWithCustomError(token, "ERC20InvalidReceiver")
        .withArgs(ethers.ZeroAddress);
    });

    it("has no cap below uint256, and overflowing the supply reverts instead of wrapping", async function () {
      const { ethers, token, signers } = await fixture();
      const { minter, bob } = signers;
      const headroom = ethers.MaxUint256 - (await token.totalSupply());
      await token.connect(signers.masterMinter).configureMinter(minter.address, ethers.MaxUint256);

      await expect(token.connect(minter).mint(bob.address, headroom + 1n)).to.be.revertedWithPanic(PANIC_OVERFLOW);
      await token.connect(minter).mint(bob.address, headroom);
      expect(await token.totalSupply()).to.equal(ethers.MaxUint256);
      await expect(token.connect(minter).mint(bob.address, 1n)).to.be.revertedWithPanic(PANIC_OVERFLOW);
    });
  });

  describe("burn", function () {
    it("emits a Transfer to the zero address and touches nobody else", async function () {
      const { ethers, token, signers } = await fixture();
      const { minter, alice } = signers;
      await token.connect(minter).mint(minter.address, 10n);

      await expect(token.connect(minter).burn(10n))
        .to.emit(token, "Transfer")
        .withArgs(minter.address, ethers.ZeroAddress, 10n);
      expect(await token.balanceOf(minter.address)).to.equal(0n);
      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n));
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY));
    });

    it("cannot burn more than the minter holds", async function () {
      const { token, signers } = await fixture();
      const { minter } = signers;
      await token.connect(minter).mint(minter.address, 10n);

      await expect(token.connect(minter).burn(11n))
        .to.be.revertedWithCustomError(token, "ERC20InsufficientBalance")
        .withArgs(minter.address, 10n, 11n);
    });

    it("is not available to a holder without MINTER_ROLE", async function () {
      const { token, signers } = await fixture();

      await expect(token.connect(signers.alice).burn(1n))
        .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
        .withArgs(signers.alice.address, await token.MINTER_ROLE());
    });
  });

  it("rejects plain ETH sent to the token", async function () {
    const { ethers, proxyAddress, signers } = await fixture();

    await expect(signers.alice.sendTransaction({ to: proxyAddress, value: 1n })).to.be.revert(ethers);
    expect(await ethers.provider.getBalance(proxyAddress)).to.equal(0n);
  });
});
