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
  `${person.firstName} ${person.lastName}`.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("sv");

/**
 * The review of a pupil file in a school that has the following läsår beside the active one: every row's class and year,
 * and the names that a pupil in a class of the OTHER of the two years already has: this year's pupils for a file into the
 * following one, the newcomers already placed there for a file into the active one.
 * A question and never a stop: two pupils may share a name.
 */
export default function StudentPlacementReview({
  rows,
  rowNumbers,
  yearName,
  intoFollowing,
  otherYear,
}: {
  rows: readonly StudentRow[];
  rowNumbers: readonly number[];
  yearName: string;
  intoFollowing: boolean;
  /** The year the file does not go into: the active one or the following one. */
  otherYear: { id: string; name: string };
}) {
  const t = useTranslations("csvImport");
  const { data: people } = usePeople();
  const { data: groups } = useGroups();

  const classNames = new Map((groups ?? []).filter((group) => group.academicYearId === otherYear.id).map((group) => [group.id, group.name]));
  const elsewhere = new Map<string, string>();
  for (const person of people ?? []) {
    if (person.role !== "STUDENT" || person.isActive === false || !person.studentGroupId) continue;
    const className = classNames.get(person.studentGroupId);
    if (className !== undefined) elsewhere.set(nameOf(person), className);
  }
  const same = rows.flatMap((row, index) => {
    const className = elsewhere.get(nameOf(row));
    return className === undefined ? [] : [{ row: rowNumbers[index] ?? index + 2, name: `${row.firstName} ${row.lastName}`, className }];
  });

  return (
    <div className="space-y-3">
      {intoFollowing ? (
        <Notice tone="neutral" title={t("nextYearTitle", { year: yearName })}>
          <p>{t("nextYearBody")}</p>
        </Notice>
      ) : null}
      {same.length > 0 ? (
        <div className="space-y-1">
          <p className="text-sm font-medium">
            {intoFollowing ? t("sameNameTitle", { count: same.length }) : t("sameNamePlacedTitle", { count: same.length, year: otherYear.name })}
          </p>
          <ul className="max-h-40 space-y-1 overflow-y-auto text-sm text-foreground">
            {same.map((entry) => (
              <li key={entry.row}>{intoFollowing ? t("sameName", entry) : t("sameNamePlaced", { ...entry, year: otherYear.name })}</li>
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
