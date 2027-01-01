"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { IdleComparison, IdleSummary } from "@/lib/candidates/idle";
import { deviationsOf, ranBestEffort } from "@/lib/candidates/deviations";
import { isApplicable, signed, solverKey, variantLabel } from "@/lib/candidates/labels";
import { engineMessage, type MessageLookup } from "@/lib/engine-message";
import type { CandidateConflict, CandidateView, CandidatesUnplaced, PublishMode } from "@/lib/candidates/types";

/** A night two locked lessons already leave short of a teacher's rest (the gateway's note, locked-rest-notes.ts). It is no wish that gave way: the table leaves it out. */
const LOCKED_NIGHT = "TEACHER_REST_SHORT_BY_LOCKS";
const wished = (notes: readonly CandidateConflict[]) => notes.filter((note) => note.code !== LOCKED_NIGHT);

/** The nights the locks already break. They are the same in every timetable of a batch: said once, as the draft's notes name them, or a candidate's where the draft was not measured. */
export function LockedNights({ draftNotes, candidates }: { draftNotes: readonly CandidateConflict[] | null; candidates: readonly CandidateView[] }) {
  const t = useTranslations("scheduleCandidates");
  const tEngine = useTranslations("engineMessages");
  const nights = (draftNotes ?? candidates.find((candidate) => candidate.notes)?.notes ?? []).filter((note) => note.code === LOCKED_NIGHT);
  if (nights.length === 0) return null;
  return (
    <div className="space-y-1 pt-4 text-sm">
      <h3 className="font-semibold">{t("table.nights")}</h3>
      <p className="max-w-prose text-muted-foreground">{t("table.nightsHint")}</p>
      <ul className="list-disc space-y-1 pl-5">
        {nights.map((note, index) => (
          <li key={index}>
            <p>{engineMessage(tEngine as unknown as MessageLookup, note)}</p>
            {note.resourceNames && note.resourceNames.length > 0 ? <p className="font-medium">{note.resourceNames.join(", ")}</p> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Where the håltimmar stand: being computed, impossible (a read failed), or measured. */
/** "outside": the day picked for the count is not a day of the läsår, so nothing is counted. */
export type IdleState = { status: "loading" } | { status: "failed" } | { status: "outside" } | ({ status: "ready" } & IdleComparison);

export interface ComparisonTableProps {
  candidates: readonly CandidateView[];
  /** The mode /check reported: it names the current column. Null until it has answered. */
  mode: PublishMode | null;
  unplaced: CandidatesUnplaced | null;
  /** The wishes (free days, teaching in a row) the draft the batch was solved from breaks; null when not measured. */
  draftNotes: readonly CandidateConflict[] | null;
  idle: IdleState;
  /** Candidates whose lessons could not be read: their håltimmar cannot be measured. */
  lessonsFailed: ReadonlySet<string>;
  appliedId: string | null;
  /** Why no candidate can be applied right now, by the id of the sentence that says so. */
  applyBlockedBy: string | null;
  onApply: (candidate: CandidateView) => void;
}

/** One line of a cell: the figure, or (muted) what it is made of and how it compares. */
function Line({ children, muted = false }: { children: React.ReactNode; muted?: boolean }) {
  return <span className={muted ? "block text-xs text-muted-foreground" : "block tabular-nums"}>{children}</span>;
}

/*
 * The comparison: the current grundschema, then each candidate by its name,
 * one row per measure. A real table — headers on both axes, so a screen
 * reader names the candidate and the measure of every cell it reads — and
 * every difference is written in characters ("+30 min mot nuvarande"), so
 * nothing depends on colour.
 */
export function ComparisonTable({
  candidates,
  mode,
  unplaced,
  draftNotes,
  idle,
  lessonsFailed,
  appliedId,
  applyBlockedBy,
  onApply,
}: ComparisonTableProps) {
  const t = useTranslations("scheduleCandidates");
  const locale = useLocale();
  const tag = locale === "en" ? "en-GB" : "sv-SE";
  const whole = useMemo(() => new Intl.NumberFormat(tag, { maximumFractionDigits: 0 }), [tag]);
  const tenth = useMemo(() => new Intl.NumberFormat(tag, { maximumFractionDigits: 1 }), [tag]);
  const minutes = (value: number) => t("cell.minutes", { minutes: whole.format(value) });
  const pupilMinutes = (value: number) => t("cell.minutes", { minutes: tenth.format(value) });

  const currentLabel =
    mode === "DRAFT" ? t("table.currentDraft") : mode === "DIRECT" ? t("table.currentSchedule") : t("table.current");

  /** The current column's cell for a measure that is a difference against itself. */
  const notMeasured = (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{t("cell.notApplicable")}</span>
    </>
  );
  const notApplicable = <span className="text-muted-foreground">{t("cell.notApplicable")}</span>;

  const idleOf = (candidate: CandidateView | null): IdleSummary | "loading" | "failed" | "outside" | null => {
    if (candidate && !isApplicable(candidate)) return null;
    if (candidate && lessonsFailed.has(candidate.id)) return "failed";
    if (idle.status !== "ready") return idle.status;
    return candidate ? (idle.byCandidate.get(candidate.id) ?? "loading") : idle.current;
  };

  const idleCell = (candidate: CandidateView | null, render: (summary: IdleSummary, current: IdleSummary | null) => React.ReactNode) => {
    const summary = idleOf(candidate);
    if (summary === null) return notApplicable;
    if (summary === "failed") return <span className="text-muted-foreground">{t("cell.failed")}</span>;
    if (summary === "outside") return <span className="text-muted-foreground">{t("cell.outside")}</span>;
    if (summary === "loading") {
      return (
        <div aria-busy="true">
          <Skeleton className="h-4 w-24" />
          <span className="sr-only">{t("cell.computing")}</span>
        </div>
      );
    }
    return render(summary, candidate && idle.status === "ready" ? idle.current : null);
  };

  const teachers = (summary: IdleSummary, current: IdleSummary | null) => (
    <>
      <Line>{minutes(summary.teachers.minutes)}</Line>
      <Line muted>{t("cell.teachersDetail", { count: summary.teachers.count, worst: whole.format(summary.teachers.worst) })}</Line>
      {current ? (
        <Line muted>{t("cell.delta", { delta: signed(summary.teachers.minutes - current.teachers.minutes, minutes) })}</Line>
      ) : null}
    </>
  );

  const pupils = (summary: IdleSummary, current: IdleSummary | null) => (
    <>
      <Line>{t("cell.perPupil", { minutes: tenth.format(summary.pupils.minutesPerPupil) })}</Line>
      <Line muted>{t("cell.pupilsDetail", { count: summary.pupils.classes, worst: whole.format(summary.pupils.worst) })}</Line>
      {current ? (
        <Line muted>
          {t("cell.delta", { delta: signed(summary.pupils.minutesPerPupil - current.pupils.minutesPerPupil, pupilMinutes) })}
        </Line>
      ) : null}
    </>
  );

  /*
   * Önskemål (Lärarens dag, Sammanhängande undervisning): whose wished
   * weekday the timetable gives lessons, and whose longest stretch of
   * teaching in a row is over the limit, one line per note, named by the
   * gateway when the page is read. A count like every other row, with its
   * difference against the draft, and the names under it — the reason a
   * school would pick another candidate is who, not how many. The count is
   * of wishes, not of teachers: one teacher can have both kinds.
   *
   * A LIMIT ON TEACHING IN A ROW IS HR (it is set on the teacher's post): a
   * reader without HR-läs is handed TEACHER_CONSECUTIVE_TEACHING_HIDDEN, one
   * note for the whole category and with no teacher and no figure. It is
   * drawn as that sentence and nothing is read off the note, so a name that
   * slipped into it would still not be shown.
   */
  const unmeasured = <span className="text-muted-foreground">{t("cell.notMeasured")}</span>;
  const wishes = (notes: readonly CandidateConflict[], current: readonly CandidateConflict[] | null) => (
    <>
      <Line>{t("cell.wishes", { count: notes.length })}</Line>
      {current ? (
        <Line muted>
          {t("cell.delta", { delta: signed(notes.length - current.length, (value) => t("cell.wishCount", { count: value })) })}
        </Line>
      ) : null}
      {notes.map((note, index) => {
        if (note.code === "TEACHER_CONSECUTIVE_TEACHING_HIDDEN") {
          return (
            <Line key={index} muted>
              {t("cell.stretchHidden")}
            </Line>
          );
        }
        const name = note.resourceNames && note.resourceNames.length > 0 ? note.resourceNames.join(", ") : t("cell.wishNobody");
        const day = Number(note.params?.["day"] ?? 0);
        return (
          <Line key={index} muted>
            {note.code === "TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT"
              ? t("cell.stretch", {
                  name,
                  day,
                  minutes: Number(note.params?.["minutes"] ?? 0),
                  max: Number(note.params?.["max"] ?? 0),
                })
              : t("cell.wish", { name, day })}
          </Line>
        );
      })}
    </>
  );

  const head = "h-auto py-2 align-bottom";
  const rowHead = "h-auto py-2.5 align-top font-medium text-foreground";

  return (
    <Table>
      <caption className="caption-top pb-2 text-left text-sm text-muted-foreground">{t("table.caption")}</caption>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead scope="col" className={head}>
            {t("table.measure")}
          </TableHead>
          <TableHead scope="col" className={head}>
            <span className="block font-semibold text-foreground">{currentLabel}</span>
          </TableHead>
          {candidates.map((candidate) => (
            <TableHead key={candidate.id} scope="col" className={head}>
              <span className="block font-semibold text-foreground">{t("table.candidate", { ordinal: candidate.ordinal })}</span>
              <span className="block text-foreground">{variantLabel(t, candidate)}</span>
              {candidate.metrics?.sameAs ? (
                <span className="block text-xs">{t("table.sameAs", { ordinal: candidate.metrics.sameAs })}</span>
              ) : null}
              {isApplicable(candidate) ? null : <span className="block text-xs">{t(solverKey(candidate.solverStatus))}</span>}
              {/* Bästa möjliga schema: marked when a rule gave way. A list that
                  is empty is a run where nothing did, which is not an avsteg. */}
              {deviationsOf(candidate).length > 0 ? (
                <Badge variant="warning" className="mt-1">
                  {t("table.withDeviations", { count: deviationsOf(candidate).length })}
                </Badge>
              ) : null}
              {candidate.id === appliedId ? (
                <Badge variant="success" className="mt-1">
                  {t("table.applied")}
                </Badge>
              ) : null}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {/* Only for a batch from Bästa möjliga schema: a row of "Ej tillämpligt" in every other would be noise. */}
        {candidates.some(ranBestEffort) ? (
          <TableRow>
            <TableHead scope="row" className={rowHead}>
              {t("row.deviations")}
              <Line muted>{t("row.deviationsHint")}</Line>
            </TableHead>
            <TableCell className="align-top">{notMeasured}</TableCell>
            {candidates.map((candidate) => (
              <TableCell key={candidate.id} className="align-top">
                {!isApplicable(candidate) || !ranBestEffort(candidate) ? (
                  notApplicable
                ) : (
                  <Line>{t("cell.deviations", { count: deviationsOf(candidate).length })}</Line>
                )}
              </TableCell>
            ))}
          </TableRow>
        ) : null}
        <TableRow>
          <TableHead scope="row" className={rowHead}>
            {t("row.unplaced")}
            <Line muted>{t("row.unplacedHint")}</Line>
          </TableHead>
          {unplaced ? (
            <>
              <TableCell className="align-top">
                <Line>{t("cell.unplaced", { lines: unplaced.draftLines, minutes: whole.format(unplaced.draftMinutes) })}</Line>
              </TableCell>
              {/* Once for the run: equal across the feasible candidates in practice (design §5). */}
              <TableCell className="align-top" colSpan={candidates.length}>
                <Line>{t("cell.unplaced", { lines: unplaced.lines, minutes: whole.format(unplaced.minutes) })}</Line>
                <Line muted>
                  {t("cell.delta", {
                    delta: signed(unplaced.lines - unplaced.draftLines, (value) => t("cell.lines", { count: value })),
                  })}
                </Line>
              </TableCell>
            </>
          ) : (
            <>
              <TableCell className="align-top">{notMeasured}</TableCell>
              <TableCell className="align-top" colSpan={candidates.length}>
                {notApplicable}
              </TableCell>
            </>
          )}
        </TableRow>
        <TableRow>
          <TableHead scope="row" className={rowHead}>
            {t("row.moved")}
            <Line muted>{t("row.movedHint")}</Line>
          </TableHead>
          <TableCell className="align-top">{notMeasured}</TableCell>
          {candidates.map((candidate) => (
            <TableCell key={candidate.id} className="align-top">
              {candidate.metrics ? (
                <Line>{t("cell.movedOf", { moved: candidate.metrics.moved, of: candidate.metrics.movedOf })}</Line>
              ) : (
                notApplicable
              )}
            </TableCell>
          ))}
        </TableRow>
        <TableRow>
          <TableHead scope="row" className={rowHead}>
            {t("row.rooms")}
            <Line muted>{t("row.roomsHint")}</Line>
          </TableHead>
          <TableCell className="align-top">{notMeasured}</TableCell>
          {candidates.map((candidate) => (
            <TableCell key={candidate.id} className="align-top">
              {candidate.metrics ? <Line>{whole.format(candidate.metrics.roomChanges)}</Line> : notApplicable}
            </TableCell>
          ))}
        </TableRow>
        <TableRow>
          <TableHead scope="row" className={rowHead}>
            {t("row.teachers")}
            <Line muted>{t("row.teachersHint")}</Line>
          </TableHead>
          <TableCell className="align-top">{idleCell(null, teachers)}</TableCell>
          {candidates.map((candidate) => (
            <TableCell key={candidate.id} className="align-top">
              {idleCell(candidate, teachers)}
            </TableCell>
          ))}
        </TableRow>
        <TableRow>
          <TableHead scope="row" className={rowHead}>
            {t("row.wishes")}
            <Line muted>{t("row.wishesHint")}</Line>
          </TableHead>
          <TableCell className="align-top">{draftNotes ? wishes(wished(draftNotes), null) : unmeasured}</TableCell>
          {candidates.map((candidate) => (
            <TableCell key={candidate.id} className="align-top">
              {!isApplicable(candidate) ? notApplicable : candidate.notes ? wishes(wished(candidate.notes), draftNotes && wished(draftNotes)) : unmeasured}
            </TableCell>
          ))}
        </TableRow>
        <TableRow>
          <TableHead scope="row" className={rowHead}>
            {t("row.pupils")}
            <Line muted>{t("row.pupilsHint")}</Line>
          </TableHead>
          <TableCell className="align-top">{idleCell(null, pupils)}</TableCell>
          {candidates.map((candidate) => (
            <TableCell key={candidate.id} className="align-top">
              {idleCell(candidate, pupils)}
            </TableCell>
          ))}
        </TableRow>
        <TableRow className="hover:bg-transparent">
          <TableHead scope="row" className={rowHead}>
            <span className="sr-only">{t("row.apply")}</span>
          </TableHead>
          <TableCell />
          {candidates.map((candidate) => (
            <TableCell key={candidate.id}>
              {isApplicable(candidate) ? (
                <Button
                  size="sm"
                  variant="outline"
                  // The apply is SCHEMALAGGNING and DRIFT, as Generera's write
                  // (the controller's class areas): hidden from a profile
                  // that lacks either, a läsare among them.
                  data-writes="SCHEMALAGGNING DRIFT"
                  disabled={applyBlockedBy !== null}
                  aria-describedby={applyBlockedBy ?? undefined}
                  aria-label={t("apply.buttonLabel", { ordinal: candidate.ordinal, label: variantLabel(t, candidate) })}
                  onClick={() => onApply(candidate)}
                >
                  {t("apply.button")}
                </Button>
              ) : null}
            </TableCell>
          ))}
        </TableRow>
      </TableBody>
    </Table>
  );
}
