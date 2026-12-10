import { Reply, route, type GatewayRoute } from "../gateway-routes";
import { plannedClassPupils, plannedCoverage, teachingTimeCard } from "./timplan-coverage";
import { placedInYear, placedOf, placementsStored, SHARED_PLACEMENTS_SCENARIO, SHARED_POST_SHARES } from "./timplan-placements";
import { BLOCK, blockPlacementsOf, blockPlacementsStored, blockWeekRead, blockWeekWrite, isBlockWeekScenario } from "./timplan-block-placements";
import { boardOfYear, latestOfYear, writeInOf, writePlacements } from "./timplan-board";
import { NATIONAL_TIMPLANS } from "./timplan-national";
import { CHECKS, CREDITS, PLAN_LIST, PLANS, YEAR_TIMPLANS } from "./timplan-plans";
import { GUARDIAN_LINKS, NEXT_YEAR, REQUIREMENTS, YEAR } from "./world";

/**
 * The timplan area: the national timplan, the school's lokala timplaner and
 * what each läsår attaches, Täckning's planned layer, tillgodoräknad tid and
 * the pupil's "Undervisningstid" card. The data is in timplan-*.ts.
 *
 * Täckning's other three tabs (layer=scheduled and layer=delivered here, and
 * GET /timplan-stages) are read only when a tab is chosen, which no suite
 * does; they answer 404 rather than an invented document.
 */

const KNOWN_YEARS = new Set([YEAR.id, NEXT_YEAR.id]);
const notFound = (what: string) => new Reply(404, { message: `${what} finns inte.` });

export const timplanRoutes: GatewayRoute[] = [
  route("GET", "/api/v1/national-timplans", () => NATIONAL_TIMPLANS),

  route("GET", "/api/v1/local-timplans", () => PLAN_LIST),
  route("GET", "/api/v1/local-timplans/:id", ({ params }) => PLANS.find((plan) => plan.id === params.id) ?? notFound("Timplanen")),
  route("GET", "/api/v1/local-timplans/:id/check", ({ params }) => CHECKS[params.id!] ?? notFound("Timplanen")),

  route("GET", "/api/v1/academic-years/:id/timplans", ({ params }) => YEAR_TIMPLANS[params.id!] ?? notFound("Läsåret")),

  route("GET", "/api/v1/timplan-coverage", ({ query }) => {
    const yearId = query.get("academicYearId") ?? "";
    if (!KNOWN_YEARS.has(yearId)) return notFound("Läsåret");
    const layer = query.get("layer") ?? "planned";
    if (layer === "planned") return plannedCoverage(yearId);
    return new Reply(404, undefined, { miss: true });
  }),

  // "Visa alla elever": one class's pupils on the planned layer. An admin's
  // read; the gateway refuses every other role the route.
  route("GET", "/api/v1/timplan-coverage/planned/pupils", ({ person, query }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    const yearId = query.get("academicYearId") ?? "";
    if (!KNOWN_YEARS.has(yearId)) return notFound("Läsåret");
    return plannedClassPupils(yearId, query.get("studentGroupId") ?? "") ?? notFound("Klassen");
  }),

  // Delade lektioner: the world shares no post, so every year answers none
  // (an admin's read; the gateway refuses any other role the route), except in
  // the scenario that shares one (timplan-placements.ts).
  route("GET", "/api/v1/teaching-requirements/shares", ({ person, query, scenario }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    if (!KNOWN_YEARS.has(query.get("academicYearId") ?? "")) return new Reply(400, { message: "academicYearId" });
    return scenario === SHARED_PLACEMENTS_SCENARIO && query.get("academicYearId") === YEAR.id ? SHARED_POST_SHARES : [];
  }),

  // Förlagda poster: the world places no lesson on a post, so every year answers
  // none (an admin's read, as the shares above), except in the same scenario.
  route("GET", "/api/v1/teaching-requirements/placements", ({ person, query, scenario }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    if (!KNOWN_YEARS.has(query.get("academicYearId") ?? "")) return new Reply(400, { message: "academicYearId" });
    return query.get("academicYearId") === YEAR.id ? placedInYear(scenario) : [];
  }),

  // Förlägg i veckan: the year's rows with a verdict each, every post counted, and what the rows are held against.
  // Declared with the literal `placements` route, which the `:id` routes below do not swallow (matchGateway: a
  // literal segment beats a `:param` one).
  route("GET", "/api/v1/teaching-requirements/placements/board", ({ person, query, scenario }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    const yearId = query.get("academicYearId") ?? "";
    if (!KNOWN_YEARS.has(yearId)) return notFound("Läsåret");
    return boardOfYear(yearId, scenario);
  }),

  // Förlägg i veckan, "Visa senaste schemat": the lessons the last Generera laid, read when the school asks (timplan-board.ts latestOfYear).
  route("GET", "/api/v1/teaching-requirements/placements/latest", ({ person, query }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    const yearId = query.get("academicYearId") ?? "";
    if (!KNOWN_YEARS.has(yearId)) return notFound("Läsåret");
    return latestOfYear(yearId);
  }),

  // Skriv in förläggningarna (E4b): what a write would do, and the write. The stub keeps nothing, so the write answers what it would have written.
  route("GET", "/api/v1/placement-write-in", ({ person, query, scenario }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    return query.get("academicYearId") === YEAR.id ? writeInOf(scenario, true) : notFound("Läsåret");
  }),
  route("POST", "/api/v1/placement-write-in", ({ person, body, scenario }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    return (body as { academicYearId?: string } | null)?.academicYearId === YEAR.id ? writeInOf(scenario, false) : new Reply(400, { message: "academicYearId" });
  }),

  // One post's rows and their verdicts (the dialog Förlägg opens on), and the
  // write that replaces them: stored as sent, every verdict holding. The
  // stub keeps nothing between requests, as it keeps no other write.
  route("GET", "/api/v1/teaching-requirements/:id/placements", ({ person, params, scenario }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    if (!REQUIREMENTS.some((row) => row.id === params.id)) return notFound("Posten");
    return placedOf(params.id!, scenario);
  }),
  route("PUT", "/api/v1/teaching-requirements/:id/placements", ({ person, params, body, scenario }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    if (!REQUIREMENTS.some((row) => row.id === params.id)) return notFound("Posten");
    // Förlägg i veckan skriver: a scenario that starts with placement-write remembers its writes (timplan-board.ts).
    if (scenario?.startsWith("placement-write")) return writePlacements(params.id!, body, scenario);
    return placementsStored(params.id!, body);
  }),

  // Förlägg blocket: one parallel block's lessons with a verdict for each lesson and post, and the write that replaces them
  // (timplan-block-placements.ts). The world has one block.
  route("GET", "/api/v1/teaching-blocks/:id/placements", ({ person, params, scenario }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    if (params.id !== BLOCK.id) return notFound("Blocket");
    // Förlägg i veckan, blocken: a scenario that starts with placement-block-week remembers its writes (timplan-block-placements.ts).
    return isBlockWeekScenario(scenario) ? blockWeekRead(scenario) : blockPlacementsOf(scenario);
  }),
  route("PUT", "/api/v1/teaching-blocks/:id/placements", ({ person, params, body, scenario }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role !== "SCHOOL_ADMIN") return new Reply(403, { message: "Åtkomst nekad." });
    if (params.id !== BLOCK.id) return notFound("Blocket");
    if (isBlockWeekScenario(scenario)) return blockWeekWrite(body, scenario);
    const stored = blockPlacementsStored(body, scenario);
    return stored.status === 200 ? stored.body : new Reply(stored.status, stored.body);
  }),

  route("GET", "/api/v1/timplan-credits", ({ query }) =>
    CREDITS.filter((credit) => credit.academicYearId === query.get("academicYearId")),
  ),

  // The gateway answers a pupil with their own statement whatever is asked,
  // a guardian with a child of theirs, and refuses a teacher the route.
  route("GET", "/api/v1/timplan-stages/card", ({ person, query }) => {
    if (!person) return new Reply(401, { message: "Inte inloggad." });
    if (person.role === "TEACHER") return new Reply(403, { message: "Åtkomst nekad." });
    const studentId = person.role === "STUDENT" ? person.userId : (query.get("studentId") ?? "");
    if (
      person.role === "GUARDIAN" &&
      !GUARDIAN_LINKS.some((link) => link.guardianId === person.userId && link.studentId === studentId)
    ) {
      return { statement: null };
    }
    return teachingTimeCard(studentId);
  }),
];
