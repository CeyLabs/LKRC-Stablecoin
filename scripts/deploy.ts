// Deploys the LKRC implementation and its ERC1967 (UUPS) proxy.
//
//   npx hardhat run scripts/deploy.ts --network baseSepolia
//
// Configuration comes from the environment (see .env.example). Every role defaults to the
// deployer, which is fine for a testnet, except the upgrader: it defaults to the timelock that
// scripts/deploy-timelock.ts recorded, when there is one. On mainnet give each role its own
// account and put LKRC_ADMIN and LKRC_MASTER_MINTER behind a multisig. On Base mainnet (chain id
// 8453) the script refuses to run unless those two and the upgrader are contracts, the upgrader
// is a timelock with a delay of at least 24 hours, and LKRC_ADMIN_DELAY is at least 24 hours
// (see roleGuard.ts).
//
// The token starts with no minters. Set LKRC_MINTER (and LKRC_MINTER_ALLOWANCE, in whole LKRC)
// to configure one in the same run; that needs the deployer to be the master minter. Otherwise
// the master minter calls configureMinter(minter, allowance) afterwards.
import hre from "hardhat";
import { upgrades } from "@openzeppelin/hardhat-upgrades";
import { isEphemeral, readDeployment, writeDeployment } from "./deployments.js";
import { assertDelaysAndLimits, assertRolesAreContracts, GUARDED_TOKEN_ROLES, MIN_MAINNET_DELAY } from "./roleGuard.js";
import { readMinDelay, uintFromEnv } from "./settings.js";

async function main() {
  const connection = await hre.network.create();
  const { ethers, networkName } = connection;
  const upgradesApi = await upgrades(hre, connection);

  const [deployer] = await ethers.getSigners();
  if (deployer === undefined) {
    throw new Error("No deployer account. Set DEPLOYER_PRIVATE_KEY.");
  }
  const { chainId } = await ethers.provider.getNetwork();

  const existing = await readDeployment(networkName);
  if (existing !== undefined && !isEphemeral(networkName) && process.env.LKRC_FORCE_DEPLOY !== "true") {
    throw new Error(
      `deployments/${networkName}.json already records a proxy at ${existing.proxy}. ` +
        "Use scripts/upgrade.ts to upgrade it, or set LKRC_FORCE_DEPLOY=true to deploy a fresh token.",
    );
  }

  const address = (name: string) => {
    const value = process.env[name];
    if (value === undefined || value === "") return deployer.address;
    if (!ethers.isAddress(value)) throw new Error(`${name} is not a valid address: ${value}`);
    return ethers.getAddress(value);
  };

  const roles = {
    admin: address("LKRC_ADMIN"),
    masterMinter: address("LKRC_MASTER_MINTER"),
    pauser: address("LKRC_PAUSER"),
    blacklister: address("LKRC_BLACKLISTER"),
    whitelister: address("LKRC_WHITELISTER"),
    upgrader: process.env.LKRC_UPGRADER
      ? address("LKRC_UPGRADER")
      : ((await readDeployment(networkName, "timelock"))?.proxy ?? deployer.address),
  };
  // Seconds between starting an admin handover and accepting it.
  const adminDelay = uintFromEnv("LKRC_ADMIN_DELAY", MIN_MAINNET_DELAY);
  await assertRolesAreContracts({
    chainId,
    deployer: deployer.address,
    roles,
    guarded: GUARDED_TOKEN_ROLES,
    envNames: { admin: "LKRC_ADMIN", masterMinter: "LKRC_MASTER_MINTER", upgrader: "LKRC_UPGRADER" },
    getCode: (holder) => ethers.provider.getCode(holder),
  });
  await assertDelaysAndLimits({
    chainId,
    upgrader: roles.upgrader,
    upgraderEnv: "LKRC_UPGRADER",
    getMinDelay: (holder) => readMinDelay(ethers.provider, holder),
    adminDelay,
    adminDelayEnv: "LKRC_ADMIN_DELAY",
  });
  // Whole tokens. The contract multiplies by 10 ** decimals().
  const initialSupply = BigInt(process.env.LKRC_INITIAL_SUPPLY ?? "0");
  const minter = process.env.LKRC_MINTER ? ethers.getAddress(process.env.LKRC_MINTER) : undefined;
  const minterAllowance = BigInt(process.env.LKRC_MINTER_ALLOWANCE ?? "0");
  if (minter !== undefined && roles.masterMinter !== deployer.address) {
    throw new Error("LKRC_MINTER needs the deployer to be the master minter. Leave it empty and configure it later.");
  }

  console.log(`Network:        ${networkName} (chain id ${chainId})`);
  console.log(`Deployer:       ${deployer.address}`);
  console.log(`Balance:        ${ethers.formatEther(await ethers.provider.getBalance(deployer.address))} ETH`);
  console.log(`Initial supply: ${initialSupply} LKRC, minted to the admin`);
  console.log(`Admin delay:    ${adminDelay} seconds`);
  console.table(roles);

  const LKRC = await ethers.getContractFactory("LKRC", deployer);
  const token = await upgradesApi.deployProxy(
    LKRC,
    [
      initialSupply,
      adminDelay,
      roles.admin,
      roles.masterMinter,
      roles.pauser,
      roles.blacklister,
      roles.whitelister,
      roles.upgrader,
    ],
    { kind: "uups" },
  );
  await token.waitForDeployment();

  const proxy = await token.getAddress();
  const implementation = await upgradesApi.erc1967.getImplementationAddress(proxy);

  console.log(`\nProxy (the token address): ${proxy}`);
  console.log(`Implementation:            ${implementation}`);

  if (minter !== undefined) {
    const lkrc = await ethers.getContractAt("LKRC", proxy, deployer);
    const allowance = minterAllowance * 10n ** 18n;
    await (await lkrc.configureMinter(minter, allowance)).wait();
    console.log(`Minter:                    ${minter}, may mint ${minterAllowance} LKRC`);
  }

  if (!isEphemeral(networkName)) {
    const file = await writeDeployment({
      network: networkName,
      chainId: Number(chainId),
      proxy,
      implementation,
      contract: "LKRC",
      deployer: deployer.address,
      roles,
      adminDelay: adminDelay.toString(),
      ...(minter !== undefined ? { minter, minterAllowance: minterAllowance.toString() } : {}),
      initialSupply: initialSupply.toString(),
      deployedAt: new Date().toISOString(),
    });
    console.log(`\nSaved ${file}`);
    console.log(`\nVerify with:\n  npx hardhat verify --network ${networkName} ${proxy}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
