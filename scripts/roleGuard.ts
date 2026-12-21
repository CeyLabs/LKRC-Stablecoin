/** Chain id of Base mainnet, the only network the guard applies to. */
export const BASE_MAINNET_CHAIN_ID = 8453n;

/** Roles that can take or create holders' funds, on the token and on the spender. */
export const GUARDED_TOKEN_ROLES = ["admin", "masterMinter", "upgrader"] as const;
export const GUARDED_SPENDER_ROLES = ["admin", "upgrader"] as const;

export interface RoleGuardInput {
  chainId: bigint;
  deployer: string;
  /** Role name to holder, as the deploy script is about to pass them to `initialize`. */
  roles: Record<string, string>;
  /** The roles to check, by their name in `roles`. */
  guarded: readonly string[];
  /** Environment variable that sets each role, for the error message. */
  envNames: Record<string, string>;
  /** Returns the code at an address, as `provider.getCode` does ("0x" when there is none). */
  getCode: (address: string) => Promise<string>;
}

/**
 * Refuses a Base mainnet deployment that would leave a powerful role on a single key.
 *
 * Every role defaults to the deployer when its variable is missing, which is right for a testnet
 * and dangerous on mainnet: one forgotten variable leaves a hot key able to upgrade the contract
 * or mint. On chain id 8453 each guarded role must therefore be held by a contract (a Safe or a
 * timelock), not by the deployer and not by any other address without code. On every other
 * network this does nothing.
 *
 * @throws An error that lists every role that fails, so they can be fixed in one go.
 */
export async function assertRolesAreContracts(input: RoleGuardInput): Promise<void> {
  if (input.chainId !== BASE_MAINNET_CHAIN_ID) return;

  const problems: string[] = [];
  for (const role of input.guarded) {
    const holder = input.roles[role];
    const env = input.envNames[role] ?? role;
    if (holder === undefined) {
      problems.push(`${role}: no holder given`);
    } else if (holder.toLowerCase() === input.deployer.toLowerCase()) {
      problems.push(`${role} (${env}) is the deployer ${holder}. Set ${env} to a Safe or a timelock.`);
    } else if ((await input.getCode(holder)) === "0x") {
      problems.push(`${role} (${env}) is ${holder}, which has no code on this network, so it is a single key.`);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      "Refusing to deploy to Base mainnet. These roles must be held by a contract such as a Safe or a timelock:\n" +
        problems.map((p) => `  - ${p}`).join("\n"),
    );
  }
}

/** Shortest delay accepted on Base mainnet for upgrades and for an admin handover: 24 hours. */
export const MIN_MAINNET_DELAY = 24n * 60n * 60n;

export interface DelayGuardInput {
  chainId: bigint;
  /** The account about to receive UPGRADER_ROLE, and the variable that sets it. */
  upgrader: string;
  upgraderEnv: string;
  /**
   * Reads `getMinDelay()` from an address, in seconds. Returns undefined when the address does
   * not answer it, which means it is not a timelock.
   */
  getMinDelay: (address: string) => Promise<bigint | undefined>;
  /** Seconds between starting and accepting an admin handover, and the variable that sets it. */
  adminDelay: bigint;
  adminDelayEnv: string;
  /** For the spender: the executor limit in wei, and the variable that sets it. */
  executorLimit?: { value: bigint; env: string };
}

/**
 * Refuses a Base mainnet deployment whose delays or limits are missing.
 *
 * - The upgrader must be a timelock whose delay is at least 24 hours, so every upgrade is
 *   visible for a day before it takes effect. A Safe on its own can upgrade in one block.
 * - The admin handover delay must be at least 24 hours.
 * - The spender must start with an executor limit, so a stolen executor key is bounded.
 *
 * On every other network this does nothing.
 *
 * @throws An error that lists every setting that fails.
 */
export async function assertDelaysAndLimits(input: DelayGuardInput): Promise<void> {
  if (input.chainId !== BASE_MAINNET_CHAIN_ID) return;

  const problems: string[] = [];
  const hours = (seconds: bigint) => `${seconds / 3600n} hours`;
  const minDelay = await input.getMinDelay(input.upgrader);
  if (minDelay === undefined) {
    problems.push(
      `upgrader (${input.upgraderEnv}) is ${input.upgrader}, which is not a timelock. ` +
        "Deploy one with scripts/deploy-timelock.ts and use its address.",
    );
  } else if (minDelay < MIN_MAINNET_DELAY) {
    problems.push(
      `upgrader (${input.upgraderEnv}) is a timelock with a delay of ${minDelay} seconds. ` +
        `It must be at least ${hours(MIN_MAINNET_DELAY)}.`,
    );
  }
  if (input.adminDelay < MIN_MAINNET_DELAY) {
    problems.push(
      `${input.adminDelayEnv} is ${input.adminDelay} seconds. It must be at least ${MIN_MAINNET_DELAY} (${hours(MIN_MAINNET_DELAY)}).`,
    );
  }
  if (input.executorLimit !== undefined && input.executorLimit.value === 0n) {
    problems.push(`${input.executorLimit.env} is 0, which means no cap on what executor keys can spend.`);
  }
  if (problems.length > 0) {
    throw new Error("Refusing to deploy to Base mainnet:\n" + problems.map((p) => `  - ${p}`).join("\n"));
  }
}
