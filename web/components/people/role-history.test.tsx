import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import { RoleHistory } from "./role-history";

/** The mark of age (K6b) in a person's history: said as a mark, not as "Elev → Elev". */

const state = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock("@/lib/admin-role-queries", () => ({ useRoleChanges: () => ({ data: state.data, isLoading: false, isError: false }) }));
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ school: { timezone: "Europe/Stockholm" } }) }));

const change = (id: string, from: boolean, to: boolean) => ({
  id,
  fromRole: "STUDENT",
  toRole: "STUDENT",
  fromProfile: null,
  toProfile: null,
  fromHrRead: false,
  toHrRead: false,
  fromTeaches: false,
  toTeaches: false,
  fromAdultPupil: from,
  toAdultPupil: to,
  actorName: "Rut Rektor",
  createdAt: "2027-02-01T10:00:00.000Z",
});

describe("RoleHistory and the mark of age", () => {
  it("says who marked the pupil and who took the mark away, and no change of role", () => {
    state.data = [change("2", true, false), change("1", false, true)];
    render(
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <RoleHistory userId="p-1" />
      </NextIntlClientProvider>,
    );
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("märket myndig elev borttaget");
    expect(items[1]).toHaveTextContent("märkt som myndig elev");
    for (const item of items) {
      expect(item).toHaveTextContent("Rut Rektor");
      expect(item).not.toHaveTextContent("→");
    }
  });
});
