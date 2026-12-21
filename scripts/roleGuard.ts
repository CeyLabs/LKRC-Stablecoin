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
