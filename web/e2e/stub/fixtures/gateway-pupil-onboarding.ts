import type { PupilOnboarding } from "../../../lib/pupil-onboarding";
import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";
import { byId, GROUPS, GUARDIAN_LINKS, GUARDIANS, HALF_LIST, STUDENT_LIST, YEAR } from "./world";

/**
 * Ny elev's read, as the gateway answers it (src/users/pupil-onboarding.service.ts): what is left for one pupil. The
 * suite opens Ines's page (e2e/app-routes.ts): a class with halves and no half chosen, one linked guardian not yet
 * invited and a class divided into two language groups, so that every section and the list have something to show.
 */
function onboarding(context: GatewayContext): PupilOnboarding | Reply {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  if (context.person.persona !== "admin") return new Reply(403, { message: "Forbidden resource" });
  const pupil = byId(STUDENT_LIST, context.params["id"]);
  if (!pupil) return new Reply(404, { message: "Det finns ingen sådan elev." });
  const schoolClass = Object.values(GROUPS).find((group) => group.id === pupil.studentGroupId)!;
  const halves = HALF_LIST.filter((half) => half.halfOfId === schoolClass.id).map((half) => ({ id: half.id, name: half.name }));
  const guardians = GUARDIAN_LINKS.filter((link) => link.studentId === pupil.id).map((link) => {
    const guardian = Object.values(GUARDIANS).find((entry) => entry.id === link.guardianId)!;
    return {
      linkId: link.id,
      guardianId: guardian.id,
      firstName: guardian.firstName,
      lastName: guardian.lastName,
      email: guardian.email,
      phone: null,
      invitedAt: null,
      isActive: true,
    };
  });
  const languages = [GROUPS.m2, GROUPS.m2fr].map((group) => ({ id: group.id, name: group.name }));
  return {
    pupil: {
      id: pupil.id,
      firstName: pupil.firstName,
      lastName: pupil.lastName,
      email: pupil.email,
      phone: null,
      isActive: true,
      invitedAt: null,
      adultFrom: null,
      ofAge: null,
    },
    placement: { classId: schoolClass.id, className: schoolClass.name, academicYearId: YEAR.id, academicYearName: YEAR.name, isActive: true, starts: null },
    year: { id: YEAR.id, name: YEAR.name, isActive: true },
    years: [{ id: YEAR.id, name: YEAR.name, isActive: true }],
    yearClass: { id: schoolClass.id, name: schoolClass.name },
    classListsRefused: false,
    guardians,
    halves,
    halfId: null,
    groups: [],
    divisions: [{ key: "block:stub", groups: languages, member: false, asked: true }],
    consents: [{ listId: "00000090-0000-4000-8000-000000000951", title: "Fotografering" }],
    remaining: [
      ...(halves.length > 0 ? [{ code: "NO_HALF" as const, area: "PLANERING" as const, groups: halves.map((half) => half.name) }] : []),
      { code: "PARALLEL_GROUP", area: "PLANERING", key: "block:stub", groups: languages.map((group) => group.name) },
      { code: "PUPIL_NOT_INVITED", area: "PERSONAL" },
      ...guardians.map((guardian) => ({
        code: "GUARDIAN_NOT_INVITED" as const,
        area: "PERSONAL" as const,
        guardianId: guardian.guardianId,
        name: `${guardian.firstName} ${guardian.lastName}`,
      })),
      { code: "CONSENT_NOT_ASKED", area: "DRIFT", listId: "00000090-0000-4000-8000-000000000951", title: "Fotografering" },
    ],
  };
}

export const pupilOnboardingRoutes: GatewayRoute[] = [route("GET", "/api/v1/pupil-onboarding/:id", onboarding)];
