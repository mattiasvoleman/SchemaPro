"use client";

/*
 * The named checks before a publish (Skola24's "Får publiceras"): one row per
 * check that found something, REFUSE first, then WARN, then INFO, as the
 * gateway orders them (settleGates). Each row says what was found and lists
 * up to twenty of the lessons, requirements or days it is about, by the
 * labels the gateway writes ("Matematik · 7B, mån 08:00" — never a pupil).
 * A line about a class links to its week on the board; a line about a pass
 * moved for its day (PUB_MOVED_CLASHES), which the board does not show, to that
 * day in the Day planner.
 *
 * The severity is said in words beside the icon, not only in colour: a
 * stopping check and a warning differ in what the admin can do next.
 *
 * A check this page does not know (a newer gateway answering an older page,
 * until it is reloaded) is said in words and not as the raw key
 * `publishing.gates.<CODE>`, which is all next-intl shows for a message that is
 * not there.
 */

import { useTranslations } from "next-intl";
import { Ban, Info, TriangleAlert } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { GATE_CODES, type GateItem, type GateSeverity } from "@/lib/publication-types";
import { cn } from "@/lib/utils";

/** The checks this page knows. `t.has` alone follows the prototype chain of the messages object, so a code named `constructor` or `__proto__` would pass it. */
const KNOWN_CODES: ReadonlySet<string> = new Set<string>(GATE_CODES);

const ICON: Record<GateSeverity, typeof Ban> = { REFUSE: Ban, WARN: TriangleAlert, INFO: Info };
const TONE: Record<GateSeverity, string> = {
  REFUSE: "border-destructive/50",
  WARN: "border-warning/60",
  INFO: "border-border",
};
const ICON_TONE: Record<GateSeverity, string> = {
  REFUSE: "text-destructive",
  WARN: "text-warning-foreground dark:text-warning",
  INFO: "text-foreground",
};

/** The board filtered to the group of an entry, in the year checked. */
const weekOfGroup = (groupId: string, yearId: string | undefined): string => `/admin/timetable?view=resources&group=${encodeURIComponent(groupId)}${yearId ? `&year=${encodeURIComponent(yearId)}` : ""}`;

/** The Day planner on the first day of a moved pass's line: the check's own lines only, other checks' `from` is a range's. */
const dayOfMovedPass = (code: string, from: string | undefined): string | null => (code === "PUB_MOVED_CLASHES" && from ? `/admin/lessons?date=${encodeURIComponent(from)}` : null);

export function GateList({ gates, yearId }: { gates: readonly GateItem[]; yearId?: string }) {
  const t = useTranslations("publishing");
  if (gates.length === 0) {
    return <p className="text-sm">{t("gatesNone")}</p>;
  }
  return (
    <ul className="space-y-2" aria-label={t("gatesTitle")}>
      {gates.map((gate) => {
        const Icon = ICON[gate.severity];
        const more = gate.count - gate.items.length;
        return (
          <li key={gate.code} className={cn("rounded-md border p-3 text-sm", TONE[gate.severity])}>
            <div className="flex items-start gap-2">
              <Icon className={cn("mt-0.5 size-4 shrink-0", ICON_TONE[gate.severity])} aria-hidden />
              <div className="min-w-0 flex-1 space-y-1">
                <p>
                  <span className="font-medium">{t(`severity.${gate.severity}`)}:</span>{" "}
                  {KNOWN_CODES.has(gate.code) && t.has(`gates.${gate.code}`) ? t(`gates.${gate.code}`, { count: gate.count, severity: gate.severity }) : t("gateUnknown")}
                </p>
                {gate.items.length > 0 ? (
                  <ul className="list-disc space-y-0.5 pl-5 text-xs">
                    {gate.items.map((item, index) => (
                      <li key={`${gate.code}-${index}`}>
                        {item.label}
                        {item.groupId ? (
                          <>
                            {" "}
                            {/* A new tab: the review stays where it is while the lesson is moved. */}
                            <Link className="underline underline-offset-2" href={weekOfGroup(item.groupId, yearId)} target="_blank" rel="noopener">
                              {t("gateOpenWeek")}
                              <span className="sr-only"> {t("gateNewTab", { entry: item.label })}</span>
                            </Link>
                          </>
                        ) : null}
                        {dayOfMovedPass(gate.code, item.from) ? (
                          <>
                            {" "}
                            <Link className="underline underline-offset-2" href={dayOfMovedPass(gate.code, item.from)!} target="_blank" rel="noopener">
                              {t("gateOpenDay")}
                              <span className="sr-only"> {t("gateNewTab", { entry: item.label })}</span>
                            </Link>
                          </>
                        ) : null}
                      </li>
                    ))}
                    {more > 0 ? <li>{t("gateMore", { count: more })}</li> : null}
                  </ul>
                ) : null}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
