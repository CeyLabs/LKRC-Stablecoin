import { expect } from "chai";
import {
  assertDelaysAndLimits,
  assertRolesAreContracts,
  BASE_MAINNET_CHAIN_ID,
  GUARDED_SPENDER_ROLES,
  GUARDED_TOKEN_ROLES,
  MIN_MAINNET_DELAY,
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

  describe("delays and limits", function () {
    /** The timelock answers with its delay, everything else is not a timelock. */
    const withDelay = (delay: bigint) => async (address: string) => (address === TIMELOCK ? delay : undefined);
    const base = {
      chainId: BASE_MAINNET_CHAIN_ID,
      upgrader: TIMELOCK,
      upgraderEnv: "LKRC_UPGRADER",
      getMinDelay: withDelay(MIN_MAINNET_DELAY),
      adminDelay: MIN_MAINNET_DELAY,
      adminDelayEnv: "LKRC_ADMIN_DELAY",
    };
    const refusal = async (input: Parameters<typeof assertDelaysAndLimits>[0]) => {
      try {
        await assertDelaysAndLimits(input);
      } catch (error) {
        return (error as Error).message;
      }
      return undefined;
    };

    it("lets a deployment through with a 24 hour timelock, a 24 hour admin delay and a limit", async function () {
      expect(await refusal(base)).to.equal(undefined);
      expect(await refusal({ ...base, executorLimit: { value: 1n, env: "LKRC_SPENDER_EXECUTOR_LIMIT" } })).to.equal(
        undefined,
      );
    });

    it("refuses an upgrader that is not a timelock, such as a Safe on its own", async function () {
      const message = await refusal({ ...base, upgrader: SAFE });
      expect(message).to.contain("Refusing to deploy to Base mainnet");
      expect(message).to.contain("upgrader (LKRC_UPGRADER)");
      expect(message).to.contain("not a timelock");
    });

    it("refuses a timelock or an admin delay shorter than 24 hours", async function () {
      const short = await refusal({ ...base, getMinDelay: withDelay(MIN_MAINNET_DELAY - 1n) });
      expect(short).to.contain("It must be at least 24 hours");
      const admin = await refusal({ ...base, adminDelay: 0n });
      expect(admin).to.contain("LKRC_ADMIN_DELAY is 0 seconds");
      expect(admin).not.to.contain("LKRC_UPGRADER");
    });

    it("refuses a spender without an executor limit, and lists every problem", async function () {
      const message = await refusal({
        ...base,
        upgrader: SAFE,
        adminDelay: 60n,
        executorLimit: { value: 0n, env: "LKRC_SPENDER_EXECUTOR_LIMIT" },
      });
      expect(message).to.contain("not a timelock");
      expect(message).to.contain("LKRC_ADMIN_DELAY is 60 seconds");
      expect(message).to.contain("LKRC_SPENDER_EXECUTOR_LIMIT is 0");
    });

    it("does nothing on any other network", async function () {
      expect(await refusal({ ...base, chainId: 84532n, upgrader: KEY, adminDelay: 0n })).to.equal(undefined);
    });
  });
});
