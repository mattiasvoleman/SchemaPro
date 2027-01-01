import { SchoolContactLine } from "@/components/school-contact-line";
import { redirect } from "@/i18n/navigation";
import { getSession, homePathForRole } from "@/lib/auth";

/*
 * The pupil's pages are a pupil's: they read the signed-in pupil's own week and
 * attendance, which the gateway answers to nobody else. Anyone else goes to
 * their own start page.
 */
export default async function StudentLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const session = await getSession();

  if (session?.profile && session.profile.role !== "STUDENT") {
    redirect({ href: homePathForRole(session.profile.role), locale });
    return null;
  }

  return (
    <>
      {children}
      <SchoolContactLine />
    </>
  );
}
