import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { guardLeaving } from "@/lib/leave-guard";
import { NotificationBell } from "./notification-bell";

// Environment shims for Radix in jsdom — not behaviour under test.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// ---------------------------------------------------------------------------
// Supabase mock. The bell issues two shapes against "Notifications":
//   read  — .select(...).order(...).limit(...)   → awaited
//   write — .update({...}).is("readAt", null)    → awaited
// Each gets its own result queue (chosen by whether .update was called) and
// every chained call is recorded so the query/update contracts can be pinned.
// ---------------------------------------------------------------------------

const supabaseState = vi.hoisted(() => {
  interface TableResult {
    data: unknown;
    error: { message: string } | null;
  }
  return {
    selectResults: [] as TableResult[],
    updateResults: [] as TableResult[],
    calls: [] as Array<{ method: string; args: unknown[] }>,
  };
});

vi.mock("@/utils/supabase/client", () => ({
  createClient: () => ({
    from: (table: string) => {
      supabaseState.calls.push({ method: "from", args: [table] });
      let mode: "select" | "update" = "select";
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "order", "limit", "update", "is"]) {
        builder[method] = (...args: unknown[]) => {
          supabaseState.calls.push({ method, args });
          if (method === "update") mode = "update";
          return builder;
        };
      }
      (builder as { then?: unknown }).then = (
        onFulfilled: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => {
        const queue =
          mode === "update" ? supabaseState.updateResults : supabaseState.selectResults;
        const result = queue.length > 0 ? queue.shift()! : { data: [], error: null };
        return Promise.resolve(result).then(onFulfilled, onRejected);
      };
      return builder;
    },
  }),
}));

// The signed-in person, whose own rows the inbox reads.
// The words and links of the notices come from the same module (see the note there), so it is the real one but for the profile.
const who = vi.hoisted(() => ({ role: "TEACHER" as string, teaches: undefined as boolean | undefined }));
vi.mock("@/components/profile-context", async (importActual) => ({
  ...(await importActual<typeof import("@/components/profile-context")>()),
  useProfile: () => ({ profile: { id: "me-1", role: who.role, teaches: who.teaches }, school: null }),
}));

// next-intl's Link needs the intl provider; an anchor is what it renders.
// It forwards every prop and the ref, as next-intl's does, so a Radix item
// rendered asChild can make it a menu item.
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("@/i18n/navigation", async () => {
  const { forwardRef } = await import("react");
  const Link = forwardRef<HTMLAnchorElement, React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }>(
    function Link({ href, children, onClick, ...rest }, ref) {
      return (
        <a
          ref={ref}
          href={href}
          {...rest}
          onClick={(event) => {
            onClick?.(event);
            event.preventDefault();
          }}
        >
          {children}
        </a>
      );
    },
  );
  return { Link, useRouter: () => router };
});

// Key echo that also surfaces interpolated values, so each notification type's
// message key AND its meta extraction can be asserted from the rendered text.
vi.mock("next-intl", () => ({
  // DateField reads the active locale for its month and weekday names.
  useLocale: () => "sv",
  useTranslations:
    () => (key: string, values?: Record<string, unknown>) =>
      values
        ? `${key}(${Object.entries(values)
            .map(([name, value]) => `${name}=${String(value)}`)
            .join("|")})`
        : key,
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface BellRow {
  id: string;
  type: string;
  meta: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
}

let seq = 0;
const notif = (overrides: Partial<BellRow> = {}): BellRow => {
  seq += 1;
  return {
    id: `n-${seq}`,
    type: "SCHEDULE_CHANGED",
    meta: { subjectName: "Biology" },
    readAt: null,
    createdAt: "2026-08-07T13:05:00.000Z",
    ...overrides,
  };
};

const ok = (rows: unknown) => ({ data: rows, error: null });
const dbError = (message: string) => ({ data: null, error: { message } });

const argsFor = (method: string) =>
  supabaseState.calls
    .filter((entry) => entry.method === method)
    .map((entry) => entry.args);

function renderBell() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
  const view = render(
    <QueryClientProvider client={queryClient}>
      <NotificationBell />
    </QueryClientProvider>,
  );
  return { view, queryClient, invalidateSpy };
}

// While the dropdown is open, Radix aria-hides everything outside the portal
// (including the trigger), so hidden: true keeps the bell reachable in both
// states.
const bellButton = () =>
  screen.getByRole("button", { name: /^title/, hidden: true });

beforeEach(() => {
  who.role = "TEACHER";
  who.teaches = undefined;
  router.push.mockClear();
  seq = 0;
  supabaseState.selectResults.length = 0;
  supabaseState.updateResults.length = 0;
  supabaseState.calls.length = 0;
});

// ---------------------------------------------------------------------------
// Fetching + badge
// ---------------------------------------------------------------------------

describe("NotificationBell badge", () => {
  it("fetches the newest 20 rows and shows no badge when everything is read", async () => {
    supabaseState.selectResults.push(
      ok([notif({ readAt: "2026-08-07T14:00:00.000Z" })]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    expect(argsFor("from")).toEqual([["Notifications"]]);
    expect(argsFor("select")).toEqual([["id, type, meta, readAt, createdAt"]]);
    expect(argsFor("order")).toEqual([["createdAt", { ascending: false }]]);
    expect(argsFor("limit")).toEqual([[20]]);

    expect(within(bellButton()).queryByText(/^\d+\+?$/)).not.toBeInTheDocument();
  });

  it("reads only the signed-in person's own rows, though an admin's RLS reaches the whole school's", async () => {
    supabaseState.selectResults.push(ok([]));
    renderBell();
    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    expect(argsFor("eq")).toEqual([["userId", "me-1"]]);
  });

  it("counts only unread rows on the badge", async () => {
    supabaseState.selectResults.push(
      ok([
        notif(),
        notif(),
        notif(),
        notif({ readAt: "2026-08-07T14:00:00.000Z" }),
        notif({ readAt: "2026-08-07T15:00:00.000Z" }),
      ]),
    );
    renderBell();

    await waitFor(() =>
      expect(within(bellButton()).getByText("3")).toBeInTheDocument(),
    );
    // The badge is aria-hidden; the button's name is what a screen reader says.
    expect(bellButton()).toHaveAccessibleName("titleUnread(count=3)");
  });

  it("caps the badge at 9+ past nine unread", async () => {
    supabaseState.selectResults.push(
      ok(Array.from({ length: 12 }, () => notif())),
    );
    renderBell();

    await waitFor(() =>
      expect(within(bellButton()).getByText("9+")).toBeInTheDocument(),
    );
    // The eye gets 9+, the name the real number.
    expect(bellButton()).toHaveAccessibleName("titleUnread(count=12)");
  });

  it("says at least, not exactly, when the newest twenty are all it read", async () => {
    // A full page: unread notices older than these twenty are not counted.
    supabaseState.selectResults.push(ok(Array.from({ length: 20 }, () => notif())));
    renderBell();

    await waitFor(() => expect(within(bellButton()).getByText("9+")).toBeInTheDocument());
    expect(bellButton()).toHaveAccessibleName("titleUnreadAtLeast(count=20)");
  });

  it("shows no badge and the empty state when the query fails", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(dbError("permission denied"));
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    expect(within(bellButton()).queryByText(/^\d+\+?$/)).not.toBeInTheDocument();

    await user.click(bellButton());
    expect(screen.getByText("empty")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Inbox contents
// ---------------------------------------------------------------------------

describe("NotificationBell inbox", () => {
  it("links to the page where each person chooses what leaves SchemaPro", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(ok([]));
    renderBell();
    await user.click(bellButton());
    const link = await screen.findByRole("menuitem", { name: "settingsLink" });
    expect(link).toHaveAttribute("href", "/notifications");
  });

  it("lets a keyboard user reach the settings link: it is a menu item the arrow keys move to", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(ok([]));
    renderBell();
    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    bellButton().focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toHaveAttribute("href", "/notifications");
  });

  it("closes the menu when the settings link is followed", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(ok([]));
    renderBell();
    await user.click(bellButton());
    await user.click(await screen.findByRole("menuitem", { name: "settingsLink" }));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });


  it("shows the empty message and no mark-all button when there is nothing", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(ok([]));
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    expect(screen.getByText("empty")).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "markAllRead" }),
    ).not.toBeInTheDocument();
  });

  it("renders each notification type through its message key with meta values", async () => {
    const user = userEvent.setup();
    const startsAt = "2026-08-10T08:00:00.000Z";
    const when = new Date(startsAt).toLocaleString();
    supabaseState.selectResults.push(
      ok([
        notif({
          type: "ABSENCE_UNREPORTED",
          meta: { studentName: "Alma Berg", subjectName: "Biology", date: "2026-08-10" },
        }),
        notif({
          type: "LEAVE_DECIDED",
          meta: {
            status: "APPROVED",
            studentName: "Alma Berg",
            startDate: "2026-09-01",
            endDate: "2026-09-02",
          },
        }),
        notif({
          type: "LEAVE_DECIDED",
          meta: {
            status: "REJECTED",
            studentName: "Alma Berg",
            startDate: "2026-09-03",
            endDate: "2026-09-04",
          },
        }),
        notif({
          type: "LEAVE_DECIDED",
          meta: {
            status: "APPROVED",
            studentName: "Alma Berg",
            startDate: "2026-09-07",
            endDate: "2026-09-08",
            decidedAs: "MENTOR",
          },
        }),
        notif({
          type: "LEAVE_REQUESTED",
          meta: {
            leaveRequestId: "lr-1",
            studentName: "Alma Berg",
            startDate: "2026-09-10",
            endDate: "2026-09-11",
            schoolDays: 2,
          },
        }),
        notif({ type: "LESSON_CANCELLED", meta: { subjectName: "Maths", startsAt } }),
        notif({ type: "LESSON_SUBSTITUTE", meta: { subjectName: "Maths", startsAt } }),
        notif({ type: "LESSON_ROOM_CHANGED", meta: { subjectName: "Maths", startsAt } }),
        notif({
          type: "ROOM_BOOKING_DECIDED",
          meta: { status: "REJECTED", roomName: "Aula", startsAt },
        }),
      ]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    expect(
      screen.getByText(
        "absenceUnreported(student=Alma Berg|subject=Biology|date=2026-08-10)",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("leaveApproved(student=Alma Berg|from=2026-09-01|to=2026-09-02)"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("leaveRejected(student=Alma Berg|from=2026-09-03|to=2026-09-04)"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("leaveApprovedByMentor(student=Alma Berg|from=2026-09-07|to=2026-09-08)"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("leaveRequested(student=Alma Berg|from=2026-09-10|to=2026-09-11|days=2)"),
    ).toBeInTheDocument();
    expect(screen.getByText(`lessonCancelled(subject=Maths|when=${when})`)).toBeInTheDocument();
    expect(screen.getByText(`lessonSubstitute(subject=Maths|when=${when})`)).toBeInTheDocument();
    expect(
      screen.getByText(`lessonRoomChanged(subject=Maths|when=${when})`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`roomBookingRejected(room=Aula|when=${when})`),
    ).toBeInTheDocument();
  });

  it("tells a substitute their own cover and its withdrawal, and an admin a self-report, with no reason", async () => {
    const user = userEvent.setup();
    const startsAt = "2026-10-14T06:00:00.000Z";
    const endsAt = "2026-10-15T22:00:00.000Z";
    const when = new Date(startsAt).toLocaleString();
    // The reader's local midnights, as the school's are for a reader in the school.
    const dayStart = new Date(2026, 9, 12).toISOString();
    const dayEnd = new Date(2026, 9, 13).toISOString();
    supabaseState.selectResults.push(
      ok([
        notif({
          type: "LESSON_SUBSTITUTE",
          meta: { subjectName: "Matematik", startsAt, cover: true, groupName: "7A", roomName: "Sal 12" },
        }),
        notif({
          type: "LESSON_COVER_WITHDRAWN",
          meta: { subjectName: "Engelska", startsAt, groupName: "8B", roomName: "—" },
        }),
        notif({
          type: "TEACHER_ABSENCE_REPORTED",
          meta: { absenceId: "a-1", userId: "t-1", teacherName: "Karin Ek", startsAt, endsAt, wholeDays: false },
        }),
        // "Sjuk i dag": one whole day, midnight to midnight, is that one day.
        notif({
          type: "TEACHER_ABSENCE_REPORTED",
          meta: { absenceId: "a-2", userId: "t-2", teacherName: "Bo Ek", startsAt: dayStart, endsAt: dayEnd, wholeDays: true },
        }),
      ]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    expect(
      screen.getByText(`lessonSubstituteCover(subject=Matematik|when=${when}|group=7A|room=Sal 12)`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`lessonCoverWithdrawn(subject=Engelska|when=${when}|group=8B|room=—)`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`teacherAbsenceReported(teacher=Karin Ek|period=${when} – ${new Date(endsAt).toLocaleString()})`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`teacherAbsenceReported(teacher=Bo Ek|period=${new Date(dayStart).toLocaleDateString()})`),
    ).toBeInTheDocument();
  });

  it("tells a vikarie a rastvaktspass booked and withdrawn by its place and time, nobody's name (Rastvakt i vardagen)", async () => {
    const user = userEvent.setup();
    const startsAt = "2026-10-14T08:00:00.000Z";
    const endsAt = "2026-10-14T08:20:00.000Z";
    const when = new Date(startsAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
    const end = new Date(endsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    supabaseState.selectResults.push(
      ok([
        notif({ type: "SUPERVISION_COVER", meta: { areaName: "Skolgården", startsAt, endsAt } }),
        notif({ type: "SUPERVISION_COVER_WITHDRAWN", meta: { areaName: "Matsalen", startsAt, endsAt } }),
      ]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    expect(screen.getByText(`supervisionCover(area=Skolgården|when=${when}|end=${end})`)).toBeInTheDocument();
    expect(screen.getByText(`supervisionCoverWithdrawn(area=Matsalen|when=${when}|end=${end})`)).toBeInTheDocument();
  });

  it("tells a colleague of a request and its closing and the administrator of a yes by time, count and name, and takes each to its page (Vikariefrågan)", async () => {
    const user = userEvent.setup();
    const startsAt = "2026-10-14T08:00:00.000Z";
    const when = new Date(startsAt).toLocaleString();
    supabaseState.selectResults.push(
      ok([
        notif({ type: "COVER_REQUESTED", meta: { requestId: "r-1", startsAt, expiresAt: "2026-10-14T07:30:00.000Z", lessonCount: 2 } }),
        notif({ type: "COVER_REQUEST_CLOSED", meta: { requestId: "r-1", startsAt, lessonCount: 2, reason: "TAKEN" } }),
        notif({ type: "COVER_REQUEST_ACCEPTED", meta: { requestId: "r-1", startsAt, lessonCount: 2, acceptedByName: "Bo Ek" } }),
        notif({ type: "COVER_REQUEST_CLOSED", meta: { requestId: "r-2", startsAt, lessonCount: 1, reason: "UNANSWERED" } }),
        notif({ meta: { subjectName: "Biologi" } }),
      ]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    const requested = screen.getByText(`cover.COVER_REQUESTED(when=${when}|count=2|reason=|name=)`);
    expect(screen.getByText(`cover.COVER_REQUEST_CLOSED(when=${when}|count=2|reason=TAKEN|name=)`)).toBeInTheDocument();
    expect(screen.getByText(`cover.COVER_REQUEST_ACCEPTED(when=${when}|count=2|reason=|name=Bo Ek)`)).toBeInTheDocument();

    await user.click(requested);
    expect(router.push).toHaveBeenLastCalledWith("/teacher/franvaro");
    await user.click(bellButton());
    await user.click(screen.getByText(`cover.COVER_REQUEST_CLOSED(when=${when}|count=2|reason=TAKEN|name=)`));
    expect(router.push).toHaveBeenLastCalledWith("/teacher/franvaro");
    await user.click(bellButton());
    await user.click(screen.getByText(`cover.COVER_REQUEST_ACCEPTED(when=${when}|count=2|reason=|name=Bo Ek)`));
    expect(router.push).toHaveBeenLastCalledWith("/admin/cover");
    // A question that ran out unanswered is said to the administrator who asked: it leads to the board.
    await user.click(bellButton());
    await user.click(screen.getByText(`cover.COVER_REQUEST_CLOSED(when=${when}|count=1|reason=UNANSWERED|name=)`));
    expect(router.push).toHaveBeenLastCalledWith("/admin/cover");
    expect(router.push).toHaveBeenCalledTimes(4);
  });

  it("asks before a notice takes the reader off a page that holds something unsaved, and not for one with nothing to open", async () => {
    const user = userEvent.setup();
    const startsAt = "2026-10-14T08:00:00.000Z";
    const when = new Date(startsAt).toLocaleString();
    supabaseState.selectResults.push(
      ok([
        notif({ type: "COVER_REQUESTED", meta: { requestId: "r-1", startsAt, expiresAt: "2026-10-14T07:30:00.000Z", lessonCount: 2 } }),
        notif({ type: "CRISIS_GUARDIAN_AFTER", meta: { kind: "LOCKDOWN", startedAt: startsAt, endedAt: startsAt } }),
      ]),
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const stop = guardLeaving("Lämna sidan?");
    try {
      renderBell();
      await waitFor(() => expect(argsFor("select")).toHaveLength(1));
      await user.click(bellButton());

      await user.click(screen.getByText(/^crisis\.CRISIS_GUARDIAN_AFTER/));
      expect(confirm).not.toHaveBeenCalled();

      const requested = screen.getByText(`cover.COVER_REQUESTED(when=${when}|count=2|reason=|name=)`);
      await user.click(requested);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(router.push).not.toHaveBeenCalled();

      confirm.mockReturnValue(true);
      // By the keyboard as by the mouse.
      requested.closest<HTMLElement>("[role=menuitem]")!.focus();
      await user.keyboard("{Enter}");
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(router.push.mock.calls).toEqual([["/teacher/franvaro"]]);
    } finally {
      stop();
      confirm.mockRestore();
    }
  });

  it("tells an alarm and its end by mode, kind and time, never a pupil, a group or a place, and takes a teacher to Larm and an administrator to Krisläge", async () => {
    const startedAt = "2027-01-12T09:14:00.000Z";
    const endedAt = "2027-01-12T09:31:00.000Z";
    const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const rows = [
      // The gateway's meta (src/crisis/crisis-notices.ts): ids, kind, mode and times, and nothing about a pupil or a group.
      notif({ type: "CRISIS_ALARM", meta: { alarmId: "a-1", kind: "EVACUATION", mode: "LIVE", startedAt } }),
      notif({ type: "CRISIS_ENDED", meta: { alarmId: "a-1", kind: "EVACUATION", mode: "LIVE", startedAt, endedAt } }),
      notif({ type: "CRISIS_GUARDIAN_AFTER", meta: { kind: "LOCKDOWN", startedAt, endedAt } }),
    ];
    const alarmText = `crisis.CRISIS_ALARM(mode=LIVE|kind=EVACUATION|when=${clock(startedAt)}|end=)`;
    const endedText = `crisis.CRISIS_ENDED(mode=LIVE|kind=EVACUATION|when=${clock(startedAt)}|end=${clock(endedAt)})`;
    // A guardian's sentence is handed the times only: never the kind of alarm, though the notice's meta carries it.
    const guardianText = `crisis.CRISIS_GUARDIAN_AFTER(when=${clock(startedAt)}|end=${clock(endedAt)})`;

    for (const [role, page, teaches] of [
      ["TEACHER", "/teacher/crisis", undefined],
      ["SCHOOL_ADMIN", "/admin/crisis", undefined],
      // Users.teaches: the administrator who teaches is led to the roll call of her own groups.
      ["SCHOOL_ADMIN", "/admin/crisis", false],
      ["SCHOOL_ADMIN", "/teacher/crisis", true],
    ] as const) {
      who.role = role;
      who.teaches = teaches;
      router.push.mockClear();
      supabaseState.selectResults.push(ok(rows));
      const user = userEvent.setup();
      const { view } = renderBell();
      await waitFor(() => expect(argsFor("select").length).toBeGreaterThan(0));
      await user.click(bellButton());

      expect(screen.getByText(alarmText)).toBeInTheDocument();
      expect(screen.getByText(endedText)).toBeInTheDocument();
      expect(screen.getByText(guardianText)).toBeInTheDocument();

      await user.click(screen.getByText(alarmText));
      expect(router.push).toHaveBeenLastCalledWith(page);
      await user.click(bellButton());
      await user.click(screen.getByText(endedText));
      expect(router.push).toHaveBeenLastCalledWith(page);
      // A guardian's is a notice with nothing to open: the menu stays and nobody is sent anywhere.
      await user.click(bellButton());
      await user.click(screen.getByText(guardianText));
      expect(router.push).toHaveBeenCalledTimes(2);
      view.unmount();
      supabaseState.calls.length = 0;
    }
  });

  it("leaves the menu open and goes nowhere on a notice that has no page of its own", async () => {
    // A family's notice of a changed schedule: one who teaches is led to their week.
    who.role = "GUARDIAN";
    const user = userEvent.setup();
    supabaseState.selectResults.push(ok([notif({ meta: { subjectName: "Biologi" } })]));
    renderBell();
    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());
    await user.click(screen.getByText("scheduleChanged(subject=Biologi)"));
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByText("scheduleChanged(subject=Biologi)")).toBeInTheDocument();
  });

  it("tells the week's or month's count of pupils over a limit as numbers and dates, never a name, a figure of minutes or a reason (Frånvarobevakning)", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(
      ok([
        notif({
          type: "ABSENCE_WATCH_DIGEST",
          meta: {
            group: "MENTOR",
            periodStart: "2026-11-02",
            periodEnd: "2026-11-08",
            open: 3,
            crossed: 1,
            studentName: "Alva Elev",
            reason: "Sjuk",
          },
        }),
        notif({
          type: "ABSENCE_WATCH_DIGEST",
          meta: { group: "GUARDIAN", periodStart: "2026-10-05T00:00:00.000Z", periodEnd: "2026-11-01", open: 1, crossed: 1 },
        }),
        notif({ type: "ABSENCE_WATCH_DIGEST", meta: null }),
      ]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    expect(
      screen.getByText("absenceWatchDigest(open=3|crossed=1|from=2026-11-02|to=2026-11-08)"),
    ).toBeInTheDocument();
    // A guardian's counts are their own children; a date-time is cut to its day.
    expect(
      screen.getByText("absenceWatchDigestGuardian(open=1|crossed=1|from=2026-10-05|to=2026-11-01)"),
    ).toBeInTheDocument();
    // A notice with no meta is a sentence of zeros, not a crash and not "undefined".
    expect(screen.getByText("absenceWatchDigest(open=0|crossed=0|from=|to=)")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Alva|Sjuk/);
  });

  it("tells a teacher the number of lessons left open and the limit, and the rektor the week's lessons held and reported, never a subject, a class, a time or a name, and takes each to its page (Rapporteringsgrad)", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(
      ok([
        notif({
          type: "LESSON_REPORT_REMINDER",
          meta: { count: 3, limitDays: 2, subjectName: "Matematik", groupName: "7A", startsAt: "2026-11-02T08:10:00.000Z", teacherName: "Anna Lind" },
        }),
        notif({
          type: "REPORTING_RATE_DIGEST",
          meta: {
            periodStart: "2026-11-02",
            periodEnd: "2026-11-08T00:00:00.000Z",
            held: 120,
            reported: 96,
            teachers: 14,
            teacherName: "Anna Lind",
          },
        }),
        // No meta is a sentence of zeros, not a crash and not "undefined".
        notif({ type: "LESSON_REPORT_REMINDER", meta: null }),
        notif({ type: "REPORTING_RATE_DIGEST", meta: null }),
      ]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    const reminder = screen.getByText("lessonReportReminder(count=3|limitDays=2)");
    const digestText = "reportingRateDigest(from=2026-11-02|to=2026-11-08|held=120|reported=96)";
    expect(screen.getByText(digestText)).toBeInTheDocument();
    expect(screen.getByText("lessonReportReminder(count=0|limitDays=0)")).toBeInTheDocument();
    expect(screen.getByText("reportingRateDigest(from=|to=|held=0|reported=0)")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Matematik|7A|Anna|Lind/);

    await user.click(reminder);
    expect(router.push).toHaveBeenLastCalledWith("/teacher/reporting-rate");
    await user.click(bellButton());
    await user.click(screen.getByText(digestText));
    expect(router.push).toHaveBeenLastCalledWith("/admin/reporting-rate");
  });

  it("tells the guardian that the school asks for a confirmation, and later reminds, by the message's title and never the child, and takes them to the list (Kvittens)", async () => {
    const user = userEvent.setup();
    who.role = "GUARDIAN";
    supabaseState.selectResults.push(
      ok([
        notif({ type: "ACK_REQUESTED", meta: { requestId: "r-1", title: "Utflykten på torsdag", studentName: "Alva Elev" } }),
        notif({ type: "ACK_REMINDER", meta: { requestId: "r-1", title: "Utflykten på torsdag" } }),
        // No meta is a sentence with an empty title, not a crash and not "undefined".
        notif({ type: "ACK_REQUESTED", meta: null }),
      ]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    const request = screen.getByText("ack.ACK_REQUESTED(title=Utflykten på torsdag)");
    expect(screen.getByText("ack.ACK_REMINDER(title=Utflykten på torsdag)")).toBeInTheDocument();
    expect(screen.getByText("ack.ACK_REQUESTED(title=)")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Alva|Elev|undefined/);

    await user.click(request);
    expect(router.push).toHaveBeenLastCalledWith("/guardian/acknowledgements");
    await user.click(bellButton());
    await user.click(screen.getByText("ack.ACK_REMINDER(title=Utflykten på torsdag)"));
    expect(router.push).toHaveBeenLastCalledWith("/guardian/acknowledgements");
  });

  it("asks the guardian to consent to a leave request, reminds once, and tells whoever applied it ended, by the child and the days and never who, and takes them to the page that lists the requests (Ledighetspolicy)", async () => {
    const user = userEvent.setup();
    who.role = "GUARDIAN";
    const meta = { leaveRequestId: "l-1", studentName: "Alva Elev", startDate: "2027-03-01", endDate: "2027-03-05", requestedBy: "Gun Elev" };
    supabaseState.selectResults.push(
      ok([
        notif({ type: "LEAVE_CONSENT_REQUESTED", meta }),
        notif({ type: "LEAVE_CONSENT_REMINDER", meta }),
        notif({ type: "LEAVE_CONSENT_REFUSED", meta }),
        // No meta is a sentence with empty names and dates, not a crash and not "undefined".
        notif({ type: "LEAVE_CONSENT_REQUESTED", meta: null }),
      ]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    const values = "student=Alva Elev|from=2027-03-01|to=2027-03-05";
    const request = screen.getByText(`leaveConsent.LEAVE_CONSENT_REQUESTED(${values})`);
    const reminder = screen.getByText(`leaveConsent.LEAVE_CONSENT_REMINDER(${values})`);
    const refused = screen.getByText(`leaveConsent.LEAVE_CONSENT_REFUSED(${values})`);
    expect(screen.getByText("leaveConsent.LEAVE_CONSENT_REQUESTED(student=|from=|to=)")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Gun|undefined/);

    for (const entry of [request, reminder, refused]) {
      await user.click(entry);
      expect(router.push).toHaveBeenLastCalledWith("/guardian");
      await user.click(bellButton());
    }
  });

  it("says a notice of a type this build does not know as a notice, never an empty line", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(ok([notif({ type: "FROM_A_NEWER_GATEWAY" as BellRow["type"], meta: {} })]));
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    expect(screen.getByText("fallback")).toBeInTheDocument();
  });

  it("tells the class a lesson goes ahead after all, becomes självstudier, and an avbokning's count and days", async () => {
    const user = userEvent.setup();
    const startsAt = "2026-10-14T06:00:00.000Z";
    const when = new Date(startsAt).toLocaleString();
    supabaseState.selectResults.push(
      ok([
        notif({ type: "LESSON_REINSTATED", meta: { subjectName: "Matematik", startsAt } }),
        notif({ type: "LESSON_SUPERVISED_STUDY", meta: { subjectName: "Engelska", startsAt } }),
        notif({
          type: "CANCELLATION_DIGEST",
          meta: { batchId: "b-1", name: "Prao åk 9", lessonCount: 12, startDate: "2026-10-19", endDate: "2026-10-23", reversed: false },
        }),
        notif({
          type: "CANCELLATION_DIGEST",
          meta: { batchId: "b-2", name: "Friluftsdag", lessonCount: 1, startDate: "2026-10-20", endDate: "2026-10-20", reversed: true },
        }),
      ]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    expect(screen.getByText(`lessonReinstated(subject=Matematik|when=${when})`)).toBeInTheDocument();
    expect(screen.getByText(`lessonSupervisedStudy(subject=Engelska|when=${when})`)).toBeInTheDocument();
    expect(
      screen.getByText("cancellationDigest(name=Prao åk 9|count=12|span=2026-10-19 – 2026-10-23)"),
    ).toBeInTheDocument();
    // One day is that day; the reversal says the lessons go ahead.
    expect(
      screen.getByText("cancellationDigestReversed(name=Friluftsdag|count=1|span=2026-10-20)"),
    ).toBeInTheDocument();
  });

  it("renders a null meta as empty interpolation values and shows the created time", async () => {
    const user = userEvent.setup();
    const createdAt = "2026-08-06T09:30:00.000Z";
    supabaseState.selectResults.push(
      ok([notif({ type: "SCHEDULE_CHANGED", meta: null, createdAt })]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    expect(screen.getByText("scheduleChanged(subject=)")).toBeInTheDocument();
    // The timestamp line renders createdAt through the same locale formatter.
    expect(screen.getByText(new Date(createdAt).toLocaleString())).toBeInTheDocument();
  });

  it("highlights unread rows and not read ones", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(
      ok([
        notif({ meta: { subjectName: "Unread" } }),
        notif({ meta: { subjectName: "Read" }, readAt: "2026-08-07T14:00:00.000Z" }),
      ]),
    );
    renderBell();

    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    const unreadRow = screen.getByText("scheduleChanged(subject=Unread)").parentElement!;
    const readRow = screen.getByText("scheduleChanged(subject=Read)").parentElement!;
    expect(unreadRow).toHaveClass("bg-accent/40");
    expect(readRow).not.toHaveClass("bg-accent/40");
    // Not by the tint alone: unread is said, and set in a heavier weight.
    expect(unreadRow).toHaveAccessibleName(/^unreadMarker scheduleChanged\(subject=Unread\)/);
    expect(readRow).not.toHaveAccessibleName(/unreadMarker/);
    expect(screen.getByText("scheduleChanged(subject=Unread)")).toHaveClass("font-medium");
  });

  it("puts every notice within the menu's arrow keys, as a menu item", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(ok([notif({ meta: { subjectName: "Ett" } }), notif({ meta: { subjectName: "Två" } })]));
    renderBell();
    await waitFor(() => expect(argsFor("select")).toHaveLength(1));
    await user.click(bellButton());

    // A paragraph in a Radix menu is skipped by the arrow keys; an item is not.
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent ?? "");
    expect(items.some((text) => text.includes("scheduleChanged(subject=Ett)"))).toBe(true);
    expect(items.some((text) => text.includes("scheduleChanged(subject=Två)"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Mark all read
// ---------------------------------------------------------------------------

describe("NotificationBell mark all read", () => {
  it("updates only unread rows, invalidates, and the badge disappears on refetch", async () => {
    const user = userEvent.setup();
    const rows = [notif(), notif()];
    supabaseState.selectResults.push(
      ok(rows),
      ok(rows.map((row) => ({ ...row, readAt: "2026-08-08T10:00:00.000Z" }))),
    );
    supabaseState.updateResults.push(ok(null));
    const { invalidateSpy } = renderBell();

    await waitFor(() =>
      expect(within(bellButton()).getByText("2")).toBeInTheDocument(),
    );
    await user.click(bellButton());
    await user.click(screen.getByRole("menuitem", { name: "markAllRead" }));

    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["notifications"] }),
    );
    // The write stamps now() onto readAt and filters to unread rows only.
    expect(argsFor("update")).toEqual([
      [
        {
          readAt: expect.stringMatching(
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
          ),
        },
      ],
    ]);
    expect(argsFor("is")).toEqual([["readAt", null]]);
    // The read and the write both name the recipient: two reads, one write.
    expect(argsFor("eq")).toEqual([["userId", "me-1"], ["userId", "me-1"], ["userId", "me-1"]]);

    await waitFor(() => {
      expect(within(bellButton()).queryByText("2")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("menuitem", { name: "markAllRead" }),
      ).not.toBeInTheDocument();
    });
    expect(argsFor("select")).toHaveLength(2);
  });

  it("keeps the badge and does not refetch when the update fails", async () => {
    const user = userEvent.setup();
    supabaseState.selectResults.push(ok([notif()]));
    supabaseState.updateResults.push(dbError("permission denied"));
    const { invalidateSpy } = renderBell();

    await waitFor(() =>
      expect(within(bellButton()).getByText("1")).toBeInTheDocument(),
    );
    await user.click(bellButton());
    await user.click(screen.getByRole("menuitem", { name: "markAllRead" }));

    await waitFor(() => expect(argsFor("update")).toHaveLength(1));
    // Let the rejected mutation settle before asserting nothing was refreshed.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(argsFor("select")).toHaveLength(1);
    expect(within(bellButton()).getByText("1")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

describe("NotificationBell polling", () => {
  it("refetches every 60 seconds and updates the badge", async () => {
    vi.useFakeTimers();
    try {
      supabaseState.selectResults.push(ok([notif()]));
      renderBell();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(argsFor("select")).toHaveLength(1);
      expect(within(bellButton()).getByText("1")).toBeInTheDocument();

      supabaseState.selectResults.push(ok([notif(), notif()]));
      // Overshoot the interval by 1ms: react-query notifies observers via a
      // 0-delay timeout scheduled exactly at the 60s mark, which sinon's fake
      // clock only fires once the clock moves past it.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_001);
      });
      expect(argsFor("select")).toHaveLength(2);
      expect(within(bellButton()).getByText("2")).toBeInTheDocument();

      // Nothing in between: the next poll is a full minute away.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(argsFor("select")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
