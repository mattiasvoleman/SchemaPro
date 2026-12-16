import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";

/**
 * Skyddad identitet of one person as the gateway answers it (src/users/person-protections): the opened person's marks, and who made them. The fixture school has no
 * protected person, so every one reads as not marked (the section says so, and offers the mark to the administrator who may make it). A person's page opens it with the
 * person (components/people/protected-identity.tsx), and A11y-1's crawl is what opens one.
 */
function protection(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  if (context.person.persona !== "admin") return new Reply(403, { message: "Forbidden resource" });
  return { userId: context.params["id"], sources: [], linked: false, events: [] };
}

/** Who is marked, in the school (the pages that draw a mark beside a name read it once): nobody. */
function marked(context: GatewayContext): unknown {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  return [];
}

export const personProtectionRoutes: GatewayRoute[] = [
  route("GET", "/api/v1/person-protections", marked),
  route("GET", "/api/v1/person-protections/:id", protection),
];
