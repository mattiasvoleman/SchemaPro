import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import type { LeaveDecisionDocument } from "./decision-document";
import { DecisionPrintButton } from "./decision-print-button";

/**
 * The decision about a leave request on paper (K6b): the sheet is drawn from what the list already holds, the browser's
 * print opens when it is on the page and the page is the sheet alone until the print is done, and the school does not
 * print a pupil it has marked as protected.
 */

const marks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/protected-people", () => ({ readMarks: marks.read }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const DECISION: LeaveDecisionDocument = {
  school: "Solskolan",
  pupil: "Ella Nord",
  className: "7A",
  startDate: "2027-03-05",
  endDate: "2027-03-07",
  schoolDays: 2,
  status: "APPROVED",
  decidedAs: "MENTOR",
  deciderName: "Karin Ek",
  decidedAt: "2027-03-01T09:00:00.000Z",
  note: "Trevlig resa",
  reason: "Resa till släkt",
  requestedBy: "Vera Nord",
  requesterRemoved: false,
  requestedAt: "2027-02-20T09:00:00.000Z",
};

const intl = (children: React.ReactNode, language: "sv" | "en" = "sv") => (
  <NextIntlClientProvider locale={language} messages={language === "sv" ? sv : en} timeZone="Europe/Stockholm">
    {children}
  </NextIntlClientProvider>
);
const button = (props: Partial<React.ComponentProps<typeof DecisionPrintButton>> = {}, language: "sv" | "en" = "sv") =>
  render(intl(<DecisionPrintButton decision={DECISION} named="Spara beslutet för Ella Nord" {...props} />, language));
const sheet = () => document.querySelector<HTMLElement>("body > .print-sheet-root");
const print = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  marks.read.mockResolvedValue(new Set<string>());
  vi.stubGlobal("print", print);
});
afterEach(() => {
  document.documentElement.classList.remove("printing-sheet");
  vi.unstubAllGlobals();
});

describe("DecisionPrintButton", () => {
  it("draws nothing and fetches nothing before it is asked", () => {
    button();
    expect(screen.getByRole("button", { name: "Spara beslutet för Ella Nord" })).toHaveTextContent("Spara beslutet");
    expect(sheet()).toBeNull();
    expect(print).not.toHaveBeenCalled();
    expect(marks.read).not.toHaveBeenCalled();
  });

  it("prints the school, the pupil, the days, who decided, the note and the reason, on a page that is the sheet alone", async () => {
    button();
    await userEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    const paper = sheet()!;
    expect(paper).toHaveTextContent("Solskolan");
    expect(paper).toHaveTextContent("Beslut om ledighet");
    expect(paper).toHaveTextContent("Ledigheten är beviljad");
    expect(paper).toHaveTextContent("Ella Nord (7A)");
    expect(paper).toHaveTextContent("5–7 mars 2027 (2 skoldagar)");
    expect(paper).toHaveTextContent("Karin Ek, mentor");
    expect(paper).toHaveTextContent("1 mars 2027");
    expect(paper).toHaveTextContent("Vera Nord");
    expect(paper).toHaveTextContent("Trevlig resa");
    expect(paper).toHaveTextContent("Resa till släkt");
    expect(paper).toHaveTextContent("ur Rastra Schema");
    expect(document.documentElement).toHaveClass("printing-sheet");
    expect(marks.read).not.toHaveBeenCalled();
    // The browser says the print is done: the page is itself again.
    act(() => void window.dispatchEvent(new Event("afterprint")));
    expect(document.documentElement).not.toHaveClass("printing-sheet");
    expect(sheet()).toBeNull();
  });

  it("is the way back too for a browser that never says the print is done", async () => {
    button();
    await userEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(print).toHaveBeenCalled());
    act(() => void window.dispatchEvent(new Event("keydown")));
    expect(document.documentElement).not.toHaveClass("printing-sheet");
    expect(sheet()).toBeNull();
  });

  it("says the role where the reader is not told who decided, and one day as one day", async () => {
    button({ decision: { ...DECISION, deciderName: null, decidedAs: "ADMIN", status: "REJECTED", endDate: "2027-03-05", schoolDays: null, note: null } });
    await userEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(sheet()).not.toBeNull());
    const paper = sheet()!;
    expect(paper).toHaveTextContent("Ansökan om ledighet är avslagen");
    expect(paper).toHaveTextContent("rektor");
    expect(paper).not.toHaveTextContent("Karin Ek");
    expect(paper).toHaveTextContent("5 mars 2027");
    expect(paper).not.toHaveTextContent("skoldag");
    expect(paper).not.toHaveTextContent("Beslutskommentar");
  });

  it("says on the paper that the person who applied has been removed", async () => {
    button({ decision: { ...DECISION, requestedBy: null, requesterRemoved: true } });
    await userEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(sheet()).not.toBeNull());
    expect(sheet()).toHaveTextContent("Ansökt avEn person som är borttagen");
  });

  it("leaves out who applied where the reader may not know it", async () => {
    button({ decision: { ...DECISION, requestedBy: null } });
    await userEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(sheet()).not.toBeNull());
    expect(sheet()).not.toHaveTextContent("Ansökt av");
  });

  it("is written in English too", async () => {
    button({}, "en");
    await userEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(sheet()).not.toBeNull());
    expect(sheet()).toHaveTextContent("Leave decision");
    expect(sheet()).toHaveTextContent("The leave is approved");
    expect(sheet()).toHaveTextContent("Karin Ek, mentor");
  });

  it("prints nothing about a pupil the school has marked as protected, and says why", async () => {
    marks.read.mockResolvedValue(new Set(["pupil-1"]));
    button({ markedCheck: "pupil-1" });
    await userEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Eleven har skyddad identitet. Beslutet skrivs inte ut härifrån."));
    expect(print).not.toHaveBeenCalled();
    expect(sheet()).toBeNull();
  });

  it("prints nothing when the marks cannot be read", async () => {
    marks.read.mockRejectedValue(new Error("down"));
    button({ markedCheck: "pupil-1" });
    await userEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Beslutet kunde inte förberedas. Försök igen."));
    expect(print).not.toHaveBeenCalled();
    expect(sheet()).toBeNull();
  });

  it("prints a pupil who is not marked", async () => {
    marks.read.mockResolvedValue(new Set(["somebody-else"]));
    button({ markedCheck: "pupil-1" });
    await userEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  });
});
