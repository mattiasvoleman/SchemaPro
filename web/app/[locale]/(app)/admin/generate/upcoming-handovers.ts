import { api } from "@/lib/api";
import type { HandoverPost } from "@/lib/week-check";

/*
 * The year's posts that change teacher ahead (GET /teacher-handovers/upcoming): a proposal lays the whole year with today's teachers, so a school with such a
 * post is asked first, as the check before Generera asks. Beside the page for the reason use-schedule-candidates.ts gives.
 */
export async function upcomingHandovers(academicYearId: string): Promise<HandoverPost[]> {
  const answer = await api.get<{ posts: HandoverPost[] }>(`/api/v1/teacher-handovers/upcoming?academicYearId=${encodeURIComponent(academicYearId)}`);
  return answer.posts;
}
