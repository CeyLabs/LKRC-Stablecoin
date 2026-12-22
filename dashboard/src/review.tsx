// Every write goes through here: check it against the chain, show exactly what will be sent, send
// it, and follow it until it is confirmed.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Hex } from "viem";
import type { Call } from "./contracts.ts";
import { useData } from "./data.tsx";
import { explainError } from "./errors.ts";
import { explorerLink } from "./networks.ts";
import { useWallet, type SendUpdate } from "./wallet.tsx";

interface Request {
  title: string;
  calls: Call[];
  /** Shown as a warning, and turns the confirm button red. */
  warning?: string;
  onSent?: () => void;
}

interface Notice {
  id: number;
  title: string;
  status: "waiting" | "done" | "failed";
  text: string;
  link?: string;
  /** Fading out, and removed when that is done. */
  leaving?: boolean;
}

/** Matches the `.notice.leaving` transition in styles.css. */
const LEAVE_MS = 200;

const ReviewContext = createContext<((request: Request) => void) | undefined>(undefined);

export function useReview() {
  const value = useContext(ReviewContext);
  if (!value) throw new Error("useReview needs ReviewProvider");
  return value;
}

export function ReviewProvider({ children }: { children: ReactNode }) {
  const { net, refresh } = useData();
  const { account, send } = useWallet();
  // Kept after the dialog closes, so that its content is still there while it fades out.
  const [request, setRequest] = useState<Request>();
  const [open, setOpen] = useState(false);
  const [check, setCheck] = useState<{ state: "checking" | "ok" } | { state: "failed"; reason: string }>();
  const [notices, setNotices] = useState<Notice[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const nextId = useRef(1);

  const review = useCallback((next: Request) => {
    setCheck({ state: "checking" });
    setRequest(next);
    setOpen(true);
  }, []);

  useEffect(() => {
    if (!open || !request || !account) return;
    let stale = false;
    if (!dialog.current?.open) dialog.current?.showModal();
    const { to, data } = request.calls[0]!;
    // Later calls can depend on the first, so only the first can be tried on its own.
    net.client.call({ account: account.address, to, data }).then(
      () => !stale && setCheck({ state: "ok" }),
      (error: unknown) => !stale && setCheck({ state: "failed", reason: explainError(error) }),
    );
    return () => {
      stale = true;
    };
  }, [open, request, account, net]);

  const dismiss = (id: number) => {
    setNotices((all) => all.map((notice) => (notice.id === id ? { ...notice, leaving: true } : notice)));
    setTimeout(() => setNotices((all) => all.filter((notice) => notice.id !== id)), LEAVE_MS);
  };

  const close = () => dialog.current?.close();

  const confirm = async () => {
    if (!open || !request || !account) return;
    const { title, calls, onSent } = request;
    close();
    const id = nextId.current++;
    const update = (change: Partial<Notice>) =>
      setNotices((all) => all.map((notice) => (notice.id === id ? { ...notice, ...change } : notice)));
    const link = (hash?: Hex) => hash && explorerLink(net, "tx", hash);
    setNotices((all) => [
      ...all,
      { id, title, status: "waiting", text: account.kind === "safe" ? "Confirm in Safe." : "Confirm in your wallet." },
    ]);
    let sent = false;
    const onUpdate = (event: SendUpdate) => {
      if (!sent) {
        sent = true;
        onSent?.();
      }
      if (event.stage === "queued") {
        update({ text: "In the Safe's queue. It takes effect once enough owners sign and it is executed." });
      } else if (event.stage === "sent") {
        const step = calls.length > 1 ? ` (${event.step + 1} of ${calls.length})` : "";
        update({ text: `Sent${step}. Waiting for confirmation.`, link: link(event.hash) });
      } else {
        update({ status: "done", text: "Confirmed on chain.", link: link(event.hash) });
      }
    };
    try {
      await send(net, calls, onUpdate);
    } catch (error) {
      update({ status: "failed", text: explainError(error) });
    }
    await refresh();
  };

  return (
    <ReviewContext value={review}>
      {children}
      <dialog ref={dialog} className="review" onClose={() => setOpen(false)} aria-labelledby="review-title">
        {request && account && (
          <>
            <h2 id="review-title">{request.title}</h2>
            <p className="muted">
              On <strong>{net.label}</strong>
              {net.testnet ? " (testnet)" : ""}, from <code>{account.address}</code>
            </p>
            <ol className="calls">
              {request.calls.map((call) => (
                <li key={call.signature}>
                  <p>{call.summary}</p>
                  <details>
                    <summary>Contract call</summary>
                    <code>{call.signature}</code>
                    <p className="muted">
                      To <code>{call.to}</code>
                    </p>
                  </details>
                </li>
              ))}
            </ol>
            {request.warning && <p className="note danger">{request.warning}</p>}
            {check?.state === "checking" && <p className="muted">Checking against the contract…</p>}
            {check?.state === "failed" && <p className="note danger">This would fail. {check.reason}</p>}
            {account.kind === "safe" && account.threshold !== undefined && account.threshold > 1 && (
              <p className="muted">
                This Safe needs {account.threshold} signatures. The other owners sign it in the Safe's queue.
              </p>
            )}
            {account.kind === "browser" && request.calls.length > 1 && (
              <p className="muted">
                Your wallet will ask {request.calls.length} times, once for each step. If you stop part way, the steps
                already confirmed stay in place.
              </p>
            )}
            <div className="row end">
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className={request.warning ? "danger" : "primary"}
                disabled={check?.state !== "ok"}
                onClick={() => void confirm()}
              >
                {account.kind === "safe" ? "Send to Safe" : "Send"}
              </button>
            </div>
          </>
        )}
      </dialog>
      <div className="notices" role="status">
        {notices.map((notice) => (
          <div key={notice.id} className={`notice ${notice.status}${notice.leaving ? " leaving" : ""}`}>
            <button type="button" className="link close" aria-label="Dismiss" onClick={() => dismiss(notice.id)}>
              ×
            </button>
            <strong>{notice.title}</strong>
            <p>{notice.text}</p>
            {notice.link && (
              <a href={notice.link} target="_blank" rel="noreferrer">
                View on the explorer
              </a>
            )}
          </div>
        ))}
      </div>
    </ReviewContext>
  );
}
