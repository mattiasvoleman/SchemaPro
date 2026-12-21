"use client";

import { Fragment } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { OwnTeacher } from "@/lib/week-check";

/*
 * Where a teacher of their own is needed, in one tight year (omgång 20, T1): per teacher who stands on two or more of the year's posts, one of them a teaching group's,
 * those posts, each a link to its cell on the requirements page. A teacher is never named: the posts are what the school changes. The marked ones are what would need
 * another teacher for every teaching group's post to have one that no other post of the year has. It says what shares, and promises nothing (DEPLOYMENT §35.25).
 */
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
                  <Link href={postHref(post.id)} className="underline underline-offset-2">
                    {post.name}
                  </Link>
                  {post.needsOwn ? <span className="text-muted-foreground"> ({t("needsOwn")})</span> : null}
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
