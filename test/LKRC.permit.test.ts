import { expect } from "chai";
import type { Signer, TypedDataDomain } from "ethers";
import { connectionPromise, fixture, INITIAL_SUPPLY, units } from "./helpers/fixture.js";

const PERMIT = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

// The token also has overloads that take the signature as bytes, so these name the `v`, `r`, `s` ones.
const PERMIT_VRS = "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)";

describe("LKRC permit", function () {
  async function latest() {
    const { networkHelpers } = await connectionPromise;
    return BigInt(await networkHelpers.time.latest());
  }

  /** The fixture, with a signer for permits under the token's EIP-712 domain. */
  async function permitFixture() {
    const base = await fixture();
    const { ethers, proxyAddress, token } = base;
    const { chainId } = await ethers.provider.getNetwork();
    const domain: TypedDataDomain = {
      name: await token.name(),
      version: "1",
      chainId,
      verifyingContract: proxyAddress,
    };

    /** `owner` signs a permit for `spender`. Defaults: their current nonce, an hour to use it. */
    async function sign(
      owner: Signer,
      spender: string,
      value: bigint,
      opts: { nonce?: bigint; deadline?: bigint; domain?: TypedDataDomain } = {},
    ) {
      const address = await owner.getAddress();
      const deadline = opts.deadline ?? (await latest()) + 3600n;
      const nonce = opts.nonce ?? (await token.nonces(address));
      const signature = ethers.Signature.from(
        await owner.signTypedData(opts.domain ?? domain, PERMIT, { owner: address, spender, value, nonce, deadline }),
      );
      return { deadline, v: signature.v, r: signature.r, s: signature.s };
    }

    return { ...base, token, domain, sign };
  }

  describe("domain", function () {
    it("names the permit domain after the token", async function () {
      const { token, proxyAddress, ethers } = await permitFixture();

      const { chainId } = await ethers.provider.getNetwork();
      const domain = await token.eip712Domain();
      expect(domain.name).to.equal(await token.name());
      expect(domain.version).to.equal("1");
      expect(domain.chainId).to.equal(chainId);
      expect(domain.verifyingContract).to.equal(proxyAddress);
      expect(await token.DOMAIN_SEPARATOR()).to.equal(
        ethers.TypedDataEncoder.hashDomain({
          name: await token.name(),
          version: "1",
          chainId,
          verifyingContract: proxyAddress,
        }),
      );
    });
  });

  describe("permit", function () {
    it("sets the allowance from a signature that someone else submits", async function () {
      const { token, sign, signers } = await permitFixture();
      const { alice, bob, carol } = signers;
      const p = await sign(alice, bob.address, units(50n));

      await expect(token.connect(carol)[PERMIT_VRS](alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s))
        .to.emit(token, "Approval")
        .withArgs(alice.address, bob.address, units(50n));
      expect(await token.allowance(alice.address, bob.address)).to.equal(units(50n));
      expect(await token.nonces(alice.address)).to.equal(1n);
    });

    it("lets a holder with no gas approve, and the spender then moves the tokens", async function () {
      const { token, sign, ethers, signers } = await permitFixture();
      const { admin, bob, carol } = signers;
      const holder = ethers.Wallet.createRandom();
      await token.connect(signers.whitelister).addToWhitelist(holder.address);
      await token.connect(admin).transfer(holder.address, units(10n));
      expect(await ethers.provider.getBalance(holder.address)).to.equal(0n);

      const p = await sign(holder, bob.address, units(10n));
      await token.connect(bob)[PERMIT_VRS](holder.address, bob.address, units(10n), p.deadline, p.v, p.r, p.s);
      await token.connect(bob).transferFrom(holder.address, admin.address, units(10n));

      expect(await token.balanceOf(holder.address)).to.equal(0n);
      expect(await ethers.provider.getBalance(holder.address)).to.equal(0n);
    });

    it("accepts a signature only once", async function () {
      const { token, sign, signers } = await permitFixture();
      const { alice, bob } = signers;
      const p = await sign(alice, bob.address, units(50n));
      await token[PERMIT_VRS](alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s);

      await expect(
        token[PERMIT_VRS](alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s),
      ).to.be.revertedWithCustomError(token, "ERC2612InvalidSigner");
    });

    it("refuses a signature past its deadline", async function () {
      const { token, sign, signers } = await permitFixture();
      const { alice, bob } = signers;
      const deadline = (await latest()) - 1n;
      const p = await sign(alice, bob.address, units(50n), { deadline });

      await expect(token[PERMIT_VRS](alice.address, bob.address, units(50n), deadline, p.v, p.r, p.s))
        .to.be.revertedWithCustomError(token, "ERC2612ExpiredSignature")
        .withArgs(deadline);
    });

    it("refuses someone else's signature, a changed amount and another domain", async function () {
      const { token, sign, domain, signers } = await permitFixture();
      const { alice, bob } = signers;

      const forged = await sign(bob, bob.address, units(50n), { nonce: 0n });
      await expect(
        token[PERMIT_VRS](alice.address, bob.address, units(50n), forged.deadline, forged.v, forged.r, forged.s),
      ).to.be.revertedWithCustomError(token, "ERC2612InvalidSigner");

      const p = await sign(alice, bob.address, units(50n));
      await expect(
        token[PERMIT_VRS](alice.address, bob.address, units(500n), p.deadline, p.v, p.r, p.s),
      ).to.be.revertedWithCustomError(token, "ERC2612InvalidSigner");

      const elsewhere = await sign(alice, bob.address, units(50n), { domain: { ...domain, chainId: 1n } });
      await expect(
        token[PERMIT_VRS](
          alice.address,
          bob.address,
          units(50n),
          elsewhere.deadline,
          elsewhere.v,
          elsewhere.r,
          elsewhere.s,
        ),
      ).to.be.revertedWithCustomError(token, "ERC2612InvalidSigner");
      expect(await token.allowance(alice.address, bob.address)).to.equal(0n);
    });

    it("refuses a blacklisted owner or spender, like approve", async function () {
      const { token, sign, signers } = await permitFixture();
      const { alice, bob, blacklister } = signers;

      const p = await sign(alice, bob.address, units(50n));
      await token.connect(blacklister).addToBlacklist(bob.address);
      await expect(token[PERMIT_VRS](alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(bob.address);
      await expect(token.connect(alice).approve(bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(bob.address);

      await token.connect(blacklister).removeFromBlacklist(bob.address);
      await token.connect(blacklister).addToBlacklist(alice.address);
      await expect(token[PERMIT_VRS](alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(alice.address);
    });

    it("only sets an allowance: the transfer still needs both sides whitelisted and the token unpaused", async function () {
      const { token, sign, ethers, signers } = await permitFixture();
      const { alice, bob, pauser } = signers;
      const stranger = ethers.Wallet.createRandom().address;
      const p = await sign(alice, bob.address, units(50n));
      await token[PERMIT_VRS](alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s);

      await expect(token.connect(bob).transferFrom(alice.address, stranger, units(1n)))
        .to.be.revertedWithCustomError(token, "AccountNotWhitelisted")
        .withArgs(stranger);

      await token.connect(pauser).pause();
      await expect(
        token.connect(bob).transferFrom(alice.address, bob.address, units(1n)),
      ).to.be.revertedWithCustomError(token, "EnforcedPause");
      await token.connect(pauser).unpause();
      await token.connect(bob).transferFrom(alice.address, bob.address, units(1n));
      expect(await token.balanceOf(bob.address)).to.equal(units(1n));
    });
  });
});
