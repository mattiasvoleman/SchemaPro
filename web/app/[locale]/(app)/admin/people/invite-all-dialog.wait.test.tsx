import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A person the gateway could not invite is said from the table of codes (K2d), and the answer that says so is a 200, which lib/api.ts holds back for nothing: the dialog
 * draws again when the table comes (lib/use-problem-codes.ts). invite-all-dialog.test.tsx has the table at once (vitest.setup.ts asks for it); this starts without it.
 */
vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});

describe("InviteAllDialog and the table of codes", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.doUnmock("@/lib/problem-codes");
  });

  it("says the catalogue's sentence of a refused person when the table comes after the answer", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.doMock("@/lib/problem-codes", async () => {
      await held;
      return vi.importActual("@/lib/problem-codes");
    });
    const { InviteAllDialog } = await import("./invite-all-dialog");
    const user = userEvent.setup();
    render(
      <InviteAllDialog
        open
        onClose={vi.fn()}
        count={1}
        perHour={null}
        readPending={async () => ["id-1"]}
        send={async () => ({ sent: 0, alreadyRegistered: 0, errors: [{ userId: "id-1", message: "Gatewayens svenska.", code: "DECISION_NOT_YOURS" }] })}
        onRunEnded={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Bjud in 1 person" }));
    expect(await screen.findByText("Gatewayens svenska.")).toBeInTheDocument();
    release();
    await waitFor(() => expect(screen.getByText("Det här beslutet fattar rektor eller en fullständig administratör, inte din roll.")).toBeInTheDocument());
    expect(screen.queryByText("Gatewayens svenska.")).not.toBeInTheDocument();
  });
});
