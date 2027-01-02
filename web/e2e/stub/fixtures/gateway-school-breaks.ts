import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";

/**
 * Skolans kalender as the gateway answers it (POST /api/v1/school-breaks/calendar, src/resources/school-breaks.service.ts applyCalendar): the dialog asks what the ticked rows would take out of the
 * published calendar before it writes (`dryRun`), and the stub school has nothing published that a lov would take: no row is created, none changed, no lesson removed. The write is the dialog's own
 * test's (components/schedule/school-calendar-dialog.test.tsx); A11y-1's crawl is what opens the dialog and asks.
 */
function calendar(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  if (context.person.persona !== "admin") return new Reply(403, { message: "Forbidden resource" });
  const body = (context.body ?? {}) as { dryRun?: boolean };
  return { dryRun: body.dryRun !== false, created: 0, updated: 0, unchanged: 0, removedCalendarLessons: 0, items: [] };
}

/**
 * What a removal or a save by hand would do (POST /api/v1/school-breaks/preview). Lessons to put back and people to tell, so that the delete dialog the crawl
 * opens is tried with both of its choices in it.
 */
function preview(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  if (context.person.persona !== "admin") return new Reply(403, { message: "Forbidden resource" });
  return { removedCalendarLessons: 0, restoredLessons: 24, restoredCancelled: 0, notRestored: [], notified: 31, notificationsFailed: false };
}

export const schoolBreakRoutes: GatewayRoute[] = [
  route("POST", "/api/v1/school-breaks/calendar", calendar),
  route("POST", "/api/v1/school-breaks/preview", preview),
];
