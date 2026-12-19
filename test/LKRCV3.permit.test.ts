import { expect } from "chai";
import type { Signer, TypedDataDomain } from "ethers";
import { connectionPromise, fixture, INITIAL_SUPPLY, units } from "./helpers/fixture.js";
import type { LKRCV2, LKRCV3 } from "../types/ethers-contracts/index.js";

const PERMIT = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

describe("LKRCV3 permit", function () {
  async function latest() {
    const { networkHelpers } = await connectionPromise;
    return BigInt(await networkHelpers.time.latest());
  }

  /** The V1 fixture upgraded to V2 (carol whitelists; admin, alice and bob are whitelisted). */
  async function v2Fixture() {
    const base = await fixture();
    const { ethers, upgradesApi, proxyAddress, signers } = base;
    const { admin, alice, bob, carol, upgrader } = signers;
    const token = (await upgradesApi.upgradeProxy(proxyAddress, await ethers.getContractFactory("LKRCV2", upgrader), {
      kind: "uups",
      call: { fn: "initializeV2", args: [carol.address, [admin.address, alice.address, bob.address]] },
    })) as unknown as LKRCV2;
    return { ...base, token };
  }

  /** V2 upgraded to V3, with the permit domain set in the same call. */
  async function v3Fixture() {
    const base = await v2Fixture();
    const { ethers, upgradesApi, proxyAddress, signers } = base;
    const token = (await upgradesApi.upgradeProxy(
      proxyAddress,
      await ethers.getContractFactory("LKRCV3", signers.upgrader),
      { kind: "uups", call: { fn: "initializeV3", args: [] } },
    )) as unknown as LKRCV3;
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

  describe("upgrade", function () {
    it("keeps V1 and V2 state and names the permit domain after the token", async function () {
      const { token, proxyAddress, ethers, signers } = await v3Fixture();
      const { alice, carol, minter } = signers;

      expect(await token.version()).to.equal("3");
      expect(await token.totalSupply()).to.equal(units(INITIAL_SUPPLY));
      expect(await token.balanceOf(alice.address)).to.equal(units(1_000n));
      expect(await token.hasRole(await token.MINTER_ROLE(), minter.address)).to.equal(true);
      expect(await token.hasRole(await token.WHITELISTER_ROLE(), carol.address)).to.equal(true);
      expect(await token.isWhitelisted(alice.address)).to.equal(true);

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

    it("passes the storage layout check against V2", async function () {
      const { ethers, upgradesApi, proxyAddress } = await v2Fixture();
      await upgradesApi.validateUpgrade(proxyAddress, await ethers.getContractFactory("LKRCV3"), { kind: "uups" });
    });

    it("runs initializeV3 only once, and only from UPGRADER_ROLE", async function () {
      const { ethers, upgradesApi, proxyAddress, signers } = await v2Fixture();
      const token = (await upgradesApi.upgradeProxy(
        proxyAddress,
        await ethers.getContractFactory("LKRCV3", signers.upgrader),
        { kind: "uups" },
      )) as unknown as LKRCV3;

      await expect(token.connect(signers.admin).initializeV3())
        .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
        .withArgs(signers.admin.address, await token.UPGRADER_ROLE());
      await token.connect(signers.upgrader).initializeV3();
      await expect(token.connect(signers.upgrader).initializeV3()).to.be.revertedWithCustomError(
        token,
        "InvalidInitialization",
      );
    });

    it("locks the implementation against direct initialization", async function () {
      const { ethers } = await fixture();
      const impl = await (await ethers.getContractFactory("LKRCV3")).deploy();
      await expect(impl.initializeV3()).to.be.revertedWithCustomError(impl, "InvalidInitialization");
    });
  });

  describe("permit", function () {
    it("sets the allowance from a signature that someone else submits", async function () {
      const { token, sign, signers } = await v3Fixture();
      const { alice, bob, carol } = signers;
      const p = await sign(alice, bob.address, units(50n));

      await expect(token.connect(carol).permit(alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s))
        .to.emit(token, "Approval")
        .withArgs(alice.address, bob.address, units(50n));
      expect(await token.allowance(alice.address, bob.address)).to.equal(units(50n));
      expect(await token.nonces(alice.address)).to.equal(1n);
    });

    it("lets a holder with no gas approve, and the spender then moves the tokens", async function () {
      const { token, sign, ethers, signers } = await v3Fixture();
      const { admin, bob, carol } = signers;
      const holder = ethers.Wallet.createRandom();
      await token.connect(carol).addToWhitelist(holder.address);
      await token.connect(admin).transfer(holder.address, units(10n));
      expect(await ethers.provider.getBalance(holder.address)).to.equal(0n);

      const p = await sign(holder, bob.address, units(10n));
      await token.connect(bob).permit(holder.address, bob.address, units(10n), p.deadline, p.v, p.r, p.s);
      await token.connect(bob).transferFrom(holder.address, admin.address, units(10n));

      expect(await token.balanceOf(holder.address)).to.equal(0n);
      expect(await ethers.provider.getBalance(holder.address)).to.equal(0n);
    });

    it("accepts a signature only once", async function () {
      const { token, sign, signers } = await v3Fixture();
      const { alice, bob } = signers;
      const p = await sign(alice, bob.address, units(50n));
      await token.permit(alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s);

      await expect(
        token.permit(alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s),
      ).to.be.revertedWithCustomError(token, "ERC2612InvalidSigner");
    });

    it("refuses a signature past its deadline", async function () {
      const { token, sign, signers } = await v3Fixture();
      const { alice, bob } = signers;
      const deadline = (await latest()) - 1n;
      const p = await sign(alice, bob.address, units(50n), { deadline });

      await expect(token.permit(alice.address, bob.address, units(50n), deadline, p.v, p.r, p.s))
        .to.be.revertedWithCustomError(token, "ERC2612ExpiredSignature")
        .withArgs(deadline);
    });

    it("refuses someone else's signature, a changed amount and another domain", async function () {
      const { token, sign, domain, signers } = await v3Fixture();
      const { alice, bob } = signers;

      const forged = await sign(bob, bob.address, units(50n), { nonce: 0n });
      await expect(
        token.permit(alice.address, bob.address, units(50n), forged.deadline, forged.v, forged.r, forged.s),
      ).to.be.revertedWithCustomError(token, "ERC2612InvalidSigner");

      const p = await sign(alice, bob.address, units(50n));
      await expect(
        token.permit(alice.address, bob.address, units(500n), p.deadline, p.v, p.r, p.s),
      ).to.be.revertedWithCustomError(token, "ERC2612InvalidSigner");

      const elsewhere = await sign(alice, bob.address, units(50n), { domain: { ...domain, chainId: 1n } });
      await expect(
        token.permit(alice.address, bob.address, units(50n), elsewhere.deadline, elsewhere.v, elsewhere.r, elsewhere.s),
      ).to.be.revertedWithCustomError(token, "ERC2612InvalidSigner");
      expect(await token.allowance(alice.address, bob.address)).to.equal(0n);
    });

    it("refuses a blacklisted owner or spender, like approve", async function () {
      const { token, sign, signers } = await v3Fixture();
      const { alice, bob, blacklister } = signers;

      const p = await sign(alice, bob.address, units(50n));
      await token.connect(blacklister).addToBlacklist(bob.address);
      await expect(token.permit(alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(bob.address);
      await expect(token.connect(alice).approve(bob.address, 1n))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(bob.address);

      await token.connect(blacklister).removeFromBlacklist(bob.address);
      await token.connect(blacklister).addToBlacklist(alice.address);
      await expect(token.permit(alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s))
        .to.be.revertedWithCustomError(token, "AccountBlacklisted")
        .withArgs(alice.address);
    });

    it("only sets an allowance: the transfer still needs both sides whitelisted and the token unpaused", async function () {
      const { token, sign, ethers, signers } = await v3Fixture();
      const { alice, bob, pauser } = signers;
      const stranger = ethers.Wallet.createRandom().address;
      const p = await sign(alice, bob.address, units(50n));
      await token.permit(alice.address, bob.address, units(50n), p.deadline, p.v, p.r, p.s);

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
