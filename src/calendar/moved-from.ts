/**
 * WHERE A LESSON MOVED FOR ITS DAY STOOD (V1a, CalendarLessons.movedFrom*, 20270416090000). The first move writes the day, the clock and the room it found; a later move leaves
 * them; a move back to that clock takes them off, whatever the room is then. A change of the room alone is no move (Byt sal keeps no trace either).
 */
export interface StandingLesson {
  date: Date;
  startsAt: Date;
  endsAt: Date;
  roomId: string | null;
  movedFromDate: Date | null;
  movedFromStartsAt: Date | null;
  movedFromEndsAt: Date | null;
  movedFromRoomId: string | null;
}

export interface MovedFrom {
  movedFromDate: Date | null;
  movedFromStartsAt: Date | null;
  movedFromEndsAt: Date | null;
  movedFromRoomId: string | null;
}

/** The four columns of `lesson` once it stands from `startsAt` to `endsAt`. */
export function movedFromAfter(lesson: StandingLesson, to: { startsAt: Date; endsAt: Date }): MovedFrom {
  const origin =
    lesson.movedFromDate && lesson.movedFromStartsAt && lesson.movedFromEndsAt
      ? { date: lesson.movedFromDate, startsAt: lesson.movedFromStartsAt, endsAt: lesson.movedFromEndsAt, roomId: lesson.movedFromRoomId }
      : { date: lesson.date, startsAt: lesson.startsAt, endsAt: lesson.endsAt, roomId: lesson.roomId };
  if (to.startsAt.getTime() === origin.startsAt.getTime() && to.endsAt.getTime() === origin.endsAt.getTime()) {
    return { movedFromDate: null, movedFromStartsAt: null, movedFromEndsAt: null, movedFromRoomId: null };
  }
  return { movedFromDate: origin.date, movedFromStartsAt: origin.startsAt, movedFromEndsAt: origin.endsAt, movedFromRoomId: origin.roomId };
}
