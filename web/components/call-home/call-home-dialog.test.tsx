import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import { ApiError } from "@/lib/api";
import type { CallHomeView } from "@/lib/call-home";
import CallHomeDialog from "./call-home-dialog";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { ...actual.api, get } };
});

const PUPIL = { id: "p-1", firstName: "Jamal", lastName: "Sjö" };
const answer = (over: Partial<CallHomeView> = {}): CallHomeView => ({ ofAge: false, pupilPhone: null, guardians: [], ...over });

function Opener() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>öppna</button>
      {open ? <CallHomeDialog pupil={PUPIL} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

async function open() {
  render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <QueryClientProvider client={new QueryClient()}>
        <Opener />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "öppna" }));
  return within(await screen.findByRole("dialog", { name: "Ring hem för Jamal Sjö" }));
}

// In braces: a hook that returns the mock hands vitest a clean-up that calls it.
beforeEach(() => {
  get.mockReset();
});

describe("Ring hem, the dialog", () => {
  it("says that it needs a connection when there is none, and asks nothing", async () => {
    onlineManager.setOnline(false);
    try {
      const dialog = await open();
      expect(await dialog.findByText("Numren kräver uppkoppling.")).toBeInTheDocument();
      expect(get).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("names each link by whose number it is", async () => {
    get.mockResolvedValue(answer({ guardians: [{ id: "g-1", firstName: "Gun", lastName: "Sjö", phone: "070-111 11 11" }] }));
    const dialog = await open();
    expect(await dialog.findByRole("link", { name: "Gun Sjö 070-111 11 11" })).toHaveAttribute("href", "tel:0701111111");
  });


  it("shows a text that holds no number without a link", async () => {
    get.mockResolvedValue(answer({ guardians: [{ id: "g-1", firstName: "Gun", lastName: "Sjö", phone: "2 barn hemma" }] }));
    const dialog = await open();
    expect(await dialog.findByText("2 barn hemma")).toBeInTheDocument();
    expect(dialog.queryByRole("link")).toBeNull();
  });

  it("asks for the one pupil and sets out each guardian's number as a telephone link", async () => {
    get.mockResolvedValue(answer({ guardians: [{ id: "g-1", firstName: "Gun", lastName: "Sjö", phone: "070-111 11 11" }] }));
    const dialog = await open();
    expect(await dialog.findByRole("link", { name: "Gun Sjö 070-111 11 11" })).toHaveAttribute("href", "tel:0701111111");
    expect(dialog.getByText("Gun Sjö")).toBeInTheDocument();
    expect(dialog.getByText("Att numren hämtas antecknas i skolans läslogg.")).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("/api/v1/call-home/students/p-1");
  });

  it("says one line, whatever the reason, when there is no number", async () => {
    get.mockResolvedValue(answer());
    const dialog = await open();
    expect(await dialog.findByText("Inget nummer att visa här. Kontakta expeditionen.")).toBeInTheDocument();
    expect(dialog.queryByRole("link")).toBeNull();
  });

  it("says that a pupil is of age, with their own number and no guardian's", async () => {
    get.mockResolvedValue(answer({ ofAge: true, pupilPhone: "070-222 22 22" }));
    const dialog = await open();
    expect(await dialog.findByText("Eleven är myndig.")).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "Jamal Sjö (eleven) 070-222 22 22" })).toHaveAttribute("href", "tel:0702222222");
    expect(dialog.getByText("Jamal Sjö (eleven)")).toBeInTheDocument();
  });

  it("says that the number of a pupil of age is missing", async () => {
    get.mockResolvedValue(answer({ ofAge: true }));
    const dialog = await open();
    expect(await dialog.findByText("Elevens nummer saknas. Kontakta expeditionen.")).toBeInTheDocument();
  });

  it("says why a pupil outside the rule is refused", async () => {
    get.mockRejectedValue(new ApiError(403, "Du når numren för elever i din mentorsklass och för elever på dina lektioner i dag."));
    const dialog = await open();
    expect(await dialog.findByText("Numren kunde inte hämtas")).toBeInTheDocument();
    expect(dialog.getByText("Du når numren för elever i din mentorsklass och för elever på dina lektioner i dag.")).toBeInTheDocument();
  });

  it("keeps nothing once closed, asks again at the next press, and gives the focus back", async () => {
    get.mockResolvedValue(answer());
    await open();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "öppna" })).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "öppna" }));
    await screen.findByRole("dialog");
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });
});
