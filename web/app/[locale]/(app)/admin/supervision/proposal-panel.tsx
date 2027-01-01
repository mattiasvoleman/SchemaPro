"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { apiErrorText } from "@/lib/api-error-text";
import { clockOf, type SupervisionShift } from "@/lib/supervision";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadError } from "@/components/ui/load-error";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { useInvalidate } from "./use-supervision";

/**
 * Föreslå rastvakter (G4): what GET /supervision-proposal answers, the rows the
 * administrator keeps, and the batch that writes them. Nothing is written until
 * the button says how many. What was made can be undone from the notice that
 * stays on the page: the gateway removes only a pass that still stands as it was
 * made, and this says which ones stayed.
 *
 * Loaded when the button is first pressed (React.lazy in page.tsx).
 */

export interface ProposedShift {
  areaId: string;
  userId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  validFrom: string | null;
  validTo: string | null;
  from: string;
  to: string;
  /** The parts the row stands for, in order: one where nothing was joined. */
  parts: { from: string; to: string }[];
  minutesBefore: number;
  ramLeft: number | null;
}

export type Reason = "LESSON" | "PASS" | "OTHER_SCHOOL" | "CLOSED" | "AWAY" | "LUNCH" | "RAST" | "TRAVEL" | "RAM";

export interface Proposal {
  basis: "UPPDRAG" | "ALL_TEACHERS";
  shifts: ProposedShift[];
  unfilled: {
    areaId: string;
    dayOfWeek: number;
    startTime: string;
    endTime: string;
    from: string;
    to: string;
    missing: number;
    reasons: Partial<Record<Reason, number>>;
  }[];
}

interface UndoAnswer {
  removed: string[];
  kept: { id: string; reason: "CHANGED" | "HAS_COVER" }[];
}

/** A pass the batch made, with the first and the last date of the row it was made from. */
type Made = SupervisionShift & Pick<ProposedShift, "from" | "to">;

interface ProposalPanelProps {
  yearId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nameOf: (userId: string) => string;
  areaName: (areaId: string) => string;
  dayName: (day: number) => string;
}

const REASONS: readonly Reason[] = ["LESSON", "PASS", "OTHER_SCHOOL", "CLOSED", "AWAY", "LUNCH", "RAST", "TRAVEL", "RAM"];

/** The gateway takes this many passes in one batch (MAX_BATCH_SHIFTS). */
const BATCH_LIMIT = 300;

/** The break a row is on, whatever its dates. */
const breakOf = (row: ProposedShift) => `${row.areaId}|${row.dayOfWeek}|${row.startTime}|${row.endTime}`;
/** The stretch of a break a row fills. Its last date, not its first: the first moves as the days go. */
const stretchOf = (row: ProposedShift) => `${breakOf(row)}|${row.to}`;

/** A pass the administrator took out: its stretch, who was proposed and for which dates. Not its place in the list, which moves when the proposal is worked out anew. */
interface TakenOut {
  stretch: string;
  breakKey: string;
  userId: string;
  from: string;
  to: string;
}

const takenOutOf = (row: ProposedShift): TakenOut => ({ stretch: stretchOf(row), breakKey: breakOf(row), userId: row.userId, from: row.from, to: row.to });

/**
 * Whether the row is the pass taken out, in a stretch cut anew (the passes or the uppdrag change): the same break and teacher, on dates that overlap. Only in
 * another stretch: a teacher's rows of a break share no date, and the later part of a cut keeps the last date.
 */
const standsFor = (row: ProposedShift, entry: TakenOut) =>
  stretchOf(row) !== entry.stretch && row.userId === entry.userId && breakOf(row) === entry.breakKey && row.from <= entry.to && row.to >= entry.from;

/**
 * The rows without a tick: in each stretch as many as were taken out there, the same teacher's first and then from the bottom; and in the other stretches, the
 * rows that stand for what was taken out.
 */
function untickedRows(rows: readonly ProposedShift[], out: readonly TakenOut[]): ReadonlySet<number> {
  const unticked = new Set<number>();
  const stretches = new Set(rows.map(stretchOf));
  const elsewhere = out.filter((entry) => stretches.has(entry.stretch)).filter((entry) => {
    const at = rows.findIndex((row, index) => !unticked.has(index) && row.userId === entry.userId && stretchOf(row) === entry.stretch);
    if (at >= 0) unticked.add(at);
    // Only where it stands for no row elsewhere: one pass taken out is not also somebody else's row.
    return at < 0 && !rows.some((row) => standsFor(row, entry));
  });
  for (const entry of elsewhere) {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (!unticked.has(index) && stretchOf(rows[index]!) === entry.stretch) {
        unticked.add(index);
        break;
      }
    }
  }
  for (const entry of out) {
    rows.forEach((row, index) => {
      if (standsFor(row, entry)) unticked.add(index);
    });
  }
  return unticked;
}

export function ProposalPanel({ yearId, open, onOpenChange, nameOf, areaName, dayName }: ProposalPanelProps) {
  const t = useTranslations("supervision.proposal");
  const tCommon = useTranslations("common");
  const invalidate = useInvalidate();
  const [takenOut, setTakenOut] = useState<readonly TakenOut[]>([]);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** What the last batch made: kept on the page until it is undone or dismissed. */
  const [made, setMade] = useState<Made[] | null>(null);
  const [undone, setUndone] = useState<(UndoAnswer & { rows: Made[] }) | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const justMade = useRef(false);

  const query = useQuery({
    queryKey: ["supervisionProposal", yearId],
    enabled: open,
    // A proposal is of this moment: asked again every time, and not kept.
    staleTime: 0,
    gcTime: 0,
    queryFn: () => api.get<Proposal>(`/api/v1/supervision-proposal?academicYearId=${encodeURIComponent(yearId)}`),
  });
  const proposal = query.data;
  const rows = proposal?.shifts ?? [];
  /**
   * The ticks are counted on the parts, each a row of its own with the part's dates: what was taken out of the autumn stays taken out when the row is joined with
   * the spring, or cut from it again. A row is without a tick when any of its parts is.
   */
  const parts = rows.flatMap((row, at) => row.parts.map(({ from, to }) => ({ ...row, from, to, at })));
  const untickedParts = untickedRows(parts, takenOut);
  const unticked = new Set([...untickedParts].map((index) => parts[index]!.at));
  const kept = rows.filter((_, index) => !unticked.has(index));
  const sending = kept.slice(0, BATCH_LIMIT);
  /** What was taken out of the stretch is said anew from its rows as they stand after the tick. */
  const tick = (at: number, ticked: boolean) => {
    const next = new Set(untickedParts);
    // The tick is the row's: every part of it.
    const mine = parts.flatMap((part, index) => (part.at === at ? [index] : []));
    for (const index of mine) {
      if (ticked) next.delete(index);
      else next.add(index);
    }
    // What other rows stand for is said anew from them: from their stretches, and from its own where that is still there.
    const carried = takenOut.filter((entry) => parts.some((part) => standsFor(part, entry)));
    const anew = new Set([
      ...mine.map((index) => stretchOf(parts[index]!)),
      ...carried.map((entry) => entry.stretch),
      ...parts.filter((part) => carried.some((entry) => standsFor(part, entry))).map(stretchOf),
    ]);
    setTakenOut([
      ...takenOut.filter((entry) => !anew.has(entry.stretch)),
      ...parts.filter((part, index) => anew.has(stretchOf(part)) && next.has(index)).map(takenOutOf),
    ]);
  };
  /** The line about a refused batch is of the opening it happened in. */
  const openChange = (next: boolean) => {
    if (!next) setRefusal(null);
    onOpenChange(next);
  };

  const create = useMutation({
    mutationFn: (rows: ProposedShift[]) =>
      api.post<{ shifts: SupervisionShift[] }>("/api/v1/supervision-shifts/batch", {
        academicYearId: yearId,
        shifts: rows.map(({ areaId, userId, dayOfWeek, startTime, endTime, validFrom, validTo }) => ({
          areaId,
          userId,
          dayOfWeek,
          startTime,
          endTime,
          validFrom,
          validTo,
        })),
      }),
  });
  const undo = useMutation({
    mutationFn: (rows: SupervisionShift[]) =>
      api.post<UndoAnswer>("/api/v1/supervision-shifts/batch/undo", {
        shifts: rows.map(({ id, areaId, userId, dayOfWeek, startTime, endTime, validFrom, validTo }) => ({
          id,
          areaId,
          userId,
          dayOfWeek,
          startTime,
          endTime,
          validFrom,
          validTo,
        })),
      }),
  });

  /** `sent` are the rows of the batch the error answers: the one it names says its dates. */
  const errorText = (error: unknown, sent: readonly ProposedShift[] = []) => {
    if (!(error instanceof ApiError && error.code && t.has(`errors.${error.code}`))) return apiErrorText(error, tCommon);
    const row = sent[Number(error.params?.row) - 1];
    return t(`errors.${error.code}`, {
      ...error.params,
      ...(error.params?.day ? { day: dayName(Number(error.params.day)) } : {}),
      ...(row ? { from: row.from, to: row.to } : {}),
    });
  };

  const submit = async () => {
    setRefusal(null);
    const sent = sending;
    try {
      const result = await create.mutateAsync(sent);
      toast.success(t("created", { count: result.shifts.length }));
      // The gateway answers the passes in the order of the rows.
      setMade(result.shifts.map((shift, index) => ({ ...shift, from: sent[index]!.from, to: sent[index]!.to })));
      setUndone(null);
      justMade.current = true;
      onOpenChange(false);
    } catch (error) {
      setRefusal(errorText(error, sent));
      // Nothing was written: the answer to show is the one of the schedule as it is now. What was unticked stays so.
      void query.refetch();
    }
    await invalidate();
  };

  const takeBack = async () => {
    if (!made) return;
    try {
      const answer = await undo.mutateAsync(made);
      toast.success(t("undone", { count: answer.removed.length }));
      setUndone({ ...answer, rows: made });
      setMade(null);
    } catch (error) {
      toast.error(errorText(error));
    }
    await invalidate();
  };

  const passLine = (row: { areaId: string; dayOfWeek: number; startTime: string; endTime: string }) => ({
    day: dayName(row.dayOfWeek),
    start: clockOf(row.startTime),
    end: clockOf(row.endTime),
    area: areaName(row.areaId),
  });
  const why = (row: ProposedShift) => (row.ramLeft === null ? t("whyMinutes", { minutes: row.minutesBefore }) : t("whyRam", { left: row.ramLeft }));
  const reasonsOf = (reasons: Partial<Record<Reason, number>>) =>
    REASONS.filter((reason) => reasons[reason])
      .map((reason) => t(`reasons.${reason}`, { count: reasons[reason]! }))
      .join(", ");

  return (
    <>
      {made ? (
        <Notice
          tone="success"
          title={t("created", { count: made.length })}
          onDismiss={() => setMade(null)}
          action={
            <Button ref={undoRef} type="button" variant="outline" size="sm" data-writes="PLANERING" disabled={undo.isPending} onClick={takeBack}>
              {t("undo")}
            </Button>
          }
        />
      ) : null}
      {undone ? (
        <Notice tone={undone.kept.length > 0 ? "warning" : "success"} title={t("undone", { count: undone.removed.length })} onDismiss={() => setUndone(null)}>
          {undone.kept.length > 0 ? (
            <>
              <p>{t("kept", { count: undone.kept.length })}</p>
              <ul className="list-disc pl-5">
                {undone.kept.map((entry) => {
                  const row = undone.rows.find((shift) => shift.id === entry.id);
                  return row ? (
                    <li key={entry.id}>{t("keptRow", { ...passLine(row), from: row.from, to: row.to, teacher: nameOf(row.userId), reason: entry.reason })}</li>
                  ) : null;
                })}
              </ul>
            </>
          ) : null}
        </Notice>
      ) : null}

      <Dialog open={open} onOpenChange={openChange}>
        <DialogContent
          className="max-w-2xl"
          onCloseAutoFocus={(event) => {
            // The button that opened the dialog goes when nothing is missing any more: Ångra takes the focus.
            if (justMade.current && undoRef.current) {
              event.preventDefault();
              undoRef.current.focus();
            }
            justMade.current = false;
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          {refusal ? <Notice tone="destructive">{refusal}</Notice> : null}

          {query.isError ? (
            <LoadError variant="inline" title={t("loadFailed")} />
          ) : !proposal ? (
            <div aria-busy="true">
              <span className="sr-only">{t("loading")}</span>
              <Skeleton className="h-40 w-full" />
            </div>
          ) : proposal.shifts.length === 0 && proposal.unfilled.length === 0 ? (
            <p className="text-sm">{t("nothing")}</p>
          ) : (
            <div className="space-y-4 text-sm">
              <p>{t(proposal.basis === "UPPDRAG" ? "basisUppdrag" : "basisAll")}</p>
              <p className="text-muted-foreground">{t("rules")}</p>
              {proposal.shifts.length > 0 ? (
                <ul className="divide-y rounded-md border" aria-label={t("rows")}>
                  {proposal.shifts.map((row, index) => (
                    // A teacher is proposed once at most in a stretch.
                    <li key={`${stretchOf(row)}|${row.userId}`}>
                      <label className="flex items-start gap-3 px-3 py-2">
                        <input type="checkbox" className="mt-1" checked={!unticked.has(index)} onChange={(event) => tick(index, event.target.checked)} />
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium">{t("row", { ...passLine(row), teacher: nameOf(row.userId) })}</span>
                          <span className="block text-muted-foreground">
                            {t("dates", { from: row.from, to: row.to })} · {why(row)}
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{t("none")}</p>
              )}
              {proposal.unfilled.length > 0 ? (
                <div className="space-y-1">
                  <h3 className="font-semibold">{t("unfilled")}</h3>
                  <ul className="space-y-1">
                    {proposal.unfilled.map((row) => (
                      <li key={`${row.areaId}|${row.dayOfWeek}|${row.startTime}|${row.from}`}>
                        <span className="font-medium">{t("unfilledRow", { ...passLine(row), missing: row.missing })}</span>{" "}
                        <span className="text-muted-foreground">
                          {reasonsOf(row.reasons) ? t("stopped", { list: reasonsOf(row.reasons) }) : t("noTeachers")}
                        </span>
                        {/* A break can stand here once for each part of the läsår: the dates say which. */}
                        <span className="block text-muted-foreground">{t("dates", { from: row.from, to: row.to })}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}

          {kept.length > BATCH_LIMIT ? <p className="text-sm font-medium">{t("limit", { count: BATCH_LIMIT })}</p> : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => openChange(false)}>
              {tCommon("cancel")}
            </Button>
            <Button type="button" data-writes="PLANERING" disabled={sending.length === 0 || create.isPending || query.isFetching} onClick={submit}>
              {t("create", { count: sending.length })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
