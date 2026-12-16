// Upgrades the LKRC proxy to a new implementation.
//
//   npx hardhat run scripts/upgrade.ts --network baseSepolia
//
// LKRC_UPGRADE_CONTRACT  Contract to upgrade to. Defaults to "LKRC", i.e. the current source.
// LKRC_PROXY_ADDRESS     Proxy to upgrade. Defaults to the one in deployments/<network>.json.
//
// The storage layout of the new implementation is always checked against the deployed one
// first. If the signer holds UPGRADER_ROLE the proxy is upgraded in the same run. If it does
// not (the upgrader is a multisig or timelock), the script only deploys the new implementation
// and prints the call the upgrader has to make.
import hre from "hardhat";
import { upgrades } from "@openzeppelin/hardhat-upgrades";
import { isEphemeral, readDeployment, writeDeployment } from "./lib/deployments.js";

async function main() {
  const connection = await hre.network.create();
  const { ethers, networkName } = connection;
  const upgradesApi = await upgrades(hre, connection);

  const [signer] = await ethers.getSigners();
  if (signer === undefined) {
    throw new Error("No signer account. Set DEPLOYER_PRIVATE_KEY.");
  }
  const { chainId } = await ethers.provider.getNetwork();

  const deployment = await readDeployment(networkName);
  const proxy = process.env.LKRC_PROXY_ADDRESS || deployment?.proxy;
  if (proxy === undefined || !ethers.isAddress(proxy)) {
    throw new Error(
      `No proxy address. Set LKRC_PROXY_ADDRESS or deploy first so deployments/${networkName}.json exists.`,
    );
  }
  const contractName = process.env.LKRC_UPGRADE_CONTRACT || "LKRC";

  console.log(`Network:  ${networkName} (chain id ${chainId})`);
  console.log(`Signer:   ${signer.address}`);
  console.log(`Proxy:    ${proxy}`);
  console.log(`Contract: ${contractName}`);

  const factory = await ethers.getContractFactory(contractName, signer);
  const before = await upgradesApi.erc1967.getImplementationAddress(proxy);

  await upgradesApi.validateUpgrade(proxy, factory, { kind: "uups" });
  console.log("\nStorage layout and upgrade safety checks passed.");

  const token = await ethers.getContractAt("LKRC", proxy, signer);
  const canUpgrade: boolean = await token.hasRole(await token.UPGRADER_ROLE(), signer.address);

  let implementation: string;
  if (canUpgrade) {
    const upgraded = await upgradesApi.upgradeProxy(proxy, factory, { kind: "uups" });
    await upgraded.waitForDeployment();
    implementation = await upgradesApi.erc1967.getImplementationAddress(proxy);
    console.log(`\nUpgraded. Implementation ${before} -> ${implementation}`);
    if (implementation === before) {
      console.log("The implementation did not change: the compiled bytecode matches what is already deployed.");
    }
  } else {
    implementation = (await upgradesApi.prepareUpgrade(proxy, factory, { kind: "uups" })) as string;
    console.log(`\nThe signer does not hold UPGRADER_ROLE, so the proxy was NOT upgraded.`);
    console.log(`New implementation deployed at ${implementation}`);
    console.log("Have the upgrader (multisig or timelock) send this call to the proxy:");
    console.log(`  to:   ${proxy}`);
    console.log(`  data: ${token.interface.encodeFunctionData("upgradeToAndCall", [implementation, "0x"])}`);
    console.log(`  i.e.  upgradeToAndCall(${implementation}, 0x)`);
  }

  if (!isEphemeral(networkName) && canUpgrade) {
    const file = await writeDeployment({
      ...(deployment ?? { network: networkName, chainId: Number(chainId), deployer: signer.address }),
      proxy: ethers.getAddress(proxy),
      implementation,
      contract: contractName,
      upgradedAt: new Date().toISOString(),
    });
    console.log(`\nSaved ${file}`);
  }
  if (!isEphemeral(networkName)) {
    console.log(`\nVerify with:\n  npx hardhat verify --network ${networkName} ${implementation}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
