import type { SchoolContact } from "../../../lib/school-contact";
import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";

/** The school's telephone and e-mail as the gateway answers them (src/school-contact/): everybody signed in at the school reads them, an administrator writes them. */
const CONTACT: SchoolContact = { absencePhone: "010-123 45 67", phone: "010-123 45 00", email: "skolan@example.com" };

function contact(context: GatewayContext): SchoolContact | Reply {
  return context.person ? CONTACT : new Reply(401, { message: "Not authenticated." });
}

export const schoolContactRoutes: GatewayRoute[] = [
  route("GET", "/api/v1/school-contact", contact),
  // Saved nowhere: the next read is the fixture's again, as for every switch of the stub.
  route("PUT", "/api/v1/school-contact", (context): SchoolContact | Reply => {
    const current = contact(context);
    if (current instanceof Reply) return current;
    if (context.person!.persona !== "admin") return new Reply(403, { message: "Forbidden." });
    return { ...current, ...(context.body as Partial<SchoolContact>) };
  }),
];
