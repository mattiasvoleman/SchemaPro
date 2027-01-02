import type { CallHomeView, Mentee } from "../../../lib/call-home";
import { route, type GatewayRoute } from "../gateway-routes";
import { GROUPS, STUDENTS } from "./world";

/** Ring hem as the gateway answers it (src/call-home/): the mentor's pupils, and one pupil's numbers at a press. */
const mentees: Mentee[] = [STUDENTS.ella, STUDENTS.ines, STUDENTS.jamal].map((pupil) => ({
  id: pupil.id,
  firstName: pupil.firstName,
  lastName: pupil.lastName,
  className: GROUPS.g7A.name,
}));

const numbers: CallHomeView = {
  ofAge: false,
  pupilPhone: null,
  guardians: [{ id: "00000000-0000-4000-8000-000000000001", firstName: "Gun", lastName: "Nord", phone: "070-000 00 00" }],
};

export const callHomeRoutes: GatewayRoute[] = [
  route("GET", "/api/v1/call-home/mentees", () => ({ pupils: mentees })),
  route("GET", "/api/v1/call-home/students/:studentId", () => numbers),
];
