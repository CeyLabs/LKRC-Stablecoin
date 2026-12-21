import { expect } from "chai";
import {
  assertRolesAreContracts,
  BASE_MAINNET_CHAIN_ID,
  GUARDED_SPENDER_ROLES,
  GUARDED_TOKEN_ROLES,
} from "../scripts/roleGuard.js";

const DEPLOYER = "0x00000000000000000000000000000000000000d1";
const SAFE = "0x00000000000000000000000000000000000000a1";
const TIMELOCK = "0x00000000000000000000000000000000000000a2";
const KEY = "0x00000000000000000000000000000000000000b1";

describe("deploy role guard", function () {
  const envNames = { admin: "LKRC_ADMIN", masterMinter: "LKRC_MASTER_MINTER", upgrader: "LKRC_UPGRADER" };
  /** Only the Safe and the timelock have code. */
  const getCode = async (address: string) => (address === SAFE || address === TIMELOCK ? "0x6080" : "0x");

  const check = (roles: Record<string, string>, chainId = BASE_MAINNET_CHAIN_ID) =>
    assertRolesAreContracts({ chainId, deployer: DEPLOYER, roles, guarded: GUARDED_TOKEN_ROLES, envNames, getCode });

  /** The message the guard throws, or undefined when it lets the deployment through. */
  const refusal = async (roles: Record<string, string>, chainId?: bigint) => {
    try {
      await check(roles, chainId);
    } catch (error) {
      return (error as Error).message;
    }
    return undefined;
  };

  it("lets a Base mainnet deployment through when every guarded role is a contract", async function () {
    // The other roles are not guarded, so they may be keys, or the deployer.
    const roles = { admin: SAFE, masterMinter: SAFE, upgrader: TIMELOCK, pauser: KEY, blacklister: DEPLOYER };
    expect(await refusal(roles)).to.equal(undefined);
  });

  it("refuses a guarded role left on the deployer, naming its variable", async function () {
    const message = await refusal({ admin: SAFE, masterMinter: SAFE, upgrader: DEPLOYER });
    expect(message).to.contain("Refusing to deploy to Base mainnet");
    expect(message).to.contain("upgrader (LKRC_UPGRADER) is the deployer");
    expect(message).not.to.contain("LKRC_ADMIN");
  });

  it("matches the deployer whatever the letter case", async function () {
    const message = await refusal({
      admin: SAFE,
      masterMinter: SAFE,
      upgrader: DEPLOYER.toUpperCase().replace("0X", "0x"),
    });
    expect(message).to.contain("upgrader (LKRC_UPGRADER) is the deployer");
  });

  it("refuses a guarded role on another address without code", async function () {
    const message = await refusal({ admin: KEY, masterMinter: SAFE, upgrader: TIMELOCK });
    expect(message).to.contain(`admin (LKRC_ADMIN) is ${KEY}, which has no code`);
  });

  it("lists every role that fails", async function () {
    const message = await refusal({ admin: DEPLOYER, masterMinter: KEY, upgrader: DEPLOYER });
    expect(message).to.contain("admin (LKRC_ADMIN) is the deployer");
    expect(message).to.contain("masterMinter (LKRC_MASTER_MINTER) is");
    expect(message).to.contain("upgrader (LKRC_UPGRADER) is the deployer");
  });

  it("does nothing on any other network", async function () {
    const roles = { admin: DEPLOYER, masterMinter: DEPLOYER, upgrader: DEPLOYER };
    for (const chainId of [84532n, 31337n, 1n]) {
      expect(await refusal(roles, chainId)).to.equal(undefined);
    }
  });

  it("guards the admin and the upgrader of the spender", async function () {
    expect([...GUARDED_SPENDER_ROLES]).to.deep.equal(["admin", "upgrader"]);
    expect([...GUARDED_TOKEN_ROLES]).to.deep.equal(["admin", "masterMinter", "upgrader"]);
  });
});
