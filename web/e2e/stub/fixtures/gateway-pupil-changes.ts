import type { PupilChange } from "../../../lib/pupil-change-queries";
import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";

/**
 * A class change and a last day have a date (src/pupil-changes): what waits for
 * a pupil, which /admin/people reads when a pupil is opened, and how many wait
 * to start in each class, which /admin/groups asks before a class is deleted.
 * Nobody in the stub's school has one planned.
 */

const adminsOnly = (context: GatewayContext) =>
  !context.person
    ? new Reply(401, { message: "Not authenticated." })
    : context.person.persona === "admin"
      ? null
      : new Reply(403, { message: "Forbidden." });

export const pupilChangeRoutes: GatewayRoute[] = [
  route("GET", "/api/v1/users/:id/changes", (context): PupilChange[] | Reply => adminsOnly(context) ?? []),

  route("GET", "/api/v1/pupil-changes/arrivals", (context): { byClass: Record<string, number> } | Reply =>
    adminsOnly(context) ?? { byClass: {} },
  ),
];
