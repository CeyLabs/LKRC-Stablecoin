import { expect } from "chai";
import type { Signer, TypedDataDomain } from "ethers";
import { connectionPromise } from "./helpers/fixture.js";
import { spenderFixture } from "./helpers/spenderFixture.js";
import type { LKRCSpender } from "../types/ethers-contracts/index.js";

const ZERO = "0x0000000000000000000000000000000000000000";
const REF = "0x" + "11".repeat(32);
const DAY = 24n * 60n * 60n;

const CREATE = {
  CreateDelegation: [
    { name: "owner", type: "address" },
    { name: "executor", type: "address" },
    { name: "payee", type: "address" },
    { name: "maxPerSpend", type: "uint256" },
    { name: "periodLimit", type: "uint256" },
    { name: "period", type: "uint64" },
    { name: "validUntil", type: "uint64" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};
const REVOKE = {
  RevokeDelegation: [
    { name: "owner", type: "address" },
    { name: "id", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

const CANCEL = {
  CancelSpend: [
    { name: "owner", type: "address" },
    { name: "nonce", type: "bytes32" },
  ],
};

const SPEND = {
  Spend: [
    { name: "owner", type: "address" },
    { name: "to", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "paymentRef", type: "bytes32" },
    { name: "submitter", type: "address" },
    { name: "nonce", type: "bytes32" },
    { name: "deadline", type: "uint256" },
  ],
};

// The token also has overloads that take the signature as bytes, so these name the `v`, `r`, `s` ones.
const PERMIT_VRS = "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)";

describe("LKRCSpender delegations by signature", function () {
  async function latest() {
    const { networkHelpers } = await connectionPromise;
    return BigInt(await networkHelpers.time.latest());
  }

  /** The spender fixture, with helpers that sign under the spender's EIP-712 domain. */
  async function sigFixture() {
    const base = await spenderFixture();
    const { ethers, spender, spenderAddress, units } = base;
    const { chainId } = await ethers.provider.getNetwork();
    const domain: TypedDataDomain = { name: "LKRCSpender", version: "1", chainId, verifyingContract: spenderAddress };

    /** A delegation over `owner`'s tokens. Defaults: the platform executes, any payee, 100 per spend, 200 a day. */
    function request(owner: string, opts: Partial<LKRCSpender.DelegationRequestStruct> = {}) {
      return {
        owner,
        executor: ZERO,
        payee: ZERO,
        maxPerSpend: units(100n),
        periodLimit: units(200n),
        period: DAY,
        validUntil: 0n,
        ...opts,
      };
    }

    async function signCreate(
      signer: Signer,
      req: ReturnType<typeof request>,
      opts: { nonce?: bigint; deadline?: bigint; domain?: TypedDataDomain } = {},
    ) {
      const deadline = opts.deadline ?? (await latest()) + 3600n;
      const nonce = opts.nonce ?? (await spender.nonces(req.owner as string));
      const signature = await signer.signTypedData(opts.domain ?? domain, CREATE, { ...req, nonce, deadline });
      return { deadline, signature };
    }

    async function signRevoke(signer: Signer, owner: string, id: bigint, opts: { deadline?: bigint } = {}) {
      const deadline = opts.deadline ?? (await latest()) + 3600n;
      const nonce = await spender.nonces(owner);
      const signature = await signer.signTypedData(domain, REVOKE, { owner, id, nonce, deadline });
      return { deadline, signature };
    }

    /** `signer` signs one payment of `amount` from `owner` to `to`, under a random nonce unless one is given. */
    async function signSpend(
      signer: Signer,
      owner: string,
      to: string,
      amount: bigint,
      opts: { deadline?: bigint; paymentRef?: string; submitter?: string; nonce?: string } = {},
    ) {
      const payment = {
        owner,
        to,
        amount,
        paymentRef: opts.paymentRef ?? REF,
        submitter: opts.submitter ?? ZERO,
        nonce: opts.nonce ?? ethers.hexlify(ethers.randomBytes(32)),
        deadline: opts.deadline ?? (await latest()) + 3600n,
      };
      const signature = await signer.signTypedData(domain, SPEND, payment);
      return { payment, signature };
    }

    async function signCancel(signer: Signer, owner: string, nonce: string) {
      return signer.signTypedData(domain, CANCEL, { owner, nonce });
    }

    return { ...base, spender, domain, request, signCreate, signRevoke, signSpend, signCancel };
  }

  it("sets the signing domain at initialization", async function () {
    const { ethers, spender, spenderAddress } = await sigFixture();
    const { chainId } = await ethers.provider.getNetwork();
    expect(await spender.DOMAIN_SEPARATOR()).to.equal(
      ethers.TypedDataEncoder.hashDomain({
        name: "LKRCSpender",
        version: "1",
        chainId,
        verifyingContract: spenderAddress,
      }),
    );
  });

  describe("createDelegationBySig", function () {
    it("creates the owner's delegation from a signature that someone else submits", async function () {
      const { spender, request, signCreate, units, signers } = await sigFixture();
      const { alice, bob, executor, merchant } = signers;
      const req = request(alice.address, { executor: executor.address, payee: merchant.address });
      const { deadline, signature } = await signCreate(alice, req);

      await expect(spender.connect(bob).createDelegationBySig(req, deadline, signature))
        .to.emit(spender, "DelegationCreated")
        .withArgs(1n, alice.address, executor.address, merchant.address, units(100n), units(200n), DAY, 0n);

      const d = await spender.getDelegation(1n);
      expect(d.owner).to.equal(alice.address);
      expect(d.executor).to.equal(executor.address);
      expect(d.payee).to.equal(merchant.address);
      expect(await spender.nonces(alice.address)).to.equal(1n);
      expect(await spender.nextDelegationId()).to.equal(2n);
    });

    it("accepts a signature only once", async function () {
      const { spender, request, signCreate, signers } = await sigFixture();
      const req = request(signers.alice.address);
      const { deadline, signature } = await signCreate(signers.alice, req);
      await spender.createDelegationBySig(req, deadline, signature);

      await expect(spender.createDelegationBySig(req, deadline, signature))
        .to.be.revertedWithCustomError(spender, "InvalidSignature")
        .withArgs(signers.alice.address);
      expect(await spender.nextDelegationId()).to.equal(2n);
    });

    it("refuses a signature past its deadline", async function () {
      const { spender, request, signCreate, signers } = await sigFixture();
      const req = request(signers.alice.address);
      const deadline = (await latest()) - 1n;
      const { signature } = await signCreate(signers.alice, req, { deadline });

      await expect(spender.createDelegationBySig(req, deadline, signature))
        .to.be.revertedWithCustomError(spender, "SignatureExpired")
        .withArgs(deadline);
    });

    it("refuses someone else's signature, any changed rule, another deadline and another domain", async function () {
      const { spender, request, signCreate, domain, units, signers } = await sigFixture();
      const { alice, bob, merchant } = signers;
      const req = request(alice.address);
      const refused = (r: typeof req, deadline: bigint, signature: string) =>
        expect(spender.createDelegationBySig(r, deadline, signature))
          .to.be.revertedWithCustomError(spender, "InvalidSignature")
          .withArgs(alice.address);

      const forged = await signCreate(bob, req);
      await refused(req, forged.deadline, forged.signature);

      const { deadline, signature } = await signCreate(alice, req);
      await refused({ ...req, executor: bob.address }, deadline, signature);
      await refused({ ...req, payee: merchant.address }, deadline, signature);
      await refused({ ...req, maxPerSpend: units(200n) }, deadline, signature);
      await refused({ ...req, periodLimit: units(1_000n) }, deadline, signature);
      await refused({ ...req, period: 0n }, deadline, signature);
      await refused({ ...req, validUntil: deadline + DAY }, deadline, signature);
      await refused(req, deadline + 1n, signature);

      const elsewhere = await signCreate(alice, req, { domain: { ...domain, chainId: 1n } });
      await refused(req, elsewhere.deadline, elsewhere.signature);
      const stale = await signCreate(alice, req, { nonce: 5n });
      await refused(req, stale.deadline, stale.signature);

      expect(await spender.nextDelegationId()).to.equal(1n);
    });

    it("refuses the zero address as owner", async function () {
      const { spender, request, signCreate, signers } = await sigFixture();
      const req = request(ZERO);
      const { deadline, signature } = await signCreate(signers.alice, req);
      await expect(spender.createDelegationBySig(req, deadline, signature)).to.be.revertedWithCustomError(
        spender,
        "ZeroAddress",
      );
    });

    it("keeps the rules of createDelegation", async function () {
      const { spender, request, signCreate, units, signers } = await sigFixture();
      const { alice } = signers;

      const noLimit = request(alice.address, { maxPerSpend: 0n, periodLimit: 0n });
      const a = await signCreate(alice, noLimit);
      await expect(spender.createDelegationBySig(noLimit, a.deadline, a.signature)).to.be.revertedWithCustomError(
        spender,
        "InvalidLimits",
      );

      const tooBig = request(alice.address, { maxPerSpend: units(300n) });
      const b = await signCreate(alice, tooBig);
      await expect(spender.createDelegationBySig(tooBig, b.deadline, b.signature)).to.be.revertedWithCustomError(
        spender,
        "InvalidLimits",
      );

      const expired = request(alice.address, { validUntil: (await latest()) - 1n });
      const c = await signCreate(alice, expired);
      await expect(spender.createDelegationBySig(expired, c.deadline, c.signature)).to.be.revertedWithCustomError(
        spender,
        "InvalidExpiry",
      );
      // A refused call is rolled back, so the nonce was not used up.
      expect(await spender.nonces(alice.address)).to.equal(0n);
    });

    it("leaves createDelegation as it was", async function () {
      const { spender, units, signers } = await sigFixture();
      const { alice, executor, merchant } = signers;
      await spender
        .connect(alice)
        .createDelegation(executor.address, merchant.address, units(100n), units(200n), DAY, 0n);
      expect((await spender.getDelegation(1n)).owner).to.equal(alice.address);
      expect(await spender.nonces(alice.address)).to.equal(0n);
    });
  });

  describe("revokeDelegationBySig", function () {
    async function withDelegation() {
      const f = await sigFixture();
      const req = f.request(f.signers.alice.address);
      const { deadline, signature } = await f.signCreate(f.signers.alice, req);
      await f.spender.createDelegationBySig(req, deadline, signature);
      return { ...f, id: 1n };
    }

    it("revokes from the owner's signature, also while paused", async function () {
      const { spender, signRevoke, id, units, signers } = await withDelegation();
      const { alice, bob, executor, merchant, pauser } = signers;
      await spender.connect(pauser).pause();
      const { deadline, signature } = await signRevoke(alice, alice.address, id);

      await expect(spender.connect(bob).revokeDelegationBySig(id, alice.address, deadline, signature))
        .to.emit(spender, "DelegationRevoked")
        .withArgs(id, alice.address);
      expect(await spender.nonces(alice.address)).to.equal(2n);

      await spender.connect(pauser).unpause();
      await expect(spender.connect(executor).spend(id, alice.address, merchant.address, units(1n), REF))
        .to.be.revertedWithCustomError(spender, "DelegationIsRevoked")
        .withArgs(id);
    });

    it("accepts a signature only once", async function () {
      const { spender, signRevoke, id, signers } = await withDelegation();
      const { alice } = signers;
      const { deadline, signature } = await signRevoke(alice, alice.address, id);
      await spender.revokeDelegationBySig(id, alice.address, deadline, signature);
      await expect(spender.revokeDelegationBySig(id, alice.address, deadline, signature))
        .to.be.revertedWithCustomError(spender, "InvalidSignature")
        .withArgs(alice.address);
    });

    it("refuses anyone but the owner", async function () {
      const { spender, signRevoke, id, signers } = await withDelegation();
      const { alice, bob } = signers;

      // Bob signs for himself: a good signature, but it is not his delegation.
      const own = await signRevoke(bob, bob.address, id);
      await expect(spender.revokeDelegationBySig(id, bob.address, own.deadline, own.signature))
        .to.be.revertedWithCustomError(spender, "NotDelegationOwner")
        .withArgs(id, bob.address);

      // Bob signs in alice's name.
      const forged = await signRevoke(bob, alice.address, id);
      await expect(spender.revokeDelegationBySig(id, alice.address, forged.deadline, forged.signature))
        .to.be.revertedWithCustomError(spender, "InvalidSignature")
        .withArgs(alice.address);
      expect((await spender.getDelegation(id)).revoked).to.equal(false);
    });

    it("refuses a signature past its deadline, for another id, or for a delegation that does not exist", async function () {
      const { spender, signRevoke, id, signers } = await withDelegation();
      const { alice } = signers;

      const deadline = (await latest()) - 1n;
      const late = await signRevoke(alice, alice.address, id, { deadline });
      await expect(spender.revokeDelegationBySig(id, alice.address, deadline, late.signature))
        .to.be.revertedWithCustomError(spender, "SignatureExpired")
        .withArgs(deadline);

      const other = await signRevoke(alice, alice.address, 7n);
      await expect(spender.revokeDelegationBySig(id, alice.address, other.deadline, other.signature))
        .to.be.revertedWithCustomError(spender, "InvalidSignature")
        .withArgs(alice.address);
      await expect(spender.revokeDelegationBySig(7n, alice.address, other.deadline, other.signature))
        .to.be.revertedWithCustomError(spender, "DelegationNotFound")
        .withArgs(7n);
    });
  });

  describe("spendBySig", function () {
    it("moves exactly the signed payment, submitted by someone else", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, bob, merchant } = signers;
      const { payment, signature } = await signSpend(alice, alice.address, merchant.address, units(30n));

      await expect(spender.connect(bob).spendBySig(payment, signature))
        .to.emit(spender, "SpentBySig")
        .withArgs(alice.address, merchant.address, bob.address, units(30n), REF)
        .and.to.emit(spender, "SpendNonceUsed")
        .withArgs(alice.address, payment.nonce);
      expect(await token.balanceOf(merchant.address)).to.equal(units(30n));
      expect(await token.balanceOf(alice.address)).to.equal(units(970n));
      expect(await spender.isSpendNonceUsed(alice.address, payment.nonce)).to.equal(true);
      // A payment has its own nonce, and leaves the counter of the delegation messages alone.
      expect(await spender.nonces(alice.address)).to.equal(0n);
      // No delegation was made for it.
      expect(await spender.nextDelegationId()).to.equal(1n);
    });

    it("accepts a signature only once", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, merchant } = signers;
      // No reference, so only the nonce stands in the way of a second payment.
      const none = "0x" + "00".repeat(32);
      const { payment, signature } = await signSpend(alice, alice.address, merchant.address, units(30n), {
        paymentRef: none,
      });
      await spender.spendBySig(payment, signature);

      await expect(spender.spendBySig(payment, signature))
        .to.be.revertedWithCustomError(spender, "SpendNonceAlreadyUsed")
        .withArgs(alice.address, payment.nonce);
      expect(await token.balanceOf(merchant.address)).to.equal(units(30n));
    });

    it("pays several outstanding signatures in any order", async function () {
      const { spender, token, signSpend, signCreate, request, units, signers } = await sigFixture();
      const { alice, bob, merchant } = signers;
      const ref = (byte: string) => "0x" + byte.repeat(32);
      const first = await signSpend(alice, alice.address, merchant.address, units(10n), { paymentRef: ref("a1") });
      const second = await signSpend(alice, alice.address, bob.address, units(20n), { paymentRef: ref("a2") });
      const third = await signSpend(alice, alice.address, merchant.address, units(30n), { paymentRef: ref("a3") });
      // A delegation message signed at the same time is not disturbed by the payments either.
      const req = request(alice.address);
      const created = await signCreate(alice, req);

      await spender.spendBySig(third.payment, third.signature);
      await spender.spendBySig(first.payment, first.signature);
      await spender.createDelegationBySig(req, created.deadline, created.signature);
      await spender.spendBySig(second.payment, second.signature);

      expect(await token.balanceOf(merchant.address)).to.equal(units(40n));
      expect(await token.balanceOf(bob.address)).to.equal(units(20n));
      expect(await spender.nonces(alice.address)).to.equal(1n);
    });

    it("keeps nonces apart per owner", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, admin, merchant } = signers;
      const nonce = "0x" + "77".repeat(32);
      await token.connect(admin).approve(await spender.getAddress(), units(100n));

      const hers = await signSpend(alice, alice.address, merchant.address, units(10n), { nonce });
      const theirs = await signSpend(admin, admin.address, merchant.address, units(5n), { nonce });
      await spender.spendBySig(hers.payment, hers.signature);
      expect(await spender.isSpendNonceUsed(admin.address, nonce)).to.equal(false);
      await spender.spendBySig(theirs.payment, theirs.signature);
      expect(await token.balanceOf(merchant.address)).to.equal(units(15n));
    });

    it("pays a reference only once per owner, even when it is signed again", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, admin, merchant } = signers;
      const first = await signSpend(alice, alice.address, merchant.address, units(30n));
      await spender.spendBySig(first.payment, first.signature);
      expect(await spender.isPaymentRefUsed(alice.address, REF)).to.equal(true);

      const again = await signSpend(alice, alice.address, merchant.address, units(30n));
      await expect(spender.spendBySig(again.payment, again.signature))
        .to.be.revertedWithCustomError(spender, "PaymentRefAlreadyUsed")
        .withArgs(alice.address, REF);
      expect(await token.balanceOf(merchant.address)).to.equal(units(30n));

      // Another owner may use the same reference, and a zero reference is never recorded.
      await token.connect(admin).approve(await spender.getAddress(), units(100n));
      const other = await signSpend(admin, admin.address, merchant.address, units(5n));
      await spender.spendBySig(other.payment, other.signature);
      const none = "0x" + "00".repeat(32);
      for (let i = 0; i < 2; i++) {
        const free = await signSpend(alice, alice.address, merchant.address, units(1n), { paymentRef: none });
        await spender.spendBySig(free.payment, free.signature);
      }
      expect(await spender.isPaymentRefUsed(alice.address, none)).to.equal(false);
    });

    it("lets only the named submitter send a signature that names one", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, bob, executor, merchant } = signers;
      const { payment, signature } = await signSpend(alice, alice.address, merchant.address, units(30n), {
        submitter: executor.address,
      });

      // Someone else cannot get in first, and the signature stays usable.
      await expect(spender.connect(bob).spendBySig(payment, signature))
        .to.be.revertedWithCustomError(spender, "NotSubmitter")
        .withArgs(executor.address, bob.address);
      // Nor by claiming that anyone may submit, or that they are the submitter.
      await expect(spender.connect(bob).spendBySig({ ...payment, submitter: ZERO }, signature))
        .to.be.revertedWithCustomError(spender, "InvalidSignature")
        .withArgs(alice.address);
      await expect(spender.connect(bob).spendBySig({ ...payment, submitter: bob.address }, signature))
        .to.be.revertedWithCustomError(spender, "InvalidSignature")
        .withArgs(alice.address);
      expect(await spender.isSpendNonceUsed(alice.address, payment.nonce)).to.equal(false);

      await expect(spender.connect(executor).spendBySig(payment, signature))
        .to.emit(spender, "SpentBySig")
        .withArgs(alice.address, merchant.address, executor.address, units(30n), REF);
      expect(await token.balanceOf(merchant.address)).to.equal(units(30n));
    });

    it("shares payment references with spend, in both directions", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, executor, merchant } = signers;
      const other = "0x" + "ab".repeat(32);
      await spender.connect(alice).createDelegation(executor.address, merchant.address, 0n, units(100n), 0n, 0n);

      // Paid by signature first: the delegation cannot pay it again.
      const signed = await signSpend(alice, alice.address, merchant.address, units(30n));
      await spender.spendBySig(signed.payment, signed.signature);
      await expect(spender.connect(executor).spend(1n, alice.address, merchant.address, units(30n), REF))
        .to.be.revertedWithCustomError(spender, "PaymentRefAlreadyUsed")
        .withArgs(alice.address, REF);

      // Paid on the delegation first: a signature cannot pay it again.
      await spender.connect(executor).spend(1n, alice.address, merchant.address, units(10n), other);
      const late = await signSpend(alice, alice.address, merchant.address, units(10n), { paymentRef: other });
      await expect(spender.spendBySig(late.payment, late.signature))
        .to.be.revertedWithCustomError(spender, "PaymentRefAlreadyUsed")
        .withArgs(alice.address, other);
      expect(await token.balanceOf(merchant.address)).to.equal(units(40n));
    });

    it("refuses any change to the signed payment, and someone else's signature", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, bob, merchant } = signers;
      const { payment, signature } = await signSpend(alice, alice.address, merchant.address, units(30n));
      const refused = (changed: Partial<typeof payment>, sig = signature) =>
        expect(spender.spendBySig({ ...payment, ...changed }, sig))
          .to.be.revertedWithCustomError(spender, "InvalidSignature")
          .withArgs(alice.address);

      await refused({ to: bob.address });
      await refused({ amount: units(31n) });
      await refused({ paymentRef: "0x" + "22".repeat(32) });
      await refused({ nonce: "0x" + "22".repeat(32) });
      await refused({ deadline: payment.deadline + 1n });
      const forged = await signSpend(bob, alice.address, bob.address, units(30n));
      await refused(forged.payment, forged.signature);
      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n));
    });

    it("refuses a signature past its deadline, a zero amount and the zero address", async function () {
      const { spender, signSpend, units, signers } = await sigFixture();
      const { alice, merchant } = signers;

      const deadline = (await latest()) - 1n;
      const late = await signSpend(alice, alice.address, merchant.address, units(30n), { deadline });
      await expect(spender.spendBySig(late.payment, late.signature))
        .to.be.revertedWithCustomError(spender, "SignatureExpired")
        .withArgs(deadline);

      const ok = await signSpend(alice, alice.address, merchant.address, units(30n));
      await expect(spender.spendBySig({ ...ok.payment, amount: 0n }, ok.signature)).to.be.revertedWithCustomError(
        spender,
        "ZeroAmount",
      );
      await expect(spender.spendBySig({ ...ok.payment, to: ZERO }, ok.signature)).to.be.revertedWithCustomError(
        spender,
        "ZeroAddress",
      );
      await expect(spender.spendBySig({ ...ok.payment, owner: ZERO }, ok.signature)).to.be.revertedWithCustomError(
        spender,
        "ZeroAddress",
      );
    });

    it("does not move anything while paused, or beyond the owner's allowance", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, merchant, pauser } = signers;

      const { payment, signature } = await signSpend(alice, alice.address, merchant.address, units(30n));
      await spender.connect(pauser).pause();
      await expect(spender.spendBySig(payment, signature)).to.be.revertedWithCustomError(spender, "EnforcedPause");
      await spender.connect(pauser).unpause();

      // The fixture approved 500.
      const big = await signSpend(alice, alice.address, merchant.address, units(600n), {
        paymentRef: "0x" + "44".repeat(32),
      });
      await expect(spender.spendBySig(big.payment, big.signature)).to.be.revertedWithCustomError(
        token,
        "ERC20InsufficientAllowance",
      );
      // Rolled back with its nonce and reference, so it can be paid once the allowance covers it.
      expect(await spender.isSpendNonceUsed(alice.address, big.payment.nonce)).to.equal(false);
      expect(await spender.isPaymentRefUsed(alice.address, big.payment.paymentRef)).to.equal(false);
      await spender.spendBySig(payment, signature);
      expect(await token.balanceOf(merchant.address)).to.equal(units(30n));
    });

    it("refuses a blacklisted submitter without using up the signature", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, bob, merchant, blacklister } = signers;
      const { payment, signature } = await signSpend(alice, alice.address, merchant.address, units(30n));

      await token.connect(blacklister).addToBlacklist(bob.address);
      await expect(spender.connect(bob).spendBySig(payment, signature))
        .to.be.revertedWithCustomError(spender, "CallerBlacklisted")
        .withArgs(bob.address);
      expect(await spender.isSpendNonceUsed(alice.address, payment.nonce)).to.equal(false);

      // Someone else can still submit the same signature.
      await spender.spendBySig(payment, signature);
      expect(await token.balanceOf(merchant.address)).to.equal(units(30n));
    });
  });

  describe("cancelSpend", function () {
    it("withdraws a signed payment before it is paid, and leaves the others alone", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, merchant } = signers;
      const dropped = await signSpend(alice, alice.address, merchant.address, units(30n));
      const kept = await signSpend(alice, alice.address, merchant.address, units(10n), {
        paymentRef: "0x" + "55".repeat(32),
      });

      await expect(spender.connect(alice).cancelSpend(dropped.payment.nonce))
        .to.emit(spender, "SpendCanceled")
        .withArgs(alice.address, dropped.payment.nonce);
      expect(await spender.isSpendNonceUsed(alice.address, dropped.payment.nonce)).to.equal(true);

      await expect(spender.spendBySig(dropped.payment, dropped.signature))
        .to.be.revertedWithCustomError(spender, "SpendNonceAlreadyUsed")
        .withArgs(alice.address, dropped.payment.nonce);
      await spender.spendBySig(kept.payment, kept.signature);
      expect(await token.balanceOf(merchant.address)).to.equal(units(10n));
      // The reference of the withdrawn payment was never paid, so it can be signed again.
      expect(await spender.isPaymentRefUsed(alice.address, REF)).to.equal(false);
    });

    it("only withdraws the caller's own nonce, and only once", async function () {
      const { spender, token, signSpend, units, signers } = await sigFixture();
      const { alice, bob, merchant } = signers;
      const { payment, signature } = await signSpend(alice, alice.address, merchant.address, units(30n));

      // Bob cancelling the same nonce touches only his own record.
      await spender.connect(bob).cancelSpend(payment.nonce);
      expect(await spender.isSpendNonceUsed(alice.address, payment.nonce)).to.equal(false);
      await spender.spendBySig(payment, signature);
      expect(await token.balanceOf(merchant.address)).to.equal(units(30n));

      // Paid or cancelled already: there is nothing left to withdraw.
      await expect(spender.connect(alice).cancelSpend(payment.nonce))
        .to.be.revertedWithCustomError(spender, "SpendNonceAlreadyUsed")
        .withArgs(alice.address, payment.nonce);
      await expect(spender.connect(bob).cancelSpend(payment.nonce))
        .to.be.revertedWithCustomError(spender, "SpendNonceAlreadyUsed")
        .withArgs(bob.address, payment.nonce);
    });

    it("works by signature, submitted by anyone, also while paused", async function () {
      const { spender, signSpend, signCancel, units, signers } = await sigFixture();
      const { alice, bob, merchant, pauser } = signers;
      const { payment, signature } = await signSpend(alice, alice.address, merchant.address, units(30n));
      const cancel = await signCancel(alice, alice.address, payment.nonce);

      await spender.connect(pauser).pause();
      await expect(spender.connect(bob).cancelSpendBySig(alice.address, payment.nonce, cancel))
        .to.emit(spender, "SpendCanceled")
        .withArgs(alice.address, payment.nonce);
      await spender.connect(pauser).unpause();

      await expect(spender.spendBySig(payment, signature))
        .to.be.revertedWithCustomError(spender, "SpendNonceAlreadyUsed")
        .withArgs(alice.address, payment.nonce);
      await expect(spender.cancelSpendBySig(alice.address, payment.nonce, cancel))
        .to.be.revertedWithCustomError(spender, "SpendNonceAlreadyUsed")
        .withArgs(alice.address, payment.nonce);
    });

    it("refuses a cancellation the owner did not sign", async function () {
      const { spender, token, signSpend, signCancel, units, signers } = await sigFixture();
      const { alice, bob, merchant } = signers;
      const { payment, signature } = await signSpend(alice, alice.address, merchant.address, units(30n));

      // Bob signs in alice's name, and alice's cancellation of another nonce does not fit this one.
      const forged = await signCancel(bob, alice.address, payment.nonce);
      const other = await signCancel(alice, alice.address, "0x" + "66".repeat(32));
      for (const sig of [forged, other]) {
        await expect(spender.cancelSpendBySig(alice.address, payment.nonce, sig))
          .to.be.revertedWithCustomError(spender, "InvalidSignature")
          .withArgs(alice.address);
      }
      // The payment itself is not a cancellation either.
      await expect(spender.cancelSpendBySig(alice.address, payment.nonce, signature))
        .to.be.revertedWithCustomError(spender, "InvalidSignature")
        .withArgs(alice.address);

      await spender.spendBySig(payment, signature);
      expect(await token.balanceOf(merchant.address)).to.equal(units(30n));
    });
  });

  describe("invalidateNonce", function () {
    it("voids a delegation message that was signed and not submitted yet", async function () {
      const { spender, request, signCreate, signers } = await sigFixture();
      const { alice, pauser } = signers;
      const req = request(alice.address);
      const stale = await signCreate(alice, req);

      // Works while paused, like revoking.
      await spender.connect(pauser).pause();
      await expect(spender.connect(alice).invalidateNonce())
        .to.emit(spender, "NonceInvalidated")
        .withArgs(alice.address, 0n);
      await spender.connect(pauser).unpause();
      expect(await spender.nonces(alice.address)).to.equal(1n);

      await expect(spender.createDelegationBySig(req, stale.deadline, stale.signature))
        .to.be.revertedWithCustomError(spender, "InvalidSignature")
        .withArgs(alice.address);

      // A message signed afterwards works as usual.
      const fresh = await signCreate(alice, req);
      await spender.createDelegationBySig(req, fresh.deadline, fresh.signature);
      expect(await spender.nextDelegationId()).to.equal(2n);
    });

    it("voids a signed revocation, and leaves signed payments and other holders alone", async function () {
      const { spender, token, request, signCreate, signRevoke, signSpend, units, signers } = await sigFixture();
      const { alice, bob, merchant } = signers;
      const req = request(alice.address);
      const created = await signCreate(alice, req);
      await spender.createDelegationBySig(req, created.deadline, created.signature);

      const revoke = await signRevoke(alice, alice.address, 1n);
      const { payment, signature } = await signSpend(alice, alice.address, merchant.address, units(30n));
      await spender.connect(bob).invalidateNonce();
      expect(await spender.nonces(alice.address)).to.equal(1n);
      await spender.connect(alice).invalidateNonce();

      await expect(spender.revokeDelegationBySig(1n, alice.address, revoke.deadline, revoke.signature))
        .to.be.revertedWithCustomError(spender, "InvalidSignature")
        .withArgs(alice.address);
      expect((await spender.getDelegation(1n)).revoked).to.equal(false);

      await spender.spendBySig(payment, signature);
      expect(await token.balanceOf(merchant.address)).to.equal(units(30n));
    });
  });

  describe("with the token permit", function () {
    it("moves a holder's tokens without the holder ever holding gas", async function () {
      const f = await sigFixture();
      const { ethers, proxyAddress, spender, spenderAddress, token, units, signers } = f;
      const { admin, bob, executor, whitelister } = signers;
      const holder = ethers.Wallet.createRandom();

      await token.connect(whitelister).addToWhitelist(holder.address);
      await token.connect(admin).transfer(holder.address, units(500n));

      // The holder signs twice, off chain: the token's permit and the delegation.
      const { chainId } = await ethers.provider.getNetwork();
      const deadline = (await latest()) + 3600n;
      const permit = ethers.Signature.from(
        await holder.signTypedData(
          { name: await token.name(), version: "1", chainId, verifyingContract: proxyAddress },
          {
            Permit: [
              { name: "owner", type: "address" },
              { name: "spender", type: "address" },
              { name: "value", type: "uint256" },
              { name: "nonce", type: "uint256" },
              { name: "deadline", type: "uint256" },
            ],
          },
          { owner: holder.address, spender: spenderAddress, value: ethers.MaxUint256, nonce: 0n, deadline },
        ),
      );
      const req = f.request(holder.address);
      const created = await f.signCreate(holder, req);

      // The relayer (a platform executor) submits both and spends.
      await token
        .connect(executor)
        [PERMIT_VRS](holder.address, spenderAddress, ethers.MaxUint256, deadline, permit.v, permit.r, permit.s);
      await spender.connect(executor).createDelegationBySig(req, created.deadline, created.signature);
      await expect(spender.connect(executor).spend(1n, holder.address, bob.address, units(40n), REF))
        .to.emit(spender, "Spent")
        .withArgs(1n, holder.address, bob.address, executor.address, units(40n), REF);

      expect(await token.balanceOf(bob.address)).to.equal(units(40n));
      expect(await token.balanceOf(holder.address)).to.equal(units(460n));

      // A single payment needs no delegation: the holder signs it and the relayer submits it.
      // It is a second payment, so it carries its own reference.
      const once = await f.signSpend(holder, holder.address, bob.address, units(60n), {
        paymentRef: "0x" + "33".repeat(32),
      });
      await spender.connect(executor).spendBySig(once.payment, once.signature);
      expect(await token.balanceOf(bob.address)).to.equal(units(100n));
      expect(await token.balanceOf(holder.address)).to.equal(units(400n));
      expect(await ethers.provider.getBalance(holder.address)).to.equal(0n);

      // The whitelist still decides where the tokens may go.
      const stranger = ethers.Wallet.createRandom().address;
      await expect(spender.connect(executor).spend(1n, holder.address, stranger, units(1n), "0x" + "22".repeat(32)))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(stranger);
    });
  });
});
