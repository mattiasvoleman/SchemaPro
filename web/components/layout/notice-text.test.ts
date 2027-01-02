import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { noticeHref, noticeText, type NotificationRow } from "./notice-text";

/*
 * What a notice about an alarm says, with the real messages. A guardian is told
 * THAT the school had an alarm and that it ended, and when: never what kind of
 * alarm it was (the product's decision), whatever the notice's meta carries.
 */

const startedAt = "2027-01-12T09:14:00.000Z";
const endedAt = "2027-01-12T09:31:00.000Z";
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const row = (type: NotificationRow["type"], meta: Record<string, unknown>): NotificationRow => ({ id: "n-1", type, meta, readAt: null, createdAt: startedAt });
const say = (language: "sv" | "en", entry: NotificationRow) => {
  const t = createTranslator({ locale: language, messages: language === "sv" ? sv : en, namespace: "notifications" });
  return noticeText(entry, (key, values) => t(key as never, values as never));
};

describe("the guardian's notice after an alarm", () => {
  for (const kind of ["EVACUATION", "LOCKDOWN"]) {
    it(`says that there was an alarm and that it ended, and when, and not what kind (${kind})`, () => {
      const entry = row("CRISIS_GUARDIAN_AFTER", { kind, startedAt, endedAt });
      expect(say("sv", entry)).toBe(`Skolan hade ett larm kl ${time(startedAt)}–${time(endedAt)}. Det är avslutat.`);
      expect(say("en", entry)).toBe(`The school had an alarm at ${time(startedAt)}–${time(endedAt)}. It has ended.`);
      for (const text of [say("sv", entry), say("en", entry)]) expect(text).not.toMatch(/inrymning|utrymning|lockdown|evacuation|skarpt|övning|drill|live/i);
    });
  }

  it("is the same sentence whatever the meta holds, even a kind and a mode it should not", () => {
    const plain = say("sv", row("CRISIS_GUARDIAN_AFTER", { startedAt, endedAt }));
    expect(say("sv", row("CRISIS_GUARDIAN_AFTER", { kind: "LOCKDOWN", mode: "DRILL", startedAt, endedAt }))).toBe(plain);
  });

  it("keeps the staff's notices naming the kind, which they are to act on", () => {
    expect(say("sv", row("CRISIS_ALARM", { kind: "LOCKDOWN", mode: "LIVE", startedAt }))).toContain("inrymning");
    expect(say("sv", row("CRISIS_ENDED", { kind: "EVACUATION", mode: "DRILL", startedAt, endedAt }))).toBe(`Övningen (utrymning) avslutades kl ${time(endedAt)}.`);
    expect(say("en", row("CRISIS_ALARM", { kind: "EVACUATION", mode: "DRILL", startedAt }))).toContain("evacuation");
  });
});

describe("the notice of a pupil moved to a parallel lesson for a day (Elevens lektion för dagen)", () => {
  // The server writes the lesson the pupil is on now as subjectName: Engelska after a move, Svenska after Ångra.
  const meta = { subjectName: "Engelska", fromSubjectName: "Svenska", toSubjectName: "Engelska", startsAt: startedAt, studentName: "Alva Andersson", movedByName: "Rektor Rask" };

  it("says which lesson the pupil is on now, in both languages", () => {
    expect(say("sv", row("LESSON_PUPIL_MOVED", meta))).toMatch(/^En elevs lektion .* är nu Engelska\.$/);
    expect(say("en", row("LESSON_PUPIL_MOVED", meta))).toMatch(/^A pupil.s lesson \(.*\) is now Engelska\.$/);
  });

  it("says the lesson they are back on when the move is undone, in the same sentence", () => {
    const undone = { ...meta, subjectName: "Svenska", undone: true };
    expect(say("sv", row("LESSON_PUPIL_MOVED", undone))).toMatch(/är nu Svenska\.$/);
    expect(say("en", row("LESSON_PUPIL_MOVED", undone))).toMatch(/is now Svenska\.$/);
  });

  it("never says the pupil or who moved them, even if a newer gateway puts them in the meta", () => {
    for (const text of [say("sv", row("LESSON_PUPIL_MOVED", meta)), say("en", row("LESSON_PUPIL_MOVED", meta))]) {
      expect(text).not.toMatch(/Alva|Andersson|Rask/);
    }
  });
});

describe("where an alarm leads (Krisläge), and an administrator who teaches (Users.teaches)", () => {
  const alarm = row("CRISIS_ALARM", { kind: "EVACUATION", mode: "LIVE", startedAt: "2027-01-12T09:14:00.000Z" });
  const ended = row("CRISIS_ENDED", { kind: "EVACUATION", mode: "LIVE", startedAt: "2027-01-12T09:14:00.000Z", endedAt: "2027-01-12T09:40:00.000Z" });

  it("leads an administrator to the live view, a teacher to the groups, and a reader with no role to the teacher's", () => {
    for (const entry of [alarm, ended]) {
      expect(noticeHref(entry, "SCHOOL_ADMIN")).toBe("/admin/crisis");
      expect(noticeHref(entry, "SCHOOL_ADMIN", false)).toBe("/admin/crisis");
      expect(noticeHref(entry, "TEACHER")).toBe("/teacher/crisis");
      expect(noticeHref(entry)).toBe("/teacher/crisis");
    }
  });

  it("leads an administrator who teaches to the roll call of her own groups, where the leadership's view is one link away", () => {
    for (const entry of [alarm, ended]) expect(noticeHref(entry, "SCHOOL_ADMIN", true)).toBe("/teacher/crisis");
  });

  it("changes nothing of where a teacher, a pupil or a guardian is led by the mark, which only an administrator has", () => {
    expect(noticeHref(alarm, "TEACHER", true)).toBe("/teacher/crisis");
    expect(noticeHref(alarm, "TEACHER", false)).toBe("/teacher/crisis");
  });

  it("leaves a notice that is not an alarm where it was, whatever the mark: a guardian's refusal is the administrator's link", () => {
    const refused = row("LEAVE_CONSENT_REFUSED", { requestId: "r-1", studentName: "Ada Berg" });
    expect(noticeHref(refused, "SCHOOL_ADMIN", true)).toBe("/admin/leave?filter=GUARDIAN_DECLINED");
    expect(noticeHref(refused, "SCHOOL_ADMIN", false)).toBe("/admin/leave?filter=GUARDIAN_DECLINED");
    // LEAVE_REQUESTED has no link for any role, and the mark does not give it one.
    const requested = row("LEAVE_REQUESTED", { requestId: "r-1" });
    expect(noticeHref(requested, "SCHOOL_ADMIN", true)).toBeUndefined();
    expect(noticeHref(requested, "TEACHER")).toBeUndefined();
  });
});

describe("the expedition's notice of days that clash with a lesson (Lokal)", () => {
  // The hirer is not a user and a notice goes on as e-mail and push: if a newer gateway puts a name or a room in the meta, the
  // sentence still must not say it.
  const meta = { days: 3, organisation: "Exempelby innebandy", contactName: "Kim Kontakt", roomName: "Idrottshallen" };

  it("says how many days clash, in both languages, with the plural right", () => {
    expect(say("sv", row("EXTERNAL_BOOKING_CLASH", meta))).toBe("3 dagar av externa bokningar står nu i en sal som har en lektion. Se Externa bokningar.");
    expect(say("en", row("EXTERNAL_BOOKING_CLASH", meta))).toBe("3 days of external bookings now stand in a room that has a lesson. See External bookings.");
    expect(say("sv", row("EXTERNAL_BOOKING_CLASH", { days: 1 }))).toContain("1 dag av externa bokningar");
    expect(say("en", row("EXTERNAL_BOOKING_CLASH", { days: 1 }))).toContain("1 day of external bookings");
  });

  it("never says the hirer, the contact or the room", () => {
    for (const text of [say("sv", row("EXTERNAL_BOOKING_CLASH", meta)), say("en", row("EXTERNAL_BOOKING_CLASH", meta))]) {
      expect(text).not.toMatch(/Exempelby|Kim|Kontakt|Idrottshallen/);
    }
  });

  it("leads to the list of external bookings, and says nothing of a number it was not given", () => {
    expect(noticeHref(row("EXTERNAL_BOOKING_CLASH", meta))).toBe("/admin/external-bookings");
    expect(say("sv", row("EXTERNAL_BOOKING_CLASH", {}))).toContain("0 dagar");
  });
});

describe("the guardian's notice of a message to confirm (Kvittens)", () => {
  const title = "Utflykten på torsdag";
  // A pupil's name and the text of the message are not in a notice's meta; if a newer gateway puts them there, the sentence still must not say them.
  const meta = { requestId: "r-1", title, studentName: "Ada Berg", body: "Ta med matsäck" };

  it("says that the school asks for a confirmation and what it is called, in both languages", () => {
    expect(say("sv", row("ACK_REQUESTED", meta))).toBe(`Skolan ber dig bekräfta: ${title}`);
    expect(say("en", row("ACK_REQUESTED", meta))).toBe(`The school asks you to confirm: ${title}`);
  });

  it("reminds once, in words that tell it from the request", () => {
    expect(say("sv", row("ACK_REMINDER", meta))).toBe(`Påminnelse: skolan väntar på din bekräftelse av ${title}`);
    expect(say("en", row("ACK_REMINDER", meta))).toBe(`Reminder: the school is waiting for your confirmation of ${title}`);
  });

  it("never says a pupil or the text of the message", () => {
    for (const type of ["ACK_REQUESTED", "ACK_REMINDER"] as const) {
      for (const text of [say("sv", row(type, meta)), say("en", row(type, meta))]) expect(text).not.toMatch(/Ada|Berg|matsäck/);
    }
  });

  it("leads both to the guardian's list, whoever the reader is", () => {
    for (const type of ["ACK_REQUESTED", "ACK_REMINDER"] as const) {
      expect(noticeHref(row(type, meta))).toBe("/guardian/acknowledgements");
      expect(noticeHref(row(type, meta), "GUARDIAN")).toBe("/guardian/acknowledgements");
    }
  });
});

describe("the guardian's notices of a leave request that asks for consent (Ledighetspolicy)", () => {
  // Who applied and who answered are not in a notice's meta; if a newer gateway puts them there, the sentence still must not say them.
  const meta = {
    leaveRequestId: "l-1",
    studentName: "Ada Berg",
    startDate: "2027-03-01",
    endDate: "2027-03-05",
    requestedBy: "Gun Berg",
    refusedBy: "Tom Berg",
  };
  const TYPES = ["LEAVE_CONSENT_REQUESTED", "LEAVE_CONSENT_REMINDER", "LEAVE_CONSENT_REFUSED"] as const;

  it("asks for the consent, naming the child and the days, in both languages", () => {
    expect(say("sv", row("LEAVE_CONSENT_REQUESTED", meta))).toBe("Skolan ber dig samtycka till en ledighetsansökan för Ada Berg (2027-03-01 – 2027-03-05).");
    expect(say("en", row("LEAVE_CONSENT_REQUESTED", meta))).toBe("The school asks you to consent to a leave request for Ada Berg (2027-03-01 – 2027-03-05).");
  });

  it("reminds in words that tell it from the request", () => {
    expect(say("sv", row("LEAVE_CONSENT_REMINDER", meta))).toBe("Påminnelse: ledighetsansökan för Ada Berg (2027-03-01 – 2027-03-05) väntar på ditt samtycke.");
    expect(say("en", row("LEAVE_CONSENT_REMINDER", meta))).toBe("Reminder: the leave request for Ada Berg (2027-03-01 – 2027-03-05) is waiting for your consent.");
  });

  it("tells whoever applied that the request was ended because a guardian did not consent, and not which", () => {
    expect(say("sv", row("LEAVE_CONSENT_REFUSED", meta))).toBe(
      "Ledighetsansökan för Ada Berg (2027-03-01 – 2027-03-05) har avslutats, eftersom en vårdnadshavare inte samtyckte.",
    );
    expect(say("en", row("LEAVE_CONSENT_REFUSED", meta))).toBe(
      "The leave request for Ada Berg (2027-03-01 – 2027-03-05) has been ended because a guardian did not consent.",
    );
  });

  it("never says who applied or who answered, whatever the meta carries", () => {
    for (const type of TYPES) {
      for (const text of [say("sv", row(type, meta)), say("en", row(type, meta))]) expect(text).not.toMatch(/Gun|Tom|undefined/);
    }
  });

  it("leaves a missing name or date empty rather than printing undefined", () => {
    for (const text of [say("sv", row("LEAVE_CONSENT_REQUESTED", {})), say("en", row("LEAVE_CONSENT_REFUSED", {}))]) {
      expect(text).not.toMatch(/undefined|null/);
    }
  });

  it("leads all three to the guardian's page, where the requests are listed, when the reader's role is not given", () => {
    for (const type of TYPES) {
      expect(noticeHref(row(type, meta))).toBe("/guardian");
      expect(noticeHref(row(type, meta), "GUARDIAN")).toBe("/guardian");
    }
  });

  // The "no" is the one of the three that reaches someone who is not a guardian: whoever filed the request.
  it("leads the administrator who filed the request to the tab of ended requests, and a pupil nowhere, since they list theirs on no page", () => {
    expect(noticeHref(row("LEAVE_CONSENT_REFUSED", meta), "SCHOOL_ADMIN")).toBe("/admin/leave?filter=GUARDIAN_DECLINED");
    expect(noticeHref(row("LEAVE_CONSENT_REFUSED", meta), "STUDENT")).toBeUndefined();
    expect(noticeHref(row("LEAVE_CONSENT_REFUSED", meta), "TEACHER")).toBeUndefined();
  });

  it("leaves the two notices that ask a guardian for consent on the guardian's page whatever the role says", () => {
    for (const type of ["LEAVE_CONSENT_REQUESTED", "LEAVE_CONSENT_REMINDER"] as const) {
      expect(noticeHref(row(type, meta), "SCHOOL_ADMIN")).toBe("/guardian");
    }
  });
});

/*
 * The notice to rektor and the full administrators that the fixed cleanings are paused (P4, FIXED_CLEANINGS_PAUSE): which of the two it is, with the real messages, and where it
 * leads. It says no figure and no person; the page has what is held back.
 */
describe("the administrator's notice about the pause of the fixed cleanings", () => {
  it("says ahead of the day that they are paused from 1 January 2027 for a school that has not decided, in both languages", () => {
    const entry = row("FIXED_CLEANINGS_PAUSE", { phase: "AHEAD", pausedFrom: "2027-01-01" });
    expect(say("sv", entry)).toBe("Från 1 januari 2027 pausas de fasta städningarna för en skola som inte har beslutat före dess. Besluta under Dataskydd.");
    expect(say("en", entry)).toBe("From 1 January 2027 the fixed cleanings are paused for a school that has not decided before then. Decide under Data protection.");
  });

  it("says when it has started that they are paused since 1 January 2027 for a school that has not decided, a rule that stays true after the school has decided", () => {
    const entry = row("FIXED_CLEANINGS_PAUSE", { phase: "STARTED", pausedFrom: "2027-01-01" });
    expect(say("sv", entry)).toBe("Sedan 1 januari 2027 är de fasta städningarna pausade för en skola som inte har beslutat. Besluta under Dataskydd.");
    expect(say("en", entry)).toBe("Since 1 January 2027 the fixed cleanings are paused for a school that has not decided. Decide under Data protection.");
  });

  it("reads a notice with no meta, or a phase it does not know, as the one a week ahead: the milder sentence, never a blank", () => {
    for (const meta of [{}, { phase: "SOMETHING" }]) {
      expect(say("sv", row("FIXED_CLEANINGS_PAUSE", meta))).toMatch(/^Från 1 januari 2027 pausas de fasta städningarna/);
    }
  });

  it("leads to the page where the school decides, for whoever reads it", () => {
    expect(noticeHref(row("FIXED_CLEANINGS_PAUSE", { phase: "AHEAD" }), "SCHOOL_ADMIN", false)).toBe("/admin/dataskydd");
  });
});

describe("a colleague's yes, when the colleague is also at another school then", () => {
  const meta = { startsAt: startedAt, lessonCount: 1, acceptedByName: "Anna Lind" };
  const when = new Date(startedAt).toLocaleString();

  it("says the school's name, for one lesson and for several", () => {
    const one = row("COVER_REQUEST_ACCEPTED", { ...meta, otherSchools: "Norraskolan" });
    expect(say("sv", one)).toBe(`Anna Lind har tackat ja till lektionen från ${when} och står också på Norraskolan den tiden.`);
    expect(say("en", one)).toBe(`Anna Lind said yes to the lesson from ${when}, and is also at Norraskolan at that time.`);
    const three = row("COVER_REQUEST_ACCEPTED", { ...meta, lessonCount: 3, otherSchools: "Norraskolan" });
    expect(say("sv", three)).toBe(`Anna Lind har tackat ja till de 3 lektionerna från ${when} och står också på Norraskolan någon av tiderna.`);
    expect(say("en", three)).toBe(`Anna Lind said yes to the 3 lessons from ${when}, and is also at Norraskolan at one of those times.`);
  });

  it("says nothing of a school when the notice names none", () => {
    const none = row("COVER_REQUEST_ACCEPTED", meta);
    expect(say("sv", none)).toBe(`Anna Lind har tackat ja till lektionen från ${when}.`);
    expect(say("en", none)).toBe(`Anna Lind said yes to the lesson from ${when}.`);
  });
});

describe("the daily summary of Kommande (COMING_DIGEST)", () => {
  const meta = { day: "2027-01-12" };

  it("leads a pupil to the pupil's own page and a guardian to the guardian's", () => {
    expect(noticeHref(row("COMING_DIGEST", meta), "STUDENT")).toBe("/student");
    expect(noticeHref(row("COMING_DIGEST", meta), "GUARDIAN")).toBe("/guardian");
  });

  it("says that something changed, and nothing of which child, subject or day", () => {
    expect(say("sv", row("COMING_DIGEST", meta))).toBe("Något i Kommande har lagts till, flyttats, strukits eller tagits bort.");
    expect(say("en", row("COMING_DIGEST", meta))).not.toMatch(/\d/);
    expect(say("en", row("COMING_DIGEST", meta))).toMatch(/Coming up/);
  });
});

describe("a guardian's notice names the children it is about", () => {
  const meta = { subjectName: "Matematik", startsAt: startedAt };
  const when = new Date(startedAt).toLocaleString();
  const ada = { id: "a", name: "Ada" };
  const bo = { id: "b", name: "Bo" };

  it("puts one name, or the names of several, before the sentence, in both languages", () => {
    expect(say("sv", row("LESSON_CANCELLED", { ...meta, children: [ada] }))).toBe(`Ada: Matematik den ${when} ställdes in.`);
    expect(say("sv", row("LESSON_CANCELLED", { ...meta, children: [ada, bo] }))).toBe(`Ada och Bo: Matematik den ${when} ställdes in.`);
    expect(say("en", row("LESSON_CANCELLED", { ...meta, children: [ada, bo, { id: "c", name: "Cy" }] }))).toBe(`Ada, Bo and Cy: Matematik on ${when} was cancelled.`);
  });

  it("is the sentence as before where the meta names nobody, and after a named pupil is gone", () => {
    for (const children of [undefined, []]) {
      expect(say("sv", row("LESSON_CANCELLED", { ...meta, children }))).toBe(`Matematik den ${when} ställdes in.`);
    }
  });

  it("does not say \"a pupil\" of a pupil it has just named", () => {
    expect(say("sv", row("LESSON_PUPIL_MOVED", { ...meta, children: [ada] }))).toBe(`Ada: Lektionen ${when} är nu Matematik.`);
    expect(say("en", row("LESSON_PUPIL_MOVED", { ...meta, children: [ada] }))).toBe(`Ada: The lesson (${when}) is now Matematik.`);
  });
});

describe("the notice of one lesson moved for the day", () => {
  const to = new Date(endedAt).toLocaleString();
  const from = new Date(startedAt).toLocaleString();
  const meta = { subjectName: "Matematik", startsAt: endedAt };

  it("says where the lesson stood and where it stands, and never the weekly schedule", () => {
    expect(say("sv", row("SCHEDULE_CHANGED", { ...meta, fromStartsAt: startedAt }))).toBe(`Matematik ${from} har flyttats till ${to}.`);
    expect(say("en", row("SCHEDULE_CHANGED", { ...meta, fromStartsAt: startedAt }))).toBe(`Matematik ${from} has been moved to ${to}.`);
  });

  it("says only where it stands in a notice written without the time it was moved from", () => {
    expect(say("sv", row("SCHEDULE_CHANGED", meta))).toBe(`Matematik har flyttats till ${to}.`);
    expect(say("en", row("SCHEDULE_CHANGED", meta))).toBe(`Matematik has been moved to ${to}.`);
  });

  it("says that it changed where it starts when it did before: its length or its room", () => {
    expect(say("sv", row("SCHEDULE_CHANGED", { ...meta, fromStartsAt: endedAt }))).toBe(`Matematik den ${to} har ändrats.`);
    expect(say("en", row("SCHEDULE_CHANGED", { ...meta, fromStartsAt: endedAt }))).toBe(`Matematik on ${to} was changed.`);
  });

  it("says an extra lesson as added or as not held, not as moved or changed (G6)", () => {
    const extra = { ...meta, fromStartsAt: endedAt };
    expect(say("sv", row("SCHEDULE_CHANGED", { ...extra, change: "ADDED" }))).toBe(`Extra lektion i Matematik den ${to}.`);
    expect(say("sv", row("SCHEDULE_CHANGED", { ...extra, change: "REMOVED" }))).toBe(`Den extra lektionen i Matematik den ${to} blir inte av.`);
    expect(say("en", row("SCHEDULE_CHANGED", { ...extra, change: "ADDED" }))).toBe(`Extra lesson in Matematik on ${to}.`);
    expect(say("en", row("SCHEDULE_CHANGED", { ...extra, change: "REMOVED" }))).toBe(`The extra lesson in Matematik on ${to} will not take place.`);
  });

  it("is the weekly schedule's sentence when the notice has no time: the weekly schedule is what changed", () => {
    expect(say("sv", row("SCHEDULE_CHANGED", { subjectName: "Matematik", dayOfWeek: 2, startTime: "08:00" }))).toBe("Veckoschemat för Matematik har ändrats.");
  });
});

describe("the notice that the schedule has changed", () => {
  const weekly = row("SCHEDULE_CHANGED", { subjectName: "Svenska", dayOfWeek: 2, startTime: "08:10", endTime: "09:00", date: "2027-03-09" });
  const moved = row("SCHEDULE_CHANGED", { subjectName: "Svenska", startsAt: "2027-03-10T07:10:00.000Z", fromStartsAt: "2027-03-09T07:10:00.000Z" });

  it("leads one who teaches to their own week, the one it names", () => {
    expect(noticeHref(weekly, "TEACHER")).toBe("/teacher?week=2027-03-09");
    expect(noticeHref(moved, "SCHOOL_ADMIN", true)).toBe("/teacher?week=2027-03-10");
    expect(noticeHref(row("SCHEDULE_CHANGED", { subjectName: "Svenska", dayOfWeek: 2 }), "TEACHER")).toBe("/teacher");
  });

  it("opens the week a handover of lessons begins, which is the day its notice names", () => {
    const handover = row("SCHEDULE_CHANGED", { subjectName: "Svenska", handoverId: "h", direction: "TO", fromDate: "2027-04-05" });
    expect(noticeHref(handover, "TEACHER")).toBe("/teacher?week=2027-04-05");
  });

  it.each(["GUARDIAN", "STUDENT", "SCHOOL_ADMIN"] as const)("leads nowhere for one who does not teach (%s)", (role) => {
    expect(noticeHref(weekly, role)).toBeUndefined();
  });
});

describe("a question about a consent, and a consent taken back", () => {
  it("asks for an answer and not for a confirmation when the notice is about a consent", () => {
    const asked = row("ACK_REQUESTED", { title: "Fotografering", consent: true });
    const reminded = row("ACK_REMINDER", { title: "Fotografering", consent: true });
    expect(say("sv", asked)).toBe("Skolan ber om ditt samtycke: Fotografering");
    expect(say("sv", reminded)).toBe("Påminnelse: skolan väntar på ditt svar om samtycke: Fotografering");
    expect(say("en", asked)).not.toMatch(/confirm/i);
    expect(say("sv", row("ACK_REQUESTED", { title: "Utflykten" }))).toBe("Skolan ber dig bekräfta: Utflykten");
  });

  const withdrawn = row("CONSENT_WITHDRAWN", { listId: "l-1", listTitle: "Fotografering", children: [{ id: "p-ada", name: "Ada Berg" }] });

  it("says whose consent was taken back, and the list", () => {
    expect(say("sv", withdrawn)).toBe("Ada Berg: Samtycket har tagits tillbaka i Rastra: Fotografering");
    expect(say("en", withdrawn)).toBe("Ada Berg: The consent was taken back in Rastra: Fotografering");
  });

  it("leads to the reader's consent lists", () => {
    expect(noticeHref(withdrawn, "TEACHER")).toBe("/teacher/checklists?tab=consents");
    expect(noticeHref(withdrawn, "SCHOOL_ADMIN", true)).toBe("/admin/checklists?tab=consents");
  });
});

describe("the notice of a week's substitute lessons told as one (G5c)", () => {
  const week = { subjectName: "Matematik", startsAt: "2027-01-11T07:00:00.000Z", groupName: "7A", roomName: "B204", lessonCount: 5, week: 2, lessons: [{}, {}] };
  const when = new Date(week.startsAt).toLocaleString();

  it("says how many, which week and the first, to the class and to the vikarie", () => {
    expect(say("sv", row("LESSON_SUBSTITUTE", week))).toBe(`5 lektioner har vikarie vecka 2, den första ${when}.`);
    expect(say("en", row("LESSON_SUBSTITUTE", week))).toBe(`5 lessons have a substitute teacher in week 2, the first on ${when}.`);
    expect(say("sv", row("LESSON_SUBSTITUTE", { ...week, cover: true }))).toBe(`Du har 5 nya vikariepass vecka 2, det första ${when}.`);
    expect(say("en", row("LESSON_SUBSTITUTE", { ...week, cover: true }))).toBe(`You have 5 new cover lessons in week 2, the first on ${when}.`);
  });

  it("leads one who teaches to that week, and nobody else anywhere", () => {
    expect(noticeHref(row("LESSON_SUBSTITUTE", week), "TEACHER")).toBe("/teacher?week=2027-01-11");
    expect(noticeHref(row("LESSON_SUBSTITUTE", { ...week, cover: true }), "SCHOOL_ADMIN", true)).toBe("/teacher?week=2027-01-11");
    expect(noticeHref(row("LESSON_SUBSTITUTE", week), "GUARDIAN")).toBeUndefined();
    expect(noticeHref(row("LESSON_SUBSTITUTE", week), "SCHOOL_ADMIN", false)).toBeUndefined();
    // One lesson is said and led as before.
    expect(noticeHref(row("LESSON_SUBSTITUTE", { subjectName: "Matematik", startsAt: week.startsAt }), "TEACHER")).toBeUndefined();
  });
});

describe("the notice of a week's vikariepass that an Ångra took away, told as one (D9)", () => {
  const week = { subjectName: "Matematik", startsAt: "2027-01-11T07:00:00.000Z", groupName: "7A", roomName: "B204", lessonCount: 5, week: 2, lessons: [{}, {}] };
  const when = new Date(week.startsAt).toLocaleString();

  it("says how many, which week and the first, and that they need not come", () => {
    expect(say("sv", row("LESSON_COVER_WITHDRAWN", week))).toBe(`5 vikariepass vecka 2 är avbokade, det första ${when}. Du behöver inte komma på dem.`);
    expect(say("en", row("LESSON_COVER_WITHDRAWN", week))).toBe(`5 cover lessons in week 2 are cancelled, the first on ${when}. You do not need to come to them.`);
  });

  it("leads one who teaches to that week; one pass leads nowhere, as before", () => {
    expect(noticeHref(row("LESSON_COVER_WITHDRAWN", week), "TEACHER")).toBe("/teacher?week=2027-01-11");
    expect(noticeHref(row("LESSON_COVER_WITHDRAWN", week), "SCHOOL_ADMIN", true)).toBe("/teacher?week=2027-01-11");
    expect(noticeHref(row("LESSON_COVER_WITHDRAWN", week), "SCHOOL_ADMIN", false)).toBeUndefined();
    expect(noticeHref(row("LESSON_COVER_WITHDRAWN", { subjectName: "Matematik", startsAt: week.startsAt, groupName: "7A", roomName: "B204" }), "TEACHER")).toBeUndefined();
  });
});

describe("the notice of a lov saved, moved or removed", () => {
  const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString();
  const lov = { change: "LOV", subjectName: "Sportlov", date: "2027-02-22" };

  it("names the lov and the days that lost lessons", () => {
    const meta = { ...lov, closedFrom: "2027-02-22", closedTo: "2027-02-26" };
    expect(say("sv", row("SCHEDULE_CHANGED", meta))).toBe(`Sportlov: lektioner ${day("2027-02-22")} – ${day("2027-02-26")} har tagits bort ur schemat.`);
    expect(say("en", row("SCHEDULE_CHANGED", meta))).toBe(`Sportlov: lessons ${day("2027-02-22")} – ${day("2027-02-26")} have been removed from the schedule.`);
  });

  it("names the days that got them back, one day said once", () => {
    const meta = { ...lov, openedFrom: "2027-02-22", openedTo: "2027-02-22" };
    expect(say("sv", row("SCHEDULE_CHANGED", meta))).toBe(`Sportlov: lektioner ${day("2027-02-22")} har lagts tillbaka i schemat.`);
    expect(say("en", row("SCHEDULE_CHANGED", meta))).toBe(`Sportlov: lessons ${day("2027-02-22")} are back in the schedule.`);
  });

  it("names both when a moved lov took and gave", () => {
    const meta = { ...lov, closedFrom: "2027-03-01", closedTo: "2027-03-02", openedFrom: "2027-02-22", openedTo: "2027-02-23" };
    expect(say("sv", row("SCHEDULE_CHANGED", meta))).toBe(
      `Sportlov: lektioner ${day("2027-03-01")} – ${day("2027-03-02")} har tagits bort ur schemat, och lektioner ${day("2027-02-22")} – ${day("2027-02-23")} har lagts tillbaka.`,
    );
    expect(say("en", row("SCHEDULE_CHANGED", meta))).toBe(
      `Sportlov: lessons ${day("2027-03-01")} – ${day("2027-03-02")} have been removed from the schedule, and lessons ${day("2027-02-22")} – ${day("2027-02-23")} are back.`,
    );
  });
});
