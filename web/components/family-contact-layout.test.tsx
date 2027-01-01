import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CalendarFeedLayout from "@/app/[locale]/(app)/calendar-feed/layout";
import GuardianLayout from "@/app/[locale]/(app)/guardian/layout";
import NotificationsLayout from "@/app/[locale]/(app)/notifications/layout";

/** Where the line with the school's telephone and address stands: last on every page a pupil and a guardian have. */

const profile = vi.hoisted(() => ({ role: "STUDENT" as string | undefined }));
vi.mock("@/components/profile-context", () => ({ useProfile: () => ({ profile: profile.role && { role: profile.role } }) }));
vi.mock("@/components/school-contact-line", () => ({ SchoolContactLine: () => <p>the line</p> }));
afterEach(cleanup);

describe.each([
  ["calendar-feed", CalendarFeedLayout],
  ["notifications", NotificationsLayout],
])("/%s, which is everybody's", (_path, Layout) => {
  it.each([
    ["STUDENT", "the pagethe line"],
    ["GUARDIAN", "the pagethe line"],
    ["TEACHER", "the page"],
    ["SCHOOL_ADMIN", "the page"],
    [undefined, "the page"],
  ])("for %s says %s", (role, text) => {
    profile.role = role;
    expect(render(<Layout>the page</Layout>).container.textContent).toBe(text);
  });
});

it("is last on the guardian's own pages", () => {
  expect(render(<GuardianLayout>the page</GuardianLayout>).container.textContent).toBe("the pagethe line");
});
