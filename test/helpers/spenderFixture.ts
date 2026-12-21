import { upgrades } from "@openzeppelin/hardhat-upgrades";
import hre from "hardhat";
import type { LKRCSpender } from "../../types/ethers-contracts/index.js";
import { ADMIN_DELAY, connectionPromise, fixture, units } from "./fixture.js";

/**
 * Deploys LKRCSpender behind a UUPS proxy on top of the token fixture. The token's pauser and
 * upgrader also hold those roles on the spender. `executor` gets EXECUTOR_ROLE, alice approves the
 * spender for 500 LKRC, and `merchant` is a fresh account with no tokens.
 */
async function deploySpenderFixture() {
  const base = await fixture();
  const { ethers } = base;
  const connection = await connectionPromise;
  const upgradesApi = await upgrades(hre, connection);
  const all = await ethers.getSigners();
  const executor = all[8]!;
  const merchant = all[9]!;
  const { admin, pauser, upgrader, alice } = base.signers;

  const Spender = await ethers.getContractFactory("LKRCSpender");
  const spender = (await upgradesApi.deployProxy(
    Spender,
    // No executor limit, so that only the tests about it have to reckon with it.
    [base.proxyAddress, admin.address, pauser.address, upgrader.address, ADMIN_DELAY, 0n, 0n],
    { kind: "uups" },
  )) as unknown as LKRCSpender;
  await spender.waitForDeployment();
  const spenderAddress = await spender.getAddress();

  await spender.connect(admin).grantRole(await spender.EXECUTOR_ROLE(), executor.address);
  await base.token.connect(alice).approve(spenderAddress, units(500n));

  return {
    ...base,
    spender,
    spenderAddress,
    signers: { ...base.signers, executor, merchant },
  };
}

export async function spenderFixture() {
  const { networkHelpers } = await connectionPromise;
  return networkHelpers.loadFixture(deploySpenderFixture);
}
