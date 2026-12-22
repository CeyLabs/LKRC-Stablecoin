import { useId, useState } from "react";
import { spenderCall } from "../contracts.ts";
import { useData } from "../data.tsx";
import { formatAmount, formatDuration, parseAmount } from "../format.ts";
import { useReview } from "../review.tsx";
import { AmountField, Card, Form, usePermission } from "../ui.tsx";
import { PauseCard } from "./Overview.tsx";
import { AdminCard, RoleCard, UpgraderCard } from "./Roles.tsx";

export function Spender() {
  return (
    <div className="grid">
      <PauseCard contract="spender" />
      <LimitCard />
      <RoleCard
        contract="spender"
        role="executor"
        can="Charges holders who delegated to the platform, within each delegation and the executor limit."
      />
      <RoleCard contract="spender" role="pauser" can="Pauses and unpauses the spender." />
      <AdminCard contract="spender" />
      <UpgraderCard contract="spender" />
    </div>
  );
}

function LimitCard() {
  const { net, state } = useData();
  const review = useReview();
  const { allowed, reason } = usePermission("admin", "spender");
  const id = useId();
  const [amountText, setAmount] = useState("");
  const [hoursText, setHours] = useState("24");
  const limit = state?.executorLimit;
  const amount = parseAmount(amountText);
  const hours = /^[1-9]\d{0,4}$/.test(hoursText.trim()) ? Number(hoursText) : undefined;

  const submit = () => {
    if (!allowed || !amount || !hours) return;
    const text = `${formatAmount(amount)} LKRC per ${formatDuration(hours * 3600)}`;
    review({
      title: "Set the executor limit",
      calls: [
        spenderCall(
          net.spender,
          "setExecutorLimit",
          [amount, BigInt(hours * 3600)],
          `Let all executors together spend at most ${text}. A fresh window starts now.`,
        ),
      ],
      onSent: () => setAmount(""),
    });
  };

  return (
    <Card title="Executor limit">
      <p>The most all executors together may charge in one window. Platform payments stop once it is used up.</p>
      {limit && (
        <dl>
          <dt>Limit</dt>
          <dd>
            {limit.limit === 0n ? "None" : `${formatAmount(limit.limit)} LKRC per ${formatDuration(limit.period)}`}
          </dd>
          {limit.limit > 0n && (
            <>
              <dt>Left now</dt>
              <dd>{formatAmount(limit.available)} LKRC</dd>
            </>
          )}
        </dl>
      )}
      <Form onSubmit={submit}>
        <AmountField label="New limit" value={amountText} onChange={setAmount} />
        <div className="field">
          <label htmlFor={id}>Window, in hours</label>
          <input
            id={id}
            inputMode="numeric"
            value={hoursText}
            aria-invalid={hours === undefined}
            onChange={(event) => setHours(event.target.value)}
          />
        </div>
        <button type="submit" className="primary" disabled={!allowed || !amount || !hours}>
          Set limit
        </button>
        {reason && <p className="muted">{reason}</p>}
      </Form>
    </Card>
  );
}
