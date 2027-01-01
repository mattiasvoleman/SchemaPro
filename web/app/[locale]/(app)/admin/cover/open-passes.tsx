"use client";

import { useTranslations } from "next-intl";
import { useCoverBoard } from "@/lib/cover-queries";
import { weekOf } from "@/lib/cover-view";
import { Notice } from "@/components/ui/notice";

/**
 * A vikarie given lessons takes no rastvaktspass with them: how many of the absent teachers' passes are open this week, with the way to them. Rendered
 * with the dialog's content, so the week is read only while it is open (the board's own read, when a week is shown).
 */
export function OpenPasses({ date, absent, onShowPasses }: { date: string; absent?: ReadonlySet<string>; onShowPasses: () => void }) {
  const t = useTranslations("coverBulkSubstitute");
  const week = weekOf(date);
  const board = useCoverBoard(week.from, week.to);
  const count = (board.data?.supervision ?? []).filter(
    (pass) => pass.status === "OPEN" && !pass.passed && pass.runs !== false && pass.absenceActive !== false && (!absent || absent.has(pass.absentTeacherId)),
  ).length;
  if (count === 0) return null;
  return (
    <Notice>
      <span>{t("passes", { count })}</span>{" "}
      <button type="button" className="font-medium underline underline-offset-2" onClick={onShowPasses}>
        {t("showPasses")}
      </button>
    </Notice>
  );
}
