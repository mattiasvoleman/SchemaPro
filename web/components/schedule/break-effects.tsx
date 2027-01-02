"use client";

import { useLocale, useTranslations } from "next-intl";
import type { SchoolBreakEffects } from "@/lib/queries";
import { RemovedLessons } from "@/components/schedule/removed-lessons";

/** Whether a preview holds anything to read before the save. */
export function worthAsking(effects: SchoolBreakEffects): boolean {
  return (
    effects.removedCalendarLessons > 0 ||
    (effects.restoredLessons ?? 0) > 0 ||
    (effects.restoredCancelled ?? 0) > 0 ||
    (effects.notRestored?.length ?? 0) > 0
  );
}

/**
 * What a save of a lov does to the calendar, in sentences: said before it (`preview`, in the present) and after it (in
 * the past). The numbers are the gateway's own: the preview walks the same road as the save and rolls it back.
 *
 * The lessons it names are in BreakLists, which goes outside the live region these sentences are read from: a region
 * reads all it holds, and a hundred rows are not an announcement. Before a save the sentences say that a list follows.
 */
export function BreakEffects({ effects, preview = false }: { effects: SchoolBreakEffects; preview?: boolean }) {
  const t = useTranslations("breaks.effects");
  const tc = useTranslations("breaks.calendar");
  const locale = useLocale();
  const extra = effects.removedExtraOrMovedLessons?.length ?? 0;
  const logged = effects.removedLoggedLessons?.length ?? 0;
  const day = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { day: "numeric", month: "short", timeZone: "UTC" });
  const date = (iso: string) => day.format(new Date(`${iso}T00:00:00Z`));
  const period = (from: string, to: string) => (from === to ? date(from) : `${date(from)}–${date(to)}`);
  const key = (name: string) => (preview ? `${name}Preview` : name);
  const kept = effects.keptLessons;
  const stays = kept ? kept.begun + kept.cancelled + kept.registered : 0;

  return (
    <div className="space-y-1">
      {preview && effects.removedCalendarLessons > 0 ? <p>{t("removedPreview", { count: effects.removedCalendarLessons })}</p> : null}
      {preview && (effects.lessonsWithSubstitute ?? 0) > 0 ? <p>{t("substitutes", { count: effects.lessonsWithSubstitute! })}</p> : null}
      {preview && (effects.lessonsWithMovedPupils ?? 0) > 0 ? <p>{t("movedPupils", { count: effects.lessonsWithMovedPupils! })}</p> : null}
      {preview && (effects.questionsClosed ?? 0) > 0 ? <p>{t("questions", { count: effects.questionsClosed! })}</p> : null}
      {preview && extra > 0 ? <p className="sr-only">{tc("listed", { count: extra })}</p> : null}
      {preview && logged > 0 ? <p className="sr-only">{t("listedLogged", { count: logged })}</p> : null}
      {stays > 0 ? <p>{t(key("kept"), { begun: kept!.begun, registered: kept!.registered, cancelled: kept!.cancelled })}</p> : null}
      {(effects.restoredLessons ?? 0) > 0 ? <p>{t(key("restored"), { count: effects.restoredLessons! })}</p> : null}
      {(effects.restoredCancelled ?? 0) > 0 ? <p>{t(key("restoredCancelled"), { count: effects.restoredCancelled! })}</p> : null}
      {(effects.notRestored ?? []).map((left) => (
        <p key={`${left.reason}-${left.from}`}>{t(`notRestored.${left.reason}`, { period: period(left.from, left.to) })}</p>
      ))}
      {/* Notices that could not be written told nobody, whatever the count of those who should have had one. */}
      {!preview && !effects.notificationsFailed && (effects.notified ?? 0) > 0 ? <p>{t("notified", { count: effects.notified! })}</p> : null}
      {effects.notificationsFailed ? <p>{t("notificationsFailed")}</p> : null}
    </div>
  );
}

/** The lessons a save takes that someone has to know of: the extra and moved-in ones, and the ones with a log. */
export function BreakLists({ effects, preview = false }: { effects: SchoolBreakEffects; preview?: boolean }) {
  return (
    <>
      <RemovedLessons lessons={effects.removedExtraOrMovedLessons ?? []} preview={preview} />
      <RemovedLessons lessons={effects.removedLoggedLessons ?? []} preview={preview} logged />
    </>
  );
}

/** The two choices of a save that closes or opens days, both on until turned off. */
export function BreakChoices({
  effects,
  fill,
  notify,
  onFill,
  onNotify,
}: {
  effects: SchoolBreakEffects;
  fill: boolean;
  notify: boolean;
  onFill: (value: boolean) => void;
  onNotify: (value: boolean) => void;
}) {
  const t = useTranslations("breaks.effects");
  const opens = (effects.restoredLessons ?? 0) + (effects.restoredCancelled ?? 0) > 0;
  const tells = (effects.notified ?? 0) > 0;
  if (!opens && !tells) return null;
  return (
    <div className="space-y-2">
      {opens ? (
        <div className="flex items-start gap-3">
          <input id="break-fill" type="checkbox" className="mt-1 size-4 accent-primary" checked={fill} onChange={(event) => onFill(event.target.checked)} />
          <label htmlFor="break-fill" className="text-sm leading-relaxed">
            {t("fill")}
          </label>
        </div>
      ) : null}
      {tells ? (
        <div className="flex items-start gap-3">
          <input id="break-notify" type="checkbox" className="mt-1 size-4 accent-primary" checked={notify} onChange={(event) => onNotify(event.target.checked)} />
          <label htmlFor="break-notify" className="text-sm leading-relaxed">
            {t("notify", { count: effects.notified! })}
          </label>
        </div>
      ) : null}
    </div>
  );
}
