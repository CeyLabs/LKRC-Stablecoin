import { BaseError, decodeErrorResult, type Hex } from "viem";
import { roleLabel, spenderAbi, tokenAbi } from "./contracts.ts";
import { formatAmount, formatTime } from "./format.ts";

const errorsAbi = [...tokenAbi, ...spenderAbi].filter((item) => item.type === "error");

/** Finds revert data anywhere in an error's chain. RPCs nest it in different places. */
function revertData(error: unknown): Hex | undefined {
  for (let current: unknown = error, depth = 0; current && depth < 12; depth++) {
    const { data, cause } = current as { data?: unknown; cause?: unknown };
    const value = data && typeof data === "object" ? (data as { data?: unknown }).data : data;
    if (typeof value === "string" && /^0x[0-9a-f]{8,}$/i.test(value)) return value as Hex;
    current = cause;
  }
  return undefined;
}

export function explainError(error: unknown): string {
  const data = revertData(error);
  if (data) {
    try {
      const decoded = decodeErrorResult({ abi: errorsAbi, data });
      switch (decoded.errorName) {
        case "AccessControlUnauthorizedAccount":
          return `${decoded.args[0]} does not hold the ${roleLabel(decoded.args[1])} role.`;
        case "AccountNotWhitelisted":
          return `${decoded.args[0]} is not whitelisted.`;
        case "AccountBlacklisted":
          return `${decoded.args[0]} is blacklisted.`;
        case "AccountNotBlacklisted":
          return `${decoded.args[0]} is not blacklisted.`;
        case "MinterAllowanceExceeded":
          return `The mint allowance left is ${formatAmount(decoded.args[1])} LKRC, less than ${formatAmount(decoded.args[2])} LKRC.`;
        case "NotMinter":
          return `${decoded.args[0]} is not a minter.`;
        case "ERC20InsufficientBalance":
          return `The balance is ${formatAmount(decoded.args[1])} LKRC, less than ${formatAmount(decoded.args[2])} LKRC.`;
        case "EnforcedPause":
          return "The contract is paused.";
        case "ExpectedPause":
          return "The contract is not paused.";
        case "WhitelistEnabledUnchanged":
          return `The whitelist rule is already ${decoded.args[0] ? "on" : "off"}.`;
        case "AccessControlEnforcedDefaultAdminDelay":
          return `The handover can only be accepted after ${formatTime(decoded.args[0])}.`;
        case "InvalidLimits":
          return "A limit needs a window, and a window needs a limit.";
        default:
          return `The contract refused this: ${decoded.errorName}.`;
      }
    } catch {
      return "The contract refused this for a reason the dashboard does not know.";
    }
  }
  if ((error as { code?: number } | undefined)?.code === 4001) return "Rejected in the wallet.";
  if (error instanceof BaseError) {
    if (error.walk((e) => (e as { code?: number }).code === 4001)) return "Rejected in the wallet.";
    return error.shortMessage;
  }
  return error instanceof Error ? error.message : String(error);
}
