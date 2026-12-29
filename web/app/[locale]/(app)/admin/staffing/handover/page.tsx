import { HandoverView } from "./handover-view";

/**
 * /admin/staffing/handover?teacher=<id>&year=<id>: a teacher leaves their posts and lessons to another from a date. Opened from the staffing drawer with the leaving
 * teacher chosen, or from the page's own header. A server component for the reason uppdragsbeskrivning is one: it reads the two parameters off the request and hands them down.
 */
export default async function HandoverPage({ searchParams }: { searchParams: Promise<{ teacher?: string | string[]; year?: string | string[] }> }) {
  const { teacher, year } = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" && value !== "" ? value : null);
  return <HandoverView teacherId={one(teacher)} yearId={one(year)} />;
}
