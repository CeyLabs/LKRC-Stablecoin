// Deploys the LKRCSpender implementation and its ERC1967 (UUPS) proxy.
//
//   npx hardhat run scripts/deploy-spender.ts --network baseSepolia
//
// The token defaults to the proxy in deployments/<network>.json. On the in-memory network a fresh
// token is deployed first, so a dry run needs no setup. Every role defaults to the deployer,
// except the upgrader: it defaults to the timelock that scripts/deploy-timelock.ts recorded, when
// there is one.
//
// LKRC_SPENDER_EXECUTOR_LIMIT         Whole LKRC that all EXECUTOR_ROLE holders together may spend
//                                     per window. 0 (the default) means no cap.
// LKRC_SPENDER_EXECUTOR_LIMIT_PERIOD  Length of that window in seconds. Defaults to 86400.
// LKRC_SPENDER_ADMIN_DELAY            Seconds between starting an admin handover and accepting
//                                     it. Defaults to 86400.
//
// On Base mainnet (chain id 8453) the script refuses to run unless LKRC_SPENDER_ADMIN and the
// upgrader are contracts, the upgrader is a timelock with a delay of at least 24 hours, the admin
// delay is at least 24 hours and the executor limit is set (see roleGuard.ts).
import hre from "hardhat";
import { upgrades } from "@openzeppelin/hardhat-upgrades";
import { isEphemeral, readDeployment, writeDeployment } from "./deployments.js";
import {
  assertDelaysAndLimits,
  assertRolesAreContracts,
  GUARDED_SPENDER_ROLES,
  MIN_MAINNET_DELAY,
} from "./roleGuard.js";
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

  const existing = await readDeployment(networkName, "spender");
  if (existing !== undefined && !isEphemeral(networkName) && process.env.LKRC_FORCE_DEPLOY !== "true") {
    throw new Error(
      `deployments/${networkName}.spender.json already records a spender at ${existing.proxy}. ` +
        "Upgrade it instead, or set LKRC_FORCE_DEPLOY=true to deploy a fresh one.",
    );
  }

  const optionalAddress = (name: string) => {
    const value = process.env[name];
    if (value === undefined || value === "") return undefined;
    if (!ethers.isAddress(value)) throw new Error(`${name} is not a valid address: ${value}`);
    return ethers.getAddress(value);
  };
  const address = (name: string) => optionalAddress(name) ?? deployer.address;

  let token = optionalAddress("LKRC_SPENDER_TOKEN") ?? (await readDeployment(networkName))?.proxy;
  if (token === undefined) {
    if (!isEphemeral(networkName)) {
      throw new Error(`No token address. Deploy the token first or set LKRC_SPENDER_TOKEN.`);
    }
    const LKRC = await ethers.getContractFactory("LKRC", deployer);
    const d = deployer.address;
    const lkrc = await upgradesApi.deployProxy(LKRC, [0n, 0n, d, d, d, d, d, d], { kind: "uups" });
    await lkrc.waitForDeployment();
    token = await lkrc.getAddress();
    console.log(`Deployed a throwaway token for the dry run: ${token}`);
  }

  const roles = {
    admin: address("LKRC_SPENDER_ADMIN"),
    pauser: address("LKRC_SPENDER_PAUSER"),
    upgrader:
      optionalAddress("LKRC_SPENDER_UPGRADER") ??
      (await readDeployment(networkName, "timelock"))?.proxy ??
      deployer.address,
  };
  const adminDelay = uintFromEnv("LKRC_SPENDER_ADMIN_DELAY", MIN_MAINNET_DELAY);
  // Whole tokens per window, turned into wei below.
  const executorLimit = uintFromEnv("LKRC_SPENDER_EXECUTOR_LIMIT", 0n);
  const executorLimitPeriod = executorLimit === 0n ? 0n : uintFromEnv("LKRC_SPENDER_EXECUTOR_LIMIT_PERIOD", 86_400n);
  if (executorLimit !== 0n && executorLimitPeriod === 0n) {
    throw new Error("LKRC_SPENDER_EXECUTOR_LIMIT_PERIOD must be above 0 when a limit is set.");
  }
  await assertRolesAreContracts({
    chainId,
    deployer: deployer.address,
    roles,
    guarded: GUARDED_SPENDER_ROLES,
    envNames: { admin: "LKRC_SPENDER_ADMIN", upgrader: "LKRC_SPENDER_UPGRADER" },
    getCode: (holder) => ethers.provider.getCode(holder),
  });
  await assertDelaysAndLimits({
    chainId,
    upgrader: roles.upgrader,
    upgraderEnv: "LKRC_SPENDER_UPGRADER",
    getMinDelay: (holder) => readMinDelay(ethers.provider, holder),
    adminDelay,
    adminDelayEnv: "LKRC_SPENDER_ADMIN_DELAY",
    executorLimit: { value: executorLimit, env: "LKRC_SPENDER_EXECUTOR_LIMIT" },
  });
  const executor = optionalAddress("LKRC_SPENDER_EXECUTOR");

  console.log(`Network:  ${networkName} (chain id ${chainId})`);
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Token:    ${token}`);
  console.log(`Admin delay:    ${adminDelay} seconds`);
  console.log(
    executorLimit === 0n
      ? "Executor limit: none"
      : `Executor limit: ${executorLimit} LKRC per ${executorLimitPeriod} seconds`,
  );
  console.table({ ...roles, executor: executor ?? "(none)" });

  const Spender = await ethers.getContractFactory("LKRCSpender", deployer);
  const spender = await upgradesApi.deployProxy(
    Spender,
    [token, roles.admin, roles.pauser, roles.upgrader, adminDelay, executorLimit * 10n ** 18n, executorLimitPeriod],
    { kind: "uups" },
  );
  await spender.waitForDeployment();

  const proxy = await spender.getAddress();
  const implementation = await upgradesApi.erc1967.getImplementationAddress(proxy);
  console.log(`\nSpender proxy (holders approve this address): ${proxy}`);
  console.log(`Implementation:                              ${implementation}`);

  if (executor !== undefined) {
    const role = await spender.getFunction("EXECUTOR_ROLE")();
    if (roles.admin === deployer.address) {
      await (await spender.getFunction("grantRole")(role, executor)).wait();
      console.log(`Granted EXECUTOR_ROLE to ${executor}`);
    } else {
      console.log(`\nThe admin must grant EXECUTOR_ROLE: grantRole(${role}, ${executor})`);
    }
  }

  if (!isEphemeral(networkName)) {
    const file = await writeDeployment(
      {
        network: networkName,
        chainId: Number(chainId),
        proxy,
        implementation,
        contract: "LKRCSpender",
        deployer: deployer.address,
        token,
        roles: executor === undefined ? roles : { ...roles, executor },
        deployedAt: new Date().toISOString(),
      },
      "spender",
    );
    console.log(`\nSaved ${file}`);
    console.log(`\nVerify with:\n  npx hardhat verify --network ${networkName} ${proxy}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
