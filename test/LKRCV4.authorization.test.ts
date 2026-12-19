import { expect } from "chai";
import type { Signer, TypedDataDomain } from "ethers";
import { connectionPromise, fixture, units } from "./helpers/fixture.js";
import type { LKRCV4 } from "../types/ethers-contracts/index.js";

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

describe("LKRCV4 EIP-3009 authorizations", function () {
  async function latest() {
    const { networkHelpers } = await connectionPromise;
    return BigInt(await networkHelpers.time.latest());
  }

  /**
   * The V1 fixture upgraded through V2 and V3 to V4. carol whitelists; admin, alice and bob are
   * whitelisted, carol is not. `relayer` submits signatures and is on no list.
   */
  async function v4Fixture() {
    const base = await fixture();
    const { ethers, upgradesApi, proxyAddress, signers } = base;
    const { admin, alice, bob, carol, upgrader, minter } = signers;
    const extra = await ethers.getSigners();
    const masterMinter = extra[8];
    const relayer = extra[10];
    await upgradesApi.upgradeProxy(proxyAddress, await ethers.getContractFactory("LKRCV2", upgrader), {
      kind: "uups",
      call: { fn: "initializeV2", args: [carol.address, [admin.address, alice.address, bob.address]] },
    });
    await upgradesApi.upgradeProxy(proxyAddress, await ethers.getContractFactory("LKRCV3", upgrader), {
      kind: "uups",
      call: { fn: "initializeV3", args: [] },
    });
    const token = (await upgradesApi.upgradeProxy(proxyAddress, await ethers.getContractFactory("LKRCV4", upgrader), {
      kind: "uups",
      call: { fn: "initializeV4", args: [masterMinter.address, [minter.address], [units(100n)]] },
    })) as unknown as LKRCV4;
    const { chainId } = await ethers.provider.getNetwork();
    const domain: TypedDataDomain = {
      name: await token.name(),
      version: "1",
      chainId,
      verifyingContract: proxyAddress,
    };

    type Auth = { from: string; to: string; value: bigint; validAfter: bigint; validBefore: bigint; nonce: string };

    /** `signer` signs a transfer (or receive) authorization. Defaults: valid now for an hour, random nonce. */
    async function signAuth(
      signer: Signer,
      to: string,
      value: bigint,
      opts: {
        kind?: "transfer" | "receive";
        validAfter?: bigint;
        validBefore?: bigint;
        nonce?: string;
        from?: string;
      } = {},
    ) {
      const auth: Auth = {
        from: opts.from ?? (await signer.getAddress()),
        to,
        value,
        validAfter: opts.validAfter ?? 0n,
        validBefore: opts.validBefore ?? (await latest()) + 3600n,
        nonce: opts.nonce ?? ethers.hexlify(ethers.randomBytes(32)),
      };
      const types = opts.kind === "receive" ? RECEIVE : TRANSFER;
      const sig = ethers.Signature.from(await signer.signTypedData(domain, types, auth));
      const args = [
        auth.from,
        auth.to,
        auth.value,
        auth.validAfter,
        auth.validBefore,
        auth.nonce,
        sig.v,
        sig.r,
        sig.s,
      ] as const;
      return { auth, sig, args };
    }

    async function signCancel(signer: Signer, nonce: string, authorizer?: string) {
      const address = authorizer ?? (await signer.getAddress());
      const sig = ethers.Signature.from(await signer.signTypedData(domain, CANCEL, { authorizer: address, nonce }));
      return [address, nonce, sig.v, sig.r, sig.s] as const;
    }

    return { ...base, token, relayer, signAuth, signCancel };
  }

  describe("transferWithAuthorization", function () {
    it("moves the tokens on the holder's signature, submitted by anyone, once", async function () {
      const { token, signers, relayer, signAuth } = await v4Fixture();
      const { alice, bob } = signers;
      const { auth, args } = await signAuth(alice, bob.address, units(10n));

      expect(await token.authorizationState(alice.address, auth.nonce)).to.equal(false);
      await expect(token.connect(relayer).transferWithAuthorization(...args))
        .to.emit(token, "AuthorizationUsed")
        .withArgs(alice.address, auth.nonce)
        .and.to.emit(token, "Transfer")
        .withArgs(alice.address, bob.address, units(10n));
      expect(await token.balanceOf(bob.address)).to.equal(units(10n));
      expect(await token.balanceOf(alice.address)).to.equal(units(990n));
      expect(await token.authorizationState(alice.address, auth.nonce)).to.equal(true);

      await expect(token.connect(relayer).transferWithAuthorization(...args))
        .to.be.revertedWithCustomError(token, "AuthorizationAlreadyUsed")
        .withArgs(alice.address, auth.nonce);
    });

    it("accepts authorizations in any order", async function () {
      const { token, signers, relayer, signAuth } = await v4Fixture();
      const { alice, bob } = signers;
      const first = await signAuth(alice, bob.address, 1n);
      const second = await signAuth(alice, bob.address, 2n);

      await token.connect(relayer).transferWithAuthorization(...second.args);
      await token.connect(relayer).transferWithAuthorization(...first.args);
      expect(await token.balanceOf(bob.address)).to.equal(3n);
    });

    it("only works strictly between validAfter and validBefore", async function () {
      const { token, signers, relayer, signAuth } = await v4Fixture();
      const { alice, bob } = signers;
      const { networkHelpers } = await connectionPromise;
      const now = await latest();

      const early = await signAuth(alice, bob.address, 1n, { validAfter: now + 100n, validBefore: now + 1000n });
      await expect(token.connect(relayer).transferWithAuthorization(...early.args))
        .to.be.revertedWithCustomError(token, "AuthorizationNotYetValid")
        .withArgs(now + 100n);

      await networkHelpers.time.setNextBlockTimestamp(now + 101n);
      await token.connect(relayer).transferWithAuthorization(...early.args);

      const late = await signAuth(alice, bob.address, 1n, { validBefore: now + 200n });
      await networkHelpers.time.setNextBlockTimestamp(now + 200n);
      await expect(token.connect(relayer).transferWithAuthorization(...late.args))
        .to.be.revertedWithCustomError(token, "AuthorizationExpired")
        .withArgs(now + 200n);
    });

    it("refuses a signature from someone else, a changed field, or the receive type", async function () {
      const { token, signers, relayer, signAuth } = await v4Fixture();
      const { alice, bob } = signers;

      const forged = await signAuth(bob, bob.address, 1n, { from: alice.address });
      await expect(token.connect(relayer).transferWithAuthorization(...forged.args)).to.be.revertedWithCustomError(
        token,
        "InvalidAuthorizationSignature",
      );

      const { args } = await signAuth(alice, bob.address, 1n);
      const changed = [...args] as unknown as typeof args;
      (changed as unknown as unknown[])[2] = 2n;
      await expect(token.connect(relayer).transferWithAuthorization(...changed)).to.be.revertedWithCustomError(
        token,
        "InvalidAuthorizationSignature",
      );

      const receive = await signAuth(alice, bob.address, 1n, { kind: "receive" });
      await expect(token.connect(relayer).transferWithAuthorization(...receive.args)).to.be.revertedWithCustomError(
        token,
        "InvalidAuthorizationSignature",
      );
    });

    it("refuses more than the holder's balance", async function () {
      const { token, signers, relayer, signAuth } = await v4Fixture();
      const { alice, bob } = signers;
      const { args } = await signAuth(alice, bob.address, units(1_001n));
      await expect(token.connect(relayer).transferWithAuthorization(...args)).to.be.revertedWithCustomError(
        token,
        "ERC20InsufficientBalance",
      );
    });

    it("accepts an ERC-1271 smart account's signature", async function () {
      const { token, ethers, signers, relayer, signAuth } = await v4Fixture();
      const { alice, bob, carol } = signers;
      const wallet = await (await ethers.getContractFactory("ERC1271WalletMock")).deploy(alice.address);
      const walletAddress = await wallet.getAddress();
      await token.connect(carol).addToWhitelist(walletAddress);
      await token.connect(alice).transfer(walletAddress, units(5n));

      const { args } = await signAuth(alice, bob.address, units(5n), { from: walletAddress });
      await token.connect(relayer).transferWithAuthorization(...args);
      expect(await token.balanceOf(walletAddress)).to.equal(0n);
      expect(await token.balanceOf(bob.address)).to.equal(units(5n));
    });
  });

  describe("token rules still apply", function () {
    it("pause blocks it and leaves the nonce unused", async function () {
      const { token, signers, relayer, signAuth } = await v4Fixture();
      const { alice, bob, pauser } = signers;
      const { auth, args } = await signAuth(alice, bob.address, 1n);

      await token.connect(pauser).pause();
      await expect(token.connect(relayer).transferWithAuthorization(...args)).to.be.revertedWithCustomError(
        token,
        "EnforcedPause",
      );
      expect(await token.authorizationState(alice.address, auth.nonce)).to.equal(false);

      await token.connect(pauser).unpause();
      await token.connect(relayer).transferWithAuthorization(...args);
    });

    it("the blacklist covers the holder, the recipient and the submitter", async function () {
      const { token, signers, relayer, signAuth } = await v4Fixture();
      const { alice, bob, blacklister } = signers;

      for (const listed of [alice, bob, relayer]) {
        const { args } = await signAuth(alice, bob.address, 1n);
        await token.connect(blacklister).addToBlacklist(listed.address);
        await expect(token.connect(relayer).transferWithAuthorization(...args))
          .to.be.revertedWithCustomError(token, "AccountBlacklisted")
          .withArgs(listed.address);
        await token.connect(blacklister).removeFromBlacklist(listed.address);
      }
    });

    it("the whitelist covers the holder and the recipient, and follows the switch", async function () {
      const { token, signers, relayer, signAuth } = await v4Fixture();
      const { admin, alice, carol } = signers;
      const { args } = await signAuth(alice, carol.address, 1n);

      await expect(token.connect(relayer).transferWithAuthorization(...args))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(carol.address);

      await token.connect(admin).setWhitelistEnabled(false);
      await token.connect(relayer).transferWithAuthorization(...args);
      expect(await token.balanceOf(carol.address)).to.equal(1n);
    });
  });

  describe("receiveWithAuthorization", function () {
    it("only the recipient may submit it", async function () {
      const { token, signers, relayer, signAuth } = await v4Fixture();
      const { alice, bob } = signers;
      const { auth, args } = await signAuth(alice, bob.address, units(3n), { kind: "receive" });

      await expect(token.connect(relayer).receiveWithAuthorization(...args))
        .to.be.revertedWithCustomError(token, "CallerNotPayee")
        .withArgs(relayer.address, bob.address);

      await expect(token.connect(bob).receiveWithAuthorization(...args))
        .to.emit(token, "AuthorizationUsed")
        .withArgs(alice.address, auth.nonce);
      expect(await token.balanceOf(bob.address)).to.equal(units(3n));

      await expect(token.connect(bob).receiveWithAuthorization(...args)).to.be.revertedWithCustomError(
        token,
        "AuthorizationAlreadyUsed",
      );
    });

    it("refuses a transfer-type signature", async function () {
      const { token, signers, signAuth } = await v4Fixture();
      const { alice, bob } = signers;
      const { args } = await signAuth(alice, bob.address, 1n);
      await expect(token.connect(bob).receiveWithAuthorization(...args)).to.be.revertedWithCustomError(
        token,
        "InvalidAuthorizationSignature",
      );
    });
  });

  describe("cancelAuthorization", function () {
    it("cancels an unused authorization so it can no longer be used", async function () {
      const { token, signers, relayer, signAuth, signCancel } = await v4Fixture();
      const { alice, bob } = signers;
      const { auth, args } = await signAuth(alice, bob.address, 1n);

      await expect(token.connect(relayer).cancelAuthorization(...(await signCancel(alice, auth.nonce))))
        .to.emit(token, "AuthorizationCanceled")
        .withArgs(alice.address, auth.nonce);
      expect(await token.authorizationState(alice.address, auth.nonce)).to.equal(true);

      await expect(token.connect(relayer).transferWithAuthorization(...args))
        .to.be.revertedWithCustomError(token, "AuthorizationAlreadyUsed")
        .withArgs(alice.address, auth.nonce);
    });

    it("refuses a used or already cancelled nonce", async function () {
      const { token, signers, relayer, signAuth, signCancel } = await v4Fixture();
      const { alice, bob } = signers;
      const { auth, args } = await signAuth(alice, bob.address, 1n);
      await token.connect(relayer).transferWithAuthorization(...args);

      await expect(
        token.connect(relayer).cancelAuthorization(...(await signCancel(alice, auth.nonce))),
      ).to.be.revertedWithCustomError(token, "AuthorizationAlreadyUsed");
    });

    it("refuses someone else's signature", async function () {
      const { token, ethers, signers, relayer, signCancel } = await v4Fixture();
      const { alice, bob } = signers;
      const nonce = ethers.hexlify(ethers.randomBytes(32));
      await expect(
        token.connect(relayer).cancelAuthorization(...(await signCancel(bob, nonce, alice.address))),
      ).to.be.revertedWithCustomError(token, "InvalidAuthorizationSignature");
    });

    it("works while paused", async function () {
      const { token, ethers, signers, relayer, signCancel } = await v4Fixture();
      const { alice, pauser } = signers;
      const nonce = ethers.hexlify(ethers.randomBytes(32));

      await token.connect(pauser).pause();
      await token.connect(relayer).cancelAuthorization(...(await signCancel(alice, nonce)));
      expect(await token.authorizationState(alice.address, nonce)).to.equal(true);
    });
  });
});
