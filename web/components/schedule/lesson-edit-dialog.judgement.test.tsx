import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LessonJudgement } from "@/lib/lesson-judgement";
import type { MasterLesson } from "@/lib/types";
import { LessonEditDialog, type LessonEditDraft } from "./lesson-edit-dialog";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api: { post } }));
// The real catalogue through the real translator: the sentences under test are the reader's.
vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});

const NONE = "__none__";
const lesson = {
  id: "l-1",
  academicYearId: "y1",
  subjectId: "Ma",
  studentGroupId: "7A",
  teacherId: "anna",
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 1,
  startTime: "10:00:00",
  endTime: "11:00:00",
  isLocked: false,
  isParked: false,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  extraGroupIds: [],
  studentIds: [],
} as MasterLesson;
const standing: LessonEditDraft = {
  dayOfWeek: "1",
  startTime: "10:00",
  endTime: "11:00",
  roomId: NONE,
  teacherId: "anna",
  isLocked: false,
  recurrence: "ALL_WEEKS",
  startDate: "",
  endDate: "",
};

const answer = (refusals: LessonJudgement["moves"][number]["refusals"], extra: Partial<LessonJudgement["moves"][number]> = {}): LessonJudgement => ({
  ok: refusals.length === 0 && !extra.placed,
  moves: [{ lessonId: "l-1", ok: refusals.length === 0 && !extra.placed, refusals, ...extra }],
});

const draw = (draft: LessonEditDraft, open = true, onDraftChange: (draft: LessonEditDraft) => void = () => {}, standingLesson: MasterLesson = lesson) =>
  render(
    <LessonEditDialog
      open={open}
      lesson={standingLesson}
      onOpenChange={() => {}}
      lessonName="Matematik 7A"
      draft={draft}
      onDraftChange={onDraftChange}
      rooms={[]}
      teachers={[]}
      onDelete={() => {}}
      deletePending={false}
      onDuplicate={() => {}}
      onPark={() => {}}
      onSuggestSwaps={() => {}}
      onShowBeside={() => {}}
      onCancel={() => {}}
      onSave={() => {}}
      savePending={false}
      none={NONE}
    />,
  );

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(400)));

describe("Justera lektion asks the judge while its fields are filled in", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    post.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks nothing, and says nothing, for a lesson left as it stands", async () => {
    draw(standing);
    await settle();
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("says the reason in the refusal's sentence, naming the other lesson by class, subject, day and time, in the live region", async () => {
    post.mockResolvedValue(
      answer([
        {
          reason: "TEACHER",
          params: { otherKind: "LESSON", className: "8B", subjectName: "Kemi", day: 1, start: "13:10", end: "14:10" },
          text: "Läraren har redan Kemi 8B måndag 13:10–14:10.",
        },
      ]),
    );
    draw({ ...standing, startTime: "13:10", endTime: "14:10" });
    await settle();
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toContain("Det går inte att spara så här:");
    expect(status.textContent).toContain("Läraren har redan Kemi med 8B, måndag 13:10–14:10.");
    expect(post.mock.calls[0]![1]).toEqual({ moves: [{ lessonId: "l-1", startTime: "13:10", endTime: "14:10" }] });
  });

  it("marks the fields the reason is about, and Spara stays allowed: the save is the judge", async () => {
    post.mockResolvedValue(answer([{ reason: "LUNCH", params: {}, text: "Tiden ligger på klassens lunch." }]));
    draw({ ...standing, startTime: "12:00", endTime: "13:00" });
    await settle();
    for (const id of ["edit-day", "edit-start", "edit-end"]) {
      expect(document.getElementById(id)!.getAttribute("aria-invalid"), id).toBe("true");
      expect(document.getElementById(id)!.getAttribute("aria-describedby"), id).toBe("edit-judgement");
    }
    expect(document.getElementById("edit-room")!.getAttribute("aria-invalid")).toBeNull();
    expect(document.getElementById("edit-teacher")!.getAttribute("aria-invalid")).toBeNull();
    expect((screen.getByRole("button", { name: "Spara" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("marks the room for a room that is taken, and the teacher for a teacher who is", async () => {
    post.mockResolvedValue(
      answer([
        { reason: "ROOM", params: { otherKind: "LESSON", className: "8B", subjectName: "Kemi", day: 1, start: "10:00", end: "11:00" }, text: "x" },
        { reason: "AVAILABILITY", params: { resource: "TEACHER" }, text: "y" },
      ]),
    );
    draw({ ...standing, roomId: "r2" });
    await settle();
    expect(document.getElementById("edit-room")!.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("edit-teacher")!.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("edit-start")!.getAttribute("aria-invalid")).toBeNull();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Salen är redan upptagen av Kemi med 8B, måndag 10:00–11:00.",
      "Läraren är markerad som inte tillgänglig då.",
    ]);
  });

  it("says that the check finds nothing in the way, and marks no field", async () => {
    post.mockResolvedValue(answer([]));
    draw({ ...standing, dayOfWeek: "2" });
    await settle();
    expect(screen.getByRole("status").textContent).toBe("Kontrollen hittar inget som hindrar.");
    expect(document.getElementById("edit-day")!.getAttribute("aria-invalid")).toBeNull();
  });

  it("says that a new teacher's behörighet is asked only by the save, where the check finds nothing in the way", async () => {
    post.mockResolvedValue(answer([]));
    draw({ ...standing, teacherId: "bo" });
    await settle();
    expect(post.mock.calls[0]![1]).toEqual({ moves: [{ lessonId: "l-1", teacherId: "bo" }] });
    expect(screen.getByRole("status").textContent).toBe(
      "Kontrollen hittar inget som hindrar. Lärarens behörighet för ämnet prövas först när du sparar.",
    );
  });

  it("says nothing of behörighet when the teacher is not changed, or is taken off", async () => {
    post.mockResolvedValue(answer([]));
    const first = draw({ ...standing, dayOfWeek: "2" });
    await settle();
    expect(screen.getByRole("status").textContent).toBe("Kontrollen hittar inget som hindrar.");
    first.unmount();
    draw({ ...standing, teacherId: NONE });
    await settle();
    expect(screen.getByRole("status").textContent).toBe("Kontrollen hittar inget som hindrar.");
  });

  it("says a förlagd lesson in the sentence of a refused save", async () => {
    post.mockResolvedValue(answer([], { placed: true }));
    draw({ ...standing, dayOfWeek: "2" });
    await settle();
    expect(screen.getByRole("status").textContent).toContain("Lektionen är förlagd");
  });

  it("says the check did not answer, and nothing more, when the question fails", async () => {
    post.mockRejectedValue(new Error("offline"));
    draw({ ...standing, dayOfWeek: "2" });
    await settle();
    expect(screen.getByRole("status").textContent).toBe("Kontrollen svarade inte. Spara prövar ändå.");
  });

  it("keeps its row from the first render, empty, while it checks and when it finds nothing, so that the dialog does not change its height as the answer comes (granskaren g462, L-5)", async () => {
    let answerNow: (value: LessonJudgement) => void = () => {};
    post.mockReturnValue(new Promise<LessonJudgement>((resolve) => (answerNow = resolve)));
    draw({ ...standing, startTime: "13:10", endTime: "14:10" });
    // Nothing is asked of a lesson as it stands: the region is there, and takes its row, apart from the screen reader's.
    const reserved = (status: HTMLElement) => status.className.includes("min-h-") && !status.className.includes("sr-only");
    expect(reserved(screen.getByRole("status"))).toBe(true);
    await settle();
    // Checking: the same row holds the line that says so.
    expect(reserved(screen.getByRole("status"))).toBe(true);
    await act(async () => answerNow(answer([])));
    expect(reserved(screen.getByRole("status"))).toBe(true);
  });

  it("keeps its row for a lesson left as it stands too", async () => {
    draw(standing);
    await settle();
    expect(screen.getByRole("status").className).toContain("min-h-");
    expect(screen.getByRole("status").className).not.toContain("sr-only");
  });

  it("asks nothing while it is closed", async () => {
    draw({ ...standing, dayOfWeek: "2" }, false);
    await settle();
    expect(post).not.toHaveBeenCalled();
  });
});

describe("Justera lektion puts the question Lägg ändå (Undantag med flit)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    post.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const frame = { reason: "FRAME", params: {}, text: "Tiden ligger utanför ramtiden." };
  const lunch = { reason: "LUNCH", params: {}, text: "Tiden ligger på klassens lunch." };
  const teacher = { reason: "TEACHER", params: { otherKind: "LESSON", className: "8B", subjectName: "Kemi", day: 1, start: "14:30", end: "15:30" }, text: "x" };
  const late = { ...standing, startTime: "14:30", endTime: "15:30" };

  it("puts it under a no that is the ramtid and the lunch and nothing else, and answering yes asks for the rules refused and locks the lesson", async () => {
    post.mockResolvedValue(answer([frame, lunch], { exemptable: true, exempted: [] }));
    const changed = vi.fn();
    draw(late, true, changed);
    await settle();
    // It says what breaks (the refusal's own sentences) and asks.
    expect(screen.getByRole("status").textContent).toContain("ramtid");
    expect(screen.getByText(/Lägg ändå\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Lägg ändå" }));
    expect(changed).toHaveBeenCalledWith({ ...late, exempt: ["FRAME", "LUNCH"], isLocked: true });
  });

  it("puts no question under a no that is anything more: a clash cannot be answered yes to", async () => {
    post.mockResolvedValue(answer([frame, teacher], { exemptable: false, exempted: [] }));
    draw(late);
    await settle();
    expect(screen.queryByRole("button", { name: "Lägg ändå" })).toBeNull();
    expect(screen.queryByText(/Lägg ändå\?/)).toBeNull();
    // And none from a gateway that does not say (an older one): the question is never put on a guess.
    post.mockResolvedValue(answer([frame]));
    draw({ ...late, startTime: "14:35" });
    await settle();
    expect(screen.queryByRole("button", { name: "Lägg ändå" })).toBeNull();
  });

  it("asks with the answer yes, and says what it will do when the judge lets it through: the rules, and that the lesson is locked", async () => {
    post.mockResolvedValue(answer([], { exemptable: false, exempted: ["FRAME"] }));
    draw({ ...late, exempt: ["FRAME"], isLocked: true });
    await settle();
    expect(post).toHaveBeenCalledWith("/api/v1/master-lessons/judge", { moves: [{ lessonId: "l-1", startTime: "14:30", endTime: "15:30", exempt: ["FRAME"] }] }, expect.anything());
    const status = screen.getByRole("status").textContent ?? "";
    expect(status).toContain("Lektionen läggs ändå");
    expect(status).toContain("ramtiden");
    expect(status).toContain("låses");
    expect(status).not.toContain("Kontrollen hittar inget som hindrar");
  });

  it("takes the answer back with one press, and gives the lock back as the lesson had it", async () => {
    post.mockResolvedValue(answer([], { exempted: ["LUNCH"] }));
    const changed = vi.fn();
    draw({ ...late, exempt: ["LUNCH"], isLocked: true }, true, changed);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Ta tillbaka Lägg ändå" }));
    expect(changed).toHaveBeenCalledWith({ ...late, exempt: [], isLocked: false });
  });

  it("says a lesson that already has an exemption has it, for the time it stands at, with a way to take it back", async () => {
    const exempt = { ...lesson, isLocked: true, exemptFrom: ["FRAME" as const] };
    const changed = vi.fn();
    draw({ ...standing, isLocked: true, exempt: ["FRAME"] }, true, changed, exempt);
    await settle();
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByText(/Undantag: ramtiden/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ta tillbaka Lägg ändå" }));
    expect(changed).toHaveBeenCalledWith({ ...standing, exempt: [], isLocked: true });
  });

  it("holds the lock on while an exemption rests on it", async () => {
    post.mockResolvedValue(answer([], { exempted: ["FRAME"] }));
    draw({ ...late, exempt: ["FRAME"], isLocked: true });
    await settle();
    const lock = screen.getByRole("switch", { name: /Lås lektion/ });
    expect(lock.getAttribute("aria-checked")).toBe("true");
    expect(lock.hasAttribute("disabled")).toBe(true);
  });

  it("puts the question again under a lesson that has an exemption already, when the time breaks the OTHER rule, and the answer yes adds to it", async () => {
    // A lesson with an exemption for the ramtid, moved onto the class's lunch: the judge refuses the lunch and lets the ramtid through. The
    // question is the lunch's, and answering yes must keep what the time is already let through for.
    post.mockResolvedValue(answer([lunch], { exemptable: true, exempted: ["FRAME"] }));
    const changed = vi.fn();
    draw({ ...late, exempt: ["FRAME"], isLocked: true }, true, changed);
    await settle();
    // Not said as given while something is still refused: the save would be a no.
    expect(screen.getByRole("status").textContent).not.toContain("Lektionen läggs ändå");
    fireEvent.click(screen.getByRole("button", { name: "Lägg ändå" }));
    expect(changed).toHaveBeenCalledWith({ ...late, exempt: ["FRAME", "LUNCH"], isLocked: true });
  });

  it("puts the question for the rule the new time breaks, and drops the rule it no longer breaks, under a lesson that had the other one", async () => {
    post.mockResolvedValue(answer([lunch], { exemptable: true, exempted: [] }));
    const changed = vi.fn();
    draw({ ...late, exempt: ["FRAME"], isLocked: true }, true, changed);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Lägg ändå" }));
    expect(changed).toHaveBeenCalledWith({ ...late, exempt: ["LUNCH"], isLocked: true });
  });

  it("gives the lock back to the reader when the answer yes no longer rests on anything: a time that breaks nothing is let through with no exemption", async () => {
    // "Lägg ändå" was pressed, and the time was then changed to one that holds. Nothing is given, so nothing holds the lock on, and the way
    // back is there (it was neither on the screen nor in the switch before).
    post.mockResolvedValue(answer([], { exemptable: false, exempted: [] }));
    const changed = vi.fn();
    draw({ ...late, exempt: ["FRAME"], isLocked: true }, true, changed);
    await settle();
    expect(screen.getByRole("status").textContent).toContain("Kontrollen hittar inget som hindrar");
    const lock = screen.getByRole("switch", { name: /Lås lektion/ });
    expect(lock.hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Ta tillbaka Lägg ändå" }));
    expect(changed).toHaveBeenCalledWith({ ...late, exempt: [], isLocked: false });
  });
});
