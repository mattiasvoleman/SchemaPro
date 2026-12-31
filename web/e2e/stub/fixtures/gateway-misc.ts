import type { CalendarFeed, CalendarFeeds, FeedCounts } from "../../../lib/calendar-feed";
import type { CancellationSelection } from "../../../lib/publication-types";
import { Reply, route, type GatewayRoute } from "../gateway-routes";
import { KIND, uid } from "../sessions";
import {
  ATTENDANCE_SHARING,
  PROVIDER_KEYS,
  PROVISIONING,
  runChanges,
  SIGN_IN_SETTINGS,
  SS12000_SOURCE,
  syncRuns,
} from "./misc-integrations";
import {
  CANCELLATION_BATCHES,
  cancellationPreview,
  draftState,
  HIDDEN_TARGETS,
  HIDDEN_TEACHERS,
  PUBLIC_LINKS,
  publicationPreview,
  PUBLICATION_SETTINGS,
  publicationTimeline,
  reversePreview,
  SCHEDULE_ACTIVITIES,
  SCHEDULE_VERSIONS,
} from "./misc-publication";
import { backCaseOf } from "./placement-back";
import { pressForSuggestions, suggestionsHistoryFor, suggestionsJobFor, suggestionsStartedJob } from "./suggestions-world";
import {
  ago,
  LUNCH_SETTINGS,
  OPTIMIZATION_JOBS,
  optimizationJobsFor,
  PURGED_BEFORE,
  RETENTION_OVERVIEW,
  retentionPreview,
  ROOM_PREFERENCES,
  SCHOOL_UNITS,
  roomProposal,
  yearRosters,
  SITES,
  SHARING,
  ROOM_LOANS,
  LENDABLE_ROOMS,
} from "./misc-school";
import { EXAM_COUNTER, EXAM_ROOMS, EXAM_SETTINGS, EXAMS } from "./misc-exams";
import { byId, GROUP_LIST, GROUPS, HALF_LIST, NEXT_YEAR, ROOM_TYPES, STUDENTS, YEAR } from "./world";
import { addDays, THIS_MONDAY } from "./calendar";
import { weekOf } from "./gateway-public";

/**
 * The school's settings and the admin tools: /admin/generate, publishing,
 * dataskydd, integrations, cancellations, rooms, constraints and the year
 * tools. The data is in misc-school.ts, misc-publication.ts and
 * misc-integrations.ts; this file is the gateway's paths for it, reads only —
 * the suites scan pages, they save nothing.
 */

const YEARS = [YEAR, NEXT_YEAR];

/** The gateway's 404: its sentence, and its code where it sends one. */
const notFound = (message: string, code?: string) => new Reply(404, { statusCode: 404, message, ...(code ? { code } : {}) });
const NO_YEAR = "Läsåret finns inte.";

/** One of the two läsår, or null for an id the school has no year by. */
const yearOf = (id: string | null) => byId(YEARS, id);

export const miscRoutes: GatewayRoute[] = [
  // --- Lunch, generation, room rules ---------------------------------------------
  route("GET", "/api/v1/lunch-settings", () => LUNCH_SETTINGS),
  // The year's runs, newest first. A suggestions scenario lists the run it holds before the year's own (the run a reload leaves behind,
  // which the page takes up again, D9 of Åtgärdsförslag vid vägran).
  // Optimeringsprofilen (P5): the school's Generera sliders. The stub school has saved none, so it reads the defaults the page always started from.
  route("GET", "/api/v1/optimization/profile", () => ({
    weights: { preferredFree: 10, preferredBusy: 5, disruption: 8, spread: 3, teacherGap: 2 },
    stored: false,
    updatedAt: null,
  })),
  route("GET", "/api/v1/optimization/jobs", ({ query, scenario }) => [
    ...(query.get("academicYearId") === YEAR.id ? suggestionsHistoryFor(scenario) : []),
    ...optimizationJobsFor(query.get("academicYearId"), scenario),
  ]),
  route("GET", "/api/v1/optimization/jobs/:id", ({ params, scenario }) =>
    suggestionsJobFor(params.id ?? "", scenario) ?? byId(OPTIMIZATION_JOBS, params.id) ?? notFound("Optimization job not found."),
  ),
  // Åtgärdsförslag vid vägran (G6): the press on the card of a run that ended without a timetable. The stub counts nothing; the next reads of the run answer.
  route("POST", "/api/v1/optimization/jobs/:id/suggestions", ({ params, scenario }) =>
    pressForSuggestions(params.id ?? "", scenario) ?? notFound("Optimization job not found."),
  ),
  // A run started from the page (A3's way-back scenarios): the refused run the scenario holds first, else the year's own. The stub runs nothing.
  route("POST", "/api/v1/optimization/jobs", ({ scenario }) => ({
    jobId: suggestionsStartedJob(scenario) ?? (backCaseOf(scenario) === "refusal" ? OPTIMIZATION_JOBS.at(-1)! : OPTIMIZATION_JOBS[0]!).id,
  })),
  // Kontrollera veckan, asked by its own button and before every run on Generera: the stub finds nothing, so a run starts as it did before the check.
  route("POST", "/api/v1/optimization/week-check", () => ({
    verdict: "OK",
    years: [],
    conflicts: null,
    skipped: ["LUNCH_STAGE"],
    elapsedMs: 12,
    checkedBy: "ENGINE",
  })),
  route("GET", "/api/v1/room-types", () => ROOM_TYPES),
  route("GET", "/api/v1/room-preferences", () => ROOM_PREFERENCES),
  // Klasser's skolenheter card.
  route("GET", "/api/v1/school-units", () => SCHOOL_UNITS),
  // Salar's skolområden card and the room dialog's site.
  route("GET", "/api/v1/sites", () => SITES),
  // Salar's card of the huvudman's other schools (Delade lokaler och lärare).
  route("GET", "/api/v1/sharing", () => SHARING),
  route("GET", "/api/v1/room-loans", () => ROOM_LOANS),
  route("GET", "/api/v1/room-loans/rooms", () => LENDABLE_ROOMS),
  // A solve the timetable's Salar dialog asks for; it writes nothing.
  route("POST", "/api/v1/optimization/rooms/proposal", ({ body }) => {
    const { academicYearId } = body as { academicYearId: string };
    return yearOf(academicYearId) ? roomProposal(academicYearId) : notFound(NO_YEAR);
  }),

  // --- Publicering ----------------------------------------------------------------------
  route("GET", "/api/v1/publication-settings", () => PUBLICATION_SETTINGS),
  // The question before a change in Direkt that reaches families (P5): the stub school is in utkast, where nothing reaches anybody.
  route("GET", "/api/v1/publication-settings/direct-reach", ({ query }) => ({
    academicYearId: query.get("academicYearId"),
    mode: PUBLICATION_SETTINGS.publishMode,
    period: null,
    acknowledgedAt: null,
    ask: false,
    audience: null,
  })),
  route("GET", "/api/v1/publications", ({ query }) => {
    const year = yearOf(query.get("academicYearId"));
    return year ? publicationTimeline(year) : notFound(NO_YEAR);
  }),
  route("GET", "/api/v1/publications/state", ({ query }) => {
    const year = yearOf(query.get("academicYearId"));
    return year ? draftState(year) : notFound(NO_YEAR);
  }),
  /*
   * Massåtgärder's dry run on Klasser (src/common/bulk.ts): what deleting the
   * ticked groups would take. A POST that writes nothing; the stub answers
   * only the dry run, since the browser suites never delete. A class takes
   * its halves along, and the figures are made up but named, so the dialog
   * draws each of its lists.
   */
  route("POST", "/api/v1/student-groups/bulk-delete", ({ body }) => {
    const { ids, dryRun } = body as { ids: string[]; dryRun?: boolean };
    if (dryRun !== true) return new Reply(405, { message: "The stub answers only a dry run." });
    const known = new Set([...GROUP_LIST, ...HALF_LIST].map((group) => group.id));
    const halves = HALF_LIST.filter((half) => ids.includes(half.halfOfId ?? "") && !ids.includes(half.id)).length;
    return {
      applied: false,
      dryRun: true,
      done: ids.filter((id) => known.has(id)),
      refused: ids
        .filter((id) => !known.has(id))
        .map((id) => ({ id, code: "BULK_ROW_NOT_FOUND", message: "Raden finns inte längre." })),
      consequences: {
        halves,
        homePupils: 3 * ids.length,
        successors: 0,
        memberships: 0,
        requirements: 4 * ids.length,
        masterLessons: 10 * ids.length,
        sharedLessons: 0,
        calendarLessons: 30 * ids.length,
        attendanceMarks: 0,
        lessonLogs: 0,
        lessonMoves: 0,
        availabilityConstraints: 0,
        lunchSittings: 0,
        calendarBreaks: 0,
        timplanCredits: 0,
        publicLinks: 0,
        enrolments: 3 * ids.length,
        mentorDuties: 0,
        consentLists: 0,
        comingTasks: 0,
        fromSource: 0,
      },
    };
  }),
  // A POST that writes nothing: the dry run behind the review dialog.
  route("POST", "/api/v1/publications/preview", ({ body }) => {
    const window = body as { academicYearId: string; validFrom: string; validTo: string };
    return yearOf(window.academicYearId) ? publicationPreview(window) : notFound(NO_YEAR);
  }),
  route("GET", "/api/v1/public-links", ({ query }) =>
    PUBLIC_LINKS.filter((link) => link.academicYearId === query.get("academicYearId")),
  ),
  route("GET", "/api/v1/teacher-public-labels", () => HIDDEN_TEACHERS),
  // Schemavisarens lägen: the classes, groups, rooms and pupils hidden one by one.
  route("GET", "/api/v1/viewer-hidden", () => HIDDEN_TARGETS),
  // Schema som fil: what an export of the year would hold. The preview and
  // the apply are POSTs the browser smoke tests do not press.
  route("GET", "/api/v1/schedule-exchange/summary", ({ query }) => ({
    academicYearId: query.get("academicYearId") ?? YEAR.id,
    yearName: YEAR.name,
    publishMode: "DIRECT",
    lessons: 31,
    parked: 0,
    teachers: 6,
    teachersWithoutSignature: 1,
  })),
  // Kolumnmappning: the school has saved no mapping, and the preview of a table answers a plan that says how many rows it got, so a
  // browser test can see that the mapped table, and only it, reached the gateway.
  route("GET", "/api/v1/import-templates", () => []),
  route("POST", "/api/v1/schedule-exchange/import/preview", ({ body }) => {
    const file = (body as { files?: { contentBase64: string }[] } | null)?.files?.[0];
    const lines = file ? Buffer.from(file.contentBase64, "base64").toString("utf8").split(/\r?\n/).filter((line) => line.trim() !== "") : [];
    const rows = Math.max(0, lines.length - 1);
    return {
      format: "TABLE_CSV",
      yearName: YEAR.name,
      summary: { rows, create: rows, unchanged: 0, refused: 0, unreadable: 0, notInFile: 0 },
      rows: lines.slice(1).map((line, index) => ({ ref: `rad ${index + 2}`, label: line.split(";").slice(0, 2).join(" · "), action: "CREATE", refusals: [], changes: [] })),
      unreadable: [],
      requirements: [],
      newBlocks: [],
      warnings: [],
      notes: [],
      canApply: rows > 0,
      fingerprint: "a".repeat(32),
    };
  }),
  // Kalenderprenumeration: each person's own feeds, as PUBLICATION_SETTINGS
  // has the audiences (teachers and guardians on, pupils off). Anna has her
  // week's, Sara Ella's but not yet Hugo's; the admin none of her own.
  route("GET", "/api/v1/calendar-feeds", ({ person }): CalendarFeeds | Reply => {
    if (!person) return new Reply(401, { message: "Unauthorized" });
    const feed = (id: number, extra: Partial<CalendarFeed>): CalendarFeed => ({
      id: uid(KIND.misc, id),
      audience: "TEACHER",
      studentId: null,
      locale: "sv",
      createdAt: ago(12, "19:05"),
      lastUsedAt: ago(0, "06:40"),
      ...extra,
    });
    switch (person.persona) {
      case "teacher":
        return { enabled: PUBLICATION_SETTINGS.calendarFeedTeachers, feeds: [feed(9301, {})] };
      case "guardian":
        return { enabled: PUBLICATION_SETTINGS.calendarFeedGuardians, feeds: [feed(9302, { audience: "GUARDIAN", studentId: STUDENTS.ella.id })] };
      case "student":
        return { enabled: PUBLICATION_SETTINGS.calendarFeedStudents, feeds: [] };
      default:
        return { enabled: PUBLICATION_SETTINGS.calendarFeedTeachers, feeds: [] };
    }
  }),
  route("GET", "/api/v1/calendar-feeds/counts", ({ person }): FeedCounts | Reply =>
    person?.persona === "admin" ? { TEACHER: 6, STUDENT: 0, GUARDIAN: 41 } : new Reply(403, { message: "Forbidden resource" }),
  ),
  // Skriv ut scheman: the classes' set of this week, each sheet the viewer's
  // week of the class. Teachers' and rooms' sets are not modelled.
  route("GET", "/api/v1/print/timetables", ({ query }) => {
    const kind = query.get("kind");
    if (kind !== "GROUP") return new Reply(200, { sheets: [] }, { miss: true });
    const classes = Object.values(GROUPS).filter((group) => group.academicYearId === YEAR.id && group.kind === "CLASS");
    return {
      kind,
      school: weekOf(classes[0]!.id).school,
      academicYearId: YEAR.id,
      week: { from: THIS_MONDAY, to: addDays(THIS_MONDAY, 6), isoWeek: weekOf(classes[0]!.id).week.isoWeek },
      validity: [{ from: YEAR.startDate, to: YEAR.endDate }],
      teachers: query.get("teachers") ?? PUBLICATION_SETTINGS.publicTeacherDisplay,
      meals: query.get("meals") !== "false",
      sheets: classes
        .map((group) => ({ id: group.id, title: group.name, days: weekOf(group.id).days }))
        .sort((a, b) => a.title.localeCompare(b.title, "sv")),
    };
  }),
  route("GET", "/api/v1/timetable-validity", () => ({
    week: { from: THIS_MONDAY, to: addDays(THIS_MONDAY, 6) },
    validity: [{ from: YEAR.startDate, to: YEAR.endDate }],
  })),
  route("GET", "/api/v1/schedule-versions", ({ query }) =>
    SCHEDULE_VERSIONS.filter((version) => version.academicYearId === query.get("academicYearId")).map(
      ({ lessons: _lessons, ...version }) => version,
    ),
  ),
  route("GET", "/api/v1/schedule-versions/:id", ({ params }) => byId(SCHEDULE_VERSIONS, params.id) ?? notFound("Version not found.")),

  // --- Bulk avbokning ----------------------------------------------------------------------
  route("GET", "/api/v1/cancellation-batches", ({ query }) =>
    query.get("academicYearId") === YEAR.id ? CANCELLATION_BATCHES : [],
  ),
  route("POST", "/api/v1/cancellation-batches/preview", ({ body }) => cancellationPreview(body as CancellationSelection)),
  route("POST", "/api/v1/cancellation-batches/:id/reverse/preview", ({ params }) => {
    const batch = byId(CANCELLATION_BATCHES, params.id);
    if (!batch) return notFound("Avbokningen finns inte.");
    // The card offers no reversal for these; a stale dialog gets the gateway's refusal.
    if (batch.reversedAt) return new Reply(409, { statusCode: 409, code: "CANCELLATION_REVERSED", message: "Avbokningen är redan återställd." });
    return reversePreview(batch);
  }),

  // --- Aktiviteter ---------------------------------------------------------------------------
  route("GET", "/api/v1/schedule-activities", ({ query }) => (query.get("academicYearId") === YEAR.id ? SCHEDULE_ACTIVITIES : [])),
  // What Ta bort asks before it removes an activity (the dialog says what comes back).
  route("POST", "/api/v1/schedule-activities/:activityId/remove/preview", () => ({
    reinstate: 2,
    notify: 0,
    replacementsDeleted: 0,
    replacementsKept: 0,
    creditsDeleted: 0,
    skippedRoomTaken: [],
    removedTemplateMoved: [],
    relocated: [],
    notReinstatable: 0,
  })),

  // --- Prov och skrivsalar ---------------------------------------------------------------------
  route("GET", "/api/v1/exams/settings", () => EXAM_SETTINGS),
  route("GET", "/api/v1/exams/rooms", () => EXAM_ROOMS),
  route("GET", "/api/v1/exams/counter", ({ query }) => (query.get("academicYearId") === YEAR.id ? EXAM_COUNTER : [])),
  route("GET", "/api/v1/exams", ({ query }) => (query.get("academicYearId") === YEAR.id ? EXAMS : [])),

  // --- Dataskydd -------------------------------------------------------------------------------
  route("GET", "/api/v1/retention", () => RETENTION_OVERVIEW),
  route("GET", "/api/v1/retention/purged-before", () => PURGED_BEFORE),
  route("GET", "/api/v1/retention/preview", ({ query }) => retentionPreview(Number(query.get("months") ?? 12))),
  // Hela skolans data: the stub's school has ordered nothing.
  route("GET", "/api/v1/school-exports", () => []),

  // --- Integrationer -----------------------------------------------------------------------------
  route("GET", "/api/v1/ss12000-source", () => SS12000_SOURCE),
  route("GET", "/api/v1/ss12000-sync/runs", ({ query }) => syncRuns(Number(query.get("limit") ?? 20), query.get("before"))),
  route("GET", "/api/v1/ss12000-sync/runs/:id/changes", ({ params }) => runChanges(params.id!) ?? notFound("Run not found.", "SS12000_RUN_NOT_FOUND")),
  route("GET", "/api/v1/ss12000-sync/provisioning", () => PROVISIONING),
  route("GET", "/api/v1/integration-keys/provider", () => PROVIDER_KEYS),
  route("GET", "/api/v1/integrations/attendance-sharing", () => ATTENDANCE_SHARING),
  route("GET", "/api/v1/sign-in-method", () => SIGN_IN_SETTINGS),

  // --- The year tools ---------------------------------------------------------------------------
  // /admin/generate and /admin/timetable with next year chosen. Its rollover and
  // activation previews are gateway-family.ts's, beside the classes they name.
  route("GET", "/api/v1/academic-years/:id/rosters", ({ params }) => {
    const year = yearOf(params.id ?? null);
    return year ? yearRosters(year) : notFound(NO_YEAR);
  }),
];
