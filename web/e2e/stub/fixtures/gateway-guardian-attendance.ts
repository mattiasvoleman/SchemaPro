import type { AttendanceDay, ChildAttendance, GuardianAttendanceSettings } from "../../../lib/guardian-attendance";
import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";
import { addDays, TODAY, YEAR_NAME, YEAR_START } from "./calendar";
import { GUARDIAN_LINKS } from "./world";

/**
 * The child's attendance as the gateway answers it (src/guardian-attendance/):
 * the guardian's read of one linked child, and the school's switch.
 *
 * The school of the stub shows it. One month with every mark and both covers,
 * so each badge is on screen at once, and a month with no sum because too
 * little of it is reported. The switch reads as on, last changed by a date, with
 * three lessons of the last week unreported, so the card's sentences are drawn.
 */

const day = (date: string): AttendanceDay => ({
  date,
  sums: { excusedMinutes: 80, unexcusedMinutes: 45, lateCount: 1 },
  lessons: [
    { start: "08:10", end: "08:55", subject: "Matematik", mark: "ABSENT", cover: null },
    { start: "09:05", end: "09:45", subject: "Svenska", mark: "EXCUSED", cover: "REPORTED" },
    { start: "10:00", end: "10:40", subject: "Engelska", mark: "EXCUSED", cover: "LEAVE" },
    { start: "11:00", end: "11:40", subject: "Bild", mark: "LATE", cover: null },
    { start: "12:30", end: "13:10", subject: "Idrott och hälsa", mark: "NOT_REPORTED", cover: null },
  ],
});

function childAttendance(context: GatewayContext): ChildAttendance | Reply {
  if (!context.person) return new Reply(401, { message: "Not authenticated." });
  if (context.person.persona !== "guardian") return new Reply(403, { message: "Forbidden." });
  const studentId = context.query.get("studentId");
  if (!GUARDIAN_LINKS.some((link) => link.guardianId === context.person!.userId && link.studentId === studentId)) {
    return new Reply(404, { message: "Eleven finns inte.", code: "STUDENT_NOT_FOUND" });
  }
  const earlier = addDays(TODAY, -35);
  return {
    state: "SHARED",
    today: TODAY,
    from: YEAR_START,
    to: TODAY,
    yearName: YEAR_NAME,
    cutByRetention: false,
    months: [
      {
        month: TODAY.slice(0, 7),
        lessons: 92,
        unreported: 14,
        sums: { excusedMinutes: 80, unexcusedMinutes: 45, lateCount: 1 },
        days: [day(addDays(TODAY, -1))],
      },
      {
        month: earlier.slice(0, 7),
        lessons: 4,
        unreported: 2,
        sums: null,
        days: [
          {
            date: earlier,
            sums: null,
            lessons: [{ start: "08:10", end: "08:55", subject: "Musik", mark: "NOT_REPORTED", cover: null }],
          },
        ],
      },
    ],
  };
}

const SETTINGS: GuardianAttendanceSettings = {
  shares: true,
  updatedAt: `${addDays(TODAY, -14)}T08:00:00.000Z`,
  lastWeek: { from: addDays(TODAY, -7), to: addDays(TODAY, -1), unreportedLessons: 3 },
};

function settings(context: GatewayContext): GuardianAttendanceSettings | Reply {
  if (!context.person) return new Reply(401, { message: "Not authenticated." });
  if (context.person.persona !== "admin") return new Reply(403, { message: "Forbidden." });
  return SETTINGS;
}

export const guardianAttendanceRoutes: GatewayRoute[] = [
  route("GET", "/api/v1/family/attendance", childAttendance),
  route("GET", "/api/v1/guardian-attendance/settings", settings),
  // Saved nowhere: the next read is the fixture's again, as for every switch of the stub.
  route("PUT", "/api/v1/guardian-attendance/settings", (context): GuardianAttendanceSettings | Reply => {
    const current = settings(context);
    if (current instanceof Reply) return current;
    return { ...current, shares: (context.body as { shares: boolean }).shares, updatedAt: new Date().toISOString() };
  }),
];
