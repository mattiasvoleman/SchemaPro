"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarClock, Loader2 } from "lucide-react";
import { apiErrorText } from "@/lib/api-error-text";
import { dayChoices, endAfter, isClock, type DayMovePlace, type DayMoveStop } from "@/lib/day-move";
import { undoDayMove, useDayMove, useDayMovePreview } from "@/lib/day-move-queries";
import { toDateString } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

// Sentinel for "no room": Radix Select forbids an empty item value.
const NO_ROOM = "__none__";
const UNDO_TOAST_MS = 15_000;

export interface DayMoveDialogTarget {
  /** The lesson and where it stands now. */
  lesson: DayMovePlace & { id: string };
  /** Which lesson it is, as the list names it: subject, class and time. */
  title: string;
  /** Flytta tillbaka: where it stood before it was first moved; a room of null is one that was not kept. */
  back?: DayMovePlace | null;
}

/**
 * Flytta lektionen: one lesson to another time of its week, for this time only. The new time is asked about before anything is written: what stops it is listed and
 * closes the button, the ramtid and the meal make it Flytta ändå, and what else happens is said. The move can be undone from the message that follows it.
 */
export function DayMoveDialog({ target, rooms, onClose }: { target: DayMoveDialogTarget | null; rooms: ReadonlyArray<{ id: string; name: string }>; onClose: () => void }) {
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-lg">
        {target ? <DayMoveForm key={`${target.lesson.id}:${target.back ? "back" : "new"}`} target={target} rooms={rooms} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function DayMoveForm({ target, rooms, onClose }: { target: DayMoveDialogTarget; rooms: ReadonlyArray<{ id: string; name: string }>; onClose: () => void }) {
  const t = useTranslations("dayMove");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const client = useQueryClient();
  const { lesson, back } = target;

  const opened = back ?? lesson;
  const [date, setDate] = useState(opened.date);
  const [startTime, setStartTime] = useState(opened.startTime);
  const [endTime, setEndTime] = useState(opened.endTime);
  const [room, setRoom] = useState((back ? (back.roomId ?? lesson.roomId) : lesson.roomId) ?? NO_ROOM);

  const filled = isClock(startTime) && isClock(endTime);
  const backwards = filled && endTime <= startTime;
  const moved = date !== lesson.date || startTime !== lesson.startTime || endTime !== lesson.endTime;
  const place: DayMovePlace | null = filled && !backwards && moved ? { date, startTime, endTime, roomId: room === NO_ROOM ? null : room } : null;
  const preview = useDayMovePreview(lesson.id, place);
  const move = useDayMove(lesson.id);
  const verdict = place ? preview.data : undefined;
  const rules = verdict?.rules ?? [];
  const ready = verdict !== undefined && !preview.isFetching && verdict.stops.length === 0;

  const today = toDateString(new Date());
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

  const stopText = (stop: DayMoveStop): string => {
    if (stop.kind === "OTHER_SCHOOL") {
      const schools = (stop.schools ?? []).join(", ");
      if (stop.resource === "TEACHER") return t("stop.OTHER_SCHOOL_TEACHER", { schools });
      return schools ? t("stop.OTHER_SCHOOL_LENT", { schools }) : t("stop.OTHER_SCHOOL_BORROWED");
    }
    const reason = t(`stop.${stop.kind}`);
    const other = stop.other;
    return other ? t("stop.with", { reason, subject: other.subjectName, className: other.className, start: other.start, end: other.end }) : reason;
  };

  // Runs from the message's button, when the dialog is closed: it reads nothing of the form.
  const undo = async (from: DayMovePlace) => {
    try {
      const { stops, rules: broken } = await undoDayMove(client, lesson.id, from);
      if (stops.length > 0) toast.error(t("undoBlocked"), { description: stops.map(stopText).join(" ") });
      else if (broken.length > 0) toast.warning(t("undone"), { description: broken.map((rule) => t(`rule.${rule}`)).join(" ") });
      else toast.success(t("undone"));
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const submit = async () => {
    if (!place || !verdict || !ready || move.isPending) return;
    const from: DayMovePlace = { date: lesson.date, startTime: lesson.startTime, endTime: lesson.endTime, roomId: lesson.roomId };
    try {
      await move.mutateAsync({ ...place, version: verdict.version, ...(rules.length > 0 ? { accept: rules } : {}) });
      toast.success(t("moved"), { duration: UNDO_TOAST_MS, action: { label: t("undo"), onClick: () => void undo(from) } });
      onClose();
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
      // Whatever refused it, the answer on the screen is no longer the answer.
      await client.invalidateQueries({ queryKey: ["dayMove", lesson.id] });
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t(back ? "backTitle" : "title")}</DialogTitle>
        <DialogDescription>{t("description", { lesson: target.title })}</DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        <FormField id="day-move-date" label={t("day")}>
          {(control) => (
            <Select value={date} onValueChange={setDate}>
              <SelectTrigger {...control}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {dayChoices(lesson.date, back?.date).map((day) => (
                  <SelectItem key={day} value={day} disabled={day < today}>
                    {weekday.format(new Date(`${day}T00:00:00Z`))}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField id="day-move-start" label={t("start")}>
            {(control) => (
              <Input
                {...control}
                type="time"
                value={startTime}
                onChange={(event) => {
                  const next = event.target.value;
                  setStartTime(next);
                  if (isClock(next)) setEndTime(endAfter(next, lesson));
                }}
              />
            )}
          </FormField>
          <FormField id="day-move-end" label={t("end")} error={backwards ? t("endBeforeStart") : undefined}>
            {(control) => <Input {...control} type="time" value={endTime} onChange={(event) => setEndTime(event.target.value)} />}
          </FormField>
        </div>
        <FormField id="day-move-room" label={t("room")} hint={back && back.roomId === null ? t("roomNotSaved") : undefined}>
          {(control) => (
            <Select value={room} onValueChange={setRoom}>
              <SelectTrigger {...control}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_ROOM}>{t("noRoom")}</SelectItem>
                {rooms.map((one) => (
                  <SelectItem key={one.id} value={one.id}>
                    {one.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </FormField>

        {/* Live and always there, so that what comes in it is read out; the notices inside have no role of their own. */}
        <div aria-live="polite" aria-busy={place !== null && preview.isFetching} className="space-y-3">
          {!moved ? (
            <p className="text-sm text-muted-foreground">{t("sameTime")}</p>
          ) : place === null ? null : preview.isError ? (
            <Notice tone="destructive" role={null}>
              {apiErrorText(preview.error, tCommon)}
            </Notice>
          ) : !verdict ? (
            <p className="text-sm text-muted-foreground">{t("checking")}</p>
          ) : (
            <>
              {verdict.stops.length > 0 ? (
                <Notice tone="destructive" role={null} title={t("stopsTitle")}>
                  <ul className="list-disc pl-4">
                    {verdict.stops.map((stop, index) => (
                      <li key={index}>{stopText(stop)}</li>
                    ))}
                  </ul>
                </Notice>
              ) : null}
              {rules.length > 0 ? (
                <Notice tone="warning" role={null} title={t("rulesTitle")}>
                  <ul className="list-disc pl-4">
                    {rules.map((rule) => (
                      <li key={rule}>{t(`rule.${rule}`)}</li>
                    ))}
                  </ul>
                </Notice>
              ) : null}
              {verdict.notices.length > 0 ? (
                <Notice role={null} title={t("noticesTitle")}>
                  <ul className="list-disc pl-4">
                    {verdict.notices.map((notice) => (
                      <li key={notice}>{t(`notice.${notice}`)}</li>
                    ))}
                  </ul>
                </Notice>
              ) : null}
              {verdict.stops.length === 0 && rules.length === 0 ? <p className="text-sm text-muted-foreground">{t("free")}</p> : null}
            </>
          )}
        </div>
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {tCommon("cancel")}
        </Button>
        <Button onClick={() => void submit()} disabled={!ready || move.isPending} data-writes="DRIFT">
          {move.isPending ? <Loader2 className="animate-spin" /> : <CalendarClock />}
          {t(rules.length > 0 ? "moveAnyway" : "move")}
        </Button>
      </DialogFooter>
    </>
  );
}
