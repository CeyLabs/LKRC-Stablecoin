import { useState } from "react";
import { zeroAddress, type Address } from "viem";
import { ROLE_LABELS, ROLES, spenderCall, tokenCall, type Call, type RoleName } from "../contracts.ts";
import { useData } from "../data.tsx";
import { formatDuration, formatTime, parseAddress } from "../format.ts";
import { holdersOf } from "../indexer.ts";
import { useReview } from "../review.tsx";
import { Addr, AddressField, AddressTable, Card, Form, IndexGate, Lock, usePermission } from "../ui.tsx";
import { useWallet } from "../wallet.tsx";

type Contract = "token" | "spender";

const TOKEN_ROLES: { role: RoleName; can: string }[] = [
  { role: "masterMinter", can: "Adds and removes minters and sets how much each may mint." },
  { role: "whitelister", can: "Manages the whitelist." },
  { role: "blacklister", can: "Manages the blacklist and destroys blacklisted funds." },
  { role: "pauser", can: "Pauses and unpauses the token." },
];

export function Roles() {
  return (
    <div className="grid">
      {TOKEN_ROLES.map(({ role, can }) => (
        <RoleCard key={role} contract="token" role={role} can={can} />
      ))}
      <AdminCard contract="token" />
      <UpgraderCard contract="token" />
    </div>
  );
}

export function RoleCard({ contract, role, can }: { contract: Contract; role: RoleName; can: string }) {
  const { net, index } = useData();
  const review = useReview();
  const { allowed, reason } = usePermission("admin", contract);
  const [text, setText] = useState("");
  const account = parseAddress(text);
  const holders = index ? holdersOf(contract === "token" ? index.tokenRoles : index.spenderRoles, ROLES[role]) : [];
  const label = ROLE_LABELS[role].toLowerCase();
  const already = account !== undefined && holders.includes(account);

  const call = (name: "grantRole" | "revokeRole", target: Address, summary: string): Call =>
    contract === "token"
      ? tokenCall(net.token, name, [ROLES[role], target], summary)
      : spenderCall(net.spender, name, [ROLES[role], target], summary);

  const grant = () => {
    if (!allowed || !account || already) return;
    review({
      title: `Grant the ${label} role`,
      calls: [call("grantRole", account, `Give ${account} the ${label} role on the ${contract}. ${can}`)],
      onSent: () => setText(""),
    });
  };
  const revoke = (target: Address) =>
    review({
      title: `Revoke the ${label} role`,
      calls: [call("revokeRole", target, `Take the ${label} role on the ${contract} from ${target}.`)],
      warning:
        holders.length === 1
          ? `This is the only ${label}. Nobody can do this job until the admin grants the role again.`
          : "It loses this permission at once.",
    });

  return (
    <Card title={ROLE_LABELS[role]}>
      <p>{can}</p>
      <IndexGate>
        <AddressTable accounts={holders} empty="Nobody holds this role.">
          {(holder) => (
            <Lock reason={reason}>
              <button type="button" className="small" disabled={!allowed} onClick={() => revoke(holder)}>
                Revoke
              </button>
            </Lock>
          )}
        </AddressTable>
      </IndexGate>
      <Form locked={reason} onSubmit={grant}>
        <AddressField
          label={`New ${label}`}
          value={text}
          onChange={setText}
          hint={already ? "Already holds this role." : undefined}
        />
        <button type="submit" className="primary" disabled={!allowed || !account || already}>
          Grant
        </button>
      </Form>
    </Card>
  );
}

export function AdminCard({ contract }: { contract: Contract }) {
  const { net, state } = useData();
  const { account } = useWallet();
  const review = useReview();
  const { allowed, reason } = usePermission("admin", contract);
  const [text, setText] = useState("");
  const next = parseAddress(text);
  const info = contract === "token" ? state?.tokenAdmin : state?.spenderAdmin;
  if (!info) return null;
  const { admin, delay, pending } = info;
  const isPending = pending.acceptAfter !== 0;
  const isNewAdmin = isPending && account?.address === pending.newAdmin && !account.readOnly;

  const begin = () => {
    if (!allowed || !next) return;
    const summary = `Offer the admin role on the ${contract} to ${next}.`;
    review({
      title: "Start an admin handover",
      calls: [
        contract === "token"
          ? tokenCall(net.token, "beginDefaultAdminTransfer", [next], summary)
          : spenderCall(net.spender, "beginDefaultAdminTransfer", [next], summary),
      ],
      warning: `The new admin has to accept it, ${formatDuration(delay)} from now or later. It then controls every role the admin controls today, and the current admin loses it.`,
      onSent: () => setText(""),
    });
  };
  const settle = (name: "acceptDefaultAdminTransfer" | "cancelDefaultAdminTransfer", title: string, summary: string) =>
    review({
      title,
      calls: [
        contract === "token" ? tokenCall(net.token, name, [], summary) : spenderCall(net.spender, name, [], summary),
      ],
    });

  return (
    <Card title="Admin">
      <p>
        {contract === "token"
          ? "Grants and revokes the roles here and switches the whitelist rule."
          : "Grants and revokes the roles here and sets the executor limit."}{" "}
        There is always one admin, and a handover takes {formatDuration(delay)}.
      </p>
      <ul className="list">
        <li>
          <Addr value={admin} />
        </li>
      </ul>
      {isPending && (
        <div className="note">
          <p>
            {pending.newAdmin === zeroAddress ? (
              "The admin is giving the role up."
            ) : (
              <>
                Being handed to <Addr value={pending.newAdmin} />.
              </>
            )}{" "}
            It can be accepted after {formatTime(pending.acceptAfter)}.
          </p>
          <div className="row">
            {isNewAdmin && (
              <button
                type="button"
                className="primary"
                onClick={() =>
                  settle("acceptDefaultAdminTransfer", "Accept the admin role", `Become the admin of the ${contract}.`)
                }
              >
                Accept
              </button>
            )}
            <Lock reason={reason}>
              <button
                type="button"
                disabled={!allowed}
                onClick={() =>
                  settle(
                    "cancelDefaultAdminTransfer",
                    "Cancel the handover",
                    `Keep ${admin} as the admin of the ${contract}.`,
                  )
                }
              >
                Cancel handover
              </button>
            </Lock>
          </div>
        </div>
      )}
      <Form locked={reason} onSubmit={begin}>
        <AddressField label="New admin" value={text} onChange={setText} />
        <button type="submit" disabled={!allowed || !next}>
          Start handover
        </button>
      </Form>
    </Card>
  );
}

export function UpgraderCard({ contract }: { contract: Contract }) {
  const { index } = useData();
  const holders = index ? holdersOf(contract === "token" ? index.tokenRoles : index.spenderRoles, ROLES.upgrader) : [];
  return (
    <Card title="Upgrader">
      <p>
        Can replace the contract's code. The admin cannot grant this role, and upgrades are not made from this
        dashboard. See "Upgrading through the timelock" in the README.
      </p>
      <IndexGate>
        <AddressTable accounts={holders} empty="Nobody holds this role." />
      </IndexGate>
    </Card>
  );
}
