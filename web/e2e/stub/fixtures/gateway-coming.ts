import type { ComingList, ComingTaskAnswer, ComingTask } from "../../../lib/coming";
import { Reply, route, type GatewayContext, type GatewayRoute } from "../gateway-routes";
import { addDays, mondayOf, NOW, THIS_MONDAY } from "./calendar";
import { GROUPS, SUBJECTS, TEACHERS } from "./world";

/**
 * Kommande's gateway (src/coming), for staff: one of each kind of row in this week and the next, the school's limit and the writes, accepted and forgotten as the stub's are.
 * The teacher persona is Anna, who may change the Swedish rows; the administrator writes drift and may change both tasks.
 */

function refuse(context: GatewayContext): Reply | null {
  if (!context.person) return new Reply(401, { message: "Unauthorized" });
  if (context.person.persona !== "teacher" && context.person.persona !== "admin") return new Reply(403, { message: "Forbidden resource" });
  return null;
}

const author = `${TEACHERS.anna.firstName} ${TEACHERS.anna.lastName}`;

function items(context: GatewayContext): ComingList["items"] {
  const admin = context.person!.persona === "admin";
  const base = { groupIds: [GROUPS.g7A.id], groups: [GROUPS.g7A.name], start: null, end: null, cancelled: false, mayRemove: false, writtenBy: author };
  const of = (subject: (typeof SUBJECTS)["sv"]) => ({ subjectId: subject.id, subject: subject.name, subjectColor: subject.color });
  return [
    {
      ...base,
      ...of(SUBJECTS.sv),
      type: "EXAM",
      id: "coming-exam",
      date: addDays(THIS_MONDAY, 3),
      title: "Novellanalys",
      details: "Ta med novellen.",
      mayEdit: true,
      updatedAt: NOW,
    },
    {
      ...base,
      ...of(SUBJECTS.ma),
      type: "HAND_IN",
      id: "coming-hand-in",
      date: addDays(THIS_MONDAY, 8),
      title: "Problemlösningsrapport",
      details: null,
      cancelled: true,
      mayEdit: admin,
      updatedAt: NOW,
    },
    {
      ...base,
      ...of(SUBJECTS.sv),
      type: "HOMEWORK",
      id: "coming-homework",
      date: addDays(THIS_MONDAY, 9),
      title: null,
      details: "Läs novellen ”Tant Ruth” och skriv tre frågor till den.",
      mayEdit: false,
      updatedAt: null,
    },
    {
      ...base,
      ...of(SUBJECTS.en),
      type: "PLANNED_EXAM",
      id: "coming-planned",
      date: addDays(THIS_MONDAY, 10),
      title: "Nationellt delprov",
      details: null,
      start: "08:30",
      end: "10:00",
      mayEdit: false,
      writtenBy: null,
      updatedAt: null,
    },
  ];
}

function list(context: GatewayContext): ComingList | Reply {
  const refused = refuse(context);
  if (refused) return refused;
  const from = context.query.get("from") ?? mondayOf(THIS_MONDAY);
  const to = context.query.get("to") ?? addDays(from, 27);
  const group = context.query.get("groupId");
  return {
    today: THIS_MONDAY,
    from,
    to,
    weeklyLimit: 3,
    items: items(context).filter((item) => item.date >= from && item.date <= to && (!group || item.groupIds.includes(group))),
  };
}

function answer(context: GatewayContext): ComingTaskAnswer | Reply {
  const refused = refuse(context);
  if (refused) return refused;
  const body = (context.body ?? {}) as Partial<ComingTask>;
  return {
    task: {
      id: context.params.id ?? "coming-new",
      groupId: body.groupId ?? GROUPS.g7A.id,
      subjectId: body.subjectId ?? SUBJECTS.sv.id,
      kind: body.kind ?? "EXAM",
      title: body.title ?? "Novellanalys",
      details: body.details ?? null,
      dueDate: body.dueDate ?? addDays(THIS_MONDAY, 3),
      cancelled: body.cancelled ?? false,
      writtenBy: author,
      updatedAt: NOW,
    },
    warning: null,
    noLesson: false,
    plannedExams: [],
  };
}

export const comingRoutes: GatewayRoute[] = [
  route("GET", "/api/v1/coming", list),
  route("GET", "/api/v1/coming/warning", (context) => refuse(context) ?? { warning: null, noLesson: false, plannedExams: [], mayWrite: true }),
  route("POST", "/api/v1/coming/tasks", answer),
  route("PUT", "/api/v1/coming/tasks/:id", answer),
  route("DELETE", "/api/v1/coming/tasks/:id", (context) => refuse(context) ?? new Reply(204)),
  route("GET", "/api/v1/coming/settings", (context) => refuse(context) ?? { weeklyLimit: 3 }),
  route("PUT", "/api/v1/coming/settings", (context) => refuse(context) ?? { weeklyLimit: (context.body as { weeklyLimit: number | null }).weeklyLimit }),
];
