// Deploys LKRCTimelock, the delay in front of token and spender upgrades.
//
//   npx hardhat run scripts/deploy-timelock.ts --network baseSepolia
//
// Run it before scripts/deploy.ts and scripts/deploy-spender.ts: both give UPGRADER_ROLE to the
// timelock recorded in deployments/<network>.timelock.json when LKRC_UPGRADER and
// LKRC_SPENDER_UPGRADER are empty.
//
// LKRC_TIMELOCK_DELAY      Seconds every upgrade waits. Defaults to 86400 (24 hours). On Base
//                          mainnet it must be at least that.
// LKRC_TIMELOCK_PROPOSERS  Comma separated accounts that may propose and cancel upgrades, such
//                          as the Safe. Defaults to the deployer, which is refused on Base mainnet.
// LKRC_TIMELOCK_EXECUTORS  Comma separated accounts that may carry out an upgrade once its delay
//                          has passed. Defaults to the proposers.
//
// The timelock has no admin besides itself, so its delay and its proposers can only be changed
// by a proposal that waits out the delay.
import hre from "hardhat";
import { isEphemeral, readDeployment, writeDeployment } from "./deployments.js";
import { assertRolesAreContracts, BASE_MAINNET_CHAIN_ID, MIN_MAINNET_DELAY } from "./roleGuard.js";
import { uintFromEnv } from "./settings.js";

async function main() {
  const connection = await hre.network.create();
  const { ethers, networkName } = connection;

  const [deployer] = await ethers.getSigners();
  if (deployer === undefined) {
    throw new Error("No deployer account. Set DEPLOYER_PRIVATE_KEY.");
  }
  const { chainId } = await ethers.provider.getNetwork();

  const existing = await readDeployment(networkName, "timelock");
  if (existing !== undefined && !isEphemeral(networkName) && process.env.LKRC_FORCE_DEPLOY !== "true") {
    throw new Error(
      `deployments/${networkName}.timelock.json already records a timelock at ${existing.proxy}. ` +
        "Set LKRC_FORCE_DEPLOY=true to deploy another one.",
    );
  }

  const addresses = (name: string): string[] | undefined => {
    const value = process.env[name]?.trim();
    if (value === undefined || value === "") return undefined;
    return value.split(",").map((part) => {
      const address = part.trim();
      if (!ethers.isAddress(address)) throw new Error(`${name} holds an invalid address: ${address}`);
      return ethers.getAddress(address);
    });
  };

  const delay = uintFromEnv("LKRC_TIMELOCK_DELAY", MIN_MAINNET_DELAY);
  const proposers = addresses("LKRC_TIMELOCK_PROPOSERS") ?? [deployer.address];
  const executors = addresses("LKRC_TIMELOCK_EXECUTORS") ?? proposers;

  if (chainId === BASE_MAINNET_CHAIN_ID && delay < MIN_MAINNET_DELAY) {
    throw new Error(
      `Refusing to deploy to Base mainnet: LKRC_TIMELOCK_DELAY is ${delay} seconds. It must be at least ${MIN_MAINNET_DELAY}.`,
    );
  }
  // A single key that can propose would make the delay the only protection left.
  await assertRolesAreContracts({
    chainId,
    deployer: deployer.address,
    roles: Object.fromEntries(proposers.map((proposer, i) => [`proposer ${i + 1}`, proposer])),
    guarded: proposers.map((_, i) => `proposer ${i + 1}`),
    envNames: Object.fromEntries(proposers.map((_, i) => [`proposer ${i + 1}`, "LKRC_TIMELOCK_PROPOSERS"])),
    getCode: (holder) => ethers.provider.getCode(holder),
  });

  console.log(`Network:   ${networkName} (chain id ${chainId})`);
  console.log(`Deployer:  ${deployer.address}`);
  console.log(`Delay:     ${delay} seconds`);
  console.log(`Proposers: ${proposers.join(", ")}`);
  console.log(`Executors: ${executors.join(", ")}`);

  const Timelock = await ethers.getContractFactory("LKRCTimelock", deployer);
  const timelock = await Timelock.deploy(delay, proposers, executors);
  await timelock.waitForDeployment();
  const address = await timelock.getAddress();
  console.log(`\nTimelock: ${address}`);

  if (!isEphemeral(networkName)) {
    const file = await writeDeployment(
      {
        network: networkName,
        chainId: Number(chainId),
        // The timelock is not behind a proxy: both fields name the contract itself.
        proxy: address,
        implementation: address,
        contract: "LKRCTimelock",
        deployer: deployer.address,
        roles: { proposers: proposers.join(","), executors: executors.join(",") },
        deployedAt: new Date().toISOString(),
      },
      "timelock",
    );
    console.log(`\nSaved ${file}`);
    const args = `${delay} '${JSON.stringify(proposers)}' '${JSON.stringify(executors)}'`;
    console.log(`\nVerify with:\n  npx hardhat verify --network ${networkName} ${address} ${args}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
