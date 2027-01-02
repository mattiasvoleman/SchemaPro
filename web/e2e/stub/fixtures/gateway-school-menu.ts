import type { SchoolMenu, SchoolMenuSaved } from "../../../lib/school-menu";
import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";

/**
 * The school's menu as the gateway answers it (src/school-menu/): everybody signed in at the school reads it, an administrator writes
 * it. The stub's school has written none, so the schedules of the other pages are drawn as they are without one.
 */
function signedIn<T>(context: GatewayContext, answer: T): T | Reply {
  return context.person ? answer : new Reply(401, { message: "Not authenticated." });
}

export const schoolMenuRoutes: GatewayRoute[] = [
  route("GET", "/api/v1/menu", (context): SchoolMenu | Reply => signedIn(context, { days: [] })),
  route("PUT", "/api/v1/menu", (context): SchoolMenuSaved | Reply => {
    if (context.person && context.person.persona !== "admin") return new Reply(403, { message: "Forbidden." });
    return signedIn(context, { changed: [] });
  }),
];
