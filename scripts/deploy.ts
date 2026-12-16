// Deploys the LKRC implementation and its ERC1967 (UUPS) proxy.
//
//   npx hardhat run scripts/deploy.ts --network baseSepolia
//
// Configuration comes from the environment (see .env.example). Every role defaults to the
// deployer, which is fine for a testnet. On mainnet give each role its own account and put
// LKRC_ADMIN and LKRC_UPGRADER behind a multisig or timelock.
import hre from "hardhat";
import { upgrades } from "@openzeppelin/hardhat-upgrades";
import { isEphemeral, readDeployment, writeDeployment } from "./lib/deployments.js";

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
    minter: address("LKRC_MINTER"),
    pauser: address("LKRC_PAUSER"),
    blacklister: address("LKRC_BLACKLISTER"),
    upgrader: address("LKRC_UPGRADER"),
  };
  // Whole tokens. The contract multiplies by 10 ** decimals().
  const initialSupply = BigInt(process.env.LKRC_INITIAL_SUPPLY ?? "0");

  console.log(`Network:        ${networkName} (chain id ${chainId})`);
  console.log(`Deployer:       ${deployer.address}`);
  console.log(`Balance:        ${ethers.formatEther(await ethers.provider.getBalance(deployer.address))} ETH`);
  console.log(`Initial supply: ${initialSupply} LKRC, minted to the admin`);
  console.table(roles);

  const LKRC = await ethers.getContractFactory("LKRC", deployer);
  const token = await upgradesApi.deployProxy(
    LKRC,
    [initialSupply, roles.admin, roles.minter, roles.pauser, roles.blacklister, roles.upgrader],
    { kind: "uups" },
  );
  await token.waitForDeployment();

  const proxy = await token.getAddress();
  const implementation = await upgradesApi.erc1967.getImplementationAddress(proxy);

  console.log(`\nProxy (the token address): ${proxy}`);
  console.log(`Implementation:            ${implementation}`);

  if (!isEphemeral(networkName)) {
    const file = await writeDeployment({
      network: networkName,
      chainId: Number(chainId),
      proxy,
      implementation,
      contract: "LKRC",
      deployer: deployer.address,
      roles,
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
