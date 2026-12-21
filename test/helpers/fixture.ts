import hre from "hardhat";
import { upgrades } from "@openzeppelin/hardhat-upgrades";
import type { LKRC } from "../../types/ethers-contracts/index.js";

/** Whole tokens minted to the admin by the fixture. */
export const INITIAL_SUPPLY = 1_000_000n;

export const units = (n: bigint) => n * 10n ** 18n;

/** What the fixture's minter may mint: enough that tests outside the allowance ones never hit it. */
export const MINTER_ALLOWANCE = units(1_000_000_000n);

/** Seconds between starting an admin handover and accepting it, in the fixtures. */
export const ADMIN_DELAY = 2n * 24n * 60n * 60n;

export const connectionPromise = hre.network.create();

/**
 * Deploys the proxy with one account per role. The master minter makes `minter` a minter with
 * MINTER_ALLOWANCE, the whitelister whitelists every test account except `outsider`, and the
 * admin sends alice 1,000 LKRC.
 */
async function deployFixture() {
  const connection = await connectionPromise;
  const { ethers } = connection;
  const upgradesApi = await upgrades(hre, connection);
  const all = await ethers.getSigners();
  const [admin, minter, pauser, blacklister, upgrader, alice, bob, carol] = all;
  const masterMinter = all[12]!;
  const whitelister = all[13]!;
  const outsider = all[19]!;

  const LKRC = await ethers.getContractFactory("LKRC");
  const token = (await upgradesApi.deployProxy(
    LKRC,
    [
      INITIAL_SUPPLY,
      ADMIN_DELAY,
      admin.address,
      masterMinter.address,
      pauser.address,
      blacklister.address,
      whitelister.address,
      upgrader.address,
    ],
    { kind: "uups" },
  )) as unknown as LKRC;
  await token.waitForDeployment();

  await token.connect(masterMinter).configureMinter(minter.address, MINTER_ALLOWANCE);
  await token.connect(whitelister).addToWhitelistBatch(all.filter((s) => s !== outsider).map((s) => s.address));
  await token.connect(admin).transfer(alice.address, units(1_000n));

  return {
    ethers,
    upgradesApi,
    token,
    proxyAddress: await token.getAddress(),
    units,
    signers: { admin, minter, pauser, blacklister, upgrader, alice, bob, carol, masterMinter, whitelister, outsider },
  };
}

export async function fixture() {
  const { networkHelpers } = await connectionPromise;
  return networkHelpers.loadFixture(deployFixture);
}

/**
 * The fixture with only `keep` left on the whitelist, for tests that need accounts off it.
 * `asWhitelister` is the token connected as the whitelister.
 */
export async function whitelistOnly(
  keep: (base: Awaited<ReturnType<typeof fixture>>["signers"]) => { address: string }[],
) {
  const base = await fixture();
  const kept = new Set(keep(base.signers).map((s) => s.address));
  const all = await base.ethers.getSigners();
  const asWhitelister = base.token.connect(base.signers.whitelister);
  await asWhitelister.removeFromWhitelistBatch(all.map((s) => s.address).filter((a) => !kept.has(a)));
  return { ...base, asWhitelister };
}
