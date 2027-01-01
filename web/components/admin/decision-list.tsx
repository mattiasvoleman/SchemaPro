"use client";

/*
 * The admin's inbox of requests that wait for a yes or a no: Lokalbokningar
 * (a teacher's booking of a speciallokal) and Ledighetsansökningar (a
 * guardian's leave request). Both pages drew the same card per request with a
 * placeholder-only note field, a red Avslå that sent at once, and one
 * isPending that disabled every card while any decision was in flight.
 *
 * Here the note has a label (named after its request for a screen reader),
 * Avslå asks first — the requester is told and the gateway refuses to decide
 * twice, so a no cannot be taken back — and only the request being decided
 * waits. The page keeps its own mutation and toast (Ledighetsansökningar
 * says how many absence days an approval wrote).
 *
 * A third action may sit beside the two: the mentor's "Skicka till rektor"
 * (/teacher/ledighet). It cannot be taken back either, so it asks first too.
 *
 * The page names the area its decisions write (`writes`): an open row's note
 * and buttons are then hidden from a profile that does not write it
 * (components/admin/area-refusal.tsx readOnlyStyle), and the row reads as
 * the request alone.
 *
 * A row may be `blocked` with the reason (a leave request that still waits
 * for a guardian's consent, Ledighetspolicy): its buttons are off and the
 * reason is said under them, linked to each, rather than the buttons
 * vanishing or a 409 being the way the decider learns it. A row may also
 * carry a `warning` that stops nothing: what the decider has to see to
 * themselves once they have decided.
 */

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Check, Forward, Loader2, X } from "lucide-react";
import type { StatusVariant } from "@/lib/status-variants";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SectionCard } from "@/components/ui/section-card";

export type Decision = "APPROVED" | "REJECTED";

export interface DecisionRequest {
  id: string;
  /** The row's first line: what is asked for (the room, the pupil). */
  title: React.ReactNode;
  /** The row's name in its controls' labels: "Godkänn Sal 12, 14 okt. 2026 10:00–11:00". */
  name: string;
  /** Muted lines under the title: when, why, who asked. */
  details: React.ReactNode[];
  /** Still waiting for a decision: the row offers the note, Godkänn and Avslå. */
  open: boolean;
  /** Why an open row cannot be approved yet: Godkänn is off and this is said beside it. A rejection grants nothing and stays on. */
  blocked?: string;
  /** Something to know before deciding an open row either way: said above the buttons and read with them. */
  warning?: string;
  /** The decided state's Badge (lib/status-variants.ts), for a request that is not open. */
  status: { label: string; variant: StatusVariant };
}

export interface DecisionListProps {
  /** The section's id; the note fields' ids derive from it. */
  id: string;
  title: string;
  requests: DecisionRequest[];
  labels: {
    approve: string;
    reject: string;
    /** The note field's label; "(valfritt)" is added. */
    note: string;
  };
  /** The rejection's question and consequence, for the request about to be rejected. */
  rejectCopy: (request: DecisionRequest) => { title: string; body: string };
  /** The request whose decision is in flight, or null. Only its row waits. */
  deciding: string | null;
  /** Sends the decision; the page says the outcome in a toast. The note is undefined when blank. */
  onDecide: (id: string, decision: Decision, note: string | undefined) => Promise<unknown>;
  /** A third action on an open row, asked first: its label, its question and what it sends. */
  extra?: {
    label: string;
    confirm: (request: DecisionRequest) => { title: string; body: string };
    onAct: (id: string) => Promise<unknown>;
  };
  /** The area the decisions write, as data-writes takes it ("DRIFT"); none on a teacher's own page. */
  writes?: string;
}

/** A SectionCard of requests, each decided on its own row. */
export function DecisionList({
  id,
  title,
  requests,
  labels,
  rejectCopy,
  deciding,
  onDecide,
  extra,
  writes,
}: DecisionListProps) {
  const tCommon = useTranslations("common");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [rejecting, setRejecting] = useState<DecisionRequest | null>(null);
  const [acting, setActing] = useState<DecisionRequest | null>(null);

  const noteOf = (requestId: string) => notes[requestId]?.trim() || undefined;
  const named = (action: string, request: DecisionRequest) =>
    tCommon("actionNamed", { action, name: request.name });
  const copy = rejecting ? rejectCopy(rejecting) : null;
  const extraCopy = acting && extra ? extra.confirm(acting) : null;

  return (
    <SectionCard id={id} title={title}>
      <ul className="divide-y rounded-md border">
        {requests.map((request) => {
          const busy = deciding === request.id;
          const blocked = request.blocked !== undefined;
          // A blocked row waits for something else before it can be granted, not for its own decision: no spinner, and
          // nothing to approve; the rejection stays, so a request that waits for good can still be answered.
          const off = busy;
          const approveOff = busy || blocked;
          const noteId = `${id}-note-${request.id}`;
          const blockedId = `${id}-blocked-${request.id}`;
          const warningId = `${id}-warning-${request.id}`;
          const warned = request.warning !== undefined;
          const describes = (...ids: Array<string | false>) => ids.filter(Boolean).join(" ") || undefined;
          return (
            <li
              key={request.id}
              className="flex flex-col gap-3 px-3 py-3 text-sm sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <p className="font-medium">{request.title}</p>
                {request.details.map((detail, index) => (
                  <p key={index} className="text-muted-foreground">
                    {detail}
                  </p>
                ))}
              </div>
              {request.open ? (
                <div className="flex shrink-0 flex-col gap-2 sm:w-64" data-writes={writes}>
                  <FormField
                    id={noteId}
                    optional
                    label={
                      <>
                        {labels.note}
                        <span className="sr-only">, {request.name}</span>
                      </>
                    }
                  >
                    <Input
                      className="h-8"
                      value={notes[request.id] ?? ""}
                      disabled={off}
                      onChange={(event) => setNotes((current) => ({ ...current, [request.id]: event.target.value }))}
                    />
                  </FormField>
                  {blocked ? (
                    <p id={blockedId} className="text-xs text-muted-foreground">
                      {request.blocked}
                    </p>
                  ) : null}
                  {warned ? (
                    <p id={warningId} className="text-xs font-medium">
                      {request.warning}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2 sm:justify-end">
                    <Button
                      size="sm"
                      aria-label={named(labels.approve, request)}
                      aria-describedby={describes(blocked && blockedId, warned && warningId)}
                      onClick={() => void onDecide(request.id, "APPROVED", noteOf(request.id))}
                      disabled={approveOff}
                    >
                      {busy ? <Loader2 className="animate-spin" /> : <Check />}
                      {labels.approve}
                    </Button>
                    {/* Neutral: the confirmation it opens carries the red. */}
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={named(labels.reject, request)}
                      aria-describedby={describes(warned && warningId)}
                      onClick={() => setRejecting(request)}
                      disabled={off}
                    >
                      <X />
                      {labels.reject}
                    </Button>
                    {extra ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={named(extra.label, request)}
                        aria-describedby={blocked ? blockedId : undefined}
                        onClick={() => setActing(request)}
                        disabled={approveOff}
                      >
                        <Forward />
                        {extra.label}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <Badge variant={request.status.variant} className="self-start">
                  {request.status.label}
                </Badge>
              )}
            </li>
          );
        })}
      </ul>

      <ConfirmDialog
        open={rejecting !== null}
        onOpenChange={(open) => {
          if (!open) setRejecting(null);
        }}
        title={copy?.title ?? ""}
        description={copy?.body}
        confirmLabel={labels.reject}
        loading={rejecting !== null && deciding === rejecting.id}
        onConfirm={async () => {
          if (!rejecting) return;
          await onDecide(rejecting.id, "REJECTED", noteOf(rejecting.id));
          setRejecting(null);
        }}
      />

      {extra ? (
        <ConfirmDialog
          open={acting !== null}
          onOpenChange={(open) => {
            if (!open) setActing(null);
          }}
          title={extraCopy?.title ?? ""}
          description={extraCopy?.body}
          confirmLabel={extra.label}
          // Passing a request on is not a no: rektor still decides it.
          destructive={false}
          loading={acting !== null && deciding === acting.id}
          onConfirm={async () => {
            if (!acting) return;
            await extra.onAct(acting.id);
            setActing(null);
          }}
        />
      ) : null}
    </SectionCard>
  );
}
