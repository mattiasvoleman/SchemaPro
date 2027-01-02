/**
 * Roller i skolan, the web's copy: which administrator writes which area, and
 * which admin page belongs to which area.
 *
 * The matrix is the gateway's src/auth/admin-areas.ts and the database's
 * app.admin_profile_writes() (migration 20261110090000). This copy exists
 * because the web cannot import either; src/auth/admin-areas.spec.ts imports
 * it and fails when it differs from the gateway's. Keep it free of imports,
 * so that test can.
 *
 * The menu and the /admin guard read it. Neither is what refuses a write: the
 * gateway and the database do that. They spare a person pages whose every
 * button would answer 403.
 *
 * Läsbehörighet adds the läsare (LASARE), who writes no area and decides
 * nothing. It would have no page left, so it opens every page it may read
 * read-only instead (readOnlyPages): a notice names the area and who changes
 * it, and the page's write controls are hidden by a style rule the (app)
 * layout writes (components/admin/area-refusal.tsx readOnlyStyle).
 */

export type AdminArea =
  | "PLANERING"
  | "SCHEMALAGGNING"
  | "PUBLICERING"
  | "DRIFT"
  | "PERSONAL"
  | "INTEGRATIONER";

export type AdminProfile = "FULL" | "REKTOR" | "SCHEMALAGGARE" | "EXPEDITION" | "LASARE";

export const ADMIN_AREAS: readonly AdminArea[] = [
  "PLANERING",
  "SCHEMALAGGNING",
  "PUBLICERING",
  "DRIFT",
  "PERSONAL",
  "INTEGRATIONER",
];

export const ADMIN_PROFILES: readonly AdminProfile[] = ["FULL", "REKTOR", "SCHEMALAGGARE", "EXPEDITION", "LASARE"];

export const PROFILE_WRITES: Readonly<Record<AdminProfile, readonly AdminArea[]>> = {
  FULL: ["PLANERING", "SCHEMALAGGNING", "PUBLICERING", "DRIFT", "PERSONAL", "INTEGRATIONER"],
  REKTOR: ["PLANERING", "SCHEMALAGGNING", "PUBLICERING", "DRIFT", "PERSONAL", "INTEGRATIONER"],
  SCHEMALAGGARE: ["PLANERING", "SCHEMALAGGNING", "PUBLICERING", "DRIFT"],
  EXPEDITION: ["DRIFT", "PERSONAL"],
  LASARE: [],
};

export const PROFILE_DECIDES: Readonly<Record<AdminProfile, boolean>> = {
  FULL: true,
  REKTOR: true,
  SCHEMALAGGARE: false,
  EXPEDITION: false,
  LASARE: false,
};

/** The profiles HR-läs is given to; rektor and full read tjänst % anyway. */
export const HR_READ_PROFILES: readonly AdminProfile[] = ["SCHEMALAGGARE", "EXPEDITION", "LASARE"];

/**
 * The profiles that open a page whose area they do not write read-only, in
 * place of the page that says why: the läsare, which writes nothing and would
 * otherwise have no page left. The narrower profiles keep the closed pages
 * Roller i skolan gave them. A decision page stays closed to every profile
 * that does not decide: /admin/dataskydd holds the läslogg, which only the
 * deciders read.
 */
export const READS_EVERY_PAGE: readonly AdminProfile[] = ["LASARE"];

/** Who changes an area, in the order a sentence names them: rektor first. */
export const WRITER_ORDER: readonly AdminProfile[] = ["REKTOR", "FULL", "SCHEMALAGGARE", "EXPEDITION", "LASARE"];

export function profileWrites(profile: AdminProfile | null | undefined, area: AdminArea): boolean {
  return profile != null && PROFILE_WRITES[profile].includes(area);
}

export function profileDecides(profile: AdminProfile | null | undefined): boolean {
  return profile != null && PROFILE_DECIDES[profile];
}

export function profileReadsHr(profile: AdminProfile | null | undefined, hrRead: boolean | null | undefined): boolean {
  return profileDecides(profile) || (profile != null && hrRead === true);
}

/** What an admin page needs: an area, the decisions, or nothing (every administrator). */
export type PageGate = AdminArea | "DECIDES" | null;

/**
 * Each admin page's gate, by its path under /admin. A page reads what every
 * administrator reads, so the gate is the area its buttons write. A path
 * not listed here (a new page) is shown to every administrator, and its
 * writes are still the gateway's to refuse.
 */
export const PAGE_GATES: Readonly<Record<string, PageGate>> = {
  "/admin": null,
  // Sök reads and writes nothing: every administrator, and a hit links only to the pages the profile opens.
  "/admin/search": null,
  "/admin/setup": "PLANERING",
  // Vad kom in: counts the school's base data and writes nothing, so every administrator opens it, the läsare and the profiles
  // that write no Planering included; each gap is a link to the page that owns it, and that page has its own gate.
  "/admin/intake": null,
  "/admin/years": "PLANERING",
  "/admin/subjects": "PLANERING",
  "/admin/rooms": "PLANERING",
  "/admin/groups": "PLANERING",
  // Two areas' buttons: the register (personal) and the staff's arbetstid,
  // behörigheter and uppdrag (planering). Open to every administrator, and
  // each control offered to the profile that writes it.
  "/admin/people": null,
  "/admin/timplan": "PLANERING",
  // Klasslärarens schema: the appointments and the open hours are Schemaläggning's, the option and
  // the publishing of a class's drafts Publicering's. Open to every administrator, and each control
  // offered to the profile that writes its area, as on /admin/people.
  "/admin/class-teachers": null,
  "/admin/requirements": "PLANERING",
  "/admin/staffing": "PLANERING",
  "/admin/constraints": "PLANERING",
  "/admin/breaks": "PLANERING",
  "/admin/frame-times": "PLANERING",
  "/admin/rasts": "PLANERING",
  // Rastvaktsschema: the areas and the passes, planering's as the uppdrag are.
  "/admin/supervision": "PLANERING",
  "/admin/lunch-servings": "PLANERING",
  // Resurser: the kinds and the resources are written by Planering, as the lokaler are; the läsare reads both.
  "/admin/resources": "PLANERING",
  "/admin/generate": "SCHEMALAGGNING",
  "/admin/timetable": "SCHEMALAGGNING",
  // Förlägg i veckan: everyone who may read opens it. Laying, moving and removing a förläggning is Planering's, so the
  // controls carry data-writes="PLANERING" and are hidden from the profiles that do not write it, and the läsare gets
  // Läsbehörighetens notice naming the area (NOTICE_AREAS). The expedition and the läsare see the week and open its cards.
  "/admin/placements": null,
  "/admin/gaps": "SCHEMALAGGNING",
  // Schema som fil: the export only reads, the import writes the grundschema and the posts it implies.
  "/admin/schedule-exchange": "SCHEMALAGGNING",
  "/admin/publishing": "PUBLICERING",
  // Schemavisaren: its settings are PublicationSettings, its codes PublicTimetableLinks and its
  // hidden schedules PublicTimetableHidden and TeacherPublicLabels — all Publicering's.
  "/admin/schemavisaren": "PUBLICERING",
  // Kalenderprenumeration's switches are PublicationSettings, Publicering's.
  "/admin/calendar-feeds": "PUBLICERING",
  // Skolans dag: reads only. The one write, what a teacher has of it, is a decision the card asks of the
  // profile itself (profileDecides), so no area gates the page and the läsare opens it like any other.
  "/admin/school-day": null,
  // Analys och planering: reads only. The skoldelar and the rates are decisions the card asks of the profile
  // itself (profileDecides), and what each tab shows is what the gateway gives that profile, so no area gates the page.
  "/admin/analysis": null,
  "/admin/lessons": "DRIFT",
  "/admin/teacher-absence": "DRIFT",
  "/admin/cover": "DRIFT",
  // Krisläge: starting, ending and marking an alarm are Drift's (and the school chooses which of
  // the profiles that write Drift may start one); the settings on the page are a decision, which
  // the page asks of the profile itself (lib/crisis-view.ts mayAct, the settings tab).
  "/admin/crisis": "DRIFT",
  "/admin/cancellations": "DRIFT",
  // Schemabrytande aktivitet: an avbokning it owns, so Drift's as that is.
  "/admin/activities": "DRIFT",
  // Provplanering: an exam becomes an activity, so Drift's as that is. The settings, the skrivsalar,
  // the exams and the planner are one page; the planner is off until the school turns it on.
  "/admin/activities/exams": "DRIFT",
  "/admin/leave": "DRIFT",
  "/admin/absence-reports": "DRIFT",
  "/admin/room-bookings": "DRIFT",
  // Externa bokningar: registering and cancelling a series are Drift's, as the lokalbokningar its days stand among; the läsare reads.
  "/admin/external-bookings": "DRIFT",
  // Utnyttjande: reads only, and names no person, so no area gates it and every administrator opens it whole.
  "/admin/utilisation": null,
  "/admin/reports": "DRIFT",
  // Frånvarobevakning: the switch and the limits are Drift's, as the attendance they count.
  "/admin/absence-watch": "DRIFT",
  // Rapporteringsgrad: the two switches and the limit are Drift's, as the attendance whose registers it counts.
  "/admin/reporting-rate": "DRIFT",
  // Kvittens: the switch and the reminder are Drift's, as the notices they send to guardians; a request is written by Drift too.
  "/admin/acknowledgements": "DRIFT",
  // Måltidskollen: the cut-off, the kitchen's address and the letter's switch are Drift's, as the attendance the counts
  // rest on; the counts themselves are read by every administrator.
  "/admin/meals": "DRIFT",
  // Checklistor: the templates, the ticks and the consent lists are written by Drift, as the pupils' day they record; the läsare reads them and writes none.
  "/admin/checklists": "DRIFT",
  // Lektionslogg: the klassbok reads for everyone; removing a log is drift's.
  "/admin/klassbok": "DRIFT",
  // Kommande: reads for everyone, a task is drift's to write, as the klassbok's logs (the weekly limit on it is a decision, gated on the card).
  "/admin/kommande": "DRIFT",
  "/admin/dataskydd": "DECIDES",
  "/admin/integrations": "INTEGRATIONER",
};

/** The gate of a path, its locale prefix and any sub-path included: /sv/admin/people/x is /admin/people's. */
export function gateOfPath(pathname: string): PageGate {
  const path = pathname.replace(/^\/(sv|en)(?=\/|$)/, "") || "/";
  let best: string | null = null;
  for (const page of Object.keys(PAGE_GATES)) {
    if ((path === page || path.startsWith(`${page}/`)) && (best === null || page.length > best.length)) {
      best = page;
    }
  }
  return best === null ? null : PAGE_GATES[best]!;
}

/** May the profile use a page with this gate? */
export function profileOpens(profile: AdminProfile | null | undefined, gate: PageGate): boolean {
  if (gate === null) return true;
  return gate === "DECIDES" ? profileDecides(profile) : profileWrites(profile, gate);
}

/** Does the profile open a page with this gate read-only (Läsbehörighet)? */
export function profileReadsPage(profile: AdminProfile | null | undefined, gate: PageGate): boolean {
  return profile != null && READS_EVERY_PAGE.includes(profile) && gate !== "DECIDES" && !profileOpens(profile, gate);
}

/** A page the profile may not use, and why: its area or the decisions. */
export interface ClosedPage {
  path: string;
  gate: AdminArea | "DECIDES";
}

/**
 * The admin pages a profile may not use. Computed on the server, in the
 * (app) layout, so AppShell (the menu, and the page shown in place of a
 * closed one) ships a list of paths and not this module: the shell is on
 * every route's bill.
 */
export function closedPages(profile: AdminProfile | null | undefined): ClosedPage[] {
  return Object.entries(PAGE_GATES)
    .filter(([, gate]) => gate !== null && !profileOpens(profile, gate) && !profileReadsPage(profile, gate))
    .map(([path, gate]) => ({ path, gate: gate as AdminArea | "DECIDES" }));
}

/** A page the profile reads but does not change, and the areas its notice names, in order. */
export interface ReadOnlyPage {
  path: string;
  areas: readonly AdminArea[];
}

/**
 * The areas named on a page whose gate names none. /admin/people holds the
 * register, personal's, and beside it each teacher's arbetstid, behörigheter
 * and uppdrag, planering's: a läsare reads both, so its notice names who
 * changes each.
 */
const NOTICE_AREAS: Readonly<Record<string, readonly AdminArea[]>> = {
  "/admin/people": ["PERSONAL", "PLANERING"],
  "/admin/class-teachers": ["SCHEMALAGGNING", "PUBLICERING"],
  // Förlägg i veckan: the förläggningar are Planering's; the links to Generera and the grundschema are marked with their areas.
  "/admin/placements": ["PLANERING"],
};

/**
 * The admin pages a profile opens read-only (Läsbehörighet): every page a
 * profile in READS_EVERY_PAGE does not write, decision pages aside. Computed
 * on the server, in the (app) layout, as closedPages is.
 */
export function readOnlyPages(profile: AdminProfile | null | undefined): ReadOnlyPage[] {
  if (profile == null || !READS_EVERY_PAGE.includes(profile)) return [];
  return Object.entries(PAGE_GATES).flatMap(([path, gate]) => {
    const areas = (gate === null ? (NOTICE_AREAS[path] ?? []) : gate === "DECIDES" ? [] : [gate]).filter(
      (area) => !profileWrites(profile, area),
    );
    return areas.length > 0 ? [{ path, areas }] : [];
  });
}
