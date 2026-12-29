import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { localePath } from "@/i18n/paths";
import { handbooksOfMenu, handbookPath } from "@/lib/handbook";
import { getSession } from "@/lib/auth";
import { AppShell } from "@/components/layout/app-shell";
import { navForRole } from "@/components/layout/role-nav";
import { SchoolSwitcher } from "@/components/layout/school-switcher";
import { SCHOOL_META } from "@/lib/school-choice";
import { AppProviders } from "@/components/app-providers";
import { ClosedPageGate, ProfileProvider } from "@/components/profile-context";
import { READS_EVERY_PAGE, closedPages, readOnlyPages } from "@/lib/admin-areas";
import { closedMenuStyle, closedPagesFor, readOnlyNoticesFor, readOnlyStyle } from "@/components/admin/area-refusal";

export const dynamic = "force-dynamic";

export default async function AppLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const session = await getSession();

  if (!session) {
    redirect({ href: "/login", locale });
    return null;
  }
  if (!session.profile && session.schoolsUnavailable) {
    // Huvudman: the gateway did not answer for the school the browser chose,
    // which the login has no row at. Said, with the choice kept, rather than
    // sending the person to another school or to /no-profile.
    const tUnavailable = await getTranslations("schoolSwitcher");
    return (
      <main className="mx-auto max-w-md space-y-3 px-4 py-16 text-sm">
        <h1 className="text-lg font-semibold">{tUnavailable("unavailableTitle")}</h1>
        <p>{tUnavailable("unavailableBody")}</p>
        <a href={localePath(locale, "/")} className="underline underline-offset-2">
          {tUnavailable("unavailableRetry")}
        </a>
      </main>
    );
  }
  if (!session.profile) {
    // Huvudman: a member with no school chosen, and no row of their own,
    // starts on the huvudman's own pages.
    redirect({ href: session.huvudmanMember ? "/huvudman" : "/no-profile", locale });
    return null;
  }

  const { profile, school, schools, namedSchool } = session;
  const t = await getTranslations("common");
  const tNav = await getTranslations("nav");
  const tHandbook = await getTranslations("handbook");
  const handbooks = handbooksOfMenu(profile.role, profile.teaches === true);
  // Roller i skolan: the admin pages this profile does not use, worked out
  // here on the server, each with the page that says why
  // (lib/admin-areas.ts ClosedPages). A style rule leaves them out of the
  // menu (closedMenuStyle), and ClosedPageGate shows that page in place of
  // one. A profile the session did not read reads as full, as every
  // administrator was. Läsbehörighet: the pages a läsare opens read-only,
  // each with a notice that names the area, and a style rule that hides the
  // write controls of every area the profile does not write.
  const admin = profile.role === "SCHOOL_ADMIN";
  const adminProfile = profile.adminProfile === undefined ? "FULL" : profile.adminProfile;
  const closed = admin ? closedPages(adminProfile) : [];
  const readOnly = admin ? readOnlyPages(adminProfile) : [];
  const style = admin
    ? closedMenuStyle(closed, tNav("label")) + readOnlyStyle(readOnly, adminProfile, tNav("label"))
    : "";
  const changesNothing = admin && adminProfile !== null && READS_EVERY_PAGE.includes(adminProfile);

  // AppProviders (react-query + sonner) and NextIntlClientProvider are mounted
  // here rather than in the root layout so the unauthenticated routes do not
  // download them. The intl provider in particular carries every message in
  // the app; see [locale]/layout.tsx.
  return (
    <NextIntlClientProvider>
      <AppProviders toastLabel={t("toasts")}>
        <ProfileProvider
          profile={profile}
          school={school}
          readOnly={changesNothing}
          closed={closedPagesFor(closed, profile.adminProfile ?? null, locale)}
          schools={schools}
          namedSchool={namedSchool}
        >
          {/* Flera skolor per inloggning: the school this page is for, which
              the browser's clients name to the gateway and PostgREST
              (lib/school-choice.ts). Only for a session with more than one. */}
          {namedSchool ? <meta name={SCHOOL_META} content={namedSchool} /> : null}
          {style ? <style dangerouslySetInnerHTML={{ __html: style }} /> : null}
          <AppShell
            role={profile.role}
            sections={navForRole(profile.role, profile.teaches === true)}
            userName={`${profile.firstName} ${profile.lastName}`}
            email={profile.email}
            // Plain anchors in tabs of their own: a handbook is a document, which nothing should fetch before it is asked for.
            help={handbooks.map(({ handbook, label }) => (
              <a key={handbook} href={localePath(locale, handbookPath(handbook))} target="_blank" rel="noopener" className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
                {tHandbook(label)}
              </a>
            ))}
            schoolName={
              <SchoolSwitcher
                schools={schools}
                currentName={school?.name ?? ""}
                locale={locale}
                huvudmanHref={session.huvudmanMember ? localePath(locale, "/huvudman") : null}
              />
            }
          >
            <ClosedPageGate>
              {admin ? readOnlyNoticesFor(readOnly, adminProfile) : null}
              {children}
            </ClosedPageGate>
          </AppShell>
        </ProfileProvider>
      </AppProviders>
    </NextIntlClientProvider>
  );
}
