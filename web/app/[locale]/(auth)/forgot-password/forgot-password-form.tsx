"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { loadLinkClient, warmClient } from "@/utils/supabase/load-client";

export type ForgotPasswordFormLabels = {
  sendResetLink: string;
  /** After any answer of the server's: the same for every address. */
  resetSent: string;
  /** The browser says it is offline: nothing was sent. */
  offline: string;
  /** The request got no answer. */
  noAnswer: string;
  /** Shown when the request could not even be sent. */
  failed: string;
};

/** How long a request waits for its answer. */
const ANSWER_WITHIN_MS = 15_000;
/** Auth's own limit for one address: a mail asked for again sooner is refused. */
const AGAIN_AFTER_MS = 60_000;

type Said = "resetSent" | "offline" | "noAnswer" | "failed";

/**
 * The browser half of the reset page: the submit, its pending state and what
 * it says afterwards. The fields are server-rendered and passed in as
 * `children`, the same split as LoginForm.
 *
 * Every answer of the server reads the same, a refusal too: one that read
 * differently would say which addresses have an account. Only where no answer
 * came is that said, which tells nothing about the address.
 *
 * The request goes through the link client, which uses no PKCE: a second
 * request, refused or unanswered, then has no verifier to take away from the
 * mail already sent, and that mail's link opens on any device.
 */
export function ForgotPasswordForm({
  children,
  updatePasswordPath,
  submitClassName,
  labels,
}: {
  children: React.ReactNode;
  /** Locale-prefixed path the emailed link returns to, e.g. /sv/update-password. */
  updatePasswordPath: string;
  submitClassName: string;
  labels: ForgotPasswordFormLabels;
}) {
  const [said, setSaid] = useState<Said | null>(null);
  const [loading, setLoading] = useState(false);
  /** What the field holds, and the address just asked for: that one again is refused for a while. */
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const inFlight = useRef(false);
  // The button loses the focus while it is off: what is said takes it, so that it is read.
  const takeFocus = useCallback((node: HTMLElement | null) => node?.focus(), []);

  useEffect(() => {
    if (asked === null) return;
    const timer = setTimeout(() => setAsked(null), AGAIN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [asked]);

  const ask = async (email: string): Promise<Said> => {
    if (navigator.onLine === false) return "offline";
    let supabase;
    try {
      supabase = await loadLinkClient();
    } catch {
      // Nothing was sent, so saying it was would be a lie; let them retry.
      return "failed";
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), ANSWER_WITHIN_MS)));
    try {
      const answer = await Promise.race([
        supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}${updatePasswordPath}` }),
        late,
      ]);
      // Status 0 is auth-js's "the request got no answer"; a gateway's 502 to 504 is an answer.
      return answer === "late" || (answer.error?.name === "AuthRetryableFetchError" && !answer.error.status) ? "noAnswer" : "resetSent";
    } catch {
      return "noAnswer";
    } finally {
      clearTimeout(timer);
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const held = () => String(new FormData(form).get("email") ?? "");
    const email = held();
    if (inFlight.current || email === asked) return;
    inFlight.current = true;
    setSaid(null);
    setLoading(true);
    const outcome = await ask(email);
    if (outcome === "resetSent") {
      setTyped(held());
      setAsked(email);
    }
    setSaid(outcome);
    setLoading(false);
    inFlight.current = false;
  };

  return (
    // `post`, so that a submit the script never saw cannot put what was typed in the address.
    <form
      method="post"
      onSubmit={handleSubmit}
      onFocus={warmClient}
      onInput={(event) => setTyped((event.target as HTMLInputElement).value)}
      className="space-y-4"
    >
      {children}
      {said ? (
        <p
          key={said}
          ref={takeFocus}
          tabIndex={-1}
          role={said === "resetSent" ? "status" : "alert"}
          className={`text-sm outline-none ${said === "resetSent" ? "text-success" : "text-destructive"}`}
        >
          {labels[said]}
        </p>
      ) : null}
      <button type="submit" className={submitClassName} disabled={loading || (asked !== null && typed === asked)}>
        {loading ? <Loader2 className="animate-spin" /> : null}
        {labels.sendResetLink}
      </button>
    </form>
  );
}
