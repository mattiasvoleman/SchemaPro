import { route, type GatewayRoute } from "../gateway-routes";
import { absenceStatsRoutes } from "./gateway-absence-stats";
import { absenceWatchRoutes } from "./gateway-absence-watch";
import { callHomeRoutes } from "./gateway-call-home";
import { analysisRoutes } from "./gateway-analysis";
import { boardTrayRoutes } from "./gateway-board-tray";
import { boardFillRoutes } from "./gateway-board-fill";
import { ackRoutes } from "./gateway-ack";
import { checklistsRoutes } from "./gateway-checklists";
import { candidateRoutes } from "./gateway-candidates";
import { classTeacherRoutes } from "./gateway-class-teacher";
import { classTeachersRoutes } from "./gateway-class-teachers";
import { coverRoutes } from "./gateway-cover";
import { crisisRoutes } from "./gateway-crisis";
import { familyRoutes } from "./gateway-family";
import { guardianAttendanceRoutes } from "./gateway-guardian-attendance";
import { huvudmanRoutes } from "./gateway-huvudman";
import { leaveRoutes } from "./gateway-leave";
import { lessonJudgeRoutes } from "./gateway-lesson-judge";
import { possibleTimesRoutes } from "./gateway-possible-times";
import { lessonLogRoutes } from "./gateway-lesson-logs";
import { comingRoutes } from "./gateway-coming";
import { lessonMoveRoutes } from "./gateway-lesson-moves";
import { personProtectionRoutes } from "./gateway-person-protections";
import { pupilOnboardingRoutes } from "./gateway-pupil-onboarding";
import { schoolBreakRoutes } from "./gateway-school-breaks";
import { localRoutes } from "./gateway-local";
import { mealRoutes } from "./gateway-meals";
import { miscRoutes } from "./gateway-misc";
import { publicRoutes } from "./gateway-public";
import { readRoutes } from "./gateway-reads";
import { intakeRoutes } from "./gateway-intake";
import { reportingRateRoutes } from "./gateway-reporting-rate";
import { roleRoutes } from "./gateway-roles";
import { pupilChangeRoutes } from "./gateway-pupil-changes";
import { schoolContactRoutes } from "./gateway-school-contact";
import { schoolMenuRoutes } from "./gateway-school-menu";
import { schoolDayRoutes } from "./gateway-school-day";
import { staffingRoutes } from "./gateway-staffing";
import { timplanRoutes } from "./gateway-timplan";
import { YEAR } from "./world";

/**
 * The gateway's answers, as `route(method, path, handler)`. Paths are the ones
 * the web app's lib/ files call; a handler returns the JSON body (or a Reply).
 * One file per area, so a session changing one area's endpoints touches one
 * file — and a stub miss names the file whose routes are nearest the path
 * (../where.ts). A new area gets a gateway-<area>.ts, listed here.
 */
export const ROUTE_FILES: Array<{ file: string; routes: GatewayRoute[] }> = [
  { file: "gateway.ts", routes: [route("GET", "/api/v1/academic-years/current", () => YEAR)] },
  { file: "gateway-staffing.ts", routes: staffingRoutes },
  { file: "gateway-timplan.ts", routes: timplanRoutes },
  { file: "gateway-cover.ts", routes: coverRoutes },
  { file: "gateway-misc.ts", routes: miscRoutes },
  { file: "gateway-family.ts", routes: familyRoutes },
  { file: "gateway-guardian-attendance.ts", routes: guardianAttendanceRoutes },
  { file: "gateway-public.ts", routes: publicRoutes },
  { file: "gateway-reads.ts", routes: readRoutes },
  { file: "gateway-leave.ts", routes: leaveRoutes },
  { file: "gateway-roles.ts", routes: roleRoutes },
  { file: "gateway-pupil-changes.ts", routes: pupilChangeRoutes },
  { file: "gateway-candidates.ts", routes: candidateRoutes },
  { file: "gateway-lesson-logs.ts", routes: lessonLogRoutes },
  { file: "gateway-coming.ts", routes: comingRoutes },
  { file: "gateway-lesson-moves.ts", routes: lessonMoveRoutes },
  { file: "gateway-person-protections.ts", routes: personProtectionRoutes },
  { file: "gateway-school-breaks.ts", routes: schoolBreakRoutes },
  { file: "gateway-lesson-judge.ts", routes: lessonJudgeRoutes },
  { file: "gateway-possible-times.ts", routes: possibleTimesRoutes },
  { file: "gateway-board-tray.ts", routes: boardTrayRoutes },
  { file: "gateway-board-fill.ts", routes: boardFillRoutes },
  { file: "gateway-huvudman.ts", routes: huvudmanRoutes },
  { file: "gateway-absence-watch.ts", routes: absenceWatchRoutes },
  { file: "gateway-absence-stats.ts", routes: absenceStatsRoutes },
  { file: "gateway-crisis.ts", routes: crisisRoutes },
  { file: "gateway-intake.ts", routes: intakeRoutes },
  { file: "gateway-reporting-rate.ts", routes: reportingRateRoutes },
  { file: "gateway-school-contact.ts", routes: schoolContactRoutes },
  { file: "gateway-school-menu.ts", routes: schoolMenuRoutes },
  { file: "gateway-school-day.ts", routes: schoolDayRoutes },
  { file: "gateway-ack.ts", routes: ackRoutes },
  { file: "gateway-meals.ts", routes: mealRoutes },
  { file: "gateway-local.ts", routes: localRoutes },
  { file: "gateway-class-teacher.ts", routes: classTeacherRoutes },
  { file: "gateway-class-teachers.ts", routes: classTeachersRoutes },
  { file: "gateway-checklists.ts", routes: checklistsRoutes },
  { file: "gateway-analysis.ts", routes: analysisRoutes },
  { file: "gateway-pupil-onboarding.ts", routes: pupilOnboardingRoutes },
  { file: "gateway-call-home.ts", routes: callHomeRoutes },
];

export const gatewayRoutes: GatewayRoute[] = ROUTE_FILES.flatMap((entry) => entry.routes);
