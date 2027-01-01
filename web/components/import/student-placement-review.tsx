"use client";

import { useTranslations } from "next-intl";
import { Notice } from "@/components/ui/notice";
import { useGroups, usePeople } from "@/lib/queries";

interface StudentRow {
  firstName: string;
  lastName: string;
  className: string | null;
}

const nameOf = (person: { firstName: string; lastName: string }) =>
  `${person.firstName} ${person.lastName}`.trim().replace(/\s+/g, " ").toLocaleLowerCase("sv");

/**
 * The review of a pupil file in a school that has the following läsår beside the active one: every row's class and year,
 * and, for a file that goes into the following year, the names that a pupil in one of this year's classes already has.
 * A question and never a stop: two pupils may share a name.
 */
export default function StudentPlacementReview({
  rows,
  rowNumbers,
  yearName,
  intoNextOf,
}: {
  rows: readonly StudentRow[];
  rowNumbers: readonly number[];
  yearName: string;
  /** The active year's id when the file goes into the following year, otherwise null. */
  intoNextOf: string | null;
}) {
  const t = useTranslations("csvImport");
  const { data: people } = usePeople();
  const { data: groups } = useGroups();

  const classNames = new Map(
    intoNextOf === null ? [] : (groups ?? []).filter((group) => group.academicYearId === intoNextOf).map((group) => [group.id, group.name]),
  );
  const thisYear = new Map<string, string>();
  for (const person of people ?? []) {
    if (person.role !== "STUDENT" || person.isActive === false || !person.studentGroupId) continue;
    const className = classNames.get(person.studentGroupId);
    if (className !== undefined) thisYear.set(nameOf(person), className);
  }
  const same = rows.flatMap((row, index) => {
    const className = thisYear.get(nameOf(row));
    return className === undefined ? [] : [{ row: rowNumbers[index] ?? index + 2, name: `${row.firstName} ${row.lastName}`, className }];
  });

  return (
    <div className="space-y-3">
      {intoNextOf !== null ? (
        <Notice tone="neutral" title={t("nextYearTitle", { year: yearName })}>
          <p>{t("nextYearBody")}</p>
        </Notice>
      ) : null}
      {same.length > 0 ? (
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("sameNameTitle", { count: same.length })}</p>
          <ul className="max-h-40 space-y-1 overflow-y-auto text-sm text-foreground">
            {same.map((entry) => (
              <li key={entry.row}>{t("sameName", { row: entry.row, name: entry.name, className: entry.className })}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="space-y-1">
        <p className="text-sm font-medium">{t("placementTitle")}</p>
        <ul className="max-h-40 space-y-1 overflow-y-auto text-sm text-foreground">
          {rows.map((row, index) => (
            <li key={rowNumbers[index] ?? index}>
              {t(row.className === null ? "placementRowNoClass" : "placementRow", {
                row: rowNumbers[index] ?? index + 2,
                name: `${row.firstName} ${row.lastName}`,
                className: row.className ?? "",
                year: yearName,
              })}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
