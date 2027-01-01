"use client";

import { useState } from "react";
import { AbsenceCards, useAbsenceForm } from "@/components/absence/absence-cards";
import { schoolToday } from "@/lib/scope-assessment-form";
import type { School } from "@/lib/types";
import { toDateString } from "@/lib/utils";

/*
 * A pupil of age reports their own absence: the two cards of the guardian's page, about the signed-in pupil alone. The page
 * draws this only for a pupil of age (profile.ofAge, the database's own yes or no), and the gateway and the database ask
 * the same; fetched with lazy(), so no other pupil downloads it.
 */
export function OwnAbsence({ pupilId, school }: { pupilId: string; school: School | null }) {
  const todayAt = (now: Date) => (school ? schoolToday(school.timezone, now) : toDateString(now));
  // Read when the page is drawn, and again when the gateway says that the day has passed.
  const [now, setNow] = useState(() => new Date());
  const today = todayAt(now);
  const form = useAbsenceForm();
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
      <AbsenceCards
        form={form}
        students={[{ id: pupilId, today, leaveHref: "#own-leave-request" }]}
        onPastDay={async () => {
          const next = new Date();
          setNow(next);
          // A clock that still says the same day cannot take the form anywhere: the gateway's own sentence is said then.
          return todayAt(next) !== today;
        }}
      />
    </div>
  );
}
