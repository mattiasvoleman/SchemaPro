import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import PeoplePage from "./page";

/**
 * Mounts the real page, for the same reason as the groups page test: the
 * filtering rules are covered in lib, but only rendering catches a render-time
 * crash — a `const` referenced from a useMemo above its own declaration throws
 * and TypeScript does not see it across the callback.
 */

const groups = [
  { id: "g-7a", academicYearId: "year-1", name: "7A", kind: "CLASS", gradeLevel: 7 },
  { id: "g-7b", academicYearId: "year-1", name: "7B", kind: "CLASS", gradeLevel: 7 },
  {
    id: "g-ma71",
    academicYearId: "year-1",
    name: "Ma71",
    kind: "TEACHING_GROUP",
    gradeLevel: null,
  },
  // Next year's 8A — this year's 7A, rolled over and not yet activated. Same
  // name as a class pupils will move into, in a year nobody is in yet.
  { id: "g-next-8a", academicYearId: "year-2", name: "8A", kind: "CLASS", gradeLevel: 8 },
];

const person = (
  id: string,
  firstName: string,
  lastName: string,
  role: string,
  studentGroupId: string | null,
  invitedAt: string | null = null,
) => ({
  id,
  role,
  firstName,
  lastName,
  email: `${firstName.toLowerCase()}@skolan.se`,
  phone: null,
  isActive: true,
  invitedAt,
  studentGroupId,
  adultFrom: undefined as string | undefined,
});

const people = [
  person("st-1", "Alma", "Berg", "STUDENT", "g-7a"),
  person("st-2", "Nils", "Ek", "STUDENT", "g-7b"),
  person("t-1", "Karin", "Ek", "TEACHER", null, "2026-08-01T10:00:00.000Z"),
  // Already invited, so the bulk-invitation count below keeps its meaning. She
  // is here for the undervisande rektor: SCHOOL_ADMIN in this schema, named by
  // the timplan like anybody else, and therefore owed a working time too.
  person("a-1", "Rita", "Nilsson", "SCHOOL_ADMIN", null, "2026-08-01T10:00:00.000Z"),
];

/** The same school with Gun, Almas guardian, for the tests of the guardians export. */
const peopleAndAGuardian = [...people, person("gu-1", "Gun", "Berg", "GUARDIAN", null)];
/** Personer utan e-postadress: a pupil in 7A and a guardian the school has no address for, never invited and with no login. */
const withNoAddress = [
  { ...person("st-3", "Alva", "Utan", "STUDENT", "g-7a"), email: null },
  { ...person("gu-2", "Vera", "Utan", "GUARDIAN", null), email: null },
];

/** Alma takes Ma71 on top of her home class; Nils takes nothing extra. */
const memberships = [{ studentId: "st-1", studentGroupId: "g-ma71" }];

const requirements = [
  {
    id: "req-1",
    academicYearId: "year-1",
    subjectId: "sub-ma",
    studentGroupId: "g-ma71",
    teacherId: "t-1",
    coTeacherId: null,
    lessonsPerWeek: 3,
    minutesPerLesson: 60,
  },
];

/**
 * Karin's working time, when a test gives her one. Held outside the factory
 * because `vi.mock` is hoisted above every `const` in this file.
 */
const state = vi.hoisted(() => ({
  workRules: [] as unknown[],
  /** The work rules' read still loading: react-query's data is undefined until it answers. */
  workRulesLoading: false,
  employments: [] as unknown[],
  qualifications: [] as unknown[],
  duties: [] as unknown[],
  studentGuardians: [] as unknown[],
  /** The guardian links' read: loading or failed, for the dialog's state ladder. */
  guardiansLoading: false,
  guardiansFailed: false,
  /** Roller i skolan: the reader's own profile (undefined reads as full), and the school's administrators. */
  myProfile: undefined as string | undefined,
  administrators: new Map<string, { id: string; adminProfile: string; hrRead: boolean; teaches?: boolean }>() as
    | Map<string, { id: string; adminProfile: string; hrRead: boolean; teaches?: boolean }>
    | undefined,
  /** Users.teaches: who carries the mark in the register's list (GET /users answers with it). */
  marked: [] as string[],
  /** A school with no teacher by role: the only person who may teach is an administrator who carries the mark. */
  noTeachers: false,
  administratorsFailed: false,
  roleChanges: [] as unknown[],
  /** Whether next year is rolled: its classes beside this year's, and both years dated. */
  nextYear: false,
  /** Whether the school has an active guardian, who is what makes the guardians export available. */
  withGuardian: false,
  /** Whether the school also has a pupil and a guardian with no address (Personer utan e-postadress). */
  withoutAddress: false,
  /** The pupils who have left. */
  departed: [] as string[],
  /** GET /users/invitation-channel as the page reads it for the mass invitation's estimate; undefined while it is not read. */
  channel: undefined as { configured: boolean; smtp: "CUSTOM" | "NOT_STATED"; perHour: number | null } | undefined,
  /** Skyddad identitet: the marks the exports read at the click, or a read that fails. */
  marks: [] as Array<{ userId: string; source: string }>,
  marksFail: false,
}));

const { saveEmployment, createPerson, updatePerson, unlinkGuardian, inviteOne, invitePart, readPeople, endRun, downloadCsv, guardiansCsvFor, apiGet } =
  vi.hoisted(() => ({
    invitePart: vi.fn(),
    readPeople: vi.fn(),
    endRun: vi.fn(),
    saveEmployment: vi.fn(),
    createPerson: vi.fn(),
    updatePerson: vi.fn(),
    unlinkGuardian: vi.fn(),
    inviteOne: vi.fn(),
    downloadCsv: vi.fn(),
    guardiansCsvFor: vi.fn(),
    apiGet: vi.fn(),
  }));

// The row's way to the pupil's page, and the header's link to a new one: there is no app router here.
const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({
  useRouter: () => ({ push: routerPush }),
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// The gateway, for the one read the page's files make themselves: the marks of
// a protected identity (lib/protected-people.ts, loaded at the click).
vi.mock("@/lib/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/api")>();
  return { ...real, api: { ...real.api, get: apiGet } };
});

// The download itself and the module read at the click, the one thing the guardians export adds.
vi.mock("@/lib/csv-export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/csv-export")>()),
  downloadCsv,
}));
vi.mock("@/lib/guardians-csv-export", () => ({ guardiansCsvFor }));
// The mass invitation's dialog is its own file's (invite-all-dialog.test.tsx); the page's part is what it is opened with.
const inviteDialog = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock("./invite-all-dialog", () => ({
  InviteAllDialog: (props: Record<string, unknown>) => {
    inviteDialog.props = props;
    return <div role="dialog" aria-label="inviteAllDialog" />;
  },
}));

// Held by the tests, so that they can say that nothing was written.
const workRuleWrites = vi.hoisted(() => ({ save: vi.fn(), remove: vi.fn() }));

// The working-time rules have a module of their own, for the bundle.
vi.mock("@/lib/work-rule-queries", () => ({
  useTeacherWorkRules: () => ({ data: state.workRulesLoading ? undefined : state.workRules }),
  useTeacherWorkRuleActions: () => ({
    save: { mutateAsync: workRuleWrites.save, isPending: false },
    remove: { mutateAsync: workRuleWrites.remove, isPending: false },
  }),
}));

vi.mock("@/lib/queries", () => ({
  usePeople: () => {
    const all = [...(state.withGuardian ? peopleAndAGuardian : people), ...(state.withoutAddress ? withNoAddress : [])].filter(
      (one) => !(state.noTeachers && one.role === "TEACHER"),
    );
    return {
      data: all
        .map((one) => (state.marked.includes(one.id) ? { ...one, teaches: true } : one))
        .map((one) => (state.departed.includes(one.id) ? { ...one, isActive: false } : one)),
      isLoading: false,
    };
  },
  useGroups: () => ({ data: state.nextYear ? [...groups, { id: "g-27-7a", academicYearId: "year-2", name: "7A", kind: "CLASS", gradeLevel: 7 }] : groups }),
  useGroupMemberships: () => ({ data: memberships }),
  useAcademicYears: () => ({
    data: [
      { id: "year-1", name: "2026/2027", isActive: true, startDate: "2026-08-17", endDate: "2099-06-11", predecessorId: null },
      { id: "year-2", name: "2027/2028", isActive: false, startDate: "2027-08-16", endDate: "2099-06-10", predecessorId: "year-1" },
    ],
  }),
  useRequirements: () => ({ data: requirements }),
  useSubjects: () => ({ data: [{ id: "sub-ma", name: "Matematik", code: "MA", color: "#123456", requiredRoomTypeId: null }] }),
  useStudentGuardians: () =>
    state.guardiansLoading || state.guardiansFailed
      ? { data: undefined, isLoading: state.guardiansLoading, isError: state.guardiansFailed }
      : { data: state.studentGuardians, isLoading: false, isError: false },
  // The hook's own two mutations, link and unlink (lib/queries.ts); the mock
  // named them create and remove before the unlink read its pending state.
  useGuardianLinkActions: () => ({
    link: { mutateAsync: vi.fn(), isPending: false },
    unlink: { mutateAsync: unlinkGuardian, isPending: false },
  }),
  useInvitations: () => ({
    inviteOne: { mutateAsync: inviteOne, isPending: false },
    inviteMany: { mutateAsync: invitePart, isPending: false },
    readPeople,
    endRun,
  }),
  useInvitationChannel: () => ({ data: state.channel }),
  useCrudMutations: () => ({
    create: { mutateAsync: createPerson, isPending: false },
    update: { mutateAsync: updatePerson, isPending: false },
    remove: { mutateAsync: vi.fn(), isPending: false },
  }),
}));

vi.mock("@/lib/admin-role-queries", async (importOriginal) => ({
  // The codes a refused mark is told by (teachesErrorOf) are the real ones.
  ...(await importOriginal<typeof import("@/lib/admin-role-queries")>()),
  useAdministrators: () => ({ data: state.administrators, isError: state.administratorsFailed }),
  useRoleChanges: () => ({ data: state.roleChanges, isLoading: false, isError: false }),
}));

vi.mock("@/components/profile-context", () => ({
  useProfile: () => ({ profile: state.myProfile === undefined ? {} : { adminProfile: state.myProfile }, school: null }),
}));

// The staffing hooks come from their own module, so the page's own chunk
// does not carry them onto routes that never read them.
vi.mock("@/lib/staffing-queries", () => ({
  useTeacherEmployments: () => ({ data: state.employments }),
  useTeacherQualifications: () => ({ data: state.qualifications }),
  useStaffingPolicy: () => ({ data: null, isSuccess: true }),
  useTeacherEmploymentActions: () => ({
    save: { mutateAsync: saveEmployment, isPending: false },
    remove: { mutateAsync: vi.fn(), isPending: false },
    createPeriod: { mutateAsync: vi.fn(), isPending: false },
    updatePeriod: { mutateAsync: vi.fn(), isPending: false },
    removePeriod: { mutateAsync: vi.fn(), isPending: false },
  }),
  useReplaceTeacherQualifications: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useTeacherDuties: (academicYearId: string, userId: string) => ({
    data: userId === "t-1" ? state.duties : [],
    isLoading: false,
    isError: false,
  }),
  useTeacherDutyActions: () => ({
    create: { mutateAsync: vi.fn(), isPending: false },
    update: { mutateAsync: vi.fn(), isPending: false },
    remove: { mutateAsync: vi.fn(), isPending: false },
  }),
}));

/**
 * Massåtgärder's dialogs, which the page fetches on the first click of
 * Redigera or Ta bort: a stand-in saying what it was opened with
 * (students-bulk-dialogs.test.tsx tests the real ones).
 */
// The mark of a protected identity on an opened row has a test of its own
// (components/people/protected-identity.test.tsx): it reads through react-query.
vi.mock("@/components/people/protected-identity", () => ({
  ProtectedIdentity: ({ userId }: { userId: string }) => <p data-testid="protected-identity">{userId}</p>,
}));

// Kommande ändringar (E3a) has a test of its own (components/people/pupil-changes.test.tsx); here the planning write alone.
const planChange = vi.hoisted(() => vi.fn());
const waitingChanges = vi.hoisted(() => ({ rows: [] as unknown[], isError: false }));
// Who left school and is not ended has a test of its own (components/people/left-school.test.tsx).
vi.mock("@/components/people/left-school", () => ({
  LeftSchoolSelection: () => <p data-testid="left-school" />,
}));

vi.mock("@/components/people/pupil-changes", () => ({
  PupilChanges: ({ studentId }: { studentId: string }) => <p data-testid="pupil-changes">{studentId}</p>,
}));
vi.mock("@/lib/pupil-change-queries", () => ({
  usePupilChanges: () => ({ data: waitingChanges.isError ? undefined : waitingChanges.rows, isError: waitingChanges.isError }),
  usePupilChangeWrites: () => ({ plan: { mutateAsync: planChange, isPending: false } }),
}));

vi.mock("./students-bulk-dialogs", () => ({
  StudentsBulkDialogs: ({ mode, ids }: { mode: string; ids: string[] }) => (
    <div role="dialog" aria-label={`bulk-${mode}`}>
      {ids.join(",")}
    </div>
  ),
  PupilDialog: ({ mode, person, activeYearId, update, onMode, onClose }: {
    mode: string;
    person: { id: string };
    activeYearId: string | null;
    update: (body: { id: string; isActive: boolean }) => Promise<unknown>;
    onMode: (mode: string) => void;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label={`pupil-${mode}`}>
      {person.id} {activeYearId}
      <button type="button" onClick={() => onMode("end")}>instead-pupil</button>
      <button type="button" onClick={() => void update({ id: person.id, isActive: false })}>write-pupil</button>
      <button type="button" onClick={onClose}>close-pupil</button>
    </div>
  ),
}));

const importDialog = vi.hoisted(() => ({ mayWritePosts: undefined as boolean | undefined }));
vi.mock("@/components/import/csv-import-dialog", () => ({
  CsvImportDialog: (props: { mayWritePosts?: boolean }) => {
    importDialog.mayWritePosts = props.mayWritePosts;
    return null;
  },
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

vi.mock("next-intl", () => ({
  // DateField reads the active locale for its month and weekday names.
  useLocale: () => "sv",
  useTranslations: () => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${Object.values(values).join("|")})` : key;
    return t;
  },
}));

/** The name, in the cell after the row's selection box (Massval). */
const rowNames = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[1]?.textContent ?? "");

/**
 * The search is a labelled type=search field (a searchbox) since the 2026-10-11
 * overhaul, named by its visible label rather than a placeholder.
 */
const searchBox = () => screen.getByRole("searchbox", { name: "searchLabel" });

/**
 * A row's edit button, named after its person: the row actions say whom they
 * act on (2026-10-11), where every one used to read just "Redigera".
 */
const editButton = (name: string) => screen.getByRole("button", { name: `editNamed(${name})` });

describe("People page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.workRules = [];
    state.workRulesLoading = false;
    state.employments = [];
    state.qualifications = [];
    state.duties = [];
    state.studentGuardians = [];
    state.guardiansLoading = false;
    state.guardiansFailed = false;
    state.myProfile = undefined;
    state.administrators = new Map();
    state.administratorsFailed = false;
    state.marked = [];
    state.noTeachers = false;
    state.roleChanges = [];
    state.withGuardian = false;
    state.nextYear = false;
    state.withoutAddress = false;
    state.departed = [];
    state.channel = undefined;
    state.marks = [];
    state.marksFail = false;
    apiGet.mockImplementation((path: string) =>
      path === "/api/v1/person-protections"
        ? state.marksFail
          ? Promise.reject(new Error("HTTP 500"))
          : Promise.resolve(state.marks)
        : Promise.reject(new Error(`unexpected read ${path}`)),
    );
    updatePerson.mockResolvedValue(undefined);
    saveEmployment.mockResolvedValue(undefined);
    unlinkGuardian.mockResolvedValue(undefined);
    createPerson.mockResolvedValue({ id: "t-new" });
  });

  it("renders without crashing and lists everybody", () => {
    render(<PeoplePage />);

    expect(rowNames()).toHaveLength(4);
  });

  // A teacher file with a tjänst writes posts, which only a profile that decides may: the dialog is told which the reader is.
  it.each([
    ["EXPEDITION", false],
    ["FULL", true],
  ])("tells the import dialog whether %s may write posts", async (profile, mayWritePosts) => {
    const user = userEvent.setup();
    state.myProfile = profile;
    importDialog.mayWritePosts = undefined;
    render(<PeoplePage />);

    await user.click(screen.getByRole("button", { name: "button" }));
    await waitFor(() => expect(importDialog.mayWritePosts).toBe(mayWritePosts));
  });

  it("keeps every row action an icon on the row, the envelope included, with delete last", () => {
    // The manual sends the reader to the envelope on the row to invite one
    // person; before the 2026-10-11 overhaul every action was an icon, and a
    // teacher's four (edit, working time, invitation, delete) still are.
    render(<PeoplePage />);

    const row = screen.getAllByRole("row").find((candidate) => candidate.textContent?.includes("karin@skolan.se"))!;
    const buttons = within(row).getAllByRole("button").filter((button) => button.getAttribute("aria-expanded") === null);
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "editNamed(Karin Ek)",
      "editFor(Karin Ek)",
      "resendInvitationTo(Karin Ek)",
      "deleteNamed(Karin Ek)",
    ]);
    expect(within(row).queryByRole("button", { name: /moreActionsFor/ })).not.toBeInTheDocument();
    // An active pupil's row has five: the invitation stays in sight, Avsluta and delete are behind the menu.
    const pupil = screen.getAllByRole("row").find((candidate) => candidate.textContent?.includes("alma@skolan.se"))!;
    expect(within(pupil).getByRole("button", { name: "sendInvitationTo(Alma Berg)" })).toBeInTheDocument();
    expect(within(pupil).getByRole("button", { name: "moreActionsFor(Alma Berg)" })).toBeInTheDocument();
    expect(within(pupil).queryByRole("button", { name: "deleteNamed(Alma Berg)" })).not.toBeInTheDocument();
  });

  it("offers Avsluta and delete in an active pupil's menu, and neither deletes nor ends by the click alone", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);
    const row = () => screen.getAllByRole("row").find((candidate) => candidate.textContent?.includes("alma@skolan.se"))!;

    await user.click(within(row()).getByRole("button", { name: "moreActionsFor(Alma Berg)" }));
    await user.click(await screen.findByRole("menuitem", { name: "endPupilNamed(Alma Berg)" }));
    expect(await screen.findByRole("dialog", { name: "pupil-end" })).toHaveTextContent("st-1");
    expect(updatePerson).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "close-pupil" }));

    await user.click(within(row()).getByRole("button", { name: "moreActionsFor(Alma Berg)" }));
    await user.click(await screen.findByRole("menuitem", { name: "deleteNamed(Alma Berg)" }));
    // The pupil's delete is the counting one, not the page's plain question.
    expect(await screen.findByRole("dialog", { name: "pupil-delete" })).toHaveTextContent("st-1");
    expect(screen.queryByText(/deleteConfirmTitle/)).not.toBeInTheDocument();
  });

  it("wires the pupil's dialog: the active year, Avsluta i stället and the write", async () => {
    updatePerson.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<PeoplePage />);
    const row = screen.getAllByRole("row").find((candidate) => candidate.textContent?.includes("alma@skolan.se"))!;
    await user.click(within(row).getByRole("button", { name: "moreActionsFor(Alma Berg)" }));
    await user.click(await screen.findByRole("menuitem", { name: "deleteNamed(Alma Berg)" }));
    expect(await screen.findByRole("dialog", { name: "pupil-delete" })).toHaveTextContent("year-1");
    await user.click(screen.getByRole("button", { name: "instead-pupil" }));
    await user.click(within(await screen.findByRole("dialog", { name: "pupil-end" })).getByRole("button", { name: "write-pupil" }));
    expect(updatePerson).toHaveBeenCalledWith({ id: "st-1", isActive: false });
  });

  it("opens an active pupil's own page from the row's menu, and a new pupil's from the header", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);
    expect(screen.getByRole("link", { name: "newPupil" })).toHaveAttribute("href", "/admin/people/pupil");
    const row = screen.getAllByRole("row").find((candidate) => candidate.textContent?.includes("alma@skolan.se"))!;
    await user.click(within(row).getByRole("button", { name: "moreActionsFor(Alma Berg)" }));
    await user.click(await screen.findByRole("menuitem", { name: "pupilPageFor(Alma Berg)" }));
    expect(routerPush).toHaveBeenCalledWith("/admin/people/pupil?id=st-1");
    const teacher = screen.getAllByRole("row").find((candidate) => candidate.textContent?.includes("karin@skolan.se"))!;
    expect(within(teacher).queryByRole("button", { name: /pupilPage/ })).not.toBeInTheDocument();
  });

  it("offers no new pupil to somebody who does not add people, and still the pupil's page", () => {
    state.myProfile = "SCHEMALAGGARE";
    render(<PeoplePage />);
    expect(screen.queryByRole("link", { name: "newPupil" })).not.toBeInTheDocument();
    const row = screen.getAllByRole("row").find((candidate) => candidate.textContent?.includes("alma@skolan.se"))!;
    expect(within(row).getByRole("button", { name: "pupilPageFor(Alma Berg)" })).toBeInTheDocument();
  });

  it("offers Börja igen, on the row, for a pupil who has left", async () => {
    state.departed = ["st-1"];
    const user = userEvent.setup();
    render(<PeoplePage />);
    const row = screen.getAllByRole("row").find((candidate) => candidate.textContent?.includes("alma@skolan.se"))!;
    expect(within(row).queryByRole("button", { name: /moreActionsFor/ })).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "endPupilNamed(Alma Berg)" })).not.toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "returnPupilNamed(Alma Berg)" }));
    expect(await screen.findByRole("dialog", { name: "pupil-return" })).toHaveTextContent("st-1");
  });

  it("says when an invitation moved a login and nobody was told, so the admin tells the person", async () => {
    // Karin's address changed since she accepted her invitation: the login
    // moved with it, and GoTrue mails a confirmed login nothing.
    inviteOne.mockResolvedValue({ id: "t-1", emailSent: false, loginMoved: true });
    const user = userEvent.setup();
    render(<PeoplePage />);

    await user.click(screen.getByRole("button", { name: "resendInvitationTo(Karin Ek)" }));

    expect(toast.success).toHaveBeenCalledWith("invitationLoginMoved(Karin)");
  });

  it("still says only that an address had an account when nothing moved", async () => {
    inviteOne.mockResolvedValue({ id: "t-1", emailSent: false, loginMoved: false });
    const user = userEvent.setup();
    render(<PeoplePage />);

    await user.click(screen.getByRole("button", { name: "resendInvitationTo(Karin Ek)" }));

    expect(toast.success).toHaveBeenCalledWith("invitationAlreadyRegistered(Karin)");
  });

  it("lets the role tabs wrap on a phone rather than widen the page", () => {
    // Five roles in one pill are 418 px, past a 390 px screen's content box.
    render(<PeoplePage />);

    expect(screen.getByRole("tablist", { name: "role" })).toHaveClass("flex-wrap", "h-auto");
  });

  it("opens a pupil's guardians from ?guardians=, as the SS12000 review links them, and nobody else's", async () => {
    window.history.replaceState(null, "", "/sv/admin/people?guardians=st-1");
    try {
      const { unmount } = render(<PeoplePage />);
      expect(await screen.findByRole("dialog")).toHaveTextContent("guardiansTitle(Alma Berg)");
      unmount();
      // A member of staff has no guardians: the link opens nothing.
      window.history.replaceState(null, "", "/sv/admin/people?guardians=t-1");
      render(<PeoplePage />);
      expect(rowNames()).toHaveLength(4);
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("narrows the list to the person of ?person=, as Sök links them, and opens their row", async () => {
    window.history.replaceState(null, "", "/sv/admin/people?person=st-1");
    try {
      render(<PeoplePage />);
      await waitFor(() => expect(screen.getByRole("searchbox")).toHaveValue("Alma Berg"));
      expect(screen.getByRole("button", { name: /^Alma Berg$/ })).toHaveAttribute("aria-expanded", "true");
      expect(screen.queryByRole("button", { name: /^Karin / })).toBeNull();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("asks before unlinking a guardian, and unlinks only that link once confirmed", async () => {
    state.studentGuardians = [
      {
        id: "link-1",
        guardianId: "g-1",
        studentId: "st-1",
        guardian: { id: "g-1", firstName: "Eva", lastName: "Berg", email: "eva@hem.se" },
      },
    ];
    window.history.replaceState(null, "", "/sv/admin/people?guardians=st-1");
    try {
      const user = userEvent.setup();
      render(<PeoplePage />);
      await screen.findByRole("dialog");
      await user.click(screen.getByRole("button", { name: "unlinkGuardian(Eva Berg)" }));

      // Nothing is sent on the first click: the confirmation says what the
      // guardian loses.
      expect(unlinkGuardian).not.toHaveBeenCalled();
      expect(await screen.findByText("unlinkTitle(Eva Berg)")).toBeInTheDocument();
      expect(screen.getByText("unlinkBody(Eva Berg|Alma Berg)")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "unlinkConfirm" }));
      expect(unlinkGuardian).toHaveBeenCalledWith("link-1");
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("says a pupil has no guardians only once the links have been read", async () => {
    state.guardiansFailed = true;
    window.history.replaceState(null, "", "/sv/admin/people?guardians=st-1");
    try {
      render(<PeoplePage />);
      const dialog = await screen.findByRole("dialog");

      // A failed read is not "Inga vårdnadshavare": it says so, and no
      // empty list is drawn.
      expect(within(dialog).getByRole("alert")).toHaveTextContent("guardiansLoadFailed");
      expect(within(dialog).queryByText("guardiansEmpty")).toBeNull();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("says a search that matches nobody is a miss, not an empty school", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);

    await user.type(searchBox(), "finns inte");

    expect(screen.getByText("noMatch")).toBeInTheDocument();
    expect(screen.queryByText("emptyTitle")).toBeNull();
  });

  it("searches by name", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);

    await user.type(searchBox(), "alma");

    expect(rowNames()).toEqual(["Alma Berg"]);
  });

  it("searches by email", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);

    await user.type(searchBox(), "nils@skolan");

    expect(rowNames()).toEqual(["Nils Ek"]);
  });

  it("searches by class, so a whole class can be pulled up at once", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);

    await user.type(searchBox(), "7b");

    expect(rowNames()).toEqual(["Nils Ek"]);
  });

  it("combines terms across fields in any order", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);

    await user.type(searchBox(), "7a alma");

    expect(rowNames()).toEqual(["Alma Berg"]);
  });

  // Första veckan utan operatören: the mass invitation is a dialog that sends in parts, opened with the people on screen.
  describe("the mass invitation", () => {
    beforeEach(() => {
      inviteDialog.props = null;
      readPeople.mockReset();
    });

    it("opens a dialog for the people on screen who were never invited, and none before the button is pressed", async () => {
      state.channel = { configured: true, smtp: "CUSTOM", perHour: 30 };
      const user = userEvent.setup();
      render(<PeoplePage />);
      expect(screen.queryByRole("dialog", { name: "inviteAllDialog" })).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /inviteAll\(2\)/ }));

      expect(await screen.findByRole("dialog", { name: "inviteAllDialog" })).toBeInTheDocument();
      expect(inviteDialog.props).toMatchObject({ open: true, count: 2, perHour: 30 });
      // The button is not pressed twice while the dialog is open.
      // Not `disabled` (a disabled button loses the focus, and the dialog would have nothing to give it back to), but unavailable to assistive technology and pressed once.
      expect(screen.getByRole("button", { name: /inviteAll\(2\)/ }).getAttribute("aria-disabled")).toBe("true");
    });

    it("is scoped to what the search leaves on screen, and the scope is fixed when it opens", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);
      await user.type(searchBox(), "alma");

      await user.click(screen.getByRole("button", { name: /inviteAll\(1\)/ }));
      await screen.findByRole("dialog", { name: "inviteAllDialog" });

      expect(inviteDialog.props).toMatchObject({ count: 1 });
    });

    it("reads the register again for what is left, and only the scope's people who are still to be invited, active, with an address", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);
      await user.click(screen.getByRole("button", { name: /inviteAll\(2\)/ }));
      await screen.findByRole("dialog", { name: "inviteAllDialog" });
      // The register as it is now: Alma was invited meanwhile, Nils was not, and Karin was never in the scope.
      readPeople.mockResolvedValue([
        { ...people[0], invitedAt: "2026-11-26T01:00:00.000Z" },
        people[1],
        { ...person("st-9", "Zeb", "Utan", "STUDENT", null), email: null },
      ]);

      const pending = await (inviteDialog.props!.readPending as () => Promise<string[]>)();

      expect(pending).toEqual(["st-2"]);
    });

    it("sends one part through the part-wise call, and reads the register once when a run has ended", async () => {
      invitePart.mockResolvedValue({ sent: 2, alreadyRegistered: 0, errors: [] });
      const user = userEvent.setup();
      render(<PeoplePage />);
      await user.click(screen.getByRole("button", { name: /inviteAll\(2\)/ }));
      await screen.findByRole("dialog", { name: "inviteAllDialog" });

      await (inviteDialog.props!.send as (ids: string[]) => Promise<unknown>)(["st-1", "st-2"]);
      (inviteDialog.props!.onRunEnded as () => void)();

      expect(invitePart).toHaveBeenCalledWith(["st-1", "st-2"]);
      expect(endRun).toHaveBeenCalledTimes(1);
    });

    it("closes by clearing the scope, so the button is free again", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);
      await user.click(screen.getByRole("button", { name: /inviteAll\(2\)/ }));
      await screen.findByRole("dialog", { name: "inviteAllDialog" });

      (inviteDialog.props!.onClose as () => void)();

      await waitFor(() => expect(screen.queryByRole("dialog", { name: "inviteAllDialog" })).not.toBeInTheDocument());
      expect(screen.getByRole("button", { name: /inviteAll\(2\)/ })).toBeEnabled();
    });
  });

  // Personer utan e-postadress (20270310090000): a pupil or a guardian with no address is in the register, and has no login.
  describe("a person with no address", () => {
    beforeEach(() => {
      state.withoutAddress = true;
    });
    const rowOf = (name: string) => screen.getAllByRole("row").find((candidate) => candidate.textContent?.includes(name))!;

    it("is in the list, says so where the address would be, and says the person has no login", () => {
      render(<PeoplePage />);

      const row = rowOf("Alva Utan");
      expect(within(row).getByText("noAddress")).toBeInTheDocument();
      expect(within(row).getByText("noLogin")).toBeInTheDocument();
      expect(within(row).queryByText("notInvited")).not.toBeInTheDocument();
    });

    it("has an invitation button that cannot be pressed: there is nowhere to send it", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      const button = within(rowOf("Alva Utan")).getByRole("button", { name: "sendInvitationTo(Alva Utan)" });
      expect(button).toBeDisabled();
      await user.click(button);
      expect(inviteOne).not.toHaveBeenCalled();
    });

    it("is not counted among the people to invite, and the page says how many cannot be", () => {
      render(<PeoplePage />);

      // Alma and Nils have never been invited; Alva and Vera have no address.
      expect(screen.getByText("inviteAll(2)")).toBeInTheDocument();
      expect(screen.getByText("withoutAddressNote(2)")).toBeInTheDocument();
    });

    it("is found by name and by class, and the search does not stumble on a missing address", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.type(searchBox(), "7a utan");

      expect(rowNames()).toEqual(["Alva Utan"]);
    });

    it("is added from the dialog with no address, as a pupil, and no invitation is asked for", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(screen.getByRole("button", { name: "addPerson" }));
      await user.type(screen.getByLabelText("firstName"), "Ny");
      await user.type(screen.getByLabelText("lastName"), "Elev");
      // The default role is a pupil: the address is optional, and the switch for an invitation cannot be turned on without one.
      expect(screen.getByLabelText(/^email/)).toHaveTextContent("");
      expect(screen.getByRole("switch", { name: "sendInvitation" })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "save" }));

      expect(createPerson).toHaveBeenCalledWith(expect.objectContaining({ firstName: "Ny", role: "STUDENT", email: null, sendInvitation: false }));
    });

    it("is not added as a teacher or an administrator with no address: those are invited", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(screen.getByRole("button", { name: "addPerson" }));
      await user.type(screen.getByLabelText("firstName"), "Ny");
      await user.type(screen.getByLabelText("lastName"), "Lärare");
      await user.click(screen.getAllByRole("combobox")[0]!);
      await user.click(screen.getByRole("option", { name: "TEACHER" }));

      expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
      await user.type(screen.getByLabelText(/^email/), "ny@skolan.se");
      expect(screen.getByRole("button", { name: "save" })).toBeEnabled();
    });

    it("says before Spara that an addressless pupil cannot be made a teacher, and saves once an address is there", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Alva Utan"));
      // As a pupil she is saved without one, and nothing is said of it.
      expect(screen.getByRole("button", { name: "save" })).toBeEnabled();
      expect(screen.queryByText("emailRequiredForRole(STUDENT)")).not.toBeInTheDocument();

      await user.click(screen.getAllByRole("combobox")[0]!);
      await user.click(screen.getByRole("option", { name: "TEACHER" }));
      expect(screen.getByText("emailRequiredForRole(TEACHER)")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "save" })).toBeDisabled();

      await user.type(screen.getByLabelText(/^email/), "alva@skolan.se");
      expect(screen.queryByText("emailRequiredForRole(TEACHER)")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "save" })).toBeEnabled();
    });

    it("sets the day a pupil comes of age from the dialog, and sends it only when it was changed (K6b)", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Alma Berg"));
      const field = screen.getByRole("textbox", { name: /^adultFrom/ });
      expect(field).toHaveValue("");
      expect(screen.queryByRole("button", { name: "adultFromClear" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "save" }));
      expect(updatePerson).toHaveBeenLastCalledWith(expect.not.objectContaining({ adultFrom: expect.anything() }));

      await user.click(editButton("Alma Berg"));
      // A day far ahead: the dialog warns of a day today or in the past, so a near one turns this case over when it comes (K3).
      await user.type(screen.getByRole("textbox", { name: /^adultFrom/ }), "2099-05-01");
      expect(screen.queryByText("adultFromPast")).toBeNull();
      await user.click(screen.getByRole("button", { name: "save" }));
      expect(updatePerson).toHaveBeenLastCalledWith(expect.objectContaining({ id: "st-1", adultFrom: "2099-05-01" }));
    });

    it("warns that a day today or in the past makes the pupil of age at once, and not for the stored one left alone (K6b)", async () => {
      const user = userEvent.setup();
      const alma = people[0]!;
      render(<PeoplePage />);
      await user.click(editButton("Alma Berg"));
      await user.type(screen.getByRole("textbox", { name: /^adultFrom/ }), "2020-01-01");
      expect(screen.getByText("adultFromPast")).toHaveAttribute("role", "status");
      await user.click(screen.getByRole("button", { name: "cancel" }));

      alma.adultFrom = "2020-01-01";
      try {
        await user.click(editButton("Alma Berg"));
        expect(screen.getByRole("textbox", { name: /^adultFrom/ })).toHaveValue("2020-01-01");
        expect(screen.queryByText("adultFromPast")).toBeNull();
      } finally {
        alma.adultFrom = undefined;
      }
    });

    it("plans a change of class from a day, and leaves the class as it is until then (E3a)", async () => {
      const user = userEvent.setup();
      planChange.mockResolvedValue([]);
      render(<PeoplePage />);

      await user.click(editButton("Alma Berg"));
      // Nothing is asked about a day until another class is chosen, and then Direkt is chosen.
      expect(screen.queryByRole("radio", { name: "onDate" })).toBeNull();
      await user.click(screen.getAllByRole("combobox")[1]!);
      await user.click(screen.getByRole("option", { name: "7B" }));
      expect(screen.getByRole("radio", { name: "now" })).toBeChecked();
      expect(screen.queryByRole("textbox", { name: /^classFrom/ })).toBeNull();
      await user.click(screen.getByRole("radio", { name: "onDate" }));
      // With a day asked for nothing is saved without one.
      expect(screen.getByRole("button", { name: "saveAndPlan" })).toBeDisabled();
      expect(screen.getByText("dayMissing")).toBeInTheDocument();
      await user.type(screen.getByRole("textbox", { name: /^classFrom/ }), "2099-03-15");
      await user.click(screen.getByRole("button", { name: "saveAndPlan" }));

      expect(planChange).toHaveBeenCalledWith({ studentId: "st-1", kind: "MOVE", date: "2099-03-15", studentGroupId: "g-7b" });
      // Only what was changed is sent, and the class waits for its day: none is sent.
      expect(updatePerson).toHaveBeenLastCalledWith({ id: "st-1" });
    });

    it("changes the class now when no day is given, and saves nothing when the plan is refused (E3a)", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Alma Berg"));
      await user.click(screen.getAllByRole("combobox")[1]!);
      await user.click(screen.getByRole("option", { name: "7B" }));
      await user.click(screen.getByRole("button", { name: "save" }));
      expect(planChange).not.toHaveBeenCalled();
      expect(updatePerson).toHaveBeenLastCalledWith(expect.objectContaining({ id: "st-1", studentGroupId: "g-7b" }));

      updatePerson.mockClear();
      planChange.mockRejectedValueOnce(new Error("refused"));
      await user.click(editButton("Alma Berg"));
      await user.click(screen.getAllByRole("combobox")[1]!);
      await user.click(screen.getByRole("option", { name: "7B" }));
      await user.click(screen.getByRole("radio", { name: "onDate" }));
      await user.type(screen.getByRole("textbox", { name: /^classFrom/ }), "2099-03-15");
      await user.click(screen.getByRole("button", { name: "saveAndPlan" }));
      expect(planChange).toHaveBeenCalledTimes(1);
      expect(updatePerson).not.toHaveBeenCalled();
    });

    it("plans a first day for a new pupil, who is made in no class until it (E3b)", async () => {
      const user = userEvent.setup();
      createPerson.mockResolvedValue({ id: "s-new" });
      planChange.mockResolvedValue([]);
      render(<PeoplePage />);

      await user.click(screen.getByRole("button", { name: "addPerson" }));
      await user.type(screen.getByLabelText("firstName"), "Ny");
      await user.type(screen.getByLabelText("lastName"), "Elev");
      const dialog = screen.getByRole("dialog");
      await user.click(within(dialog).getByRole("combobox", { name: /^class/ }));
      await user.click(await screen.findByRole("option", { name: "7B" }));
      expect(screen.getByRole("radio", { name: "now" })).toBeChecked();
      await user.click(screen.getByRole("radio", { name: "onDate" }));
      expect(screen.getByRole("button", { name: "saveAndPlanStart" })).toBeDisabled();
      await user.type(screen.getByRole("textbox", { name: /^startDate/ }), "2099-03-15");
      await user.click(screen.getByRole("button", { name: "saveAndPlanStart" }));

      expect(createPerson).toHaveBeenCalledWith(expect.objectContaining({ role: "STUDENT", studentGroupId: null }));
      expect(planChange).toHaveBeenCalledWith({ studentId: "s-new", kind: "START", date: "2099-03-15", studentGroupId: "g-7b" });
    });

    it("keeps the dialog on a pupil who was made when the first day is refused, and makes none twice (E3b)", async () => {
      const user = userEvent.setup();
      createPerson.mockResolvedValue({ id: "s-new" });
      planChange.mockRejectedValueOnce(new Error("refused")).mockResolvedValue([]);
      render(<PeoplePage />);

      await user.click(screen.getByRole("button", { name: "addPerson" }));
      await user.type(screen.getByLabelText("firstName"), "Ny");
      await user.type(screen.getByLabelText("lastName"), "Elev");
      await user.click(within(screen.getByRole("dialog")).getByRole("combobox", { name: /^class/ }));
      await user.click(await screen.findByRole("option", { name: "7B" }));
      await user.click(screen.getByRole("radio", { name: "onDate" }));
      await user.type(screen.getByRole("textbox", { name: /^startDate/ }), "2099-03-15");
      await user.click(screen.getByRole("button", { name: "saveAndPlanStart" }));
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringContaining("startNotPlanned"));

      await user.click(screen.getByRole("button", { name: "saveAndPlanStart" }));
      expect(createPerson).toHaveBeenCalledTimes(1);
      expect(planChange).toHaveBeenLastCalledWith({ studentId: "s-new", kind: "START", date: "2099-03-15", studentGroupId: "g-7b" });
    });

    it("makes no pupil for a typed first day that has passed (E3b)", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(screen.getByRole("button", { name: "addPerson" }));
      await user.type(screen.getByLabelText("firstName"), "Ny");
      await user.type(screen.getByLabelText("lastName"), "Elev");
      await user.click(within(screen.getByRole("dialog")).getByRole("combobox", { name: /^class/ }));
      await user.click(await screen.findByRole("option", { name: "7B" }));
      await user.click(screen.getByRole("radio", { name: "onDate" }));
      await user.type(screen.getByRole("textbox", { name: /^startDate/ }), "2020-03-15");
      expect(screen.getByRole("button", { name: "saveAndPlanStart" })).toBeDisabled();
      expect(createPerson).not.toHaveBeenCalled();
    });

    it("invites a pupil who was made once, however often the first day is tried (E3b)", async () => {
      const user = userEvent.setup();
      createPerson.mockResolvedValue({ id: "s-new" });
      planChange.mockRejectedValueOnce(new Error("refused")).mockResolvedValue([]);
      render(<PeoplePage />);

      await user.click(screen.getByRole("button", { name: "addPerson" }));
      await user.type(screen.getByLabelText("firstName"), "Ny");
      await user.type(screen.getByLabelText("lastName"), "Elev");
      await user.type(screen.getByLabelText(/^email/), "ny.elev@example.com");
      await user.click(screen.getByRole("switch", { name: "sendInvitation" }));
      await user.click(within(screen.getByRole("dialog")).getByRole("combobox", { name: /^class/ }));
      await user.click(await screen.findByRole("option", { name: "7B" }));
      await user.click(screen.getByRole("radio", { name: "onDate" }));
      await user.type(screen.getByRole("textbox", { name: /^startDate/ }), "2099-03-15");
      await user.click(screen.getByRole("button", { name: "saveAndPlanStart" }));
      expect(createPerson).toHaveBeenCalledWith(expect.objectContaining({ sendInvitation: true }));

      await user.click(screen.getByRole("button", { name: "saveAndPlanStart" }));
      expect(planChange).toHaveBeenCalledTimes(2);
      expect(inviteOne).not.toHaveBeenCalled();
    });

    it("says in the list when a pupil in no class starts, and in which (E3b)", () => {
      people.push({ ...person("st-9", "Nora", "Ny", "STUDENT", null), start: { date: "2099-03-15", className: "7B" } } as (typeof people)[number]);
      try {
        render(<PeoplePage />);
        expect(within(screen.getByRole("row", { name: /Nora Ny/ })).getByText(/^startsOn\(7B\|/)).toBeInTheDocument();
      } finally {
        people.pop();
      }
    });

    it("says of a first day that has passed that the pupil should have started (E3b)", () => {
      people.push({ ...person("st-9", "Nora", "Ny", "STUDENT", null), start: { date: "2020-03-15", className: "7B" } } as (typeof people)[number]);
      try {
        render(<PeoplePage />);
        expect(within(screen.getByRole("row", { name: /Nora Ny/ })).getByText(/^startOverdue\(/)).toBeInTheDocument();
      } finally {
        people.pop();
      }
    });

    it("says which waiting class change the save takes away, and that the last day stays (E3a)", async () => {
      const user = userEvent.setup();
      waitingChanges.rows = [
        { id: "c-1", kind: "MOVE", date: "2099-03-15", studentGroup: { id: "g-7b", name: "7B" }, refusedCode: null },
        { id: "c-2", kind: "END", date: "2099-06-09", studentGroup: null, refusedCode: null },
      ];
      try {
        render(<PeoplePage />);
        await user.click(editButton("Alma Berg"));
        expect(screen.queryByText(/^willRemove/)).toBeNull();

        await user.click(screen.getAllByRole("combobox")[1]!);
        await user.click(screen.getByRole("option", { name: "7B" }));

        expect(screen.getByText(/^willRemoveMove\(7B\|/)).toBeInTheDocument();
        expect(screen.queryByText(/^willRemoveEnd/)).toBeNull();

        // A new day takes the waiting class change's place, and leaves the last day too.
        await user.click(screen.getByRole("radio", { name: "onDate" }));
        expect(screen.getByText(/^willRemoveMove\(7B\|/)).toBeInTheDocument();
        expect(screen.queryByText(/^willRemoveEnd/)).toBeNull();
      } finally {
        waitingChanges.rows = [];
      }
    });

    it("says so when what waits could not be read, once the class is another (E3a)", async () => {
      const user = userEvent.setup();
      waitingChanges.isError = true;
      try {
        render(<PeoplePage />);
        await user.click(editButton("Alma Berg"));
        expect(screen.queryByText("willRemoveUnknown")).toBeNull();

        await user.click(screen.getAllByRole("combobox")[1]!);
        await user.click(screen.getByRole("option", { name: "7B" }));
        expect(screen.getByText("willRemoveUnknown")).toBeInTheDocument();
      } finally {
        waitingChanges.isError = false;
      }
    });

    it("changes the class now when Direkt is chosen again after a day was given (E3a)", async () => {
      const user = userEvent.setup();
      planChange.mockClear();
      render(<PeoplePage />);

      await user.click(editButton("Alma Berg"));
      await user.click(screen.getAllByRole("combobox")[1]!);
      await user.click(screen.getByRole("option", { name: "7B" }));
      await user.click(screen.getByRole("radio", { name: "onDate" }));
      await user.type(screen.getByRole("textbox", { name: /^classFrom/ }), "2099-03-15");
      await user.click(screen.getByRole("radio", { name: "now" }));
      await user.click(screen.getByRole("button", { name: "save" }));

      expect(planChange).not.toHaveBeenCalled();
      expect(updatePerson).toHaveBeenLastCalledWith(expect.objectContaining({ id: "st-1", studentGroupId: "g-7b" }));
    });

    it("takes a stored day away, and sends null", async () => {
      const user = userEvent.setup();
      const alma = people[0]!;
      alma.adultFrom = "2027-05-01";
      try {
        render(<PeoplePage />);
        await user.click(editButton("Alma Berg"));
        expect(screen.getByRole("textbox", { name: /^adultFrom/ })).toHaveValue("2027-05-01");
        await user.click(screen.getByRole("button", { name: "adultFromClear" }));
        await user.click(screen.getByRole("button", { name: "save" }));
        expect(updatePerson).toHaveBeenLastCalledWith(expect.objectContaining({ id: "st-1", adultFrom: null }));
      } finally {
        alma.adultFrom = undefined;
      }
    });

    it("offers the day of age for a pupil already in the register alone: not for a teacher, and not in the add dialog", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Karin Ek"));
      expect(screen.queryByRole("textbox", { name: /^adultFrom/ })).toBeNull();
      await user.click(screen.getByRole("button", { name: "cancel" }));
      await user.click(screen.getByRole("button", { name: "addPerson" }));
      expect(screen.queryByRole("textbox", { name: /^adultFrom/ })).toBeNull();
    });

    it("is saved with the changed fields alone, so that nothing else somebody wrote since is undone", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Alma Berg")); // in 7A
      await user.type(screen.getByLabelText(/^phone/), "070");
      await user.click(screen.getByRole("button", { name: "save" }));

      expect(updatePerson).toHaveBeenCalledWith({ id: "st-1", phone: "070" });
    });

    it("is given an address by editing, which is saved as the address and nothing else, and can invite at once", async () => {
      inviteOne.mockResolvedValue({ id: "st-3", emailSent: true });
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(within(rowOf("Alva Utan")).getByRole("button", { name: "editNamed(Alva Utan)" }));
      const address = screen.getByLabelText(/^email/);
      expect(address).toBeEnabled();
      await user.type(address, "alva@skolan.se");
      await user.click(screen.getByRole("switch", { name: "sendInvitation" }));
      await user.click(screen.getByRole("button", { name: "save" }));

      expect(updatePerson).toHaveBeenCalledWith(expect.objectContaining({ id: "st-3", email: "alva@skolan.se" }));
      expect(inviteOne).toHaveBeenCalledWith("st-3");
    });

    it("keeps the address of a person who was invited: their login has it, and the field is locked", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(within(rowOf("Karin Ek")).getByRole("button", { name: "editNamed(Karin Ek)" }));

      expect(screen.getByLabelText(/^email/)).toBeDisabled();
    });
  });

  it("scopes the bulk invitation to what the search leaves on screen", async () => {
    // Deliberate: search a class, invite that class. The count in the label
    // has to follow the same list, or the button would lie about its reach.
    const user = userEvent.setup();
    render(<PeoplePage />);

    // Two of the three have never been invited; Karin has.
    expect(screen.getByText("inviteAll(2)")).toBeInTheDocument();

    await user.type(searchBox(), "alma");
    expect(screen.getByText("inviteAll(1)")).toBeInTheDocument();
  });

  describe("vardnadshavare.csv", () => {
    const openExports = async (user: ReturnType<typeof userEvent.setup>) =>
      user.click(screen.getByRole("button", { name: "exportButton" }));
    const guardianEntry = () => screen.getByRole("menuitem", { name: "kinds.guardians" });

    it("is in the export menu, disabled while the school has no active guardian", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);

      expect(guardianEntry()).toHaveAttribute("data-disabled");
    });

    it("reads the links at the click and downloads them as vardnadshavare.csv", async () => {
      state.withGuardian = true;
      guardiansCsvFor.mockResolvedValue({ content: "FILEN", heldOut: 0, unit: "links" });
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      // Nothing is read until the entry is chosen: the page holds no links.
      expect(guardiansCsvFor).not.toHaveBeenCalled();
      await user.click(guardianEntry());

      await vi.waitFor(() => expect(downloadCsv).toHaveBeenCalledWith("vardnadshavare.csv", "FILEN"));
    });

    it("says, once the file is handed over, how many links the gateway held out for a protected identity", async () => {
      state.withGuardian = true;
      guardiansCsvFor.mockResolvedValue({ content: "FILEN", heldOut: 2, unit: "links" });
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(guardianEntry());

      await vi.waitFor(() => expect(downloadCsv).toHaveBeenCalledWith("vardnadshavare.csv", "FILEN"));
      expect(toast.info).toHaveBeenCalledWith("heldOut.links(2)", expect.anything());
      expect(toast.warning).not.toHaveBeenCalled();
    });

    it("says so, and downloads nothing, when there is no link to export", async () => {
      state.withGuardian = true;
      guardiansCsvFor.mockResolvedValue({ content: null, heldOut: 0, unit: "links" });
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(guardianEntry());

      await vi.waitFor(() => expect(toast.info).toHaveBeenCalledWith("noGuardianLinks"));
      expect(downloadCsv).not.toHaveBeenCalled();
    });

    it("says an error, and downloads nothing, when the links could not be read", async () => {
      state.withGuardian = true;
      guardiansCsvFor.mockRejectedValue(new Error("HTTP 500"));
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(guardianEntry());

      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith("error"));
      expect(downloadCsv).not.toHaveBeenCalled();
    });
  });

  describe("the files of people, without those marked as having a protected identity", () => {
    const openExports = async (user: ReturnType<typeof userEvent.setup>) =>
      user.click(screen.getByRole("button", { name: "exportButton" }));
    const exported = (filename: string) =>
      String(downloadCsv.mock.calls.find(([name]) => name === filename)?.[1] ?? "");

    it("leaves a marked pupil out of elever.csv, reads the marks at the click, and says how many", async () => {
      state.marks = [{ userId: "st-1", source: "MANUAL" }];
      const user = userEvent.setup();
      render(<PeoplePage />);
      expect(apiGet).not.toHaveBeenCalled();

      await openExports(user);
      await user.click(screen.getByRole("menuitem", { name: "kinds.students" }));

      await vi.waitFor(() => expect(downloadCsv).toHaveBeenCalledWith("elever.csv", expect.any(String)));
      expect(apiGet).toHaveBeenCalledWith("/api/v1/person-protections");
      expect(exported("elever.csv")).toContain("nils@skolan.se");
      expect(exported("elever.csv")).not.toContain("alma@skolan.se");
      expect(exported("elever.csv")).not.toContain("Alma");
      expect(toast.info).toHaveBeenCalledWith("heldOut.people(1)", expect.anything());
    });

    it("leaves a marked teacher out of larare.csv and counts only the file's own role", async () => {
      state.marks = [{ userId: "t-1", source: "SS12000" }, { userId: "st-2", source: "MANUAL" }];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(screen.getByRole("menuitem", { name: "kinds.teachers" }));

      await vi.waitFor(() => expect(downloadCsv).toHaveBeenCalledWith("larare.csv", expect.any(String)));
      expect(exported("larare.csv")).not.toContain("karin@skolan.se");
      expect(toast.info).toHaveBeenCalledWith("heldOut.people(1)", expect.anything());
    });

    it("writes an administrator who teaches into larare.csv, and says none of her was held out", async () => {
      state.marked = ["a-1"];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(screen.getByRole("menuitem", { name: "kinds.teachers" }));

      await vi.waitFor(() => expect(downloadCsv).toHaveBeenCalledWith("larare.csv", expect.any(String)));
      expect(exported("larare.csv")).toContain("karin@skolan.se");
      expect(exported("larare.csv")).toContain("rita@skolan.se");
      expect(toast.info).toHaveBeenCalledWith("heldOut.people(0)", expect.anything());
    });

    it("offers larare.csv in a school whose only teaching person is an administrator who carries the mark, and not when she does not", async () => {
      state.noTeachers = true;
      const user = userEvent.setup();
      const { unmount } = render(<PeoplePage />);
      await openExports(user);
      expect(screen.getByRole("menuitem", { name: "kinds.teachers" })).toHaveAttribute("data-disabled");
      unmount();

      state.marked = ["a-1"];
      render(<PeoplePage />);
      await openExports(user);
      expect(screen.getByRole("menuitem", { name: "kinds.teachers" })).not.toHaveAttribute("data-disabled");
    });

    it("leaves an administrator who does not teach out of larare.csv", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(screen.getByRole("menuitem", { name: "kinds.teachers" }));

      await vi.waitFor(() => expect(downloadCsv).toHaveBeenCalledWith("larare.csv", expect.any(String)));
      expect(exported("larare.csv")).not.toContain("rita@skolan.se");
    });

    it("counts an administrator who teaches among the people larare.csv held out for a protected identity", async () => {
      state.marked = ["a-1"];
      state.marks = [{ userId: "a-1", source: "MANUAL" }];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(screen.getByRole("menuitem", { name: "kinds.teachers" }));

      await vi.waitFor(() => expect(downloadCsv).toHaveBeenCalledWith("larare.csv", expect.any(String)));
      expect(exported("larare.csv")).not.toContain("rita@skolan.se");
      expect(exported("larare.csv")).toContain("karin@skolan.se");
      expect(toast.info).toHaveBeenCalledWith("heldOut.people(1)", expect.anything());
    });

    it("does not count a protected administrator who does not teach among those larare.csv held out: she is not in that file", async () => {
      // a-1 (Rita) carries no mark here. Her protected identity is held out of the files she is in, and larare.csv is not one of them.
      state.marks = [{ userId: "a-1", source: "MANUAL" }];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(screen.getByRole("menuitem", { name: "kinds.teachers" }));

      await vi.waitFor(() => expect(downloadCsv).toHaveBeenCalledWith("larare.csv", expect.any(String)));
      expect(toast.info).toHaveBeenCalledWith("heldOut.people(0)", expect.anything());
    });

    it("counts a protected administrator who teaches among those the behörigheter file held out, as it does for larare.csv", async () => {
      state.marked = ["a-1"];
      state.marks = [{ userId: "a-1", source: "MANUAL" }];
      state.qualifications = [
        { id: "q-1", userId: "t-1", subjectId: "sub-ma", minGradeLevel: 7, maxGradeLevel: 9, kind: "LEGITIMATION", validFrom: null, validTo: null, note: null },
      ];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(screen.getByRole("menuitem", { name: "kinds.teacherQualifications" }));

      await vi.waitFor(() => expect(toast.info).toHaveBeenCalledWith("heldOut.people(1)", expect.anything()));
    });

    it("counts a protected administrator who teaches among those the uppdrag file held out, as it does for larare.csv", async () => {
      state.marked = ["a-1"];
      state.marks = [{ userId: "a-1", source: "MANUAL" }];
      apiGet.mockImplementation((path: string) =>
        path === "/api/v1/person-protections"
          ? Promise.resolve(state.marks)
          : path.startsWith("/api/v1/teacher-duties")
            ? Promise.resolve([])
            : Promise.reject(new Error(`unexpected read ${path}`)),
      );
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(screen.getByRole("menuitem", { name: "kinds.teacherDuties" }));

      await vi.waitFor(() => expect(toast.info).toHaveBeenCalledWith("heldOut.people(1)", expect.anything()));
    });

    it("says none was held out when nobody of the file's role is marked", async () => {
      state.marks = [{ userId: "t-1", source: "MANUAL" }];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(screen.getByRole("menuitem", { name: "kinds.students" }));

      await vi.waitFor(() => expect(downloadCsv).toHaveBeenCalledWith("elever.csv", expect.any(String)));
      expect(exported("elever.csv")).toContain("alma@skolan.se");
      expect(toast.info).toHaveBeenCalledWith("heldOut.people(0)", expect.anything());
    });

    it("downloads nothing, and says an error, when the marks cannot be read", async () => {
      state.marksFail = true;
      const user = userEvent.setup();
      render(<PeoplePage />);

      await openExports(user);
      await user.click(screen.getByRole("menuitem", { name: "kinds.students" }));

      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith("error"));
      expect(downloadCsv).not.toHaveBeenCalled();
    });
  });

  describe("clicking a person's name", () => {
    /*
     * Anchored. The row's action buttons name the person too — "Ändra arbetstid
     * för Karin Ek" — so an unanchored pattern matches the expander and the
     * working-time button both, and every query through this helper fails with a
     * message about ambiguity rather than about the panel.
     */
    const nameButton = (name: string) =>
      screen.getByRole("button", { name: new RegExp(`^${name}$`) });

    it("reveals nothing until the name is clicked", () => {
      render(<PeoplePage />);

      expect(screen.queryByText("teachingGroupsLabel")).not.toBeInTheDocument();
    });

    it("shows a student's home class and teaching groups", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(nameButton("Alma Berg"));

      // Scoped to the panel the button says it controls: "7A" also appears in
      // her class column, so an unscoped query would pass without the panel.
      const detail = document.getElementById("person-detail-st-1");
      expect(detail).not.toBeNull();
      expect(within(detail!).getByText("homeClassLabel")).toBeInTheDocument();
      expect(within(detail!).getByText("7A")).toBeInTheDocument();
      expect(within(detail!).getByText("Ma71")).toBeInTheDocument();
    });

    it("says plainly when a student is in no teaching group", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(nameButton("Nils Ek"));

      expect(screen.getByText("noTeachingGroups")).toBeInTheDocument();
    });

    it("shows what a teacher teaches instead — the same question, staff side", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(nameButton("Karin Ek"));

      expect(screen.getByText("teachesLabel")).toBeInTheDocument();
      expect(screen.getByText(/Ma71 · Matematik/)).toBeInTheDocument();
    });

    it("shows what an administrator who teaches teaches, as a teacher's card does, and nothing for one who does not", async () => {
      // Users.teaches: Rita (a-1) stands on posts like a teacher; an unmarked administrator has no such card.
      state.marked = ["a-1"];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(nameButton("Rita Nilsson"));

      expect(screen.getByText("teachesLabel")).toBeInTheDocument();
      expect(screen.getByText("teachesNothing")).toBeInTheDocument();
    });

    it("closes again on a second click", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(nameButton("Alma Berg"));
      expect(screen.getByText("teachingGroupsLabel")).toBeInTheDocument();

      await user.click(nameButton("Alma Berg"));
      expect(screen.queryByText("teachingGroupsLabel")).not.toBeInTheDocument();
    });

    it("keeps only one row open at a time", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(nameButton("Alma Berg"));
      await user.click(nameButton("Nils Ek"));

      // Alma's groups are gone; Nils's empty-state line is what shows now.
      expect(screen.queryByText("Ma71")).not.toBeInTheDocument();
      expect(screen.getByText("noTeachingGroups")).toBeInTheDocument();
    });

    it("marks the control as expanded for screen readers", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      const button = nameButton("Alma Berg");
      expect(button).toHaveAttribute("aria-expanded", "false");

      await user.click(button);
      expect(nameButton("Alma Berg")).toHaveAttribute("aria-expanded", "true");
    });

    it("stretches the panel across every column of the table", async () => {
      // colSpan is the one thing about this panel that neither TypeScript nor
      // the assertions above can catch: any number compiles, and a panel one
      // column short still renders its content. Read the count off the header
      // rather than writing it down, so an eighth column fails here instead of
      // quietly leaving the panel short of the table's edge again.
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(nameButton("Alma Berg"));

      const columns = within(screen.getAllByRole("row")[0]).getAllByRole(
        "columnheader",
      ).length;
      const panelCell = document
        .getElementById("person-detail-st-1")!
        .querySelector("td")!;
      expect(panelCell.colSpan).toBe(columns);
    });

    /**
     * A teacher's working time is administered from their own row, the way a
     * student's guardians are. What only this page can get wrong is the pairing:
     * the rule is looked up by userId out of a table that holds a row for almost
     * nobody, so an off-by-one lookup would show one teacher another's lunch.
     */
    describe("a teacher's working time", () => {
      const workRule = {
        id: "w-1",
        userId: "t-1",
        lunchMinutes: 30,
        lunchStartTime: "10:30:00",
        lunchEndTime: "13:30:00",
        minDailyRestMinutes: 660,
        maxTeachingMinutesPerDay: null,
        preferredFreeDayOfWeek: null,
      };

      /*
       * ?workRule=<work rule id>, the link of Generera's card of what to change (Åtgärdsförslag vid vägran): the teacher's Arbetstid opens
       * with the day's cap in focus. The id is looked up in the rules this school has, and one that is none of them opens nothing and says
       * nothing, so that an id from another school, or one made up, learns nobody anything.
       */
      describe("the ?workRule= deep link", () => {
        afterEach(() => window.history.replaceState(null, "", "/"));

        // The dialog is a lazy chunk and shows a moment after the page does: "nothing opens" is only a statement once that moment has passed,
        // whichever test loaded the chunk first.
        const staysShut = () => expect(screen.findByRole("dialog", {}, { timeout: 250 })).rejects.toThrow();

        // The row offers Arbetstid to a profile that writes planering and to nobody else (MAY_HAVE_WORK_TIME && writesPlanning); the link
        // opens the same dialog for the same profiles. An expedition and a läsare get no Arbetstid button, and no way in through the address.
        it.each(["EXPEDITION", "LASARE"])("opens nothing for a %s, whom the row offers no Arbetstid either", async (profile) => {
          state.myProfile = profile;
          state.workRules = [workRule];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-1");
          render(<PeoplePage />);

          expect(rowNames()).toHaveLength(4);
          expect(screen.queryByRole("button", { name: "editFor(Karin Ek)" })).toBeNull();
          await staysShut();
        });

        it("opens it for a schemaläggare, whom the row offers Arbetstid", async () => {
          state.myProfile = "SCHEMALAGGARE";
          state.workRules = [workRule];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-1");
          render(<PeoplePage />);

          expect(await screen.findByRole("dialog")).toHaveTextContent("Karin Ek");
        });

        it("opens nothing for a rule whose person is no member of staff (a role changed after the rule was written)", async () => {
          state.workRules = [{ ...workRule, id: "w-8", userId: "st-1" }];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-8");
          render(<PeoplePage />);

          expect(rowNames()).toHaveLength(4);
          await staysShut();
        });

        it("opens that teacher's Arbetstid with the day's cap in focus", async () => {
          state.workRules = [workRule];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-1");
          render(<PeoplePage />);

          const dialog = await screen.findByRole("dialog");
          expect(dialog).toHaveTextContent("Karin Ek");
          expect(within(dialog).getByLabelText("dayCapMinutes")).toHaveFocus();
        });

        it("puts focus on the row's Arbetstid when the dialog it opened is closed, not on the page (g390 L-3)", async () => {
          state.workRules = [workRule];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-1");
          const user = userEvent.setup();
          render(<PeoplePage />);
          await screen.findByRole("dialog");

          await user.keyboard("{Escape}");

          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
          await waitFor(() => expect(screen.getByRole("button", { name: "editFor(Karin Ek)" })).toHaveFocus());
        });

        it("writes nothing by itself: the dialog shows the stored rule, and nothing is saved or removed until Spara is pressed", async () => {
          state.workRules = [workRule];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-1");
          const user = userEvent.setup();
          render(<PeoplePage />);
          const dialog = await screen.findByRole("dialog");
          await new Promise((resolve) => setTimeout(resolve, 50));

          expect(within(dialog).getByLabelText("lunchMinutes")).toHaveValue(30);
          expect(within(dialog).getByLabelText("dayCapMinutes")).toHaveValue(null);
          expect(workRuleWrites.save).not.toHaveBeenCalled();
          expect(workRuleWrites.remove).not.toHaveBeenCalled();

          await user.keyboard("{Escape}");
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
          expect(workRuleWrites.save).not.toHaveBeenCalled();
          expect(workRuleWrites.remove).not.toHaveBeenCalled();
        });

        it("opens it once: a dialog that has been closed is not opened again by the page reading its lists again", async () => {
          state.workRules = [workRule];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-1");
          const user = userEvent.setup();
          const view = render(<PeoplePage />);
          await screen.findByRole("dialog");

          await user.keyboard("{Escape}");
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
          // usePeople answers a new array on every read, as the real hook does after a refetch: the lists the effect reads have changed.
          state.workRules = [{ ...workRule }];
          view.rerender(<PeoplePage />);
          expect(screen.queryByRole("dialog")).toBeNull();
        });

        it("is read once in the address too: it is gone from it when the dialog opens, the rest of the address stays, and a reload does not open it again", async () => {
          state.workRules = [workRule];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-1&other=kept#frag");
          const first = render(<PeoplePage />);
          await screen.findByRole("dialog");

          expect(window.location.pathname).toBe("/sv/admin/people");
          expect(window.location.search).toBe("?other=kept");
          expect(window.location.hash).toBe("#frag");

          // A reload is a new mount that reads the address as it is now.
          first.unmount();
          render(<PeoplePage />);
          await expect(screen.findByRole("dialog", {}, { timeout: 250 })).rejects.toThrow();
        });

        it("takes an id that opens nothing out of the address too, so that it does not stay in it", async () => {
          state.workRules = [workRule];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=an-id-from-another-school");
          render(<PeoplePage />);

          expect(rowNames()).toHaveLength(4);
          await waitFor(() => expect(window.location.search).toBe(""));
        });

        it("waits for the work rules: with the people read but the rules still loading nothing opens, and it opens when they arrive", async () => {
          state.workRules = [workRule];
          state.workRulesLoading = true;
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-1");
          const view = render(<PeoplePage />);
          expect(rowNames()).toHaveLength(4);
          expect(screen.queryByRole("dialog")).toBeNull();

          state.workRulesLoading = false;
          view.rerender(<PeoplePage />);
          expect(await screen.findByRole("dialog")).toHaveTextContent("Karin Ek");
        });

        it("keeps the focus on the cap for the link only: the dialog opened by hand afterwards starts where it always did", async () => {
          state.workRules = [workRule];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-1");
          const user = userEvent.setup();
          render(<PeoplePage />);
          expect(within(await screen.findByRole("dialog")).getByLabelText("dayCapMinutes")).toHaveFocus();

          await user.keyboard("{Escape}");
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
          await user.click(screen.getByRole("button", { name: "editFor(Karin Ek)" }));

          const reopened = await screen.findByRole("dialog");
          expect(within(reopened).getByLabelText("dayCapMinutes")).not.toHaveFocus();
        });

        it("opens nothing for an id that is none of this school's rules, and shows no error", async () => {
          state.workRules = [workRule];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=an-id-from-another-school");
          render(<PeoplePage />);

          expect(rowNames()).toHaveLength(4);
          // The dialog is a lazy chunk and shows a moment after the page does: waited for, so that the test says the same alone as after another.
          await expect(screen.findByRole("dialog", {}, { timeout: 250 })).rejects.toThrow();
          expect(screen.queryByRole("alert")).toBeNull();
          expect(toast.error).not.toHaveBeenCalled();
        });

        it("opens nothing for a rule whose teacher is not on the list, and for the school's people it says nothing of", async () => {
          state.workRules = [{ ...workRule, id: "w-9", userId: "somebody-not-here" }];
          window.history.replaceState(null, "", "/sv/admin/people?workRule=w-9");
          render(<PeoplePage />);

          expect(rowNames()).toHaveLength(4);
          await expect(screen.findByRole("dialog", {}, { timeout: 250 })).rejects.toThrow();
        });

        it("opens no dialog without the parameter, and the register reads as it did", async () => {
          state.workRules = [workRule];
          const user = userEvent.setup();
          render(<PeoplePage />);
          expect(screen.queryByRole("dialog")).toBeNull();

          await user.click(nameButton("Karin Ek"));
          // The summary card's own button is unchanged by the link: the page behaves as before without it.
          expect(screen.getByText("summaryLunch(30|10:30|13:30)")).toBeInTheDocument();
        });
      });

      it("says plainly when a teacher has none — not four zeroes", async () => {
        const user = userEvent.setup();
        render(<PeoplePage />);

        await user.click(nameButton("Karin Ek"));

        expect(screen.getByText("workTimeLabel")).toBeInTheDocument();
        expect(screen.getByText("noRule")).toBeInTheDocument();
      });

      it("reads the stored rule back beside what the teacher teaches", async () => {
        state.workRules = [workRule];
        const user = userEvent.setup();
        render(<PeoplePage />);

        await user.click(nameButton("Karin Ek"));

        expect(screen.getByText("summaryLunch(30|10:30|13:30)")).toBeInTheDocument();
        expect(screen.getByText("summaryRestHours(11)")).toBeInTheDocument();
      });

      it("reads a cap and a free-day wish back on the row, and draws no field of the form until it is opened", async () => {
        // Lärarens dag: a row that holds only these two is still a rule,
        // never "no rule". That the summary is drawn without the dialog's
        // CODE is a property of the import graph, not of the DOM, and is
        // pinned below ("what the register loads before the Arbetstid
        // dialog is opened").
        state.workRules = [
          {
            ...workRule,
            lunchMinutes: null,
            lunchStartTime: null,
            lunchEndTime: null,
            minDailyRestMinutes: null,
            maxTeachingMinutesPerDay: 300,
            preferredFreeDayOfWeek: 5,
          },
        ];
        const user = userEvent.setup();
        render(<PeoplePage />);

        await user.click(nameButton("Karin Ek"));

        expect(screen.getByText("summaryDayCap(300)")).toBeInTheDocument();
        expect(screen.getByText("summaryFreeDay(5)")).toBeInTheDocument();
        expect(screen.queryByText("noRule")).toBeNull();
        // Nothing of the form is drawn until the row action asks for it.
        expect(screen.queryByLabelText("dayCapMinutes")).toBeNull();
      });

      it("is reachable from a teacher's row and from no pupil's", () => {
        render(<PeoplePage />);

        expect(
          screen.getByRole("button", { name: "editFor(Karin Ek)" }),
        ).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "editFor(Alma Berg)" })).toBeNull();
      });

      it("is reachable from the undervisande rektor's row too", () => {
        /*
         * She carries SCHOOL_ADMIN in this schema and the timplan names her like
         * anybody else, so she has a last lesson for a night to follow. The
         * gateway's assertIsStaff admits her; offering the rule to TEACHER only
         * would leave her the one member of staff the UI cannot give one.
         */
        render(<PeoplePage />);

        expect(
          screen.getByRole("button", { name: "editFor(Rita Nilsson)" }),
        ).toBeInTheDocument();
      });

      it("shows the rektor's rule without claiming she has a timplan", async () => {
        state.workRules = [{ ...workRule, id: "w-2", userId: "a-1" }];
        const user = userEvent.setup();
        render(<PeoplePage />);

        await user.click(nameButton("Rita Nilsson"));

        expect(screen.getByText("workTimeLabel")).toBeInTheDocument();
        expect(screen.getByText("summaryRestHours(11)")).toBeInTheDocument();
        // "Undervisar" stays a teacher's heading: taughtGroupsOf reads the
        // timplan by teacherId and an admin row there is the exception, not the
        // rule, so the panel does not promise a list it cannot fill.
        expect(screen.queryByText("teachesLabel")).toBeNull();
      });

      it("offers no rule to a guardian or a pupil", async () => {
        const user = userEvent.setup();
        render(<PeoplePage />);

        await user.click(nameButton("Alma Berg"));

        expect(screen.queryByText("workTimeLabel")).toBeNull();
      });

      it("opens the form filled from that teacher's own row", async () => {
        state.workRules = [workRule];
        const user = userEvent.setup();
        render(<PeoplePage />);

        await user.click(screen.getByRole("button", { name: "editFor(Karin Ek)" }));

        // Fetched on the first open (React.lazy), so the first look waits for
        // it: a loader that never settled fails here, by name.
        expect(await screen.findByText("title(Karin Ek)")).toBeInTheDocument();
        expect(screen.getByLabelText("lunchMinutes")).toHaveValue(30);
        expect(screen.getByLabelText("windowStart")).toHaveValue("10:30");
      });

      it("opens the form with the stored cap and wish, so the next save keeps them", async () => {
        state.workRules = [{ ...workRule, maxTeachingMinutesPerDay: 270, preferredFreeDayOfWeek: 3 }];
        const user = userEvent.setup();
        render(<PeoplePage />);

        await user.click(screen.getByRole("button", { name: "editFor(Karin Ek)" }));

        expect(await screen.findByLabelText("dayCapMinutes")).toHaveValue(270);
        expect(screen.getByLabelText("freeDay")).toHaveValue("3");
      });

      it("opens empty for a teacher the table says nothing about", async () => {
        // The row that exists belongs to somebody else; a lookup that ignored
        // userId would hand Karin their lunch.
        state.workRules = [{ ...workRule, id: "w-9", userId: "t-other" }];
        const user = userEvent.setup();
        render(<PeoplePage />);

        await user.click(screen.getByRole("button", { name: "editFor(Karin Ek)" }));

        expect(await screen.findByLabelText("lunchMinutes")).toHaveValue(null);
        expect(screen.getByText("emptyMeansNoRule")).toBeInTheDocument();
      });
    });
  });

  /**
   * The post and the behörigheter, on the teacher's own row and in the dialog.
   * The cards' own behaviour is covered in components/staffing; what only this
   * page can get wrong is the pairing by userId and the dialog's write.
   */
  describe("a teacher's post", () => {
    const nameButton = (name: string) =>
      screen.getByRole("button", { name: new RegExp(`^${name}$`) });
    const employment = {
      id: "e-1",
      userId: "t-1",
      academicYearId: "year-1",
      employmentPercent: 80,
      reductionPercent: 0,
      contractKind: "FERIE",
      teachingTargetMinutesPerWeek: null,
      signature: "KEK",
      note: null,
    };

    it("shows the two cards on a teacher's row, with her own post", async () => {
      state.employments = [employment, { ...employment, id: "e-2", userId: "t-other", signature: "XXX" }];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(nameButton("Karin Ek"));

      // The cards are fetched when the row opens (next/dynamic), so the first
      // look at each waits for it: a loader that never settled fails here,
      // by name, rather than leaving the row drawn without them.
      expect(await screen.findByText("employmentTitle")).toBeInTheDocument();
      expect(await screen.findByText("qualificationsTitle")).toBeInTheDocument();
      expect(await screen.findByText("employmentSummarySignature(KEK)")).toBeInTheDocument();
      expect(screen.queryByText("employmentSummarySignature(XXX)")).toBeNull();
    });

    it("shows the teacher's own uppdrag in a third card, fetched with the row like the other two", async () => {
      state.duties = [
        {
          id: "d-1",
          userId: "t-1",
          academicYearId: "year-1",
          kind: "MENTORSKAP",
          label: "Mentor 7A",
          minutesPerWeek: 90,
          countsAsTeaching: false,
          subjectId: null,
          studentGroupId: "g-7a",
          blockedSlot: null,
          note: null,
        },
      ];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(nameButton("Karin Ek"));

      expect(await screen.findByText("dutiesTitle")).toBeInTheDocument();
      expect(await screen.findByText("Mentor 7A")).toBeInTheDocument();
      // The mentorskap class is named from the active year's groups.
      expect(screen.getByText("dutyMinutes(90) · 7A")).toBeInTheDocument();
    });

    it("offers the active year's classes as a home class — not next year's, not a teaching group", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Alma Berg")); // in 7A
      const dialog = screen.getByRole("dialog");
      const classPicker = within(dialog).getAllByRole("combobox")[1]!;
      expect(classPicker).toHaveTextContent("7A");
      await user.click(classPicker);
      expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["none", "7A", "7B"]);
    });

    it("offers no post card to a pupil", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(nameButton("Alma Berg"));

      expect(screen.queryByText("employmentTitle")).toBeNull();
    });

    it("shows tjänst and signatur in the dialog for a teacher only", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Karin Ek"));
      expect(screen.getByLabelText(/^employmentPercent/)).toHaveValue("");
      expect(screen.getByLabelText(/^signature/)).toBeInTheDocument();
    });

    it("prefills the dialog from the stored post and sends the whole row with the two fields replaced", async () => {
      state.employments = [
        {
          ...employment,
          reductionPercent: 20,
          note: "Mentor 7B",
          payrollNumber: "4711-01",
          employmentForm: "VISSTID",
          firstTeacherPercent: 10,
          maxTeachingDaysPerWeek: 4,
          maxConsecutiveTeachingMinutes: 150,
          consecutiveBreakMinutes: 15,
        },
      ];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Karin Ek"));
      const percent = screen.getByLabelText(/^employmentPercent/) as HTMLInputElement;
      expect(percent.value).toBe("80");
      await user.clear(percent);
      await user.type(percent, "100");
      await user.click(screen.getByRole("button", { name: "save" }));

      // The nedsättning, the note, Löne-id, SCB's fields, the undervisningsdagar
      // and the limit on teaching in a row (Sammanhängande undervisning) set on
      // the card survive a change made here: PUT replaces the row whole.
      expect(saveEmployment).toHaveBeenCalledWith({
        userId: "t-1",
        academicYearId: "year-1",
        employmentPercent: 100,
        reductionPercent: 20,
        contractKind: "FERIE",
        teachingTargetMinutesPerWeek: null,
        signature: "KEK",
        note: "Mentor 7B",
        payrollNumber: "4711-01",
        employmentForm: "VISSTID",
        firstTeacherPercent: 10,
        lecturerPercent: null,
        maxTeachingDaysPerWeek: 4,
        maxConsecutiveTeachingMinutes: 150,
        consecutiveBreakMinutes: 15,
      });
    });

    it("writes nothing about the post when the fields are untouched", async () => {
      state.employments = [employment];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Karin Ek"));
      await user.click(screen.getByRole("button", { name: "save" }));

      expect(saveEmployment).not.toHaveBeenCalled();
    });

    it("refuses a tjänst over 100 % in the dialog before anything is sent", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Karin Ek"));
      await user.type(screen.getByLabelText(/^employmentPercent/), "101");

      expect(screen.getByRole("alert")).toHaveTextContent("problem_percentOutOfRange(3)");
      expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
    });

    it("creates the post for a new teacher after the person, keyed on the new id", async () => {
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(screen.getByRole("button", { name: "addPerson" }));
      await user.type(screen.getByLabelText("firstName"), "Ny");
      await user.type(screen.getByLabelText("lastName"), "Lärare");
      await user.type(screen.getByLabelText(/^email/), "ny@skolan.se");
      // The role select is the dialog's first combobox; the class select
      // (second) exists only while the role is STUDENT.
      await user.click(screen.getAllByRole("combobox")[0]!);
      await user.click(screen.getByRole("option", { name: "TEACHER" }));
      await user.type(screen.getByLabelText(/^employmentPercent/), "60");
      await user.type(screen.getByLabelText(/^signature/), "NYL");
      await user.click(screen.getByRole("button", { name: "save" }));

      expect(createPerson).toHaveBeenCalled();
      expect(saveEmployment).toHaveBeenCalledWith({
        userId: "t-new",
        academicYearId: "year-1",
        employmentPercent: 60,
        reductionPercent: 0,
        contractKind: "FERIE",
        teachingTargetMinutesPerWeek: null,
        signature: "NYL",
        note: null,
        payrollNumber: null,
        employmentForm: null,
        firstTeacherPercent: null,
        lecturerPercent: null,
        maxTeachingDaysPerWeek: null,
        maxConsecutiveTeachingMinutes: null,
        consecutiveBreakMinutes: null,
      });
    });
  });

  describe("a guardian whose role changes", () => {
    const held = () => new ApiError(409, "Personen är vårdnadshavare för 2 barn.", "PERSON_HAS_GUARDIAN_LINKS", { links: 2 });
    const saveGunAsTeacher = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(editButton("Gun Berg"));
      await user.click(screen.getAllByRole("combobox")[0]!);
      await user.click(screen.getByRole("option", { name: "TEACHER" }));
      await user.click(screen.getByRole("button", { name: "save" }));
    };

    beforeEach(() => {
      state.withGuardian = true;
    });

    it("is asked about the links when the gateway holds the change, and saved with the word on a yes", async () => {
      updatePerson.mockRejectedValueOnce(held());
      const user = userEvent.setup();
      render(<PeoplePage />);

      await saveGunAsTeacher(user);
      const asked = await screen.findByRole("dialog", { name: "roleLinksTitle(Gun Berg)" });
      expect(within(asked).getByText("roleLinksBody(Gun Berg|2)")).toBeInTheDocument();
      // The first save does not say that the links may go, and the held answer is a question and not an error.
      expect(updatePerson).toHaveBeenCalledWith({ id: "gu-1", role: "TEACHER" });
      expect(toast.error).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();

      await user.click(within(asked).getByRole("button", { name: "roleLinksConfirm(2)" }));

      expect(updatePerson).toHaveBeenCalledTimes(2);
      expect(updatePerson).toHaveBeenLastCalledWith({ id: "gu-1", role: "TEACHER", removeGuardianLinks: true });
      expect(toast.success).toHaveBeenCalledWith("updated");
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    });

    it("sends a yes once, also while the invitation of the same save is on its way", async () => {
      updatePerson.mockRejectedValueOnce(held());
      inviteOne.mockReturnValue(new Promise(() => {}));
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Gun Berg"));
      await user.click(screen.getAllByRole("combobox")[0]!);
      await user.click(screen.getByRole("option", { name: "TEACHER" }));
      await user.click(screen.getByRole("switch", { name: "sendInvitation" }));
      await user.click(screen.getByRole("button", { name: "save" }));
      const asked = await screen.findByRole("dialog", { name: "roleLinksTitle(Gun Berg)" });
      const yes = within(asked).getByRole("button", { name: "roleLinksConfirm(2)" });
      await user.click(yes);
      await user.click(yes);

      expect(updatePerson).toHaveBeenCalledTimes(2);
      expect(inviteOne).toHaveBeenCalledTimes(1);
    });

    it("does not ask about somebody the dialog has turned away from: the sentence is said instead", async () => {
      let refuse!: (error: unknown) => void;
      updatePerson.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject; }));
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Gun Berg"));
      await user.click(screen.getAllByRole("combobox")[0]!);
      await user.click(screen.getByRole("option", { name: "TEACHER" }));
      await user.click(screen.getByRole("button", { name: "save" }));
      await user.keyboard("{Escape}");
      await user.click(editButton("Alma Berg"));
      refuse(held());

      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(screen.queryByRole("dialog", { name: /^roleLinksTitle/ })).not.toBeInTheDocument();
    });

    it("saves nothing more on a no, and stays on the person", async () => {
      updatePerson.mockRejectedValueOnce(held());
      const user = userEvent.setup();
      render(<PeoplePage />);

      await saveGunAsTeacher(user);
      const asked = await screen.findByRole("dialog", { name: "roleLinksTitle(Gun Berg)" });
      await user.click(within(asked).getByRole("button", { name: "cancel" }));

      await waitFor(() => expect(screen.queryByRole("dialog", { name: "roleLinksTitle(Gun Berg)" })).not.toBeInTheDocument());
      expect(updatePerson).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "save" })).toBeInTheDocument();
    });
  });

  describe("roles and profiles (Roller i skolan)", () => {
    it("shows a decider the administrator's profile and HR-läs, and sends them only when the chooser changed them", async () => {
      state.administrators = new Map([["a-1", { id: "a-1", adminProfile: "SCHEMALAGGARE", hrRead: true }]]);
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Rita Nilsson"));
      // The chooser is its own chunk, fetched when the person is an administrator.
      expect(await screen.findByRole("combobox", { name: /profileLabel/ })).toHaveTextContent("profile.SCHEMALAGGARE");
      expect(screen.getByRole("switch", { name: "hrReadLabel" })).toBeChecked();
      // A name change leaves the profile as it is stored.
      await user.click(screen.getByRole("button", { name: "save" }));
      expect(updatePerson.mock.calls[0]![0]).toEqual({ id: "a-1" });

      await user.click(editButton("Rita Nilsson"));
      await user.click(await screen.findByRole("switch", { name: "hrReadLabel" }));
      await user.click(screen.getByRole("button", { name: "save" }));
      expect(updatePerson).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "a-1", adminProfile: "SCHEMALAGGARE", hrRead: false }),
      );
    });

    it("lets a decider make an administrator a läsare with HR-läs (Läsbehörighet)", async () => {
      state.administrators = new Map([["a-1", { id: "a-1", adminProfile: "EXPEDITION", hrRead: false }]]);
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(editButton("Rita Nilsson"));
      await user.click(await screen.findByRole("combobox", { name: /profileLabel/ }));
      expect(screen.getAllByRole("option").map((option) => option.textContent)).toContain("profile.LASARE");
      await user.click(screen.getByRole("option", { name: "profile.LASARE" }));
      // HR-läs is its own grant on a läsare, as on the narrow profiles.
      await user.click(screen.getByRole("switch", { name: "hrReadLabel" }));
      await user.click(screen.getByRole("button", { name: "save" }));
      expect(updatePerson).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "a-1", adminProfile: "LASARE", hrRead: true }),
      );
    });

    it("locks the chooser while the profiles are read, and says when they could not be: a save then leaves them", async () => {
      state.administrators = undefined;
      const user = userEvent.setup();
      const { unmount } = render(<PeoplePage />);
      await user.click(editButton("Rita Nilsson"));
      const chooser = await screen.findByRole("combobox", { name: /profileLabel/ });
      expect(chooser).toBeDisabled();
      expect(screen.getByText("profileLoading")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "save" }));
      const sent = updatePerson.mock.calls[0]![0] as Record<string, unknown>;
      expect(sent).not.toHaveProperty("adminProfile");
      expect(sent).not.toHaveProperty("hrRead");
      unmount();

      state.administratorsFailed = true;
      render(<PeoplePage />);
      // Said above the table, with the register's other reads.
      expect(screen.getByText("detailsFailed")).toBeInTheDocument();
      await user.click(editButton("Rita Nilsson"));
      expect(await screen.findByText("profileUnreadable")).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: /profileLabel/ })).toBeDisabled();
    });

    it("offers the planner the staff's arbetstid and planering's imports, and not the register's buttons", async () => {
      state.myProfile = "SCHEMALAGGARE";
      render(<PeoplePage />);
      expect(screen.queryByRole("button", { name: "addPerson" })).toBeNull();
      expect(screen.queryByRole("button", { name: "editNamed(Karin Ek)" })).toBeNull();
      expect(screen.queryByRole("button", { name: "deleteNamed(Karin Ek)" })).toBeNull();
      expect(screen.getByRole("button", { name: "editFor(Karin Ek)" })).toBeInTheDocument();
    });

    it("leaves planering's buttons out for the expedition", async () => {
      state.myProfile = "EXPEDITION";
      render(<PeoplePage />);
      expect(screen.getByRole("button", { name: "addPerson" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "editFor(Karin Ek)" })).toBeNull();
    });

    it("shows the expedition a teacher's behörigheter and uppdrag to read, and planering's profiles their buttons", async () => {
      state.qualifications = [
        {
          id: "q-1", userId: "t-1", subjectId: "s-1", minGradeLevel: 7, maxGradeLevel: 9,
          kind: "LEGITIMATION", validFrom: null, validTo: null, note: null,
        },
      ];
      const user = userEvent.setup();
      for (const [profile, writes] of [["EXPEDITION", false], ["SCHEMALAGGARE", true]] as const) {
        state.myProfile = profile;
        const { unmount } = render(<PeoplePage />);
        await user.click(screen.getByRole("button", { name: /Karin Ek/, expanded: false }));
        expect(await screen.findByText("qualificationsTitle")).toBeInTheDocument();
        expect(await screen.findByText("dutiesTitle")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "editQualifications" }) !== null).toBe(writes);
        expect(screen.queryByRole("button", { name: "addDuty" }) !== null).toBe(writes);
        unmount();
      }
    });

    it("leaves the expedition the roster: no administrator's row, no role change, no post", async () => {
      state.myProfile = "EXPEDITION";
      const user = userEvent.setup();
      render(<PeoplePage />);

      // Rita is an administrator: hers to look at, not to edit, invite or remove.
      expect(editButton("Rita Nilsson")).toBeDisabled();
      expect(screen.getByRole("button", { name: "deleteNamed(Rita Nilsson)" })).toBeDisabled();

      await user.click(editButton("Karin Ek"));
      expect(screen.getByRole("combobox", { name: /^role/ })).toBeDisabled();
      expect(screen.queryByLabelText(/^employmentPercent/)).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "save" }));
      const sent = updatePerson.mock.calls[0]![0] as Record<string, unknown>;
      expect(sent).not.toHaveProperty("adminProfile");
      expect(sent).not.toHaveProperty("hrRead");
    });

    it("offers the läsare nothing to change: each write is left out by profile, or marked where it is not (Läsbehörighet)", async () => {
      state.myProfile = "LASARE";
      state.studentGuardians = [
        {
          id: "link-1",
          guardianId: "g-1",
          studentId: "st-1",
          guardian: { id: "g-1", firstName: "Eva", lastName: "Berg", email: "eva@hem.se" },
        },
      ];
      const user = userEvent.setup();
      const { unmount } = render(<PeoplePage />);

      // The register's buttons and every import: not drawn.
      expect(screen.queryByRole("button", { name: "addPerson" })).toBeNull();
      expect(screen.queryByRole("button", { name: /^inviteAll/ })).toBeNull();
      expect(screen.queryByRole("button", { name: "button" })).toBeNull();
      // No row has an action that changes it: only the name that opens it,
      // and on a pupil's row the guardians and the pupil's page to read.
      const reading = (button: HTMLElement) =>
        button.hasAttribute("aria-expanded") || /^(guardiansTitle|pupilPageFor)\(/.test(button.getAttribute("aria-label") ?? "");
      for (const row of screen.getAllByRole("row").slice(1)) {
        expect(within(row).getAllByRole("button").every(reading)).toBe(true);
      }

      // A member of staff's post, behörigheter and uppdrag are there to read, without a button.
      await user.click(screen.getByRole("button", { name: /Karin Ek/, expanded: false }));
      expect(await screen.findByText("employmentTitle")).toBeInTheDocument();
      expect(await screen.findByText("qualificationsTitle")).toBeInTheDocument();
      expect(await screen.findByText("dutiesTitle")).toBeInTheDocument();
      for (const name of ["add", "editEmployment", "editQualifications", "addDuty"]) {
        expect(screen.queryByRole("button", { name })).toBeNull();
      }
      unmount();

      // ?guardians= opens a pupil's guardians to any profile: there the writes carry personal's mark.
      window.history.replaceState(null, "", "/sv/admin/people?guardians=st-1");
      try {
        render(<PeoplePage />);
        await screen.findByRole("dialog");
        for (const name of ["unlinkGuardian(Eva Berg)", "linkGuardian"]) {
          expect(screen.getByRole("button", { name }).closest("[data-writes]")).toHaveAttribute("data-writes", "PERSONAL");
        }
      } finally {
        window.history.replaceState(null, "", "/");
      }
    });

    describe("Undervisar: an administrator who also teaches (Users.teaches)", () => {
      const admin = (adminProfile: string, teaches = false) =>
        new Map([["a-1", { id: "a-1", adminProfile, hrRead: false, teaches }]]);

      it.each(["FULL", "REKTOR", "SCHEMALAGGARE", "EXPEDITION"])("offers the switch on an administrator whose profile is %s", async (profile) => {
        state.administrators = admin(profile);
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        expect(await screen.findByRole("switch", { name: "teaches.label" })).not.toBeChecked();
        expect(screen.getByText("teaches.hint")).toBeInTheDocument();
      });

      it("offers none on a läsare, who changes nothing and so teaches nothing", async () => {
        state.administrators = admin("LASARE");
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        await screen.findByRole("combobox", { name: /profileLabel/ });
        expect(screen.queryByRole("switch", { name: "teaches.label" })).not.toBeInTheDocument();
      });

      it("offers none on a teacher, a pupil or a guardian", async () => {
        state.withGuardian = true;
        const user = userEvent.setup();
        render(<PeoplePage />);
        for (const name of ["Karin Ek", "Alma Berg", "Gun Berg"]) {
          await user.click(editButton(name));
          await screen.findByRole("dialog");
          expect(screen.queryByRole("switch", { name: "teaches.label" }), name).not.toBeInTheDocument();
          await user.click(screen.getByRole("button", { name: "cancel" }));
        }
      });

      it("opens on the stored mark, and sends nothing of it when it was not touched", async () => {
        state.administrators = admin("REKTOR", true);
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        expect(await screen.findByRole("switch", { name: "teaches.label" })).toBeChecked();
        await user.click(screen.getByRole("button", { name: "save" }));
        expect(updatePerson).toHaveBeenCalledTimes(1);
        expect(updatePerson.mock.calls[0]![0]).not.toHaveProperty("teaches");
      });

      it("sends a changed mark in a call of its own, with nothing else in it and after the post", async () => {
        state.administrators = admin("REKTOR");
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        await user.click(await screen.findByRole("switch", { name: "teaches.label" }));
        // The post is written in the same save: the mark must follow it, not lead.
        await user.type(screen.getByLabelText(/^employmentPercent/), "100");
        await user.click(screen.getByRole("button", { name: "save" }));

        expect(updatePerson).toHaveBeenCalledTimes(2);
        expect(updatePerson.mock.calls[0]![0]).not.toHaveProperty("teaches");
        expect(updatePerson.mock.calls[1]![0]).toEqual({ id: "a-1", teaches: true });
        expect(saveEmployment).toHaveBeenCalledTimes(1);
        const [firstSave] = updatePerson.mock.invocationCallOrder;
        const [post] = saveEmployment.mock.invocationCallOrder;
        const second = updatePerson.mock.invocationCallOrder[1]!;
        expect(firstSave!).toBeLessThan(post!);
        expect(post!).toBeLessThan(second);
      });

      it("takes the mark off in the same way, and sends nothing when it is switched on and off again", async () => {
        state.administrators = admin("REKTOR", true);
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        await user.click(await screen.findByRole("switch", { name: "teaches.label" }));
        await user.click(screen.getByRole("button", { name: "save" }));
        expect(updatePerson).toHaveBeenLastCalledWith({ id: "a-1", teaches: false });

        updatePerson.mockClear();
        await user.click(editButton("Rita Nilsson"));
        const toggle = await screen.findByRole("switch", { name: "teaches.label" });
        await user.click(toggle);
        await user.click(toggle);
        await user.click(screen.getByRole("button", { name: "save" }));
        expect(updatePerson).toHaveBeenCalledTimes(1);
        expect(updatePerson.mock.calls[0]![0]).not.toHaveProperty("teaches");
      });

      it("says a person with no tjänst has to be given one first, in the reader's own words, and keeps the dialog open", async () => {
        state.administrators = admin("REKTOR");
        updatePerson
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(new ApiError(409, "En administratör som undervisar har en tjänst…", "TEACHES_NEEDS_A_POST", { userId: "a-1" }));
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        await user.click(await screen.findByRole("switch", { name: "teaches.label" }));
        await user.click(screen.getByRole("button", { name: "save" }));

        // One message, which says that the person was saved and why the mark was not: no green "updated" before it.
        expect(toast.error).toHaveBeenCalledTimes(1);
        expect(toast.error).toHaveBeenCalledWith("teaches.markRefused(teaches.errors.TEACHES_NEEDS_A_POST)");
        expect(toast.success).not.toHaveBeenCalled();
        // The dialog is still there, and the person and the rest were saved.
        expect(screen.getByRole("dialog")).toBeInTheDocument();
        expect(updatePerson).toHaveBeenCalledTimes(2);
      });

      it("says the save once, after the mark was taken, and not before", async () => {
        state.administrators = admin("REKTOR");
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        await user.click(await screen.findByRole("switch", { name: "teaches.label" }));
        await user.click(screen.getByRole("button", { name: "save" }));
        expect(toast.success).toHaveBeenCalledTimes(1);
        expect(toast.success).toHaveBeenCalledWith("updated");
        expect(toast.error).not.toHaveBeenCalled();
        // The message comes after the mark's call, not between the two calls.
        expect(updatePerson.mock.invocationCallOrder[1]!).toBeLessThan(vi.mocked(toast.success).mock.invocationCallOrder[0]!);
      });

      it("says the save at once when there is no mark to send, as it did", async () => {
        state.administrators = admin("REKTOR");
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        await user.click(await screen.findByRole("button", { name: "save" }));
        expect(toast.success).toHaveBeenCalledWith("updated");
      });

      it.each([
        ["TEACHES_NEEDS_A_POST", 409],
        ["A_TEACHING_ADMINISTRATORS_LAST_POST_STAYS", 409],
        ["TEACHES_NEEDS_AN_ADMINISTRATOR", 400],
        ["A_READER_DOES_NOT_TEACH", 400],
        ["A_TEACHER_TEACHES_ALREADY", 400],
        ["WRITE_CONFLICT", 409],
      ])("tells %s in a text of its own, never as the gateway's Swedish or as a general failure", async (code, status) => {
        state.administrators = admin("REKTOR");
        updatePerson.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ApiError(status, "Gatewayens svenska mening", code));
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        await user.click(await screen.findByRole("switch", { name: "teaches.label" }));
        await user.click(screen.getByRole("button", { name: "save" }));
        expect(toast.error).toHaveBeenCalledWith(`teaches.markRefused(teaches.errors.${code})`);
        expect(toast.error).not.toHaveBeenCalledWith("Gatewayens svenska mening");
        expect(toast.success).not.toHaveBeenCalled();
      });

      it("says any other failure as it says it", async () => {
        state.administrators = admin("REKTOR");
        updatePerson.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ApiError(500, "Något gick fel", "SOMETHING_ELSE"));
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        await user.click(await screen.findByRole("switch", { name: "teaches.label" }));
        await user.click(screen.getByRole("button", { name: "save" }));
        // Said as it says it, inside the one message that tells the person was saved.
        expect(toast.error).toHaveBeenCalledWith("teaches.markRefused(Något gick fel)");
        expect(toast.success).not.toHaveBeenCalled();
      });

      it("sends no mark for a person who is made a läsare after the switch was touched: it is hidden, and the database zeroes the mark", async () => {
        state.administrators = admin("REKTOR");
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        await user.click(await screen.findByRole("switch", { name: "teaches.label" }));
        await user.click(screen.getByRole("combobox", { name: /profileLabel/ }));
        await user.click(screen.getByRole("option", { name: "profile.LASARE" }));
        expect(screen.queryByRole("switch", { name: "teaches.label" })).not.toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "save" }));
        expect(updatePerson).toHaveBeenCalledTimes(1);
        expect(updatePerson.mock.calls[0]![0]).toMatchObject({ adminProfile: "LASARE" });
        expect(updatePerson.mock.calls[0]![0]).not.toHaveProperty("teaches");
      });

      it("sends no mark for a person who is made a läsare in the same save: the database zeroes it", async () => {
        state.administrators = admin("REKTOR", true);
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        await user.click(await screen.findByRole("combobox", { name: /profileLabel/ }));
        await user.click(screen.getByRole("option", { name: "profile.LASARE" }));
        expect(screen.queryByRole("switch", { name: "teaches.label" })).not.toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "save" }));
        expect(updatePerson).toHaveBeenCalledTimes(1);
        expect(updatePerson.mock.calls[0]![0]).toMatchObject({ adminProfile: "LASARE" });
        expect(updatePerson.mock.calls[0]![0]).not.toHaveProperty("teaches");
      });

      it("locks the switch while the profiles are read: the stored mark is not known", async () => {
        state.administrators = undefined;
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(editButton("Rita Nilsson"));
        expect(await screen.findByRole("switch", { name: "teaches.label" })).toBeDisabled();
        await user.click(screen.getByRole("button", { name: "save" }));
        expect(updatePerson.mock.calls[0]![0]).not.toHaveProperty("teaches");
      });

      it("marks a person it creates as an administrator only after the post, and stays on her if the mark is refused", async () => {
        createPerson.mockResolvedValue({ id: "a-new" });
        updatePerson.mockRejectedValueOnce(new ApiError(409, "…", "TEACHES_NEEDS_A_POST"));
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(screen.getByRole("button", { name: "addPerson" }));
        await user.type(await screen.findByLabelText("firstName"), "Nora");
        await user.type(screen.getByLabelText("lastName"), "Ny");
        await user.type(screen.getByLabelText(/^email/), "nora@skolan.se");
        // The role select is the dialog's first combobox.
        await user.click(screen.getAllByRole("combobox")[0]!);
        await user.click(screen.getByRole("option", { name: "SCHOOL_ADMIN" }));
        await user.click(await screen.findByRole("switch", { name: "teaches.label" }));
        await user.click(screen.getByRole("button", { name: "save" }));

        // POST /users takes no mark: the person is created, and the mark is a PATCH of its own.
        expect(createPerson).toHaveBeenCalledTimes(1);
        expect(createPerson.mock.calls[0]![0]).not.toHaveProperty("teaches");
        expect(updatePerson).toHaveBeenCalledWith({ id: "a-new", teaches: true });
        expect(toast.error).toHaveBeenCalledWith("teaches.markRefused(teaches.errors.TEACHES_NEEDS_A_POST)");
        // Created, but not said as done while the mark was refused.
        expect(toast.success).not.toHaveBeenCalled();
        // A second save is of the person just created, not a second person with the same address.
        updatePerson.mockResolvedValue(undefined);
        await user.click(screen.getByRole("button", { name: "save" }));
        expect(createPerson).toHaveBeenCalledTimes(1);
        expect(updatePerson).toHaveBeenCalledWith(expect.objectContaining({ id: "a-new" }));
      });

      it("says in the list who teaches, beside the role, and only an administrator", () => {
        // A teacher with the mark is not a thing the database allows; if a row ever said so, the list would not.
        state.marked = ["a-1", "t-1"];
        render(<PeoplePage />);
        const rita = screen.getAllByRole("row").find((row) => row.textContent?.includes("rita@skolan.se"))!;
        expect(within(rita).getByText("teaching.mark")).toBeInTheDocument();
        const karin = screen.getAllByRole("row").find((row) => row.textContent?.includes("karin@skolan.se"))!;
        expect(within(karin).queryByText("teaching.mark")).not.toBeInTheDocument();
      });

      it("says nothing in the list of an administrator who is not marked", () => {
        render(<PeoplePage />);
        expect(screen.queryByText("teaching.mark")).not.toBeInTheDocument();
      });
    });

    describe("the role history says the mark when it moved, and nothing for a row that never had one", () => {
      const row = (extra: Record<string, unknown>) => ({
        id: "c-1", fromRole: "SCHOOL_ADMIN", toRole: "SCHOOL_ADMIN", fromProfile: "REKTOR", toProfile: "REKTOR",
        fromHrRead: false, toHrRead: false, actorName: "Rita Nilsson", createdAt: "2026-11-16T08:00:00.000Z", ...extra,
      });
      const open = async () => {
        const user = userEvent.setup();
        render(<PeoplePage />);
        await user.click(screen.getByRole("button", { name: /Karin Ek/, expanded: false }));
        return await screen.findByRole("region", { name: "historyTitle" });
      };

      it("says 'teaches now' and 'no longer teaches' for a row that moved the mark, and not 'Rektor → Rektor'", async () => {
        state.roleChanges = [row({ id: "c-2", fromTeaches: false, toTeaches: true }), row({ id: "c-3", fromTeaches: true, toTeaches: false })];
        const history = await open();
        const items = within(history).getAllByRole("listitem");
        expect(items[0]).toHaveTextContent("teaches.historyOn");
        expect(items[0]).not.toHaveTextContent("historyChanged");
        expect(items[1]).toHaveTextContent("teaches.historyOff");
      });

      it("says both when the profile and the mark moved together", async () => {
        state.roleChanges = [row({ toProfile: "FULL", fromTeaches: false, toTeaches: true })];
        const items = within(await open()).getAllByRole("listitem");
        expect(items[0]).toHaveTextContent("historyChanged(profile.REKTOR|profile.FULL)");
        expect(items[0]).toHaveTextContent("teaches.historyOn");
      });

      it("writes no 'no longer teaches' for an older row or a creation, whose 'from' is null and 'to' is false", async () => {
        state.roleChanges = [
          row({ id: "c-4", fromTeaches: null, toTeaches: false, toProfile: "FULL" }),
          row({ id: "c-5", fromRole: null, fromProfile: null, fromHrRead: null, fromTeaches: null, toTeaches: false }),
          // A gateway that does not send the fields at all.
          row({ id: "c-6", toProfile: "FULL" }),
        ];
        const items = within(await open()).getAllByRole("listitem");
        for (const item of items) expect(item).not.toHaveTextContent("teaches.");
        expect(items[0]).toHaveTextContent("historyChanged(profile.REKTOR|profile.FULL)");
        expect(items[1]).toHaveTextContent("historyCreated(profile.REKTOR)");
      });
    });

    it("lists a person's role history in their open row, naming who changed it", async () => {
      state.roleChanges = [
        {
          id: "c1", fromRole: "TEACHER", toRole: "SCHOOL_ADMIN", fromProfile: null, toProfile: "EXPEDITION",
          fromHrRead: false, toHrRead: false, actorName: "Rita Nilsson", createdAt: "2026-10-25T08:00:00.000Z",
        },
      ];
      const user = userEvent.setup();
      render(<PeoplePage />);

      await user.click(screen.getByRole("button", { name: /Karin Ek/, expanded: false }));
      const history = await screen.findByRole("region", { name: "historyTitle" });
      expect(history).toHaveTextContent("historyChanged(TEACHER|profile.EXPEDITION)");
      expect(history).toHaveTextContent("historyBy(Rita Nilsson)");
    });
  });
});

/*
 * WHAT THE REGISTER LOADS BEFORE THE ARBETSTID DIALOG IS OPENED.
 *
 * The dialog and lib/teacher-work-rules behind it are a chunk of their own
 * (React.lazy in page.tsx) because the route sits at its 190KB budget, and
 * the summary every staff row draws lives in a module that imports nothing of
 * the form's. Neither is visible in the DOM — the dialog is mounted only when
 * the row action is clicked, lazy or not — and the split is about 1.6KB, too
 * little for the bundle gate to notice it undone. So this reads the source:
 * every module the page or the summary reaches through a static import
 * (`import type` and `export type` are erased and do not count, `import()`
 * is the lazy edge and is not followed) must be neither of the two.
 */
describe("a pupil placed in the following year", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.nextYear = true;
    createPerson.mockResolvedValue({ id: "s-new" });
  });
  afterEach(() => {
    state.nextYear = false;
  });

  it("offers that year's classes to a new pupil and says when they start and who sees it", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);
    await user.click(screen.getByRole("button", { name: "addPerson" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText("nextYearClass(2027/2028)")).toBeNull();
    await user.click(within(dialog).getByRole("combobox", { name: /^class/ }));
    await user.click(await screen.findByRole("option", { name: "7A (2027/2028)" }));
    expect(within(dialog).getByText("nextYearClass(2027/2028)")).toBeInTheDocument();
  });

  it("says the year beside a class the pupil has not started in, and not beside this year's", () => {
    people.push(person("st-27", "Nora", "Ny", "STUDENT", "g-27-7a"));
    try {
      render(<PeoplePage />);
      expect(within(screen.getByRole("row", { name: /Nora Ny/ })).getByText("7A (2027/2028)")).toBeInTheDocument();
      expect(within(screen.getByRole("row", { name: /Alma Berg/ })).getByText("7A")).toBeInTheDocument();
    } finally {
      people.pop();
    }
  });
});

describe("Massval: ticking pupils and acting on them", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.myProfile = undefined;
  });

  const status = () => screen.getByRole("status");

  it("gives a box to each pupil's row and to nobody else's", () => {
    render(<PeoplePage />);
    expect(screen.getByRole("checkbox", { name: "selectRow(Alma Berg)" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "selectRow(Nils Ek)" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "selectRow(Karin Ek)" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "selectRow(Rita Nilsson)" })).not.toBeInTheDocument();
  });

  it("ticks the pupils shown with the header box, and says so", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);
    await user.click(screen.getByRole("checkbox", { name: "selectAll(students|2)" }));
    expect(status()).toHaveTextContent("selected(students|2|2)");
    await user.type(searchBox(), "Alma");
    expect(status()).toHaveTextContent("selected(students|1|1)");
  });

  it("offers nothing to tick on the teachers' tab", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);
    await user.click(screen.getByRole("tab", { name: "TEACHER" }));
    expect(screen.getByRole("checkbox", { name: "selectAll(students|0)" })).toBeDisabled();
  });

  it("opens Redigera and Ta bort with the ticked pupils", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);
    await user.click(screen.getByRole("checkbox", { name: "selectRow(Nils Ek)" }));
    await user.click(screen.getByRole("button", { name: "delete" }));
    expect(await screen.findByRole("dialog", { name: "bulk-delete" })).toHaveTextContent("st-2");
  });

  it("gives a profile that does not write the register no boxes and no bar (Roller i skolan)", () => {
    state.myProfile = "SCHEMALAGGARE";
    render(<PeoplePage />);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    // The register still reads: the name is the first cell.
    expect(within(screen.getAllByRole("row")[1]!).getAllByRole("cell")[0]).toHaveTextContent(/\w+ \w+/);
  });

  it("marks the boxes and the bar with personal", async () => {
    const user = userEvent.setup();
    render(<PeoplePage />);
    const writes = (element: HTMLElement) => element.closest("[data-writes]")?.getAttribute("data-writes");
    const box = screen.getByRole("checkbox", { name: "selectRow(Alma Berg)" });
    expect(writes(box)).toBe("PERSONAL");
    await user.click(box);
    expect(writes(screen.getByRole("button", { name: "edit" }))).toBe("PERSONAL");
  });
});

describe("what the register loads before the Arbetstid dialog is opened", () => {
  const WEB = path.resolve(__dirname, "../../../../..");
  const PAGE = "app/[locale]/(app)/admin/people/page.tsx";
  const SUMMARY = "components/schedule/teacher-work-time-summary.tsx";
  const FORM = ["components/schedule/teacher-work-time-dialog.tsx", "lib/teacher-work-rules.ts"];

  // An import or a re-export with a `from`, or a bare side-effect import;
  // never `import(`, which has no space or quote after the keyword.
  const STATIC = /^\s*(?:import|export)\s+(type\s+)?(?:([^;"'`]*?)\s+from\s+)?["']([^"']+)["']/gm;

  const typeOnly = (typeKeyword: string | undefined, clause: string | undefined): boolean => {
    if (typeKeyword) return true;
    const names = /^\{([\s\S]*)\}$/.exec(clause?.trim() ?? "")?.[1].split(",").map((name) => name.trim()).filter(Boolean);
    return names !== undefined && names.length > 0 && names.every((name) => name.startsWith("type "));
  };

  const resolveFrom = (file: string, spec: string): string | null => {
    const base = spec.startsWith("@/")
      ? path.join(WEB, spec.slice(2))
      : spec.startsWith(".")
        ? path.resolve(path.dirname(file), spec)
        : null;
    if (base === null) return null; // a package, not this app's code
    const found = [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx"), base].find(
      (candidate) => /\.tsx?$/.test(candidate) && existsSync(candidate),
    );
    if (!found) throw new Error(`${path.relative(WEB, file)} imports ${spec}, which this walk cannot find`);
    return found;
  };

  const reachable = (entry: string): string[] => {
    const seen = new Set<string>();
    const queue = [path.join(WEB, entry)];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const [, typeKeyword, clause, spec] of readFileSync(file, "utf8").matchAll(STATIC)) {
        if (typeOnly(typeKeyword, clause)) continue;
        const target = resolveFrom(file, spec);
        if (target) queue.push(target);
      }
    }
    return [...seen].map((file) => path.relative(WEB, file));
  };

  it("reaches neither the dialog nor its rules from the page, through any static import", () => {
    const page = reachable(PAGE);
    // The walk is real: it gets to the summary and the rules' query hooks.
    expect(page).toContain(SUMMARY);
    expect(page).toContain("lib/work-rule-queries.ts");
    expect(page.filter((file) => FORM.includes(file))).toEqual([]);
  });

  it("reaches none of Massåtgärder's dialogs or calls from either list, only the boxes and the bar", () => {
    const BULK_LAZY = [
      "components/bulk/bulk-dialogs.tsx",
      "lib/bulk-api.ts",
      "app/[locale]/(app)/admin/people/students-bulk-dialogs.tsx",
      "app/[locale]/(app)/admin/groups/groups-bulk-dialogs.tsx",
    ];
    for (const entry of [PAGE, "app/[locale]/(app)/admin/groups/page.tsx"]) {
      const page = reachable(entry);
      expect(page).toContain("components/bulk/bulk-selection.tsx");
      expect(page).toContain("lib/bulk-selection.ts");
      expect(page.filter((file) => BULK_LAZY.includes(file))).toEqual([]);
    }
    // And the shared hooks file every admin route takes whole stays without them.
    expect(reachable("lib/queries.ts").filter((file) => BULK_LAZY.includes(file))).toEqual([]);
  });

  it("draws the summary from a module that imports nothing of the form's", () => {
    expect(reachable(SUMMARY).filter((file) => FORM.includes(file))).toEqual([]);
  });

  it("fetches the dialog only through React.lazy", () => {
    const source = readFileSync(path.join(WEB, PAGE), "utf8");
    expect(source).toMatch(/lazy\(\(\) =>\s*import\("@\/components\/schedule\/teacher-work-time-dialog"\)/);
    // Named once, in that import(): a second mention outside the comments
    // would be a second way in.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code.match(/teacher-work-time-dialog/g)).toHaveLength(1);
  });

  it("would see a static import of either, and not an erased one", () => {
    // The walk's own two edges, on a stand-in source: a value import is
    // followed, a type-only one is not.
    const lines = [
      'import { TeacherWorkTimeDialog } from "@/components/schedule/teacher-work-time-dialog";',
      'import type { WorkRuleBody } from "@/lib/teacher-work-rules";',
      'import { type WorkRuleBody as Body } from "@/lib/teacher-work-rules";',
      'export { workRuleBody } from "@/lib/teacher-work-rules";',
      'const Lazy = lazy(() => import("@/lib/teacher-work-rules"));',
    ];
    const followed = lines.map((line) =>
      [...line.matchAll(STATIC)].filter(([, typeKeyword, clause]) => !typeOnly(typeKeyword, clause)).map((m) => m[3]),
    );
    expect(followed).toEqual([
      ["@/components/schedule/teacher-work-time-dialog"],
      [],
      [],
      ["@/lib/teacher-work-rules"],
      [],
    ]);
  });
});
