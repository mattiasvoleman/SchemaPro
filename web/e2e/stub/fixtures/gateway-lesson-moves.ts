import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";
import { STUDENT_LIST } from "./world";

/**
 * Elevens lektion för dagen as the gateway answers it (src/lesson-moves/): the
 * register asks which pupils were moved to or from the lesson it opens, and in
 * this world nobody was. The candidates and the move itself are the lazy
 * dialog's, opened by a click; their wiring has its own component test
 * (components/lesson-moves/lesson-moves.test.tsx). The pupils the dialog offers
 * are read when it opens (A11y-1's crawl opens it): the lesson's class, none of
 * them moved here.
 */
function moves(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  if (context.person.persona !== "teacher" && context.person.persona !== "admin") return new Reply(403, { message: "Forbidden resource" });
  return { departures: [], arrivals: [] };
}

function pupils(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  if (context.person.persona !== "teacher" && context.person.persona !== "admin") return new Reply(403, { message: "Forbidden resource" });
  return { students: STUDENT_LIST.slice(0, 4).map((pupil) => ({ id: pupil.id, firstName: pupil.firstName, lastName: pupil.lastName, arrived: false })) };
}

export const lessonMoveRoutes: GatewayRoute[] = [
  route("GET", "/api/v1/lesson-moves/lessons/:id", moves),
  route("GET", "/api/v1/lesson-moves/lessons/:id/pupils", pupils),
];
