import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { ExtraLessonVerdict } from "@/lib/extra-lesson";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { ExtraLesson, type ExtraLessonTarget } from "./extra-lesson";

// Environment shims for Radix in jsdom — not behaviour under test.
globalThis.ResizeObserver ??= class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};

/**
 * Lägg till lektion and Ta bort: nothing is asked before the lesson is chosen; what stands against it closes the button and is said in words; the ramtid and the meal
 * make it Lägg ändå, and the write names them; the reason goes with it, and the field says where it is read. A removal is asked about first.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
const lists = vi.hoisted(() => ({
  years: [{ id: "y-26", startDate: "2026-08-17", endDate: "2027-06-11" }],
  groups: [
    { id: "g-7a", academicYearId: "y-26", name: "7A" },
    { id: "g-old", academicYearId: "y-25", name: "6A" },
  ],
}));
vi.mock("@/lib/queries", () => ({
  useAcademicYears: () => ({ data: lists.years, isSuccess: true }),
  useSubjects: () => ({ data: [{ id: "s-ma", name: "Matematik" }] }),
  useGroups: () => ({ data: lists.groups }),
  useRooms: () => ({ data: [{ id: "r-1", name: "B204" }] }),
  usePeople: () => ({
    data: [
      { id: "t-1", role: "TEACHER", isActive: true, firstName: "Nils", lastName: "Berg" },
      { id: "t-2", role: "TEACHER", isActive: true, firstName: "Bo", lastName: "Ek" },
      { id: "t-9", role: "TEACHER", isActive: false, firstName: "Gun", lastName: "Gammal" },
      { id: "a-1", role: "SCHOOL_ADMIN", isActive: true, firstName: "Maja", lastName: "Mark", teaches: true },
      { id: "a-2", role: "SCHOOL_ADMIN", isActive: true, firstName: "Rolf", lastName: "Rektor" },
    ],
  }),
}));

const PATH = "/api/v1/calendar-lessons";
const verdict = (over: Partial<ExtraLessonVerdict> = {}): ExtraLessonVerdict => ({ stops: [], rules: [], notices: [], ...over });

function renderExtra(target: ExtraLessonTarget = "add", { date = "2027-03-23", locale = "sv" as "sv" | "en" } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onClose = vi.fn();
  const onAdded = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={locale === "sv" ? sv : en}
        timeZone="Europe/Stockholm"
        onError={(error) => {
          throw error;
        }}
      >
        <ExtraLesson target={target} date={date} onClose={onClose} onAdded={onAdded} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  // The day's list as Dagsplanering holds it: the added or removed row is on the screen only if it is asked for again.
  client.setQueryData(["dayLessons", date], []);
  const dayListStale = () => client.getQueryState(["dayLessons", date])?.isInvalidated;
  return { onClose, onAdded, dayListStale };
}

const choose = async (label: string | RegExp, option: string) => {
  await userEvent.click(screen.getByLabelText(label));
  await userEvent.click(screen.getByRole("option", { name: option }));
};
const setTime = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const fill = async () => {
  await choose("Ämne", "Matematik");
  await choose("Klass", "7A");
  await choose("Lärare", "Nils Berg");
  setTime("Börjar", "13:00");
};
const addButton = (name = "Lägg till") => screen.getByRole("button", { name });
const body = { subjectId: "s-ma", studentGroupId: "g-7a", teacherId: "t-1", roomId: null, date: "2027-03-23", startTime: "13:00", endTime: "14:00" };

beforeEach(() => {
  api.post.mockReset().mockImplementation(async (path: string) => (path.endsWith("/preview") ? verdict() : { id: "new" }));
  api.delete.mockReset().mockResolvedValue({ id: "cl-1" });
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});

describe("Lägg till lektion", () => {
  it("asks nothing until the lesson is chosen, then asks about it, an hour long", async () => {
    renderExtra();
    expect(addButton()).toBeDisabled();
    await choose("Ämne", "Matematik");
    await choose("Klass", "7A");
    setTime("Börjar", "13:00");
    expect(screen.getByLabelText("Slutar")).toHaveValue("14:00");
    expect(api.post).not.toHaveBeenCalled();
    await choose("Lärare", "Nils Berg");
    expect(await screen.findByText("Tiden går bra.")).toBeInTheDocument();
    expect(api.post).toHaveBeenLastCalledWith(`${PATH}/preview`, body);
    expect(addButton()).toBeEnabled();
  });

  it("offers the groups of the date's year and those who teach, and says where the reason is read", async () => {
    renderExtra();
    await userEvent.click(screen.getByLabelText("Klass"));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["7A"]);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByLabelText("Lärare"));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Nils Berg", "Bo Ek", "Maja Mark"]);
    await userEvent.keyboard("{Escape}");
    expect(screen.getByLabelText(/^Anledning/)).toHaveAccessibleDescription("Står i e-posten till elever och vårdnadshavare. Skriv inga namn och inget om någons hälsa.");
  });

  it("sends the second teacher, the room and the reason, moves the page to the day and closes", async () => {
    const { onClose, onAdded, dayListStale } = renderExtra();
    await fill();
    await choose(/^Andra läraren/, "Bo Ek");
    await choose("Sal", "B204");
    await userEvent.type(screen.getByLabelText(/^Anledning/), "  Inför provet  ");
    await screen.findByText("Tiden går bra.");
    expect(dayListStale()).toBe(false);
    await userEvent.click(addButton());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(dayListStale()).toBe(true);
    expect(api.post).toHaveBeenLastCalledWith(PATH, { ...body, coTeacherId: "t-2", roomId: "r-1", reason: "Inför provet" });
    expect(onAdded).toHaveBeenCalledWith("2027-03-23");
    expect(toast.success).toHaveBeenCalledWith("Lektionen är tillagd och besked går ut till dem den rör.");
  });

  it("lists what stands against it and keeps the button closed", async () => {
    api.post.mockResolvedValue(verdict({ stops: [{ kind: "TEACHER", other: { className: "8B", subjectName: "Engelska", date: "2027-03-23", start: "13:00", end: "14:00" } }, { kind: "BOOKING" }] }));
    renderExtra();
    await fill();
    expect(await screen.findByText("Lektionen kan inte läggas dit")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Läraren har en annan lektion då: Engelska 8B, 13:00–14:00", "Salen är bokad då"]);
    expect(addButton()).toBeDisabled();
  });

  it("makes the ramtid and the meal Lägg ändå, and the write names them", async () => {
    api.post.mockImplementation(async (path: string) => (path.endsWith("/preview") ? verdict({ rules: ["FRAME", "LUNCH"], notices: ["BECOMES_OPEN", "SUPERVISION"] }) : { id: "new" }));
    const { onClose } = renderExtra();
    await fill();
    expect(await screen.findByText("Lektionen bryter mot regler som får passeras")).toBeInTheDocument();
    expect(screen.getByText("Läraren är frånvarande då, så lektionen blir ett öppet pass.")).toBeInTheDocument();
    expect(screen.getByText("Läraren har rastvakt då.")).toBeInTheDocument();
    await userEvent.click(addButton("Lägg ändå"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.post).toHaveBeenLastCalledWith(PATH, { ...body, accept: ["FRAME", "LUNCH"] });
  });

  it("says why a day is refused, and an end that is not after the start", async () => {
    api.post.mockRejectedValue(new ApiError(409, "The day has no published schedule for the class.", "EXTRA_LESSON_NOT_PUBLISHED"));
    renderExtra();
    await fill();
    expect(await screen.findByText(sv.common.codes.EXTRA_LESSON_NOT_PUBLISHED)).toBeInTheDocument();
    expect(addButton()).toBeDisabled();
    api.post.mockClear();
    setTime("Slutar", "12:00");
    expect(screen.getByText("Sluttiden måste vara efter starttiden.")).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("keeps the dialog and asks again when the write is refused", async () => {
    api.post.mockImplementation(async (path: string) => {
      if (path.endsWith("/preview")) return verdict();
      throw new ApiError(409, "Something stands against the time.", "EXTRA_LESSON_TIME_TAKEN");
    });
    const { onClose } = renderExtra();
    await fill();
    await screen.findByText("Tiden går bra.");
    api.post.mockClear();
    await userEvent.click(addButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sv.common.codes.EXTRA_LESSON_TIME_TAKEN));
    await waitFor(() => expect(api.post.mock.calls.filter(([path]) => String(path).endsWith("/preview"))).toHaveLength(1));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says a date that no school year covers", () => {
    renderExtra("add", { date: "2027-07-01" });
    expect(screen.getByText("Inget läsår täcker datumet.")).toBeInTheDocument();
  });

  it("is said in English too", () => {
    renderExtra("add", { locale: "en" });
    expect(screen.getByRole("heading", { name: "Add a lesson" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Reason/)).toHaveAccessibleDescription("It is in the e-mail to pupils and guardians. Write no names and nothing about anybody's health.");
  });
});

describe("Ta bort", () => {
  const lesson = { id: "cl-1", name: "13:00–14:00 Matematik 7A", cancelled: false };

  it("asks first, then removes it and says so", async () => {
    const { onClose, dayListStale } = renderExtra(lesson);
    expect(screen.getByText("13:00–14:00 Matematik 7A tas bort. Klassen, vårdnadshavarna och lärarna får besked.")).toBeInTheDocument();
    expect(api.delete).not.toHaveBeenCalled();
    expect(dayListStale()).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Ta bort" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(dayListStale()).toBe(true);
    expect(api.delete).toHaveBeenCalledWith(`${PATH}/cl-1`);
    expect(toast.success).toHaveBeenCalledWith("Lektionen är borttagen.");
  });

  it("says that a cancelled one tells nobody again, and why a removal is refused", async () => {
    api.delete.mockRejectedValue(new ApiError(409, "Something has been written about the lesson.", "EXTRA_LESSON_HAS_RECORDS"));
    const { onClose } = renderExtra({ ...lesson, cancelled: true });
    expect(screen.getByText("13:00–14:00 Matematik 7A tas bort. Den är redan inställd, så inget nytt besked går ut.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Ta bort" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledWith(sv.common.codes.EXTRA_LESSON_HAS_RECORDS);
  });
});
