"use client";

import { Fragment } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { OwnTeacher } from "@/lib/week-check";
import { cn } from "@/lib/utils";

/*
 * Where a teacher of their own is needed, in one tight year (omgång 20, T1): per teacher of a teaching group's post who has another post, that year's posts, each a
 * link to its cell on the requirements page, with why it is listed (the teacher is on another post of the year, or of another year). A teacher is never named: the
 * posts are what the school changes. The marked ones are what would need another teacher for none to share one. It says what shares, and promises nothing
 * (DEPLOYMENT §35.25).
 */
/** Why a post is listed: its teacher is on another post of the year, of another year, or both. */
const reasonOf = (sameYear: boolean, otherYear: boolean): "sameYear" | "otherYear" | "bothYears" =>
  sameYear && otherYear ? "bothYears" : otherYear ? "otherYear" : "sameYear";

export function OwnTeachers({ year, ownTeacher, academicYearId }: { year: number | null; ownTeacher: OwnTeacher; academicYearId?: string }) {
  const t = useTranslations("ownTeachers");
  const grades = year === null ? "any" : String(year);
  const postHref = (postId: string) =>
    `/admin/requirements?post=${encodeURIComponent(postId)}${academicYearId ? `&year=${encodeURIComponent(academicYearId)}` : ""}`;
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-sm font-medium">{t("summary", { grades, needed: ownTeacher.needed })}</summary>
      <div className="mt-1 space-y-1.5 text-sm">
        <p className="max-w-prose text-muted-foreground">{t("explain")}</p>
        <ul className="list-disc space-y-1 pl-5">
          {ownTeacher.teachers.map((teacher) => (
            <li key={teacher.posts.map((post) => post.id).join()}>
              {teacher.posts.map((post, index) => (
                <Fragment key={post.id}>
                  {index > 0 ? ", " : null}
                  {/* Bold where it is marked, so that it is found in a long line; the words after it say the same. */}
                  <Link href={postHref(post.id)} className={cn("underline underline-offset-2", post.needsOwn && "font-semibold")}>
                    {post.name}
                  </Link>
                  <span className="text-muted-foreground">
                    {" "}
                    ({[post.needsOwn ? t("needsOwn") : null, t(reasonOf(post.sameYear ?? teacher.posts.length > 1, post.otherYear))].filter(Boolean).join("; ")})
                  </span>
                </Fragment>
              ))}
            </li>
          ))}
        </ul>
        <p className="max-w-prose text-muted-foreground">{t("noPromise")}</p>
      </div>
    </details>
  );
}
