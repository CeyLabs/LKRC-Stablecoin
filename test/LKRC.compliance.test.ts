import { expect } from "chai";
import { fixture, INITIAL_SUPPLY, units } from "./helpers/fixture.js";

describe("LKRC pause and blacklist", function () {
  describe("pause", function () {
    it("cannot be paused twice or unpaused while running", async function () {
      const { token, signers } = await fixture();
      const asPauser = token.connect(signers.pauser);

      await expect(asPauser.unpause()).to.be.revertedWithCustomError(token, "ExpectedPause");
      await asPauser.pause();
      await expect(asPauser.pause()).to.be.revertedWithCustomError(token, "EnforcedPause");
      await expect(asPauser.unpause()).to.emit(token, "Unpaused").withArgs(signers.pauser.address);
      expect(await token.paused()).to.equal(false);
    });

    it("blocks zero-value transfers too", async function () {
      const { token, signers } = await fixture();
      await token.connect(signers.pauser).pause();

      await expect(token.connect(signers.alice).transfer(signers.bob.address, 0n)).to.be.revertedWithCustomError(
        token,
        "EnforcedPause",
      );
    });

    it("does not spend the allowance of a transferFrom it blocks", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, pauser } = signers;
      await token.connect(alice).approve(bob.address, 10n);
      await token.connect(pauser).pause();

      await expect(token.connect(bob).transferFrom(alice.address, bob.address, 10n)).to.be.revertedWithCustomError(
        token,
        "EnforcedPause",
      );
      expect(await token.allowance(alice.address, bob.address)).to.equal(10n);
    });

    it("keeps views, role management and every blacklist function working", async function () {
      const { token, signers } = await fixture();
      const { admin, alice, bob, carol, pauser, blacklister } = signers;
      const asBlacklister = token.connect(blacklister);
      await token.connect(pauser).pause();

      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n));
      await asBlacklister.addToBlacklist(alice.address);
      await asBlacklister.addToBlacklistBatch([bob.address, carol.address]);
      expect(await token.isBlacklisted(alice.address)).to.equal(true);
      expect(await token.isBlacklisted(carol.address)).to.equal(true);
      await asBlacklister.removeFromBlacklistBatch([alice.address, bob.address]);
      expect(await token.isBlacklisted(bob.address)).to.equal(false);

      const role = await token.PAUSER_ROLE();
      await token.connect(admin).grantRole(role, alice.address);
      await token.connect(alice).unpause();
      expect(await token.paused()).to.equal(false);
    });
  });

  describe("blacklist management", function () {
    it("starts empty", async function () {
      const { token, signers } = await fixture();
      for (const [name, signer] of Object.entries(signers)) {
        expect(await token.isBlacklisted(signer.address), name).to.equal(false);
        expect(await token.blacklist(signer.address), name).to.equal(false);
      }
    });

    it("accepts empty batches without emitting anything", async function () {
      const { token, signers } = await fixture();
      const asBlacklister = token.connect(signers.blacklister);

      for (const tx of [
        await asBlacklister.addToBlacklistBatch([]),
        await asBlacklister.removeFromBlacklistBatch([]),
      ]) {
        expect((await tx.wait())!.logs.length).to.equal(0);
      }
    });

    it("handles duplicates inside one batch once", async function () {
      const { token, signers } = await fixture();
      const { alice, blacklister } = signers;
      const asBlacklister = token.connect(blacklister);
      const duplicated = [alice.address, alice.address, alice.address];

      const add = await (await asBlacklister.addToBlacklistBatch(duplicated)).wait();
      expect(add!.logs.length).to.equal(1);
      expect(await token.isBlacklisted(alice.address)).to.equal(true);

      const remove = await (await asBlacklister.removeFromBlacklistBatch(duplicated)).wait();
      expect(remove!.logs.length).to.equal(1);
      expect(await token.isBlacklisted(alice.address)).to.equal(false);
    });

    it("emits one event per newly listed or delisted account in a batch", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, blacklister } = signers;
      const asBlacklister = token.connect(blacklister);

      const add = asBlacklister.addToBlacklistBatch([alice.address, bob.address]);
      await expect(add).to.emit(token, "AddedToBlacklist").withArgs(alice.address);
      await expect(add).to.emit(token, "AddedToBlacklist").withArgs(bob.address);

      const remove = asBlacklister.removeFromBlacklistBatch([alice.address, bob.address]);
      await expect(remove).to.emit(token, "RemovedFromBlacklist").withArgs(alice.address);
      await expect(remove).to.emit(token, "RemovedFromBlacklist").withArgs(bob.address);
    });

    it("processes a batch of 200 accounts", async function () {
      const { ethers, token, signers } = await fixture();
      const accounts = Array.from({ length: 200 }, () => ethers.Wallet.createRandom().address);

      const receipt = await (await token.connect(signers.blacklister).addToBlacklistBatch(accounts)).wait();
      expect(receipt!.logs.length).to.equal(200);
      expect(await token.isBlacklisted(accounts[0])).to.equal(true);
      expect(await token.isBlacklisted(accounts[199])).to.equal(true);
    });

    it("stores the list in the lkrc.storage.LKRC ERC-7201 namespace", async function () {
      const { ethers, token, proxyAddress, signers } = await fixture();
      const { alice, blacklister } = signers;
      const coder = ethers.AbiCoder.defaultAbiCoder();

      const inner = BigInt(ethers.id("lkrc.storage.LKRC")) - 1n;
      const namespace = BigInt(ethers.keccak256(coder.encode(["uint256"], [inner]))) & ~0xffn;
      const slot = ethers.keccak256(coder.encode(["address", "uint256"], [alice.address, namespace]));

      expect(BigInt(await ethers.provider.getStorage(proxyAddress, slot))).to.equal(0n);
      await token.connect(blacklister).addToBlacklist(alice.address);
      expect(BigInt(await ethers.provider.getStorage(proxyAddress, slot))).to.equal(1n);
    });
  });

  describe("blacklist enforcement", function () {
    it("blocks zero-value and self transfers of a blacklisted account", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, blacklister } = signers;
      await token.connect(blacklister).addToBlacklist(alice.address);

      for (const to of [bob.address, alice.address]) {
        await expect(token.connect(alice).transfer(to, 0n))
          .to.be.revertedWithCustomError(token, "AccountBlacklisted")
          .withArgs(alice.address);
      }
    });

    it("blocks a transferFrom to a blacklisted recipient and keeps the allowance", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, carol, blacklister } = signers;
      await token.connect(alice).approve(bob.address, 10n);
      await token.connect(blacklister).addToBlacklist(carol.address);

      await expect(token.connect(bob).transferFrom(alice.address, carol.address, 10n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(carol.address);
      expect(await token.allowance(alice.address, bob.address)).to.equal(10n);
    });

    it("leaves other accounts unaffected", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, carol, blacklister } = signers;
      await token.connect(blacklister).addToBlacklist(carol.address);

      await token.connect(alice).transfer(bob.address, 5n);
      expect(await token.balanceOf(bob.address)).to.equal(5n);
    });

    it("restores full use after removal, with balance and allowances intact", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, minter, blacklister } = signers;
      await token.connect(alice).approve(bob.address, 10n);
      await token.connect(blacklister).addToBlacklist(alice.address);
      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n));

      await token.connect(blacklister).removeFromBlacklist(alice.address);
      await token.connect(bob).transferFrom(alice.address, bob.address, 10n);
      await token.connect(alice).transfer(bob.address, 1n);
      await token.connect(minter).mint(alice.address, 1n);
      expect(await token.balanceOf(bob.address)).to.equal(11n);
    });
  });

  describe("destroyBlackFunds", function () {
    it("burns exactly the target's balance and keeps it blacklisted", async function () {
      const { ethers, token, signers } = await fixture();
      const { admin, alice, blacklister } = signers;
      const adminBalance = await token.balanceOf(admin.address);
      await token.connect(blacklister).addToBlacklist(alice.address);

      await expect(token.connect(blacklister).destroyBlackFunds(alice.address))
        .to.emit(token, "Transfer")
        .withArgs(alice.address, ethers.ZeroAddress, units(1_000n));
      expect(await token.isBlacklisted(alice.address)).to.equal(true);
      expect(await token.balanceOf(admin.address)).to.equal(adminBalance);
      expect(await token.balanceOf(blacklister.address)).to.equal(0n);
    });

    it("is a no-op on an empty balance and can be repeated", async function () {
      const { token, signers } = await fixture();
      const { bob, blacklister } = signers;
      await token.connect(blacklister).addToBlacklist(bob.address);

      for (let i = 0; i < 2; i++) {
        await expect(token.connect(blacklister).destroyBlackFunds(bob.address))
          .to.emit(token, "DestroyedBlackFunds")
          .withArgs(bob.address, 0n);
      }
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY));
    });

    it("no longer works once the account is removed from the blacklist", async function () {
      const { token, signers } = await fixture();
      const { alice, blacklister } = signers;
      await token.connect(blacklister).addToBlacklist(alice.address);
      await token.connect(blacklister).removeFromBlacklist(alice.address);

      await expect(token.connect(blacklister).destroyBlackFunds(alice.address))
        .to.be.revertedWithCustomError(token, "AccountNotBlacklisted")
        .withArgs(alice.address);
      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n));
    });
  });

  // These pin down what the contract does today. They are design choices worth knowing about,
  // so a change in any of them should be deliberate.
  describe("current behaviour worth knowing", function () {
    it("a blacklisted minter cannot mint, but can still burn its own balance", async function () {
      const { token, signers } = await fixture();
      const { minter, bob, blacklister } = signers;
      await token.connect(minter).mint(minter.address, 10n);
      await token.connect(blacklister).addToBlacklist(minter.address);

      await expect(token.connect(minter).mint(bob.address, 5n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(minter.address);
      await token.connect(minter).burn(10n);
      expect(await token.balanceOf(bob.address)).to.equal(0n);
      expect(await token.balanceOf(minter.address)).to.equal(0n);
    });

    it("an allowance to a blacklisted spender cannot be revoked and revives on removal", async function () {
      const { token, signers } = await fixture();
      const { alice, bob, blacklister } = signers;
      await token.connect(alice).approve(bob.address, 10n);
      await token.connect(blacklister).addToBlacklist(bob.address);

      await expect(token.connect(alice).approve(bob.address, 0n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(bob.address);

      await token.connect(blacklister).removeFromBlacklist(bob.address);
      await token.connect(bob).transferFrom(alice.address, bob.address, 10n);
      expect(await token.balanceOf(bob.address)).to.equal(10n);
    });

    it("a blacklisted blacklister can remove itself", async function () {
      const { token, signers } = await fixture();
      const asBlacklister = token.connect(signers.blacklister);

      await asBlacklister.addToBlacklist(signers.blacklister.address);
      await asBlacklister.removeFromBlacklist(signers.blacklister.address);
      expect(await token.isBlacklisted(signers.blacklister.address)).to.equal(false);
    });

    it("blacklisting the zero address does not break burns", async function () {
      const { ethers, token, signers } = await fixture();
      const { minter, blacklister } = signers;
      await token.connect(minter).mint(minter.address, 1n);
      await token.connect(blacklister).addToBlacklist(ethers.ZeroAddress);

      await token.connect(minter).mint(minter.address, 1n);
      await token.connect(minter).burn(2n);
      expect(await token.balanceOf(minter.address)).to.equal(0n);
    });
  });
});
