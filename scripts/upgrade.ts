// Upgrades the LKRC proxy, or the LKRCSpender proxy, to a new implementation.
//
//   npx hardhat run scripts/upgrade.ts --network baseSepolia
//
// LKRC_UPGRADE_TARGET    "token" (default) or "spender": which proxy to upgrade.
// LKRC_UPGRADE_CONTRACT  Contract to upgrade to. Defaults to the current source: "LKRC" for the
//                        token, "LKRCSpender" for the spender.
// LKRC_PROXY_ADDRESS     Proxy to upgrade. Defaults to the one in deployments/<network>.json,
//                        or deployments/<network>.spender.json for the spender.
// LKRC_UPGRADE_CALL_FN   Optional function to call on the proxy as part of the upgrade, e.g.
//                        "initializeV2". Runs in the same transaction as the upgrade.
// LKRC_UPGRADE_CALL_ARGS JSON array of arguments for LKRC_UPGRADE_CALL_FN, e.g.
//                        '["0xWhitelister", ["0xA", "0xB"]]'. Defaults to [].
//
// The storage layout of the new implementation is always checked against the deployed one
// first. If the signer holds UPGRADER_ROLE the proxy is upgraded in the same run. If it does
// not (the upgrader is a multisig or timelock), the script only deploys the new implementation
// and prints the call the upgrader has to make.
import hre from "hardhat";
import { upgrades } from "@openzeppelin/hardhat-upgrades";
import { isEphemeral, readDeployment, writeDeployment } from "./deployments.js";

async function main() {
  const connection = await hre.network.create();
  const { ethers, networkName } = connection;
  const upgradesApi = await upgrades(hre, connection);

  const [signer] = await ethers.getSigners();
  if (signer === undefined) {
    throw new Error("No signer account. Set DEPLOYER_PRIVATE_KEY.");
  }
  const { chainId } = await ethers.provider.getNetwork();

  const target = process.env.LKRC_UPGRADE_TARGET || "token";
  if (target !== "token" && target !== "spender") {
    throw new Error(`LKRC_UPGRADE_TARGET must be "token" or "spender", got "${target}".`);
  }
  // The token's record has no name; the spender's is <network>.spender.json.
  const record = target === "spender" ? "spender" : undefined;
  const recordFile = record === undefined ? `${networkName}.json` : `${networkName}.${record}.json`;

  const deployment = await readDeployment(networkName, record);
  const proxy = process.env.LKRC_PROXY_ADDRESS || deployment?.proxy;
  if (proxy === undefined || !ethers.isAddress(proxy)) {
    throw new Error(`No proxy address. Set LKRC_PROXY_ADDRESS or deploy first so deployments/${recordFile} exists.`);
  }
  const contractName = process.env.LKRC_UPGRADE_CONTRACT || (target === "spender" ? "LKRCSpender" : "LKRC");
  const callFn = process.env.LKRC_UPGRADE_CALL_FN || undefined;
  const callArgs: unknown[] = callFn ? JSON.parse(process.env.LKRC_UPGRADE_CALL_ARGS || "[]") : [];
  if (!Array.isArray(callArgs)) {
    throw new Error("LKRC_UPGRADE_CALL_ARGS must be a JSON array.");
  }

  console.log(`Network:  ${networkName} (chain id ${chainId})`);
  console.log(`Signer:   ${signer.address}`);
  console.log(`Target:   ${target}`);
  console.log(`Proxy:    ${proxy}`);
  console.log(`Contract: ${contractName}`);
  if (callFn) console.log(`Call:     ${callFn}(${callArgs.map((a) => JSON.stringify(a)).join(", ")})`);

  const factory = await ethers.getContractFactory(contractName, signer);
  const callData = callFn ? factory.interface.encodeFunctionData(callFn, callArgs) : "0x";
  const before = await upgradesApi.erc1967.getImplementationAddress(proxy);

  await upgradesApi.validateUpgrade(proxy, factory, { kind: "uups" });
  console.log("\nStorage layout and upgrade safety checks passed.");

  // Both proxies share the role and upgrade functions used below, so the token's ABI serves either.
  const token = await ethers.getContractAt("LKRC", proxy, signer);
  const canUpgrade: boolean = await token.hasRole(await token.UPGRADER_ROLE(), signer.address);

  let implementation: string;
  if (canUpgrade) {
    const upgraded = await upgradesApi.upgradeProxy(proxy, factory, {
      kind: "uups",
      ...(callFn ? { call: { fn: callFn, args: callArgs } } : {}),
    });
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
    console.log(`  data: ${token.interface.encodeFunctionData("upgradeToAndCall", [implementation, callData])}`);
    console.log(`  i.e.  upgradeToAndCall(${implementation}, ${callData})`);
  }

  if (!isEphemeral(networkName) && canUpgrade) {
    const file = await writeDeployment(
      {
        ...(deployment ?? { network: networkName, chainId: Number(chainId), deployer: signer.address }),
        proxy: ethers.getAddress(proxy),
        implementation,
        contract: contractName,
        upgradedAt: new Date().toISOString(),
      },
      record,
    );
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
