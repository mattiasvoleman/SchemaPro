import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FamilyComing, FamilyComingItem } from "@/lib/coming";
import { FamilyComingCard } from "./family-coming-card";

/**
 * The family's "Kommande" card: whose list it asks for, what it says about a child of age, and how much stands open. Which rows a family may read is the gateway's and RLS's
 * (src/family/family-coming.service.spec.ts, rls-policies.sql section 630); under test here is that the card asks nothing for a child of age, never shows one child's list under
 * another's name, and opens the rest on request.
 */

const state = vi.hoisted(() => ({
  asked: [] as string[],
  answer: (_path: string): Promise<unknown> => Promise.resolve(null),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: {
    get: (path: string) => {
      state.asked.push(path);
      return state.answer(path);
    },
  },
}));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}(${Object.values(values).join("|")})` : `${namespace}.${key}`,
}));

const ALVA = "00000000-0000-4000-8000-0000000000a1";
const BO = "00000000-0000-4000-8000-0000000000b0";

const item = (id: string, date: string, over: Partial<FamilyComingItem> = {}): FamilyComingItem => ({
  type: "EXAM",
  id,
  date,
  subjectId: "ma",
  subject: "Matematik",
  subjectColor: "#ff0000",
  title: `Rubrik ${id}`,
  details: null,
  start: null,
  end: null,
  cancelled: false,
  ...over,
});

const answer = (studentId: string, items: FamilyComingItem[], over: Partial<FamilyComing> = {}): FamilyComing => ({
  student: { id: studentId, firstName: studentId === ALVA ? "Alva" : "Bo" },
  today: "2026-10-20",
  from: "2026-10-20",
  to: "2026-12-14",
  ofAge: false,
  items,
  ...over,
});

const param = (path: string, name: string) => new URLSearchParams(path.split("?")[1]).get(name);

function renderCard(props: React.ComponentProps<typeof FamilyComingCard>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FamilyComingCard {...props} />
    </QueryClientProvider>,
  );
}

const alva = { id: ALVA, firstName: "Alva" };
const bo = { id: BO, firstName: "Bo" };
const seven = Array.from({ length: 7 }, (_, index) => item(`a${index + 1}`, `2026-10-${22 + index}`));

beforeEach(() => {
  state.asked = [];
  state.answer = (path) =>
    Promise.resolve(param(path, "studentId") === BO ? answer(BO, [item("b1", "2026-10-22", { title: "Bos prov" })]) : answer(ALVA, seven));
});

describe("the family's Kommande card", () => {
  it("asks for the child's list at the gateway's own range and shows what kind each row is", async () => {
    state.answer = () =>
      Promise.resolve(
        answer(ALVA, [
          item("t", "2026-10-22", { type: "HOMEWORK", title: null, details: "Läs sidan 4" }),
          item("p", "2026-10-23", { type: "PLANNED_EXAM", title: "Delprov", start: "08:30", end: "10:00" }),
          item("x", "2026-10-24", { cancelled: true }),
        ]),
      );
    renderCard({ childList: [alva] });
    expect(await screen.findByText("Läs sidan 4")).toBeInTheDocument();
    expect(state.asked).toEqual([`/api/v1/family/coming?studentId=${ALVA}`]);
    expect(screen.getByText("coming.type.HOMEWORK")).toBeInTheDocument();
    expect(screen.getByText("08:30–10:00")).toBeInTheDocument();
    expect(screen.getByText("coming.cancelled")).toBeInTheDocument();
    // One child: nothing to choose between.
    expect(screen.queryByRole("group", { name: "coming.family.childLabel" })).not.toBeInTheDocument();
  });

  it("keeps the nearest five open and the rest behind one button that opens and closes", async () => {
    const user = userEvent.setup();
    renderCard({ childList: [alva] });
    await screen.findByText("Rubrik a1");
    expect(screen.queryByText("Rubrik a6")).not.toBeInTheDocument();
    const button = screen.getByRole("button", { name: "coming.family.showAll(7)" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    expect(screen.getByText("Rubrik a7")).toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleName("coming.family.showFewer");
    await user.click(button);
    expect(screen.queryByText("Rubrik a6")).not.toBeInTheDocument();
  });

  it("asks for four weeks more, for the child on screen", async () => {
    const user = userEvent.setup();
    renderCard({ childList: [alva] });
    await screen.findByText("Rubrik a1");
    await user.click(screen.getByRole("button", { name: "coming.family.showAll(7)" }));
    await user.click(screen.getByRole("button", { name: "coming.showMore" }));
    await waitFor(() => expect(state.asked).toContain(`/api/v1/family/coming?studentId=${ALVA}&from=2026-10-20&to=2027-01-11`));
  });

  it("never shows one child's list under another's name", async () => {
    const user = userEvent.setup();
    let release: (value: FamilyComing) => void = () => undefined;
    state.answer = (path) =>
      param(path, "studentId") === BO ? new Promise((resolve) => (release = resolve)) : Promise.resolve(answer(ALVA, seven));
    renderCard({ childList: [alva, bo] });
    await screen.findByText("Rubrik a1");
    await user.click(screen.getByRole("button", { name: "Bo" }));
    expect(screen.queryByText("Rubrik a1")).not.toBeInTheDocument();
    release(answer(BO, [item("b1", "2026-10-22", { title: "Bos prov" })]));
    expect(await screen.findByText("Bos prov")).toBeInTheDocument();
  });

  it("names a child of age and asks nothing for them", async () => {
    renderCard({ childList: [alva], ofAgeNames: ["Cleo"] });
    expect(await screen.findByText("coming.family.ofAge(1|Cleo)")).toBeInTheDocument();
    await screen.findByText("Rubrik a1");
    expect(state.asked).toEqual([`/api/v1/family/coming?studentId=${ALVA}`]);
  });

  it("says only why when every child is of age", () => {
    renderCard({ childList: [], ofAgeNames: ["Cleo", "Dan"] });
    expect(screen.getByText("coming.family.ofAge(2|Cleo, Dan)")).toBeInTheDocument();
    expect(state.asked).toEqual([]);
  });

  it("says the same of a child who came of age after the list of children was read, and shows no rows", async () => {
    state.answer = () => Promise.resolve(answer(ALVA, [], { ofAge: true }));
    renderCard({ childList: [alva] });
    expect(await screen.findByText("coming.family.ofAge(1|Alva)")).toBeInTheDocument();
    expect(screen.queryByText("coming.family.empty")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says when nothing is ahead and when the list could not be read, never one for the other", async () => {
    state.answer = () => Promise.resolve(answer(ALVA, []));
    const { unmount } = renderCard({ childList: [alva] });
    expect(await screen.findByText("coming.family.empty")).toBeInTheDocument();
    unmount();
    state.answer = () => Promise.reject(new Error("down"));
    renderCard({ childList: [alva] });
    expect(await screen.findByText("coming.family.loadFailed")).toBeInTheDocument();
    expect(screen.queryByText("coming.family.empty")).not.toBeInTheDocument();
  });

  it("offers another try after a failed read, and shows the list when it succeeds", async () => {
    const user = userEvent.setup();
    state.answer = () => Promise.reject(new Error("down"));
    renderCard({ childList: [alva] });
    await screen.findByText("coming.family.loadFailed");
    state.answer = () => Promise.resolve(answer(ALVA, seven));
    await user.click(screen.getByRole("button", { name: "common.retry" }));
    expect(await screen.findByText("Rubrik a1")).toBeInTheDocument();
    expect(screen.queryByText("coming.family.loadFailed")).not.toBeInTheDocument();
  });

  it("is not there for a guardian with no active child", () => {
    const { container } = renderCard({ childList: [] });
    expect(container).toBeEmptyDOMElement();
  });
});
