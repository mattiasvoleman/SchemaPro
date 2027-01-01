"use client";

import type { Dispatch, SetStateAction } from "react";
import { useTranslations } from "next-intl";
import { UserMinus } from "lucide-react";
import type { MessageLookup } from "@/lib/engine-message";
import type { DayProposal } from "@/lib/cover-types";
import { pairKey, reasonText } from "@/lib/cover-view";
import { Button } from "@/components/ui/button";

/** What a proposal dialog says of a lesson and a person on the board. */
export interface ProposalNames {
  /** "08:00–09:00 · Matematik · 7A" for a lesson on the board. */
  lessonText: (lessonId: string) => string;
  /** The absent person of a pair, by name. */
  absentName: (lessonId: string, absenceId: string) => string;
  nameOf: (userId: string) => string;
}

/** The proposed rows, each with its box and the way to leave that person out: the day's dialog and the week's. */
export function ProposalItems({
  items,
  label,
  unticked,
  onUnticked,
  onExclude,
  excludeDisabled,
  lessonText,
  absentName,
  nameOf,
}: ProposalNames & {
  items: DayProposal["items"];
  label: string;
  unticked: ReadonlySet<string>;
  onUnticked: Dispatch<SetStateAction<Set<string>>>;
  onExclude: (userId: string) => void;
  excludeDisabled: boolean;
}) {
  const t = useTranslations("coverProposal");
  const tReasons = useTranslations("coverReasons") as unknown as MessageLookup;
  return (
    <ul className="divide-y rounded-md border" aria-label={label}>
      {items.map((item) => {
        const key = pairKey(item);
        const name = nameOf(item.userId);
        return (
          <li key={key} className="flex items-start gap-3 px-3 py-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              aria-label={t("keep", { lesson: lessonText(item.lessonId) })}
              checked={!unticked.has(key)}
              onChange={(event) =>
                onUnticked((current) => {
                  const next = new Set(current);
                  if (event.target.checked) next.delete(key);
                  else next.add(key);
                  return next;
                })
              }
            />
            <div className="flex-1">
              <p className="font-medium">{lessonText(item.lessonId)}</p>
              <p className="text-muted-foreground">{t("line", { absent: absentName(item.lessonId, item.absenceId), substitute: name })}</p>
              <p className="text-xs text-muted-foreground">
                {item.reasons
                  .slice(0, 3)
                  .map((reason) => reasonText(tReasons, reason))
                  .join(" · ")}
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onExclude(item.userId)} disabled={excludeDisabled} aria-label={t("exclude", { name })}>
              <UserMinus />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/** The rows nobody was proposed for, with why. */
export function ProposalUnassigned({ entries, lessonText }: { entries: DayProposal["unassigned"]; lessonText: ProposalNames["lessonText"] }) {
  const t = useTranslations("coverProposal");
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-semibold">{t("unassignedTitle", { count: entries.length })}</h3>
      <ul className="space-y-1 text-sm">
        {entries.map((entry) => (
          <li key={pairKey(entry)}>
            <span className="font-medium">{lessonText(entry.lessonId)}</span>
            {" – "}
            <span className="text-muted-foreground">{t(`why.${entry.why}`)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
