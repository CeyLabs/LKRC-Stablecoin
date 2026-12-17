import hre from "hardhat";
import { upgrades } from "@openzeppelin/hardhat-upgrades";
import type { LKRC } from "../../types/ethers-contracts/index.js";

/** Whole tokens minted to the admin by the fixture. */
export const INITIAL_SUPPLY = 1_000_000n;

export const units = (n: bigint) => n * 10n ** 18n;

export const connectionPromise = hre.network.create();

/** Deploys the proxy with one account per role, then sends alice 1,000 LKRC from the admin. */
async function deployFixture() {
  const connection = await connectionPromise;
  const { ethers } = connection;
  const upgradesApi = await upgrades(hre, connection);
  const [admin, minter, pauser, blacklister, upgrader, alice, bob, carol] = await ethers.getSigners();

  const LKRC = await ethers.getContractFactory("LKRC");
  const token = (await upgradesApi.deployProxy(
    LKRC,
    [INITIAL_SUPPLY, admin.address, minter.address, pauser.address, blacklister.address, upgrader.address],
    { kind: "uups" },
  )) as unknown as LKRC;
  await token.waitForDeployment();

  await token.connect(admin).transfer(alice.address, units(1_000n));

  return {
    ethers,
    upgradesApi,
    token,
    proxyAddress: await token.getAddress(),
    units,
    signers: { admin, minter, pauser, blacklister, upgrader, alice, bob, carol },
  };
}

export async function fixture() {
  const { networkHelpers } = await connectionPromise;
  return networkHelpers.loadFixture(deployFixture);
}
