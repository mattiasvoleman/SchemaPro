import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import { DecisionList, type DecisionRequest } from "./decision-list";

/**
 * The inbox Lokalbokningar and Ledighetsansökningar share: a labelled note
 * per request, Godkänn at once, Avslå only after a question (the requester is
 * told, and a decision cannot be changed), and only the request being decided
 * waits.
 */

const request = (id: string, name: string, open = true): DecisionRequest => ({
  id,
  title: name,
  name,
  details: [`${name} detail`],
  open,
  status: { label: open ? "Väntar" : "Godkänd", variant: open ? "warning" : "success" },
});

function renderList(props: Partial<React.ComponentProps<typeof DecisionList>> = {}) {
  const onDecide = vi.fn().mockResolvedValue(undefined);
  render(
    <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
      <DecisionList
        id="requests"
        title="Väntar på beslut"
        requests={[request("r-1", "Sal 12"), request("r-2", "Musiksalen"), request("r-3", "Aulan", false)]}
        labels={{ approve: "Godkänn", reject: "Avslå", note: "Anteckning till läraren" }}
        rejectCopy={(item) => ({ title: `Avslå ${item.name}?`, body: "Läraren får beskedet." })}
        deciding={null}
        onDecide={onDecide}
        {...props}
      />
    </NextIntlClientProvider>,
  );
  return onDecide;
}

describe("DecisionList", () => {
  it("is a named section whose note fields are labelled after their request", () => {
    renderList();
    expect(screen.getByRole("region", { name: "Väntar på beslut" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /Anteckning till läraren, Sal 12/ })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /Anteckning till läraren, Musiksalen/ })).toBeInTheDocument();
    // A decided request shows its state, not the controls.
    const decided = screen.getByText("Aulan").closest("li")!;
    expect(within(decided).getByText("Godkänd")).toBeInTheDocument();
    expect(within(decided).queryByRole("button")).not.toBeInTheDocument();
  });

  it("approves at once with the note written for that request", async () => {
    const user = userEvent.setup();
    const onDecide = renderList();
    await user.type(screen.getByRole("textbox", { name: /Sal 12/ }), "Nyckeln i receptionen");
    await user.click(screen.getByRole("button", { name: "Godkänn Sal 12" }));
    expect(onDecide).toHaveBeenCalledWith("r-1", "APPROVED", "Nyckeln i receptionen");
  });

  it("asks before rejecting, and sends nothing until the question is answered", async () => {
    const user = userEvent.setup();
    const onDecide = renderList();
    await user.click(screen.getByRole("button", { name: "Avslå Musiksalen" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Avslå Musiksalen?");
    expect(onDecide).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Avslå" }));
    expect(onDecide).toHaveBeenCalledWith("r-2", "REJECTED", undefined);
  });

  it("marks an open row's note and buttons with the area the page names, and a teacher's own page with none", () => {
    renderList({ writes: "DRIFT" });
    const open = screen.getByText("Sal 12").closest("li")!;
    const controls = within(open).getByRole("button", { name: "Godkänn Sal 12" }).closest("[data-writes]");
    expect(controls).toHaveAttribute("data-writes", "DRIFT");
    expect(controls).toContainElement(within(open).getByRole("button", { name: "Avslå Sal 12" }));
    expect(controls).toContainElement(within(open).getByRole("textbox", { name: /Sal 12/ }));
    // The request itself is the page's reading.
    expect(within(open).getByText("Sal 12 detail").closest("[data-writes]")).toBeNull();
  });

  it("marks nothing when the page names no area", () => {
    renderList();
    expect(screen.getByRole("button", { name: "Godkänn Sal 12" }).closest("[data-writes]")).toBeNull();
  });

  it("holds only the request being decided", () => {
    renderList({ deciding: "r-1" });
    expect(screen.getByRole("button", { name: "Godkänn Sal 12" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Avslå Sal 12" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Godkänn Musiksalen" })).toBeEnabled();
  });

  it("turns a blocked request's approval off and says why beside it, and leaves the rejection on, without a spinner and without touching the others", async () => {
    const user = userEvent.setup();
    const onDecide = renderList({
      requests: [{ ...request("r-1", "Sal 12"), blocked: "Väntar på samtycke" }, request("r-2", "Musiksalen")],
    });
    const approve = screen.getByRole("button", { name: "Godkänn Sal 12" });
    const reject = screen.getByRole("button", { name: "Avslå Sal 12" });
    expect(approve).toBeDisabled();
    // A rejection grants nothing, so a request that waits for good can still be answered, with a note.
    expect(reject).toBeEnabled();
    expect(screen.getByRole("textbox", { name: /Sal 12/ })).toBeEnabled();
    // The reason is the approval's description, so a screen reader hears it with the button it explains.
    expect(approve).toHaveAccessibleDescription("Väntar på samtycke");
    expect(reject).not.toHaveAccessibleDescription();
    expect(approve.querySelector(".animate-spin")).toBeNull();
    await user.click(approve);
    expect(onDecide).not.toHaveBeenCalled();

    const other = screen.getByRole("button", { name: "Godkänn Musiksalen" });
    expect(other).toBeEnabled();
    expect(other).not.toHaveAccessibleDescription();
  });

  it("says a row's warning above its buttons and reads it with both, stopping neither", async () => {
    const user = userEvent.setup();
    const onDecide = renderList({
      requests: [
        { ...request("r-1", "Sal 12"), warning: "Meddela själv" },
        { ...request("r-2", "Musiksalen"), blocked: "Väntar på samtycke", warning: "Meddela själv" },
      ],
    });
    expect(screen.getAllByText("Meddela själv")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Godkänn Sal 12" })).toHaveAccessibleDescription("Meddela själv");
    expect(screen.getByRole("button", { name: "Avslå Sal 12" })).toHaveAccessibleDescription("Meddela själv");
    expect(screen.getByRole("button", { name: "Godkänn Musiksalen" })).toHaveAccessibleDescription("Väntar på samtycke Meddela själv");
    await user.click(screen.getByRole("button", { name: "Godkänn Sal 12" }));
    expect(onDecide).toHaveBeenCalledWith("r-1", "APPROVED", undefined);
  });
});
