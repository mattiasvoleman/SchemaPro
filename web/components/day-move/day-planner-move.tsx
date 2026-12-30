"use client";

import { useProfile } from "@/components/profile-context";
import type { DayMovePlace } from "@/lib/day-move";
import type { DayLessonRow } from "@/lib/queries";
import { DayMoveDialog } from "./day-move-dialog";

/**
 * Flytta lektionen from a row of Dagsplanering: the row's instants read on the school's clock, which is the clock the gateway takes the new time on. `back` opens it on
 * where the lesson stood before it was first moved (Flytta tillbaka).
 */
export function DayPlannerMove({
  lesson,
  title,
  back,
  rooms,
  onClose,
}: {
  lesson: DayLessonRow;
  title: string;
  back: boolean;
  rooms: ReadonlyArray<{ id: string; name: string }>;
  onClose: () => void;
}) {
  const timeZone = useProfile().school?.timezone ?? "Europe/Stockholm";
  const clock = new Intl.DateTimeFormat("sv-SE", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const place = (date: string, startsAt: string, endsAt: string, roomId: string | null): DayMovePlace => ({
    date,
    startTime: clock.format(new Date(startsAt)),
    endTime: clock.format(new Date(endsAt)),
    roomId,
  });
  const { movedFromDate, movedFromStartsAt, movedFromEndsAt, movedFromRoomId } = lesson;
  return (
    <DayMoveDialog
      target={{
        lesson: { id: lesson.id, ...place(lesson.date, lesson.startsAt, lesson.endsAt, lesson.roomId) },
        title,
        back: back && movedFromDate && movedFromStartsAt && movedFromEndsAt ? place(movedFromDate, movedFromStartsAt, movedFromEndsAt, movedFromRoomId ?? null) : null,
      }}
      rooms={rooms}
      onClose={onClose}
    />
  );
}
