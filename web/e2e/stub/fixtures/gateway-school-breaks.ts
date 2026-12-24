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

export const schoolBreakRoutes: GatewayRoute[] = [route("POST", "/api/v1/school-breaks/calendar", calendar)];
