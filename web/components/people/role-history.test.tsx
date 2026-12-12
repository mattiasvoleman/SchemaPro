import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import { RoleHistory } from "./role-history";

/** A pupil's day of age (K6b) in their history: said with the dates, not as "Elev → Elev". */

const state = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock("@/lib/admin-role-queries", () => ({ useRoleChanges: () => ({ data: state.data, isLoading: false, isError: false }) }));
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ school: { timezone: "Europe/Stockholm" } }) }));

const change = (id: string, from: string | null, to: string | null, actorName: string | null = "Rut Rektor") => ({
  id,
  fromRole: "STUDENT",
  toRole: "STUDENT",
  fromProfile: null,
  toProfile: null,
  fromHrRead: false,
  toHrRead: false,
  fromTeaches: false,
  toTeaches: false,
  fromAdultFrom: from,
  toAdultFrom: to,
  actorName,
  createdAt: "2027-02-01T10:00:00.000Z",
});

describe("RoleHistory and a pupil's day of age", () => {
  it("says who set, moved and removed the day, with the dates, and no change of role", () => {
    state.data = [change("3", "2027-06-01", null), change("2", "2027-05-01", "2027-06-01"), change("1", null, "2027-05-01", null)];
    render(
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <RoleHistory userId="p-1" />
      </NextIntlClientProvider>,
    );
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("datumet för myndig (2027-06-01) borttaget");
    expect(items[1]).toHaveTextContent("myndig från 2027-06-01, tidigare 2027-05-01");
    expect(items[2]).toHaveTextContent("myndig från 2027-05-01");
    for (const item of items) expect(item).not.toHaveTextContent("→");
    // The register's sync is no person.
    expect(items[0]).toHaveTextContent("Rut Rektor");
    expect(items[2]).not.toHaveTextContent("Rut Rektor");
  });
});
