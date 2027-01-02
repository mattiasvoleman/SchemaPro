"use client";

import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";

interface OpenOnDate {
  lessons: number;
  passes: number;
}

/** GET /api/v1/today: counts that name nobody. A part that could not be read is null. */
export interface TodayView {
  date: string;
  cover: { today: OpenOnDate; next: (OpenOnDate & { date: string }) | null } | null;
  /** Lessons of today that have ended without a saved register. */
  attendance: number | null;
  /** Pupils with an absence reported for today. */
  absences?: number | null;
  /** consent: waiting for a guardian, so nobody can decide them yet. */
  leave: { admin: number; mentor: number; consent?: number } | null;
  bookings: { rooms: number; resources: number } | null;
  /** Left out for a profile that does not invite. */
  invitations?: { staff: number; guardians: number; students: number } | null;
}

/** One count of a row, and the page where it is acted on. */
interface Figure {
  key: string;
  text: string;
  href: string;
}

/** A row of the list; no figures is a part that could not be read. */
interface Row {
  key: string;
  label: string;
  figures: Figure[] | null;
}

/**
 * *I dag*: what waits in the school, one row each. A row with nothing is left out while another has something; a part
 * that could not be read is "—", never 0. Lessons and passes keep today and the next day with lessons as two figures, each
 * with a link to the board for that date, and never a sum.
 */
export function TodayBlock() {
  const t = useTranslations("dashboard");
  const locale = useLocale();
  // The figures grow old by themselves (a decision taken on another page, a tab left open past midnight), so they are asked again each
  // time the page is shown and each time the tab comes back.
  const today = useQuery({ queryKey: ["dashboard", "today"], queryFn: () => api.get<TodayView>("/api/v1/today"), staleTime: 0, refetchOnWindowFocus: true });

  const dayLabel = (date: string) =>
    new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

  const rowsOf = (view: TodayView): Row[] => {
    const rows: Row[] = [];

    const onBoard = (key: keyof OpenOnDate, label: string) => {
      const { today: now, next } = view.cover!;
      if (now[key] === 0 && !next?.[key]) return;
      const figures: Figure[] = [{ key: "today", text: t("todayOnToday", { count: now[key] }), href: `/admin/cover?date=${view.date}` }];
      if (next) figures.push({ key: "next", text: t("todayOnDay", { day: dayLabel(next.date), count: next[key] }), href: `/admin/cover?date=${next.date}` });
      rows.push({ key, label, figures });
    };
    if (view.cover === null) rows.push({ key: "lessons", label: t("todayLessons"), figures: null });
    else {
      onBoard("lessons", t("todayLessons"));
      onBoard("passes", t("todayPasses"));
    }

    /** A row of counts on one page: the counts that are not 0, and no row when all are. */
    const onPage = (key: string, label: string, href: string, counts: Array<[string, number]> | null) => {
      if (counts === null) rows.push({ key, label, figures: null });
      else {
        const figures = counts.filter(([, count]) => count > 0).map(([message, count]) => ({ key: message, text: t(message, { count }), href }));
        if (figures.length > 0) rows.push({ key, label, figures });
      }
    };
    onPage("attendance", t("todayAttendance"), `/admin/lessons?date=${view.date}&filter=unreported`, view.attendance == null ? null : [["todayOnToday", view.attendance]]);
    // Left out by a gateway older than the figure.
    if (view.absences !== undefined) onPage("absences", t("todayAbsences"), "/admin/absence-reports", view.absences === null ? null : [["todayPupils", view.absences]]);
    onPage("leave", t("todayLeave"), "/admin/leave", view.leave && [["todayLeaveAdmin", view.leave.admin], ["todayLeaveMentor", view.leave.mentor], ["todayLeaveConsent", view.leave.consent ?? 0]]);
    onPage("bookings", t("todayBookings"), "/admin/room-bookings", view.bookings && [["todayRooms", view.bookings.rooms], ["todayResources", view.bookings.resources]]);
    if (view.invitations !== undefined) {
      onPage(
        "invitations",
        t("todayInvitations"),
        "/admin/people",
        view.invitations && [["todayStaff", view.invitations.staff], ["todayGuardians", view.invitations.guardians], ["todayStudents", view.invitations.students]],
      );
    }
    return rows;
  };

  const rows = today.data ? rowsOf(today.data) : null;

  return (
    <section aria-labelledby="dashboard-today" className="space-y-3">
      <h2 id="dashboard-today" className="text-base font-semibold">
        {t("todayTitle")}
      </h2>
      {today.isError ? (
        <LoadError variant="inline" title={t("todayFailed")} hint={t("todayFailedHint")} />
      ) : rows === null ? (
        // About as high as a usual list, so that what is below moves little when the figures arrive.
        <Skeleton className="h-32 w-full" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("todayNothing")}</p>
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {rows.map((row) => (
            <li key={row.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
              <span className="min-w-0 flex-1 text-sm font-medium">{row.label}</span>
              {row.figures === null ? (
                <span className="text-sm text-muted-foreground">
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">{t("todayUnknown")}</span>
                </span>
              ) : (
                <span className="flex flex-wrap gap-x-4">
                  {row.figures.map((figure) => (
                    <Link
                      key={figure.key}
                      href={figure.href}
                      // The row's label with the figure: a list of the page's links says what each one counts.
                      aria-label={`${row.label}: ${figure.text}`}
                      className="inline-flex min-h-6 items-center rounded-sm text-sm tabular-nums underline underline-offset-4 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    >
                      {figure.text}
                    </Link>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
