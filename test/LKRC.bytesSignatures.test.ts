import { expect } from "chai";
import type { Signer, TypedDataDomain } from "ethers";
import { connectionPromise, units, whitelistOnly } from "./helpers/fixture.js";

const PERMIT = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};
const AUTH_FIELDS = [
  { name: "from", type: "address" },
  { name: "to", type: "address" },
  { name: "value", type: "uint256" },
  { name: "validAfter", type: "uint256" },
  { name: "validBefore", type: "uint256" },
  { name: "nonce", type: "bytes32" },
];
const TRANSFER = { TransferWithAuthorization: AUTH_FIELDS };
const RECEIVE = { ReceiveWithAuthorization: AUTH_FIELDS };
const CANCEL = {
  CancelAuthorization: [
    { name: "authorizer", type: "address" },
    { name: "nonce", type: "bytes32" },
  ],
};

// The overloads that take the signature as bytes, and the `v`, `r`, `s` permit beside them.
const PERMIT_BYTES = "permit(address,address,uint256,uint256,bytes)";
const PERMIT_VRS = "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)";
const TRANSFER_BYTES = "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)";
const RECEIVE_BYTES = "receiveWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)";
const CANCEL_BYTES = "cancelAuthorization(address,bytes32,bytes)";

describe("LKRC signatures as bytes", function () {
  async function latest() {
    const { networkHelpers } = await connectionPromise;
    return BigInt(await networkHelpers.time.latest());
  }

  /**
   * Alice and bob hold tokens and are whitelisted. `safe` is a smart account that needs both of
   * their signatures (130 bytes), and `account` one that needs alice's alone (65 bytes). Both are
   * whitelisted and hold 50 LKRC.
   */
  async function bytesFixture() {
    const base = await whitelistOnly((s) => [s.admin, s.alice, s.bob]);
    const { ethers, proxyAddress, token, signers } = base;
    const { alice, bob, whitelister } = signers;
    const relayer = (await ethers.getSigners())[10]!;
    const { chainId } = await ethers.provider.getNetwork();
    const domain: TypedDataDomain = {
      name: await token.name(),
      version: "1",
      chainId,
      verifyingContract: proxyAddress,
    };

    const safe = await (
      await ethers.getContractFactory("ERC1271TwoOwnerWalletMock")
    ).deploy(alice.address, bob.address);
    const account = await (await ethers.getContractFactory("ERC1271WalletMock")).deploy(alice.address);
    const safeAddress = await safe.getAddress();
    const accountAddress = await account.getAddress();
    for (const wallet of [safeAddress, accountAddress]) {
      await token.connect(whitelister).addToWhitelist(wallet);
      await token.connect(alice).transfer(wallet, units(50n));
    }

    /** The signatures of `signersOf`, one after the other, over one typed message. */
    async function sign(signersOf: Signer[], types: Record<string, typeof AUTH_FIELDS>, message: object) {
      const parts = [];
      for (const signer of signersOf) parts.push(await signer.signTypedData(domain, types, message));
      return ethers.concat(parts);
    }

    async function permitMessage(owner: string, spender: string, value: bigint) {
      return { owner, spender, value, nonce: await token.nonces(owner), deadline: (await latest()) + 3600n };
    }

    async function authMessage(from: string, to: string, value: bigint) {
      return {
        from,
        to,
        value,
        validAfter: 0n,
        validBefore: (await latest()) + 3600n,
        nonce: ethers.hexlify(ethers.randomBytes(32)),
      };
    }

    return { ...base, relayer, safeAddress, accountAddress, sign, permitMessage, authMessage };
  }

  it("exposes the permit type hash", async function () {
    const { token, ethers } = await bytesFixture();
    expect(await token.PERMIT_TYPEHASH()).to.equal(
      ethers.id("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
    );
  });

  describe("permit", function () {
    it("takes a holder's ordinary signature, and shares its nonce with the v, r, s permit", async function () {
      const { token, ethers, signers, relayer, sign, permitMessage } = await bytesFixture();
      const { alice, bob } = signers;
      const m = await permitMessage(alice.address, bob.address, units(40n));
      const signature = await sign([alice], PERMIT, m);

      await expect(token.connect(relayer)[PERMIT_BYTES](m.owner, m.spender, m.value, m.deadline, signature))
        .to.emit(token, "Approval")
        .withArgs(alice.address, bob.address, units(40n));
      expect(await token.allowance(alice.address, bob.address)).to.equal(units(40n));
      expect(await token.nonces(alice.address)).to.equal(1n);

      // The same signature cannot be used again, through either function.
      await expect(token[PERMIT_BYTES](m.owner, m.spender, m.value, m.deadline, signature))
        .to.be.revertedWithCustomError(token, "InvalidPermitSignature")
        .withArgs(alice.address);
      const { v, r, s } = ethers.Signature.from(signature);
      await expect(token[PERMIT_VRS](m.owner, m.spender, m.value, m.deadline, v, r, s)).to.be.revertedWithCustomError(
        token,
        "ERC2612InvalidSigner",
      );
    });

    it("takes a smart account's signature, of 65 bytes or longer", async function () {
      const { token, signers, relayer, safeAddress, accountAddress, sign, permitMessage } = await bytesFixture();
      const { alice, bob, carol } = signers;

      const one = await permitMessage(accountAddress, carol.address, units(5n));
      await token
        .connect(relayer)
        [PERMIT_BYTES](one.owner, one.spender, one.value, one.deadline, await sign([alice], PERMIT, one));
      expect(await token.allowance(accountAddress, carol.address)).to.equal(units(5n));

      const two = await permitMessage(safeAddress, carol.address, units(7n));
      const signature = await sign([alice, bob], PERMIT, two);
      expect((signature.length - 2) / 2).to.equal(130);
      await token.connect(relayer)[PERMIT_BYTES](two.owner, two.spender, two.value, two.deadline, signature);
      expect(await token.allowance(safeAddress, carol.address)).to.equal(units(7n));
      expect(await token.nonces(safeAddress)).to.equal(1n);
    });

    it("refuses a signature the account does not accept, and leaves the nonce unused", async function () {
      const { token, signers, safeAddress, sign, permitMessage } = await bytesFixture();
      const { alice, bob, carol } = signers;
      const m = await permitMessage(safeAddress, carol.address, units(7n));
      const refused = async (signature: string, value = m.value) =>
        expect(token[PERMIT_BYTES](m.owner, m.spender, value, m.deadline, signature))
          .to.be.revertedWithCustomError(token, "InvalidPermitSignature")
          .withArgs(safeAddress);

      await refused(await sign([alice], PERMIT, m)); // one owner of two
      await refused(await sign([bob, alice], PERMIT, m)); // wrong order
      await refused(await sign([alice, carol], PERMIT, m)); // not an owner
      await refused(await sign([alice, bob], PERMIT, m), units(8n)); // another amount
      await refused("0x");
      expect(await token.nonces(safeAddress)).to.equal(0n);
      expect(await token.allowance(safeAddress, carol.address)).to.equal(0n);
    });

    it("refuses someone else's signature for a holder without code", async function () {
      const { token, signers, sign, permitMessage } = await bytesFixture();
      const { alice, bob, carol } = signers;
      const m = await permitMessage(alice.address, carol.address, units(1n));
      await expect(token[PERMIT_BYTES](m.owner, m.spender, m.value, m.deadline, await sign([bob], PERMIT, m)))
        .to.be.revertedWithCustomError(token, "InvalidPermitSignature")
        .withArgs(alice.address);
    });

    it("keeps the deadline and the blacklist rule of permit", async function () {
      const { token, signers, sign, permitMessage } = await bytesFixture();
      const { alice, bob, blacklister } = signers;
      const { networkHelpers } = await connectionPromise;
      const m = await permitMessage(alice.address, bob.address, units(1n));
      const signature = await sign([alice], PERMIT, m);

      for (const account of [alice.address, bob.address]) {
        await token.connect(blacklister).addToBlacklist(account);
        await expect(token[PERMIT_BYTES](m.owner, m.spender, m.value, m.deadline, signature))
          .to.be.revertedWithCustomError(token, "AccountBlacklisted")
          .withArgs(account);
        await token.connect(blacklister).removeFromBlacklist(account);
      }

      await networkHelpers.time.increaseTo(m.deadline + 1n);
      await expect(token[PERMIT_BYTES](m.owner, m.spender, m.value, m.deadline, signature))
        .to.be.revertedWithCustomError(token, "ERC2612ExpiredSignature")
        .withArgs(m.deadline);
    });
  });

  describe("EIP-3009", function () {
    it("transfers on a holder's ordinary signature, once", async function () {
      const { token, signers, relayer, sign, authMessage } = await bytesFixture();
      const { alice, bob } = signers;
      const a = await authMessage(alice.address, bob.address, units(10n));
      const args = [a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce] as const;
      const signature = await sign([alice], TRANSFER, a);
      const before = await token.balanceOf(bob.address);

      await expect(token.connect(relayer)[TRANSFER_BYTES](...args, signature))
        .to.emit(token, "AuthorizationUsed")
        .withArgs(alice.address, a.nonce);
      expect(await token.balanceOf(bob.address)).to.equal(before + units(10n));
      await expect(token.connect(relayer)[TRANSFER_BYTES](...args, signature))
        .to.be.revertedWithCustomError(token, "AuthorizationAlreadyUsed")
        .withArgs(alice.address, a.nonce);
    });

    it("transfers on a smart account's 130 byte signature, which v, r, s cannot carry", async function () {
      const { token, signers, relayer, safeAddress, sign, authMessage } = await bytesFixture();
      const { alice, bob } = signers;
      const a = await authMessage(safeAddress, bob.address, units(20n));
      const args = [a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce] as const;
      const before = await token.balanceOf(bob.address);

      await expect(
        token.connect(relayer)[TRANSFER_BYTES](...args, await sign([alice], TRANSFER, a)),
      ).to.be.revertedWithCustomError(token, "InvalidAuthorizationSignature");
      await token.connect(relayer)[TRANSFER_BYTES](...args, await sign([alice, bob], TRANSFER, a));
      expect(await token.balanceOf(safeAddress)).to.equal(units(30n));
      expect(await token.balanceOf(bob.address)).to.equal(before + units(20n));
    });

    it("receives only when the payee submits, and refuses a transfer-type signature", async function () {
      const { token, signers, relayer, safeAddress, sign, authMessage } = await bytesFixture();
      const { alice, bob } = signers;
      const a = await authMessage(safeAddress, bob.address, units(20n));
      const args = [a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce] as const;
      const signature = await sign([alice, bob], RECEIVE, a);

      await expect(token.connect(relayer)[RECEIVE_BYTES](...args, signature))
        .to.be.revertedWithCustomError(token, "CallerNotPayee")
        .withArgs(relayer.address, bob.address);
      await expect(
        token.connect(bob)[RECEIVE_BYTES](...args, await sign([alice, bob], TRANSFER, a)),
      ).to.be.revertedWithCustomError(token, "InvalidAuthorizationSignature");
      await token.connect(bob)[RECEIVE_BYTES](...args, signature);
      expect(await token.balanceOf(safeAddress)).to.equal(units(30n));
    });

    it("cancels on a smart account's signature, also while paused", async function () {
      const { token, signers, relayer, safeAddress, sign, authMessage } = await bytesFixture();
      const { alice, bob, pauser } = signers;
      const a = await authMessage(safeAddress, bob.address, units(20n));
      const args = [a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce] as const;
      const transfer = await sign([alice, bob], TRANSFER, a);
      const cancel = { authorizer: safeAddress, nonce: a.nonce };

      await token.connect(pauser).pause();
      await expect(
        token.connect(relayer)[CANCEL_BYTES](safeAddress, a.nonce, await sign([alice], CANCEL, cancel)),
      ).to.be.revertedWithCustomError(token, "InvalidAuthorizationSignature");
      await expect(token.connect(relayer)[CANCEL_BYTES](safeAddress, a.nonce, await sign([alice, bob], CANCEL, cancel)))
        .to.emit(token, "AuthorizationCanceled")
        .withArgs(safeAddress, a.nonce);
      await token.connect(pauser).unpause();

      await expect(token.connect(relayer)[TRANSFER_BYTES](...args, transfer))
        .to.be.revertedWithCustomError(token, "AuthorizationAlreadyUsed")
        .withArgs(safeAddress, a.nonce);
    });
  });
});
