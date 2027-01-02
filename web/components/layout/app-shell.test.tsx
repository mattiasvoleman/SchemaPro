import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "./app-shell";
import { navForRole } from "./role-nav";
import { closedPages, readOnlyPages, type AdminProfile } from "@/lib/admin-areas";
import { closedMenuStyle, closedPagesFor, readOnlyNoticesFor, readOnlyStyle } from "@/components/admin/area-refusal";
import { ClosedPageGate, ProfileProvider } from "@/components/profile-context";
import type { Profile, UserRole } from "@/lib/types";

// ---------------------------------------------------------------------------
// Boundary mocks. The four header widgets (locale switcher, theme toggle,
// bell, user menu) each drag in their own providers (react-query, supabase,
// next-themes) and have their own specs; here they are stubbed so this file
// tests only the shell's behaviour: nav-by-role, active highlighting and the
// mobile drawer.
// ---------------------------------------------------------------------------

const navState = vi.hoisted(() => ({ pathname: "/admin" }));

vi.mock("@/i18n/navigation", () => ({
  usePathname: () => navState.pathname,
  Link: ({
    href,
    onClick,
    className,
    children,
    ...rest
  }: {
    href: string;
    onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
    className?: string;
    children?: ReactNode;
    "aria-current"?: "page";
  }) => (
    <a
      href={href}
      className={className}
      // aria-current passes through: it is the active state's real signal.
      {...rest}
      onClick={(event) => {
        // jsdom cannot navigate; the shell's onClick (drawer close) still runs.
        event.preventDefault();
        onClick?.(event);
      }}
    >
      {children}
    </a>
  ),
}));

vi.mock("./locale-switcher", () => ({
  LocaleSwitcher: () => <div data-testid="locale-switcher" />,
}));
vi.mock("./theme-toggle", () => ({
  ThemeToggle: () => <div data-testid="theme-toggle" />,
}));
vi.mock("@/components/layout/notification-bell", () => ({
  NotificationBell: () => <div data-testid="notification-bell" />,
}));
vi.mock("./user-menu", () => ({
  UserMenu: (props: { userName: string; email: string; role: string }) => (
    <div data-testid="user-menu">{`${props.userName}|${props.email}|${props.role}`}</div>
  ),
}));

vi.mock("@/components/layout/document-title", () => ({ DocumentTitle: () => null }));

// Namespace-aware key echo: pins which namespace each label comes from, and
// the values a message is given.
vi.mock("next-intl", () => ({
  // DateField reads the active locale for its month and weekday names.
  useLocale: () => "sv",
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}(${Object.values(values).join("|")})` : `${namespace}.${key}`,
}));

// The menu is the (app) layout's to hand in, built by the same navForRole.
function renderShell(overrides: Partial<ComponentProps<typeof AppShell>> = {}) {
  return render(
    <AppShell
      role="SCHOOL_ADMIN"
      sections={navForRole(overrides.role ?? "SCHOOL_ADMIN")}
      userName="Alma Berg"
      email="alma@example.com"
      schoolName="Norra Real"
      {...overrides}
    >
      <p>page body</p>
    </AppShell>,
  );
}

const link = (name: string) => screen.getByRole("link", { name });
/**
 * How many rows the layout hands the shell for a role. The tests count the
 * links against this and not against a number: a row added to a role's file
 * (components/layout/*-nav.ts) must not need a test edited, and two branches
 * that each add one would otherwise merge into a green diff and a red main.
 * What the count still guards is the shell: every row in `sections` becomes
 * a link, none is filtered, merged or dropped on the way.
 */
const rowsOf = (role: UserRole) => navForRole(role).flatMap((section) => section.items).length;
/** The sidebar's own links, without the skip link that precedes it. */
const navLinks = () => within(screen.getByRole("navigation", { name: "nav.label" })).getAllByRole("link");

beforeEach(() => {
  navState.pathname = "/admin";
});

// ---------------------------------------------------------------------------
// Navigation per role
// ---------------------------------------------------------------------------

describe("AppShell navigation", () => {
  it("renders the admin sections, branded header and page body", () => {
    renderShell();

    expect(screen.getByText("common.appName")).toBeInTheDocument();
    expect(screen.getByText("Norra Real")).toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();

    expect(screen.getByText("nav.basics")).toBeInTheDocument();
    expect(screen.getByText("nav.planning")).toBeInTheDocument();
    expect(screen.getByText("nav.scheduling")).toBeInTheDocument();
    expect(screen.getByText("nav.operations")).toBeInTheDocument();

    expect(link("nav.dashboard")).toHaveAttribute("href", "/admin");
    expect(link("nav.subjects")).toHaveAttribute("href", "/admin/subjects");
    expect(link("nav.generate")).toHaveAttribute("href", "/admin/generate");
    expect(link("nav.timetable")).toHaveAttribute("href", "/admin/timetable");
    expect(link("nav.integrations")).toHaveAttribute("href", "/admin/integrations");
    expect(link("nav.coverBoard")).toHaveAttribute("href", "/admin/cover");
    // Krisläge, in Drift.
    expect(link("nav.crisis")).toHaveAttribute("href", "/admin/crisis");
  });

  it("gives the name Timplan to the lokal timplan and keeps the requirements route under its new label", () => {
    renderShell();

    // The target page first, then the posts that are written to meet it.
    const timplan = link("nav.timplan");
    expect(timplan).toHaveAttribute("href", "/admin/timplan");
    const requirements = screen.getByRole("link", { name: /nav\.requirements/ });
    expect(requirements).toHaveAttribute("href", "/admin/requirements");
    expect(
      timplan.compareDocumentPosition(requirements) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // The one-release "Hette tidigare Timplan" line has had its release: the
    // entry is its name alone again.
    expect(requirements).toHaveTextContent(/^nav\.requirements$/);
  });

  it("names the two pages Timplan and Timplansposter in Swedish, the old name no longer stated", async () => {
    const sv = (await import("@/messages/sv.json")).default as { nav: Record<string, string> };
    const en = (await import("@/messages/en.json")).default as { nav: Record<string, string> };
    expect(sv.nav.timplan).toBe("Timplan");
    expect(sv.nav.requirements).toBe("Timplansposter");
    expect(sv.nav).not.toHaveProperty("requirementsFormerly");
    expect(en.nav).not.toHaveProperty("requirementsFormerly");
    expect(en.nav.requirements).not.toBe(en.nav.timplan);
  });

  it("calls the requirements matrix's contents Timplansposter where a user decides where to go", async () => {
    // The nav moved the name Timplan to the lokal timplan, which the engine
    // does not read; the empty state, the table caption and the engine's
    // "nothing to place" still sent the admin to "the timplan".
    type Messages = {
      requirements: Record<string, string>;
      engineMessages: Record<string, string>;
      timplan: Record<string, string>;
    };
    const sv = (await import("@/messages/sv.json")).default as unknown as Messages;
    const en = (await import("@/messages/en.json")).default as unknown as Messages;
    // The one empty state became two (2026-10-11), each naming what is
    // missing, classes or subjects; both still call the rows timplansposter.
    expect(sv.requirements.noClasses).toMatch(/^En timplanspost/);
    expect(sv.requirements.noSubjects).toMatch(/^En timplanspost/);
    expect(sv.requirements.tableCaption).toMatch(/^Timplansposter per grupp/);
    expect(sv.engineMessages.INPUT_NO_REQUIREMENTS).toContain("timplansposter");
    // The pages that speak of the posts' hours, their rows or their file
    // name them as posts; "timplanen" is the lokal timplan now.
    const svAll = (await import("@/messages/sv.json")).default as unknown as Record<
      string,
      Record<string, string>
    >;
    for (const [namespace, key] of [
      ["breaks", "intro"],
      ["breaks", "empty"],
      ["breaks", "deleteBody"],
      ["breaks", "tableCaption"],
      ["generate", "subtitle"],
      ["generate", "noYearTitle"],
      ["csvImport", "updatesNotDeletes"],
      ["gaps", "idlePupilTime"],
      ["staffing", "unstaffedEmpty"],
      ["staffing", "teacherRowsHint"],
    ] as const) {
      expect(svAll[namespace]![key]).toMatch(/[Tt]implansposte/);
      expect(svAll[namespace]![key]).not.toMatch(/[Tt]implanen|[Tt]implanens/);
    }
    expect(en.requirements.noClasses).toMatch(/^A curriculum entry/);
    expect(en.requirements.noSubjects).toMatch(/^A curriculum entry/);
    expect(en.requirements.tableCaption).toMatch(/^Curriculum entries by group/);
    // The English is the engine's own sentence (i18n/engine-messages.test.ts
    // holds the two identical), so it changes in optimization-engine, not here.
    // A copy keeps the school form (CopyLocalTimplanDto has only a name), so
    // the create dialog may not offer it as the way to another one.
    expect(sv.timplan.createBody).not.toMatch(/kopia/);
    expect(sv.timplan.createBody).toContain("skapar du en ny timplan");
    expect(en.timplan.createBody).not.toMatch(/copy/);
  });

  it("teacher gets the teacher nav, without admin entries or section labels", () => {
    navState.pathname = "/teacher";
    renderShell({ role: "TEACHER" });

    expect(link("nav.mySchedule")).toHaveAttribute("href", "/teacher");
    expect(link("nav.attendance")).toHaveAttribute("href", "/teacher/attendance");
    // Lektionslogg's klassbok, every teacher's.
    expect(link("nav.classBook")).toHaveAttribute("href", "/teacher/klassbok");
    expect(link("nav.roomBooking")).toHaveAttribute("href", "/teacher/rooms");
    // Boka resurs: tablets, a minibus, the hall, in the menu always.
    expect(link("nav.myResources")).toHaveAttribute("href", "/teacher/resources");
    expect(link("nav.myStaffing")).toHaveAttribute("href", "/teacher/tjanst");
    expect(link("nav.myCover")).toHaveAttribute("href", "/teacher/franvaro");
    // Larm (Krisläge): the groups to tick off when the school starts an alarm.
    expect(link("nav.myCrisis")).toHaveAttribute("href", "/teacher/crisis");
    // The mentor's leave inbox (20261023091000), whether or not the school delegates.
    expect(link("nav.myLeave")).toHaveAttribute("href", "/teacher/ledighet");
    // Frånvarobevakning: the mentor's pupils over a limit, in the menu always.
    expect(link("nav.absenceWatch")).toHaveAttribute("href", "/teacher/absence-watch");
    // Rapporteringsgrad: the lessons whose register is not saved, and the teacher's own share.
    expect(link("nav.myReporting")).toHaveAttribute("href", "/teacher/reporting-rate");
    // Skolans dag: in the menu always; the page says what the school has decided teachers get.
    expect(link("nav.schoolDay")).toHaveAttribute("href", "/teacher/school-day");
    // Kvittens: ask the guardians of the mentees to confirm a message, in the menu always.
    expect(link("nav.acknowledgements")).toHaveAttribute("href", "/teacher/acknowledgements");
    // Checklistor: instruction proofs and consent lists, in the menu always.
    expect(link("nav.checklists")).toHaveAttribute("href", "/teacher/checklists");
    expect(link("nav.calendarFeed")).toHaveAttribute("href", "/calendar-feed");

    expect(screen.queryByRole("link", { name: "nav.subjects" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "nav.coverBoard" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "nav.leaveRequests" })).not.toBeInTheDocument();
    expect(screen.queryByText("nav.planning")).not.toBeInTheDocument();
    // Counted inside the nav: the skip link is a link too, and not an entry.
    expect(navLinks()).toHaveLength(rowsOf("TEACHER"));
  });

  it("student gets schedule and attendance links", () => {
    navState.pathname = "/student";
    renderShell({ role: "STUDENT" });

    expect(link("nav.mySchedule")).toHaveAttribute("href", "/student");
    expect(link("nav.myAttendance")).toHaveAttribute("href", "/student/attendance");
    expect(link("nav.calendarFeed")).toHaveAttribute("href", "/calendar-feed");
    expect(navLinks()).toHaveLength(rowsOf("STUDENT"));
  });

  it("guardian gets the my-children link, the attendance, the absence watch, the acknowledgements and the calendar feed", () => {
    navState.pathname = "/guardian";
    renderShell({ role: "GUARDIAN" });

    expect(link("nav.myChildren")).toHaveAttribute("href", "/guardian");
    // The child's attendance: in the menu always; the page says when the school does not show it.
    expect(link("nav.attendance")).toHaveAttribute("href", "/guardian/attendance");
    // Frånvarobevakning: the children over a limit, in the menu always.
    expect(link("nav.absenceWatch")).toHaveAttribute("href", "/guardian/absence-watch");
    // Kvittens: the messages the school asks the guardian to confirm, in the menu always.
    expect(link("nav.acknowledgements")).toHaveAttribute("href", "/guardian/acknowledgements");
    expect(link("nav.calendarFeed")).toHaveAttribute("href", "/calendar-feed");
    expect(navLinks()).toHaveLength(rowsOf("GUARDIAN"));
  });

  it("groups the admin menu by the manual's four phases, Dataskydd and Integrationer last and unlabelled", () => {
    renderShell();

    // Each labelled group is a list named by its label; the order inside is
    // the order a school works through the phase (regrouped 2026-10-11).
    const group = (labelKey: string) =>
      within(screen.getByRole("list", { name: labelKey }))
        .getAllByRole("link")
        .map((entry) => entry.textContent);
    expect(group("nav.basics")).toEqual([
      "nav.setup",
      "nav.years",
      "nav.subjects",
      "nav.rooms",
      "nav.groups",
      "nav.people",
      // Vad kom in: what the pages above hold, last in the phase.
      "nav.intake",
    ]);
    expect(group("nav.planning")).toEqual([
      "nav.timplan",
      "nav.requirements",
      "nav.staffing",
      "nav.constraints",
      "nav.breaks",
      "nav.frameTimes",
      "nav.rasts",
      "nav.supervision",
      "nav.lunchServings",
      // Resurser: the kinds and the resources, Planering's.
      "nav.resources",
    ]);
    expect(group("nav.scheduling")).toEqual([
      "nav.generate",
      "nav.timetable",
      // Förlägg i veckan: what is placed by hand, read against the grid.
      "nav.placementWeek",
      // Klasslärarens schema: beside the grid whose lessons they change.
      "nav.classTeachers",
      "nav.gaps",
      "nav.publishing",
      "nav.schemavisaren",
      "nav.calendarFeeds",
      "nav.scheduleExchange",
    ]);
    expect(group("nav.operations")).toEqual([
      "nav.crisis",
      "nav.schoolDay",
      "nav.dayPlanner",
      "nav.absenceReports",
      "nav.teacherAbsence",
      "nav.coverBoard",
      "nav.cancellations",
      "nav.activities",
      "nav.leaveRequests",
      "nav.roomBookings",
      // Externa bokningar and Utnyttjande: beside the bookings they add days to and count.
      "nav.externalBookings",
      "nav.utilisation",
      "nav.reports",
      "nav.absenceWatch",
      "nav.reportingRate",
      "nav.analysis",
      "nav.acknowledgements",
      "nav.meals",
      "nav.checklists",
      "nav.classBook",
      // Kommande prov och inlämningar.
      "nav.coming",
    ]);

    // Översikt first and Integrationer last, each in a group without a label;
    // Dataskydd och gallring, set up once like it, just before it.
    const all = navLinks();
    expect(all[0]).toHaveTextContent("nav.dashboard");
    // Sök beside it, then the admin's own calendar feed: every profile may use both.
    expect(all[1]).toHaveTextContent("nav.search");
    expect(all[1]).toHaveAttribute("href", "/admin/search");
    expect(all[2]).toHaveTextContent("nav.calendarFeed");
    expect(all[2]).toHaveAttribute("href", "/calendar-feed");
    expect(all[all.length - 2]).toHaveTextContent("nav.dataProtection");
    expect(all[all.length - 2]).toHaveAttribute("href", "/admin/dataskydd");
    expect(all[all.length - 1]).toHaveTextContent("nav.integrations");
    expect(all).toHaveLength(rowsOf("SCHOOL_ADMIN"));
  });

  it("writes the nav's titles with 'och', as the pages' own titles do", async () => {
    const sv = (await import("@/messages/sv.json")).default as { nav: Record<string, string> };
    expect(sv.nav.basics).toBe("Grunddata");
    expect(sv.nav.breaks).toBe("Lov och studiedagar");
    expect(sv.nav.gaps).toBe("Luckor och håltimmar");
    expect(sv.nav.myCover).toBe("Vikariepass och frånvaro");
    expect(Object.values(sv.nav).filter((label) => label.includes("&"))).toEqual([]);
  });

  it("forwards identity to the user menu and mounts the header widgets", () => {
    renderShell();

    expect(
      screen.getByText("Alma Berg|alma@example.com|SCHOOL_ADMIN"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("locale-switcher")).toBeInTheDocument();
    expect(screen.getByTestId("theme-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("notification-bell")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Active-item highlighting: aria-current="page" says it to assistive tech,
// and the bg-sidebar-accent class draws it.
// ---------------------------------------------------------------------------

describe("AppShell active item", () => {
  it("marks the dashboard active only on the exact root path", () => {
    navState.pathname = "/admin";
    renderShell();

    expect(link("nav.dashboard")).toHaveClass("bg-sidebar-accent");
    expect(link("nav.dashboard")).toHaveAttribute("aria-current", "page");
    expect(link("nav.subjects")).not.toHaveClass("bg-sidebar-accent");
    expect(link("nav.subjects")).not.toHaveAttribute("aria-current");
  });

  it("keeps the dashboard inactive on sibling routes (no prefix match for the root)", () => {
    navState.pathname = "/admin/setup";
    renderShell();

    expect(link("nav.dashboard")).not.toHaveClass("bg-sidebar-accent");
    expect(link("nav.setup")).toHaveClass("bg-sidebar-accent");
  });

  it("marks a section item active on its sub-routes", () => {
    navState.pathname = "/admin/subjects/s-9";
    renderShell();

    expect(link("nav.subjects")).toHaveClass("bg-sidebar-accent");
    expect(link("nav.subjects")).toHaveAttribute("aria-current", "page");
    expect(link("nav.dashboard")).not.toHaveClass("bg-sidebar-accent");
    expect(link("nav.dashboard")).not.toHaveAttribute("aria-current");
  });

  it("marks one item current on the school's calendar feeds, beside Publicering", () => {
    navState.pathname = "/admin/calendar-feeds";
    renderShell();
    expect(link("nav.calendarFeeds")).toHaveAttribute("aria-current", "page");
    expect(link("nav.publishing")).not.toHaveAttribute("aria-current");
    expect(document.querySelectorAll('nav [aria-current="page"]')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Skip link
// ---------------------------------------------------------------------------

describe("AppShell skip link", () => {
  it("is the first link and targets a focusable main", () => {
    const { container } = renderShell();

    const skip = screen.getAllByRole("link")[0];
    expect(skip).toHaveTextContent("common.skipToContent");
    expect(skip).toHaveAttribute("href", "#main");

    const main = container.querySelector("main");
    expect(main).toHaveAttribute("id", "main");
    expect(main).toHaveAttribute("tabindex", "-1");
  });
});

// ---------------------------------------------------------------------------
// Mobile drawer
// ---------------------------------------------------------------------------

describe("AppShell mobile drawer", () => {
  it("is a modal dialog: named, focus moved in on open and back on Escape", async () => {
    const user = userEvent.setup();
    renderShell();

    const hamburger = screen.getByRole("button", { name: "common.openMenu" });
    expect(hamburger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(hamburger);

    const drawer = screen.getByRole("dialog", { name: "nav.label" });
    expect(drawer).toHaveAttribute("aria-modal", "true");
    expect(hamburger).toHaveAttribute("aria-expanded", "true");
    expect(hamburger).toHaveAttribute("aria-controls", drawer.id);
    expect(screen.getByRole("button", { name: "common.close" })).toHaveFocus();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(hamburger).toHaveFocus();
    expect(hamburger).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps Tab inside the drawer, wrapping at both ends", async () => {
    const user = userEvent.setup();
    navState.pathname = "/guardian";
    renderShell({ role: "GUARDIAN" });

    await user.click(screen.getByRole("button", { name: "common.openMenu" }));
    const drawer = screen.getByRole("dialog");
    const close = within(drawer).getByRole("button", { name: "common.close" });
    const children = within(drawer).getByRole("link", { name: "nav.myChildren" });
    const attendance = within(drawer).getByRole("link", { name: "nav.attendance" });
    const watch = within(drawer).getByRole("link", { name: "nav.absenceWatch" });
    const acknowledgements = within(drawer).getByRole("link", { name: "nav.acknowledgements" });
    const feed = within(drawer).getByRole("link", { name: "nav.calendarFeed" });
    // Below the menu, the tillgänglighetsredogörelse: the drawer's last stop.
    const statement = within(drawer).getByRole("link", { name: "accessibilityStatement.link" });
    expect(close).toHaveFocus();

    await user.tab();
    expect(children).toHaveFocus();
    await user.tab();
    expect(attendance).toHaveFocus();
    await user.tab();
    expect(watch).toHaveFocus();
    await user.tab();
    expect(acknowledgements).toHaveFocus();
    await user.tab();
    expect(feed).toHaveFocus();
    await user.tab();
    expect(statement).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(statement).toHaveFocus();
  });

  it("opens a second sidebar and closes via the close button", async () => {
    const user = userEvent.setup();
    renderShell();

    expect(
      screen.queryByRole("button", { name: "common.close" }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText("common.appName")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "common.openMenu" }));

    expect(screen.getByRole("button", { name: "common.close" })).toBeInTheDocument();
    expect(screen.getAllByText("common.appName")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "common.close" }));

    expect(
      screen.queryByRole("button", { name: "common.close" }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText("common.appName")).toHaveLength(1);
  });

  it("closes when a drawer nav link is clicked", async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(screen.getByRole("button", { name: "common.openMenu" }));
    const dashboards = screen.getAllByRole("link", { name: "nav.dashboard" });
    expect(dashboards).toHaveLength(2);

    // Index 1 is the drawer copy (the desktop sidebar renders first).
    await user.click(dashboards[1]);

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "common.close" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("shows the handbook link it is handed beside the statement, and shuts the drawer on either", async () => {
    const user = userEvent.setup();
    renderShell({
      help: (
        <a href="/sv/handbok/anvandare" onClick={(event) => event.preventDefault()}>
          handbook.menu
        </a>
      ),
    });
    expect(link("handbook.menu")).toHaveAttribute("href", "/sv/handbok/anvandare");

    for (const name of ["handbook.menu", "accessibilityStatement.link"]) {
      await user.click(screen.getByRole("button", { name: "common.openMenu" }));
      await user.click(within(screen.getByRole("dialog")).getByRole("link", { name }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    }
  });

  it("leaves the drawer open for a tap on the room beside those links", async () => {
    const user = userEvent.setup();
    renderShell({ help: <a href="/sv/handbok/anvandare">handbook.menu</a> });

    await user.click(screen.getByRole("button", { name: "common.openMenu" }));
    const frame = within(screen.getByRole("dialog")).getByRole("link", { name: "handbook.menu" }).parentElement!;
    await user.click(frame);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("closes when the backdrop is clicked", async () => {
    const user = userEvent.setup();
    const { container } = renderShell();

    await user.click(screen.getByRole("button", { name: "common.openMenu" }));

    // The backdrop is a purely decorative overlay with no accessible handle,
    // so the class token is the only way to reach it.
    const backdrop = container.querySelector('[class~="bg-black/50"]');
    expect(backdrop).not.toBeNull();
    await user.click(backdrop as HTMLElement);

    expect(
      screen.queryByRole("button", { name: "common.close" }),
    ).not.toBeInTheDocument();
  });
});

describe("AppShell content width", () => {
  it("lets the content column shrink to the viewport", () => {
    // A flex item defaults to min-width: auto and will not shrink below its
    // content's min-content width. Without min-w-0 a single wide page — the
    // timplan with two dozen subjects — stretched this column past the
    // viewport, and everything anchored to its right edge (the academic-year
    // picker, the user menu) sat off-screen until you scrolled sideways.
    // jsdom computes no layout, so the class is what can be asserted; the
    // behaviour itself was verified in a browser against the same structure.
    const { container } = renderShell();

    const column = container.querySelector("main")?.parentElement;
    expect(column).not.toBeNull();
    expect(column?.className).toContain("flex-1");
    expect(column?.className).toContain("min-w-0");
  });
});

// ---------------------------------------------------------------------------
// Roller i skolan: the admin menu shows the areas the profile writes
// ---------------------------------------------------------------------------

/** The menu's closed paths as the (app) layout works them out on the server. */
const closedFor = (profile: AdminProfile) => closedPagesFor(closedPages(profile), profile, "sv");

/**
 * The menu's style rule as the (app) layout writes it, put in the document's
 * head as text: the layout renders it in a <style> on the server, and a
 * stylesheet applies wherever it sits. Taken out again after each test.
 */
const menuStyles: HTMLStyleElement[] = [];
afterEach(() => {
  for (const style of menuStyles.splice(0)) style.remove();
});

/** The shell as the (app) layout renders it for a profile: inside the provider, the page behind the gate. */
const shellFor = (profile: AdminProfile, body = "page body") => {
  const style = document.createElement("style");
  style.textContent = closedMenuStyle(closedPages(profile), "nav.label");
  document.head.append(style);
  menuStyles.push(style);
  return render(
    <ProfileProvider profile={{ adminProfile: profile } as Profile} school={null} closed={closedFor(profile)}>
      <AppShell
        role="SCHOOL_ADMIN"
        sections={navForRole("SCHOOL_ADMIN")}
        userName="Alma Berg"
        email="alma@example.com"
        schoolName="Norra Real"
      >
        <ClosedPageGate>
          <p>{body}</p>
        </ClosedPageGate>
      </AppShell>
    </ProfileProvider>,
  );
};

describe("AppShell navigation by administrator profile", () => {
  const hrefs = () => navLinks().map((anchor) => anchor.getAttribute("href"));

  it("shows a full administrator every page, as before profiles", () => {
    shellFor("FULL");
    expect(hrefs()).toEqual(expect.arrayContaining(["/admin/people", "/admin/timetable", "/admin/dataskydd", "/admin/integrations"]));
  });

  it("shows the expedition the school day and the roster, and nothing it does not change", () => {
    shellFor("EXPEDITION");
    expect(hrefs()).toEqual(
      expect.arrayContaining(["/admin", "/admin/people", "/admin/teacher-absence", "/admin/leave", "/admin/cover"]),
    );
    for (const href of ["/admin/timetable", "/admin/generate", "/admin/publishing", "/admin/schemavisaren", "/admin/calendar-feeds", "/admin/subjects", "/admin/dataskydd", "/admin/integrations"]) {
      expect(hrefs()).not.toContain(href);
    }
    // Their own calendar feed is every profile's: the school's switches are not.
    expect(hrefs()).toContain("/calendar-feed");
    // A group with nothing left in it goes with its pages (both hidden by
    // the layout's style rule, so out of the accessibility tree too).
    for (const group of screen.getAllByText("nav.planning")) expect(group).not.toBeVisible();
    // Scheduling keeps one page, Klasslärare, which every administrator opens (PAGE_GATES: null) and which offers each
    // control to the profile that writes its area; the expedition reads who is klasslärare of which class there.
    expect(hrefs()).toContain("/admin/class-teachers");
    expect(screen.getAllByText("nav.scheduling")[0]).toBeVisible();
    expect(screen.getAllByText("nav.operations")[0]).toBeVisible();
  });

  it("shows the planner planning, scheduling, publishing and the day, and not the roster or the decisions", () => {
    shellFor("SCHEMALAGGARE");
    // Personer too: its arbetstid, behörigheter and uppdrag are planering's.
    expect(hrefs()).toEqual(
      expect.arrayContaining(["/admin/subjects", "/admin/staffing", "/admin/timetable", "/admin/publishing", "/admin/schemavisaren", "/admin/cover", "/admin/people"]),
    );
    for (const href of ["/admin/dataskydd", "/admin/integrations"]) {
      expect(hrefs()).not.toContain(href);
    }
  });

  it("shows rektor the decisions too", () => {
    shellFor("REKTOR");
    expect(hrefs()).toEqual(expect.arrayContaining(["/admin/dataskydd", "/admin/people", "/admin/integrations"]));
  });
});

describe("AppShell in place of an admin page the profile does not use", () => {
  it("shows the page to a profile that writes its area", () => {
    navState.pathname = "/admin/people";
    shellFor("EXPEDITION", "the roster");
    expect(screen.getByText("the roster")).toBeInTheDocument();
  });

  it("says which area a page belongs to, and leads back, instead of its buttons", async () => {
    navState.pathname = "/admin/timetable";
    shellFor("EXPEDITION", "the timetable");
    expect(screen.queryByText("the timetable")).not.toBeInTheDocument();
    const main = screen.getByRole("main");
    expect(await within(main).findByRole("heading", { level: 1 })).toHaveTextContent("adminAreas.gateTitle");
    expect(within(main).getByRole("heading", { level: 2 })).toHaveTextContent("adminAreas.area.SCHEMALAGGNING");
    expect(
      within(main).getByText(/adminAreas\.gateArea\(adminAreas\.area\.SCHEMALAGGNING\|adminAreas\.profile\.EXPEDITION\)/),
    ).toBeInTheDocument();
    expect(within(main).getByRole("link", { name: "adminAreas.gateBack" })).toHaveAttribute("href", "/sv/admin");
    // The shell around it stays: the menu still leads where the profile works.
    expect(link("nav.people")).toBeInTheDocument();
  });

  it("refuses a page's sub-pages with it, and not a page that only starts alike", async () => {
    navState.pathname = "/admin/staffing/uppdragsbeskrivning/t-1";
    shellFor("EXPEDITION", "a description");
    expect(await within(screen.getByRole("main")).findByRole("heading", { level: 2 })).toHaveTextContent(
      "adminAreas.area.PLANERING",
    );
  });

  it("keeps the decisions to rektor and a full administrator", async () => {
    navState.pathname = "/admin/dataskydd";
    const { unmount } = shellFor("SCHEMALAGGARE", "gallring");
    expect(await within(screen.getByRole("main")).findByRole("heading", { level: 2 })).toHaveTextContent(
      "adminAreas.decisions",
    );
    unmount();
    shellFor("REKTOR", "gallring");
    expect(screen.getByText("gallring")).toBeInTheDocument();
  });
});

describe("AppShell for a läsare (Läsbehörighet)", () => {
  /** The shell as the layout renders it for a läsare on `pathname`: the style rule, the notices, a page with three controls. */
  const readerShell = (pathname: string) => {
    navState.pathname = pathname;
    const pages = readOnlyPages("LASARE");
    const style = document.createElement("style");
    style.textContent = closedMenuStyle(closedPages("LASARE"), "nav.label") + readOnlyStyle(pages, "LASARE", "nav.label");
    document.head.append(style);
    menuStyles.push(style);
    return render(
      <ProfileProvider profile={{ adminProfile: "LASARE" } as Profile} school={null} closed={closedFor("LASARE")}>
        <AppShell
          role="SCHOOL_ADMIN"
          sections={navForRole("SCHOOL_ADMIN")}
          userName="Lisa Läsare"
          email="lisa@example.com"
          schoolName="Norra Real"
        >
          <ClosedPageGate>
            {readOnlyNoticesFor(pages, "LASARE")}
            <button type="button" data-writes="SCHEMALAGGNING">
              Generera
            </button>
            <button type="button" data-writes-inert="SCHEMALAGGNING">
              Matematik 7A
            </button>
            <button type="button">Visa veckan</button>
          </ClosedPageGate>
        </AppShell>
      </ProfileProvider>,
    );
  };
  const notice = (area: string) => document.querySelector(`main [data-read-only="${area}"]`);

  it("keeps every page but dataskydd in the menu", () => {
    readerShell("/admin");
    const hrefs = navLinks().map((anchor) => anchor.getAttribute("href"));
    expect(hrefs).toEqual(expect.arrayContaining(["/admin/timetable", "/admin/people", "/admin/integrations", "/admin/reports"]));
    expect(hrefs).not.toContain("/admin/dataskydd");
  });

  it("opens a page read-only: its area's notice above it, the others' hidden, its write controls gone", () => {
    readerShell("/admin/timetable");
    expect(notice("SCHEMALAGGNING")).toBeVisible();
    expect(notice("PLANERING")).not.toBeVisible();
    expect(notice("DRIFT")).not.toBeVisible();
    expect(screen.getByRole("button", { name: "Visa veckan" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Generera" })).toBeNull();
    // What is read stays on the page, and takes no pointer.
    const lesson = screen.getByRole("button", { name: "Matematik 7A" });
    expect(lesson).toBeVisible();
    expect(getComputedStyle(lesson).pointerEvents).toBe("none");
  });

  it("names a sub-page by its parent's area, and the overview by none", () => {
    readerShell("/admin/years/rollover");
    expect(notice("PLANERING")).toBeVisible();
    expect(notice("SCHEMALAGGNING")).not.toBeVisible();
    cleanup();
    readerShell("/admin");
    for (const area of ["PLANERING", "SCHEMALAGGNING", "PUBLICERING", "DRIFT", "PERSONAL PLANERING", "INTEGRATIONER"]) {
      expect(notice(area)).not.toBeVisible();
    }
  });

  it("names both of Personer's areas in one notice: the register's writers and planering's", () => {
    readerShell("/admin/people");
    const people = notice("PERSONAL PLANERING");
    expect(people).toBeVisible();
    expect(notice("PERSONAL")).toBeNull();
    expect(notice("PLANERING")).not.toBeVisible();
    expect(people?.textContent).toContain("readOnlyBody(adminAreas.profile.LASARE)");
    // The register is changed by the expedition, and planering by a schemaläggare, not the other way.
    expect(people?.textContent).toMatch(/readOnlyWriters\(adminAreas\.area\.PERSONAL\|[^)]*doer\.EXPEDITION\)/);
    expect(people?.textContent).not.toMatch(/readOnlyWriters\(adminAreas\.area\.PERSONAL\|[^)]*doer\.SCHEMALAGGARE/);
    expect(people?.textContent).toMatch(/readOnlyWriters\(adminAreas\.area\.PLANERING\|[^)]*doer\.SCHEMALAGGARE\)/);
    expect(people?.textContent).not.toMatch(/readOnlyWriters\(adminAreas\.area\.PLANERING\|[^)]*doer\.EXPEDITION/);
  });

  it("gives the dataskydd page the page that says why, not a read-only one", () => {
    readerShell("/admin/dataskydd");
    expect(screen.queryByRole("button", { name: "Visa veckan" })).toBeNull();
  });
});
