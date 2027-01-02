"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ClipboardCheck, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { ApiError } from "@/lib/api";
import { PressFailure, useAckActions, useAckMine } from "@/lib/ack-queries";
import {
  ACK_ANSWER_CHANGE_NEEDED,
  ACK_CONSENT_LIST_CLOSED,
  ACK_CUSTODY_ENDED,
  ACK_NOT_FOUND,
  ACK_PUPIL_OF_AGE,
  allOfAge,
  itemsOf,
  waitingFor,
  type AckMine,
} from "@/lib/ack";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/ui/load-error";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { useAckText } from "./use-ack-text";

/** The id of a card's heading, so the page can hand focus to the first card of a page just loaded. */
const titleOf = (id: string) => `ack-mine-${id}`;

/** How a press came to nothing: refused, not sent, or not known. */
type Failed = "FAILED" | PressFailure["kind"];

/** The title and the sentence of each, for a confirmation and for an answer. */
const FAILED_KEYS: Record<Failed, { confirm: readonly [string, string]; answer: readonly [string, string] }> = {
  FAILED: { confirm: ["failedTitle", "failed"], answer: ["answerFailedTitle", "answerFailed"] },
  OFFLINE: { confirm: ["notSentTitle", "notSent"], answer: ["answerNotSentTitle", "answerNotSent"] },
  LOST: { confirm: ["lostTitle", "lost"], answer: ["answerLostTitle", "answerLost"] },
  LOST_UNREAD: { confirm: ["lostTitle", "lostUnread"], answer: ["answerLostTitle", "answerLostUnread"] },
};

/**
 * The guardian's own messages from the school, each with the button that says
 * they have taken part of it, and after the tap the moment they did.
 *
 * ONLY THEIR OWN ROW. A guardian is never told whether the other guardian of
 * the child has confirmed, or that there is one: the list has no field for it
 * (AckMine), and when the school asks every guardian to confirm, the card says
 * only that, as a rule, not as a state. A request from before the guardian was
 * linked, or after their custody ended, is not in the list at all.
 *
 * A tap is one at a time and the button is closed while it is sent; a second tap
 * would be harmless (the gateway answers the first time), but the button should
 * not look as if nothing happened. When the gateway says the message is no
 * longer theirs (custody ended, or the message gone: 409 and 404) the list is
 * read again and the page says so, instead of a button that does nothing.
 *
 * A press that got no answer is read back off the message (useAckActions): the card then shows what is saved,
 * and what is not known is said as that, never as "not saved".
 *
 * A QUESTION ABOUT A CONSENT is answered yes or no and not confirmed, and the
 * answer can be changed, after a question, until the school ends the list; an
 * ended one shows the answer given and takes no other.
 *
 * The gateway answers a page at a time, newest first. "Visa äldre" asks for the
 * next and the cards come after the ones shown, and focus goes to the first of
 * them, since the button may be gone when the last page is in. Until then the
 * count of waiting messages is of the ones loaded and says so. A page that
 * cannot be read is said under the list, with a way to try again: the cards
 * already loaded stay.
 */
export function GuardianMessages() {
  const { t } = useAckText();
  const tCommon = useTranslations("common");
  const mine = useAckMine();
  const { confirm, answer } = useAckActions();
  const items = itemsOf(mine.data);
  const pending = confirm.isPending || answer.isPending;
  const [gone, setGone] = useState(false);
  // Why a press was not taken, when the question has changed under the reader.
  const [moved, setMoved] = useState<"moved" | "ofAgeRefused" | null>(null);
  // The consent question whose answer the guardian is about to change; asked before it is sent.
  const [changing, setChanging] = useState<AckMine | null>(null);
  const [failed, setFailed] = useState<{ id: string; how: Failed } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [justConfirmed, setJustConfirmed] = useState<string | null>(null);
  // The card that takes focus once the page asked for is in; a new object each time, so that asking twice moves it twice.
  const [focus, setFocus] = useState<{ id: string } | null>(null);

  useEffect(() => {
    if (focus) document.getElementById(titleOf(focus.id))?.focus();
  }, [focus]);

  const more = async () => {
    const shown = items.length;
    const next = itemsOf((await mine.fetchNextPage()).data)[shown];
    if (next) setFocus({ id: next.id });
  };

  /** One answer at a time. `yes` is null for a confirmation of a message that asks for no consent. */
  const press = async (item: AckMine, yes: boolean | null = null) => {
    if (pending) return;
    setGone(false);
    setMoved(null);
    setFailed(null);
    try {
      if (yes === null) await confirm.mutateAsync(item.id);
      else await answer.mutateAsync({ id: item.id, yes, change: item.answer === "NO" });
      setAnnouncement(t(yes === null ? "guardian.confirmedAnnounce" : "guardian.answeredAnnounce", { title: item.title }));
      setJustConfirmed(item.id);
    } catch (error) {
      if (error instanceof ApiError && (error.code === ACK_CUSTODY_ENDED || error.code === ACK_NOT_FOUND)) {
        setGone(true);
        setAnnouncement("");
      } else if (error instanceof ApiError && (error.code === ACK_CONSENT_LIST_CLOSED || error.code === ACK_ANSWER_CHANGE_NEEDED || error.code === ACK_PUPIL_OF_AGE)) {
        setMoved(error.code === ACK_PUPIL_OF_AGE ? "ofAgeRefused" : "moved");
        setAnnouncement("");
      } else {
        setFailed({ id: item.id, how: error instanceof PressFailure ? error.kind : "FAILED" });
      }
    }
  };

  const list = () => {
    if (mine.isLoading) {
      return (
        <div aria-busy="true">
          <Skeleton className="h-40 w-full" />
        </div>
      );
    }
    // A page that failed has the cards loaded to show; any other failed read has nothing.
    if ((mine.isError && !mine.isFetchNextPageError) || !mine.data) {
      return <LoadError headingLevel={2} title={t("guardian.loadFailed")} hint={t("guardian.loadFailedHint")} />;
    }
    if (items.length === 0) {
      return (
        <EmptyState
          icon={ClipboardCheck}
          headingLevel={2}
          title={t("guardian.emptyTitle")}
          description={t("guardian.empty")}
        />
      );
    }
    return (
      <>
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {t(items.some((item) => item.consent) ? "guardian.summaryAnswer" : "guardian.summary", { count: waitingFor(items) })}
          {mine.hasNextPage ? ` ${t("guardian.summaryMore")}` : ""}
        </p>
        <ul className="space-y-3" aria-label={t("guardian.listTitle")}>
          {items.map((item) => (
            <li key={item.id}>
              <MessageCard
                item={item}
                pending={pending}
                sending={(confirm.isPending && confirm.variables === item.id) || (answer.isPending && answer.variables?.id === item.id)}
                sentYes={answer.isPending && answer.variables?.id === item.id ? answer.variables.yes : null}
                failed={failed?.id === item.id ? failed.how : null}
                focusReceipt={justConfirmed === item.id}
                onConfirm={() => void press(item)}
                onAnswer={(yes) => void press(item, yes)}
                onChange={() => setChanging(item)}
              />
            </li>
          ))}
        </ul>
        {mine.isFetchNextPageError ? (
          <LoadError
            variant="inline"
            title={t("guardian.moreFailed")}
            hint={t("guardian.moreFailedHint")}
            action={
              <Button type="button" variant="outline" size="sm" disabled={mine.isFetchingNextPage} onClick={() => void more()}>
                {mine.isFetchingNextPage ? t("guardian.loadingMore") : tCommon("retry")}
              </Button>
            }
          />
        ) : mine.hasNextPage ? (
          <div>
            <Button type="button" variant="outline" disabled={mine.isFetchingNextPage} onClick={() => void more()}>
              {mine.isFetchingNextPage ? t("guardian.loadingMore") : t("guardian.more")}
            </Button>
          </div>
        ) : null}
      </>
    );
  };

  return (
    <>
      {/* Always on the page, so that a confirmation put into it is announced. */}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      {gone ? (
        <Notice tone="warning" role="alert" title={t("guardian.goneTitle")}>
          {t("guardian.gone")}
        </Notice>
      ) : null}
      {moved ? (
        <Notice tone="warning" role="alert" title={t("guardian.movedTitle")}>
          {t(`guardian.${moved}`)}
        </Notice>
      ) : null}
      {list()}
      <ConfirmDialog
        open={changing !== null}
        onOpenChange={(open) => (open ? undefined : setChanging(null))}
        title={t(changing?.answer === "NO" ? "guardian.changeToYesTitle" : "guardian.changeToNoTitle")}
        description={t(changing?.answer === "NO" ? "guardian.changeToYes" : "guardian.changeToNo")}
        confirmLabel={t(changing?.answer === "NO" ? "guardian.consentYes" : "guardian.consentNo")}
        destructive={changing?.answer !== "NO"}
        onConfirm={() => {
          const item = changing;
          setChanging(null);
          if (item) void press(item, item.answer === "NO");
        }}
      />
    </>
  );
}

function MessageCard({
  item,
  pending,
  sending,
  sentYes,
  failed,
  focusReceipt,
  onConfirm,
  onAnswer,
  onChange,
}: {
  item: AckMine;
  /** Any answer is on its way: no button is open meanwhile. */
  pending: boolean;
  /** This one is. */
  sending: boolean;
  /** The answer to this consent question that is on its way: its button says so, and not the other one. */
  sentYes: boolean | null;
  failed: Failed | null;
  /** The guardian has just tapped this card's button: the receipt that replaces it takes focus. */
  focusReceipt: boolean;
  onConfirm: () => void;
  onAnswer: (yes: boolean) => void;
  onChange: () => void;
}) {
  const { t, moment, names } = useAckText();
  const receipt = useRef<HTMLParagraphElement>(null);
  const titleId = titleOf(item.id);

  // The button is gone when the tap has been answered; focus goes to what took its place.
  useEffect(() => {
    if (focusReceipt && (item.consent ? item.answeredAt : item.ackedAt)) receipt.current?.focus();
  }, [focusReceipt, item.consent, item.ackedAt, item.answeredAt]);

  // A consent question does not ask about a child who is of age: all of them, and the card takes no answer.
  const grown = allOfAge(item);
  const adults = item.children.filter((child) => child.ofAge);
  const young = item.children.filter((child) => !child.ofAge);
  // The school has written a no about these children after the question, and the guardian's own answer is a yes.
  const overridden = item.answer === "YES" ? item.children.filter((child) => child.staffNo) : [];
  const waiting = item.consent ? item.answer === null && !item.closed && !grown : item.ackedAt === null;
  const receiptClass = "flex items-center gap-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring";

  const consent = () => (
    <>
      {item.answer && item.answeredAt ? (
        <p ref={receipt} tabIndex={-1} className={receiptClass}>
          {item.answer === "YES" ? (
            <Check className="size-4 text-success-strong" aria-hidden="true" />
          ) : (
            <X className="size-4 text-muted-foreground" aria-hidden="true" />
          )}
          {t(item.answer === "YES" ? "guardian.answeredYes" : "guardian.answeredNo", { moment: moment(item.answeredAt) })}
        </p>
      ) : item.closed && !grown ? (
        <p className="text-sm">{t("guardian.unanswered")}</p>
      ) : null}
      {overridden.length > 0 ? <p className="text-sm">{t("guardian.staffNo", { names: names(overridden.map((child) => child.name)) })}</p> : null}
      {grown ? (
        <p className="text-sm text-muted-foreground">{t("guardian.ofAgeAll", { count: adults.length })}</p>
      ) : item.closed ? (
        <p className="text-sm text-muted-foreground">{t(item.answer === "YES" && overridden.length === 0 ? "guardian.closedYes" : "guardian.closedOther")}</p>
      ) : item.answer ? (
        <Button type="button" variant="outline" disabled={pending} onClick={onChange}>
          {sending ? t("guardian.answering") : t("guardian.change")}
        </Button>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={pending} onClick={() => onAnswer(true)}>
            {sentYes === true ? t("guardian.answering") : t("guardian.consentYes")}
          </Button>
          <Button type="button" variant="outline" disabled={pending} onClick={() => onAnswer(false)}>
            {sentYes === false ? t("guardian.answering") : t("guardian.consentNo")}
          </Button>
        </div>
      )}
    </>
  );

  const failure = (how: Failed) => {
    const [title, text] = FAILED_KEYS[how][item.consent ? "answer" : "confirm"];
    return (
      <Notice tone={how === "FAILED" ? "destructive" : "warning"} title={t(`guardian.${title}`)}>
        {t(`guardian.${text}`)}
      </Notice>
    );
  };

  return (
    <article aria-labelledby={titleId} className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={titleId} tabIndex={-1} className="min-w-0 text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {item.title}
        </h2>
        {waiting ? <Badge variant="warning">{t("guardian.waitingBadge")}</Badge> : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {t("guardian.from", { author: item.authorName, moment: moment(item.createdAt) })}
      </p>
      {item.children.length > 0 ? (
        <p className="text-sm">
          {t("guardian.about", { names: names(item.children.map((child) => child.name)) })}
        </p>
      ) : null}
      {item.consent && !grown && adults.length > 0 ? (
        <p className="text-sm">
          {t("guardian.ofAgeSome", { asked: names(young.map((child) => child.name)), grown: names(adults.map((child) => child.name)), count: adults.length })}
        </p>
      ) : null}
      <p className="whitespace-pre-wrap text-sm">{item.body}</p>
      {item.rule === "ALL" && !grown ? (
        <p className="text-sm text-muted-foreground">{t(item.consent ? "guardian.allRuleConsent" : "guardian.allRule")}</p>
      ) : null}
      {item.consent ? (
        consent()
      ) : item.ackedAt ? (
        <p ref={receipt} tabIndex={-1} className={receiptClass}>
          <Check className="size-4 text-success-strong" aria-hidden="true" />
          {t("guardian.confirmedAt", { moment: moment(item.ackedAt) })}
        </p>
      ) : (
        <Button type="button" disabled={pending} onClick={onConfirm}>
          {sending ? t("guardian.confirming") : t("guardian.confirm")}
        </Button>
      )}
      {failed ? failure(failed) : null}
    </article>
  );
}
