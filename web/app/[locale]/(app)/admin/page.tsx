import { cookies } from "next/headers";
import { getLocale, getTranslations } from "next-intl/server";
import {
  ArrowRight,
  CalendarClock,
  CalendarDays,
  ClipboardCheck,
  GraduationCap,
  Sparkles,
  Target,
  UserCheck,
  UserX,
} from "lucide-react";
import { createClient } from "@/utils/supabase/server";
import { getSession } from "@/lib/auth";
import { READS_EVERY_PAGE, gateOfPath, profileOpens, profileWrites } from "@/lib/admin-areas";
import { schoolToday } from "@/lib/scope-assessment-form";
import { Link } from "@/i18n/navigation";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { DashboardKpis } from "./dashboard-kpis";
import { InvitationChannelCard } from "./invitation-channel-card";
import { TodayBlock } from "./today-block";

export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  const t = await getTranslations("dashboard");
  const locale = await getLocale();
  const session = await getSession();
  const cookieStore = await cookies();
  // The school the session read its profile at (Flera skolor per inloggning):
  // also a school the browser chose that it can no longer use, which the
  // session read again as the login's oldest.
  const supabase = createClient(cookieStore, { school: session?.namedSchool ?? null });

  // The school's own day, not the server's: a server on UTC is on yesterday's date the first hour or two after a Swedish midnight.
  const timeZone = session?.school?.timezone ?? "Europe/Stockholm";
  const today = schoolToday(timeZone);
  const weekAgo = schoolToday(timeZone, new Date(Date.now() - 7 * 86_400_000));

  // Pupils, teachers and the week's attendance are the gateway's, asked from
  // the browser (DashboardKpis says why). The tables the läslogg does not
  // cover are counted here.
  const head = { count: "exact" as const, head: true };
  const [groups, rooms, lessonsToday, masterLessons, requirements] = await Promise.all([
    supabase.from("StudentGroups").select("id", head),
    supabase.from("Rooms").select("id", head),
    supabase.from("CalendarLessons").select("id", head).eq("date", today),
    supabase.from("MasterLessons").select("id", head),
    supabase.from("TeachingRequirements").select("id", head),
  ]);

  // A count that failed is no figure at all, never a 0: "0 elever" on a
  // school of 400 reads as data that is gone, and the admin acts on it. The
  // tile then shows "—" and the notice above the strip says why.
  const number = new Intl.NumberFormat(locale);
  const countOf = (result: { count: number | null; error: unknown }) =>
    result.error || result.count === null ? null : number.format(result.count);
  const server = {
    groups: countOf(groups),
    rooms: countOf(rooms),
    lessonsToday: countOf(lessonsToday),
    requirements: countOf(requirements),
    masterLessons: countOf(masterLessons),
  };
  const serverFailed = [groups, rooms, lessonsToday, masterLessons, requirements].some((result) => result.error);

  // The manual's chain in the nav's order: Kom igång, the timplan, the
  // generator, and the review that publishes.
  const chain = [
    {
      title: t("actionSetup"),
      hint: t("actionSetupHint"),
      href: "/admin/setup",
      icon: GraduationCap,
    },
    {
      title: t("actionTimplan"),
      hint: t("actionTimplanHint"),
      href: "/admin/timplan",
      icon: Target,
    },
    {
      title: t("actionGenerate"),
      hint: t("actionGenerateHint"),
      href: "/admin/generate",
      icon: Sparkles,
    },
    {
      title: t("actionPublish"),
      hint: t("actionPublishHint"),
      href: "/admin/timetable",
      icon: CalendarDays,
    },
  ];
  // The school day's, for a profile none of the chain is open to (Roller i
  // skolan: the expedition): absence, cover, leave and the register.
  const day = [
    { title: t("actionAbsence"), hint: t("actionAbsenceHint"), href: "/admin/teacher-absence", icon: UserX },
    { title: t("actionCover"), hint: t("actionCoverHint"), href: "/admin/cover", icon: CalendarClock },
    { title: t("actionLeave"), hint: t("actionLeaveHint"), href: "/admin/leave", icon: ClipboardCheck },
    { title: t("actionPeople"), hint: t("actionPeopleHint"), href: "/admin/people", icon: UserCheck },
  ];
  // What a läsare, who changes nothing, comes to read (Läsbehörighet): the
  // schedule, the timplan's teachers, their load, and the reports. Named as
  // the pages are, not as things to do.
  const read = [
    { title: t("readTimetable"), hint: t("readTimetableHint"), href: "/admin/timetable", icon: CalendarDays },
    { title: t("readRequirements"), hint: t("readRequirementsHint"), href: "/admin/requirements", icon: GraduationCap },
    { title: t("readStaffing"), hint: t("readStaffingHint"), href: "/admin/staffing", icon: Target },
    { title: t("readReports"), hint: t("readReportsHint"), href: "/admin/reports", icon: ClipboardCheck },
  ];
  // Only the pages this profile uses: a tile to a closed page would lead to
  // the page that says so, whose way out is this overview.
  const profile = session?.profile?.adminProfile === undefined ? "FULL" : session.profile.adminProfile;
  const opens = (action: { href: string }) => profileOpens(profile, gateOfPath(action.href));
  const inChain = chain.some(opens);
  const actions = inChain
    ? chain.filter(opens)
    : profile && READS_EVERY_PAGE.includes(profile)
      ? read
      : day.filter(opens);
  const Tiles = inChain ? "ol" : "ul";

  return (
    <Page>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle", { school: session?.school?.name ?? "" })}
      />

      {/* What waits today, asked of the gateway from the browser (the same reason as the figures below). */}
      <TodayBlock />

      {/* Whether the invitations will arrive (Första veckan utan operatören): for the profiles that invite. */}
      {profileWrites(profile, "PERSONAL") ? <InvitationChannelCard /> : null}

      <DashboardKpis server={server} serverFailed={serverFailed} since={weekAgo} />

      <section aria-labelledby="dashboard-quick-actions" className="space-y-3">
        <h2 id="dashboard-quick-actions" className="text-base font-semibold">
          {t("quickActions")}
        </h2>
        {/* The chain's tiles are an ordered list: they are the steps of one
            chain, and a screen reader hears the position the tile's number
            draws. The school day's are not steps, and are not numbered. */}
        <Tiles className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {actions.map((action, index) => (
            <li key={action.href} className="min-w-0">
              <Link
                href={action.href}
                className="group block h-full rounded-lg ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                {/* Link tiles are the one place the Card family stays (the brief's
                    card dialect): the whole tile is the link, not a section. */}
                <Card className="h-full transition-colors group-hover:border-primary/50">
                  <CardContent className="p-5">
                    <div className="flex items-center justify-between">
                      <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10">
                        <action.icon className="size-5 text-primary" aria-hidden="true" />
                      </div>
                      {inChain && (
                        <span
                          className="text-xs font-semibold tabular-nums text-muted-foreground"
                          aria-hidden="true"
                        >
                          {index + 1}
                        </span>
                      )}
                    </div>
                    <div className="mt-3 flex items-center gap-1.5 font-medium">
                      <span className="min-w-0 hyphens-auto break-words">{action.title}</span>
                      <ArrowRight
                        className="size-3.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                        aria-hidden="true"
                      />
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{action.hint}</p>
                  </CardContent>
                </Card>
              </Link>
            </li>
          ))}
        </Tiles>
      </section>
    </Page>
  );
}
