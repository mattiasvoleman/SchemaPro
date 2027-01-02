"use client";

import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Link, useRouter } from "@/i18n/navigation";
import { ApiError } from "@/lib/api";
import {
  ChevronRight,
  Clock,
  ClipboardList,
  Link2,
  Mail,
  Pencil,
  Plus,
  Trash2,
  Unlink,
  Upload,
  UserCheck,
  UserMinus,
  UserPlus,
} from "lucide-react";
import { LazyCsvImportDialog } from "@/components/import/lazy-csv-import-dialog";
import { CsvExportButton } from "@/components/import/csv-export-button";
import { TeacherWorkTimeSummary } from "@/components/schedule/teacher-work-time-summary";
/*
 * The Arbetstid dialog, fetched when somebody opens it.
 *
 * It was imported statically while it held the lunch and the rest, and it
 * and lib/teacher-work-rules behind it were about 1.6KB gzipped of this
 * route's own JS, which sat at 188.8 of its 190KB. Lärarens dag gives it a
 * cap and a free-day wish; added to a static dialog they would have put the
 * route at the budget's edge, where the next app-wide chunk re-slice fails
 * CI. Lazy, with the cap and the wish in it, the route measured 187.0KB
 * (2026-10-17). It is mounted only when the row action is clicked, so
 * nothing lazy is reachable during SSR — the condition the cards below rely
 * on. The summary every staff row draws stays static, in a module of its own
 * that imports nothing of the form's: a module the page shares with a lazy
 * chunk stays whole on the page.
 */
const TeacherWorkTimeDialog = lazy(() =>
  import("@/components/schedule/teacher-work-time-dialog").then((module) => ({
    default: module.TeacherWorkTimeDialog,
  })),
);
/*
 * Fetched when a staff row is opened, not when the register loads.
 *
 * The two cards are 680 lines between them — a post editor and a behörighet
 * editor that carries the date picker, and lib/teacher-load behind it — and
 * they draw nothing until an admin expands one member of staff. Imported
 * statically they were the largest part of what took this route's own
 * initial JS from 181.7KB to 191.9KB gzipped, past the 190KB admin budget.
 * The same reasoning the timetable page applies to its room-optimisation
 * dialog; the working-time summary every staff row shows stays imported
 * normally.
 *
 * React's own lazy(), not next/dynamic: next/dynamic brings its loader
 * runtime (BailoutToCSR, PreloadChunks, loadable) into the route, measured
 * at 1.4KB gzipped — on this page the difference between 187.5KB and
 * 186.2KB own JS (2026-10-06). React is in every route already, so lazy()
 * costs nothing on top. Nothing lazy is reachable during SSR: every row
 * starts collapsed, so the first render never asks for either module — the
 * condition the timetable page relies on as well.
 */
const EmploymentCard = lazy(() =>
  import("@/components/staffing/employment-card").then((module) => ({
    default: module.EmploymentCard,
  })),
);
const QualificationsCard = lazy(() =>
  import("@/components/staffing/qualifications-card").then((module) => ({
    default: module.QualificationsCard,
  })),
);
/** Fas 2's third card, lazy for the same reason and on the same condition. */
const DutiesCard = lazy(() =>
  import("@/components/staffing/duties-card").then((module) => ({
    default: module.DutiesCard,
  })),
);
/*
 * Massåtgärder on the pupils' rows, fetched on the first click of Redigera or
 * Ta bort in the selection bar and mounted only while open, as the work-time
 * dialog above.
 */
// The mass invitation (Första veckan utan operatören): opened by one button, so it is loaded when it is pressed and not with the page.
const InviteAllDialog = lazy(() => import("./invite-all-dialog").then((module) => ({ default: module.InviteAllDialog })));
const StudentsBulkDialogs = lazy(() =>
  import("./students-bulk-dialogs").then((module) => ({ default: module.StudentsBulkDialogs })),
);
// One pupil's Ta bort, Avsluta and Börja igen: the same chunk, fetched on the first click.
const PupilDialog = lazy(() => import("./students-bulk-dialogs").then((module) => ({ default: module.PupilDialog })));
const LeftSchoolSelection = lazy(() =>
  import("@/components/people/left-school").then((module) => ({ default: module.LeftSchoolSelection })),
);
import type { BulkMode, PupilMode } from "./students-bulk-dialogs";
import { useBulkSelection } from "@/lib/bulk-selection";
import { BulkSelectionBar, SelectAllCheckbox, SelectRowCheckbox } from "@/components/bulk/bulk-selection";
import { studentsToCsv, teacherQualificationsToCsv, teachersToCsv } from "@/lib/csv-export";
import { profileDecides, profileWrites, type AdminProfile } from "@/lib/admin-areas";
import { teachesLike } from "@/lib/teaching-staff";
import { teachesErrorOf, useAdministrators } from "@/lib/admin-role-queries";
import { useProfile } from "@/components/profile-context";
// Roller i skolan's two parts of the page, each fetched when it is shown: the
// chooser when the dialog's person is an administrator, the history when a
// row is opened. The page already sits at its bundle budget.
const AdminRoleFields = lazy(() =>
  import("@/components/people/admin-role-fields").then((module) => ({ default: module.AdminRoleFields })),
);
const RoleHistory = lazy(() =>
  import("@/components/people/role-history").then((module) => ({ default: module.RoleHistory })),
);
// Kommande ändringar (E3a): a pupil's waiting class change and end, on an opened row only.
const PupilChanges = lazy(() => import("@/components/people/pupil-changes").then((module) => ({ default: module.PupilChanges })));
// Skyddad identitet: the mark, read and set on an opened row only.
const ProtectedIdentity = lazy(() =>
  import("@/components/people/protected-identity").then((module) => ({ default: module.ProtectedIdentity })),
);
import {
  useCrudMutations,
  useAcademicYears,
  useGroupMemberships,
  useGroups,
  useGuardianLinkActions,
  useInvitationChannel,
  useInvitations,
  usePeople,
  useRequirements,
  useSubjects,
  useStudentGuardians,
} from "@/lib/queries";
import { useTeacherWorkRules } from "@/lib/work-rule-queries";
import {
  useStaffingPolicy,
  useTeacherEmploymentActions,
  useTeacherEmployments,
  useTeacherQualifications,
} from "@/lib/staffing-queries";
import {
  employmentDraftToBody,
  employmentToDraft,
  validateEmploymentDraft,
  type EmploymentProblem,
} from "@/lib/staffing-forms";
import type {
  Person,
  StaffingPolicy,
  StudentGroup,
  Subject,
  TeacherEmployment,
  TeacherQualification,
  TeacherWorkRule,
  UserRole,
} from "@/lib/types";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { usePupilChanges, usePupilChangeWrites } from "@/lib/pupil-change-queries";
import { dayIsOutside, RemovedPlans, removedByClassChange, todayInSweden, tomorrow, WhenChoice, type When } from "@/components/people/planned-change-notes";
import { formatDay } from "@/lib/staffing-day";
import { Input } from "@/components/ui/input";
import { filterByQuery } from "@/lib/search";
import { groupLabel, homeClassOptions, laterYearIds, nextYearOf } from "@/lib/year-scope";
import {
  taughtGroupsOf,
  teachingGroupsOf,
  type TaughtGroup,
} from "@/lib/group-sections";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FilterBar } from "@/components/ui/filter-bar";
import { FormField } from "@/components/ui/form-field";
import { LoadError } from "@/components/ui/load-error";
import { Notice } from "@/components/ui/notice";
import { RowActions, type RowAction } from "@/components/ui/row-actions";
import { SearchField } from "@/components/ui/search-field";
import { Skeleton } from "@/components/ui/skeleton";
import { TableCard } from "@/components/ui/table-card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiErrorText } from "@/lib/api-error-text";

const ROLES: UserRole[] = ["STUDENT", "TEACHER", "SCHOOL_ADMIN", "GUARDIAN"];
const NO_GROUP = "__none__";
/** The register's columns; the detail row spans them all. */
const COLUMNS = 7;
/**
 * A row shows at most four icons; the Åtgärder column is w-40 to hold them.
 * Only an active pupil's row has five (edit, guardians, invitation, Avsluta,
 * delete): there Avsluta and delete are behind "Fler åtgärder".
 */
const PEOPLE_INLINE_ACTIONS = 4;

/**
 * Who a working-time rule can belong to.
 *
 * STAFF, not TEACHER alone. An administrator who teaches (the mark
 * Users.teaches, which this page sets) carries SCHOOL_ADMIN in this schema and
 * the timplan names her as freely as anybody else, so she has a last lesson for
 * a night to follow and a day for a lunch to sit in — and the gateway's
 * assertIsStaff admits her for exactly that reason. Offering the rule to
 * TEACHER only would leave her the one member of staff who cannot be given one,
 * through the UI, over a rule the API and the database both accept. The rule is
 * offered to every administrator, marked or not: a rektor may be named on a
 * lesson before she is marked, and the mark is a separate decision.
 *
 * A pupil and a guardian teach nothing, so there is no rule to write and no
 * button to draw.
 */
const MAY_HAVE_WORK_TIME: UserRole[] = ["TEACHER", "SCHOOL_ADMIN"];

/** Only a pupil or a guardian may be added with no address (Personer utan e-postadress): a teacher or an administrator is invited. */
const mayHaveNoAddress = (role: UserRole): boolean => role === "STUDENT" || role === "GUARDIAN";

interface PersonForm {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  role: UserRole;
  studentGroupId: string;
  /**
   * The quick half of a teacher's post — tjänst and signatur — for the active
   * läsår. Strings, like every number in a dialog: "" means "say nothing about
   * the post", which leaves a stored one untouched and writes none for a new
   * teacher. The full post (nedsättning, avtal, eget riktmärke) is edited on
   * the Anställning card in the row below.
   */
  employmentPercent: string;
  signature: string;
  /** An administrator's profile and HR-läs (Roller i skolan); read only when role is SCHOOL_ADMIN. */
  adminProfile: AdminProfile;
  hrRead: boolean;
  /** Whether the chooser changed them in this dialog: only then are a known administrator's sent. */
  profileTouched: boolean;
  /**
   * An administrator who also teaches (Users.teaches). Sent only when the dialog changed it, and in a call of its
   * own after the post is written: the database refuses the mark on a person with no tjänst (409 TEACHES_NEEDS_A_POST).
   */
  teaches: boolean;
  teachesTouched: boolean;
  /** The day a pupil is of age (PupilAdultDates), "" for none: sent only when the dialog changed it, on a pupil already in the register. */
  adultFrom: string;
  /** Whether a pupil's change of class is made now or on a day, and that day (E3a). */
  classWhen: When;
  classFrom: string;
}

const EMPTY_FORM: PersonForm = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  role: "STUDENT",
  studentGroupId: NO_GROUP,
  employmentPercent: "",
  signature: "",
  // What an administrator is when nobody chooses: as every one was before profiles.
  adminProfile: "FULL",
  hrRead: false,
  profileTouched: false,
  teaches: false,
  teachesTouched: false,
  adultFrom: "",
  classWhen: "now",
  classFrom: "",
};

/**
 * What the two staffing cards on a staff row need, gathered once by the page.
 * Null while the school has no läsår: a post is per year, so there is nothing
 * to write it into.
 */
interface StaffingContext {
  academicYearId: string;
  academicYearName: string;
  /** The läsår's groups, for an uppdrag's mentorskap class. */
  groups: { id: string; name: string }[];
  employment: TeacherEmployment | null;
  qualifications: TeacherQualification[] | undefined;
  policy: StaffingPolicy | null | undefined;
  subjects: Subject[];
  /** Behörigheter and uppdrag are planering's (Roller i skolan): shown, not changed, without it. */
  readOnly: boolean;
}

/**
 * What is only worth seeing for one person at a time.
 *
 * A student's teaching groups and a teacher's assignments are both answers to
 * the same question from opposite sides, and neither belongs in a column: a
 * student can be in half a dozen groups, which would either be truncated into
 * uselessness or turn every row into three. Behind a click they can be shown
 * in full.
 */
function PersonDetail({
  person,
  homeClass,
  teachingGroups,
  taught,
  workRule,
  staffing,
  subjectName,
  t,
}: {
  person: Person;
  homeClass: string;
  teachingGroups: StudentGroup[];
  taught: TaughtGroup[];
  /** Their stored working time, or undefined when they have none. */
  workRule: TeacherWorkRule | undefined;
  /** The post and behörigheter, for a member of staff with a läsår to hold them. */
  staffing: StaffingContext | null;
  subjectName: (id: string) => string;
  t: (key: string, values?: Record<string, string | number>) => string;
}) {
  if (person.role !== "STUDENT") {
    return (
      <div className="space-y-3">
        {/* A teacher, and an administrator who teaches (Users.teaches): both stand on posts and in groups. */}
        {teachesLike(person) ? (
          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t("teachesLabel")}
            </p>
            {taught.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("teachesNothing")}</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {taught.map((entry) => (
                  <Badge
                    key={`${entry.group.id}-${entry.subjectId}`}
                    variant="outline"
                    className="font-normal"
                  >
                    {entry.group.name} · {subjectName(entry.subjectId)}
                    {entry.isCoTeacher ? ` (${t("asCoTeacher")})` : ""}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("noGroupInfo")}</p>
        )}
        {/*
          Here rather than in a column of its own, for the reason the raster page
          gives about its lesson-before flag: an eighth column would be blank on
          every student and guardian row, and it would cost width the e-post and
          the invitation state need more. The person's own row is already where
          this app answers questions that are about one member of staff.
        */}
        {MAY_HAVE_WORK_TIME.includes(person.role) ? (
          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t("workTimeLabel")}
            </p>
            <TeacherWorkTimeSummary rule={workRule} />
          </div>
        ) : null}
        {/*
          The same cards the staffing drawer shows, because they are about
          the same person and the same rows: an admin adding a new teacher in
          August fills the post here without leaving the register, and the
          matrix reads it the next time it is opened. Staff roles, as for the
          working time — the gateway admits a SCHOOL_ADMIN's post for the same
          undervisande rektor.
        */}
        {MAY_HAVE_WORK_TIME.includes(person.role) && staffing ? (
          <section aria-labelledby={`person-staffing-${person.id}`} className="space-y-3">
            {/*
              The year the cards write into, said once above them: the post
              and the uppdrag are per läsår, and the page has no year picker
              of its own — the register is the school's people, not a year's.
              Also the h2 the cards' own h3 headings sit under.
            */}
            <h2 id={`person-staffing-${person.id}`} className="text-base font-semibold">
              {t("staffingYear", { year: staffing.academicYearName })}
            </h2>
            <div className="grid gap-3 lg:grid-cols-2">
              <Suspense fallback={<Skeleton className="h-32 w-full" />}>
                <EmploymentCard
                  teacher={person}
                  academicYearId={staffing.academicYearId}
                  academicYearName={staffing.academicYearName}
                  employment={staffing.employment}
                  policy={staffing.policy}
                />
              </Suspense>
              <Suspense fallback={<Skeleton className="h-32 w-full" />}>
                <QualificationsCard
                  teacher={person}
                  qualifications={staffing.qualifications}
                  subjects={staffing.subjects}
                  readOnly={staffing.readOnly}
                />
              </Suspense>
              <Suspense fallback={<Skeleton className="h-32 w-full" />}>
                <DutiesCard
                  teacher={person}
                  academicYearId={staffing.academicYearId}
                  academicYearName={staffing.academicYearName}
                  subjects={staffing.subjects}
                  groups={staffing.groups}
                  readOnly={staffing.readOnly}
                />
              </Suspense>
            </div>
          </section>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {t("homeClassLabel")}
        </p>
        <p className="text-sm">{homeClass}</p>
      </div>
      <div className="space-y-1.5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {t("teachingGroupsLabel")}
        </p>
        {teachingGroups.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noTeachingGroups")}</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {teachingGroups.map((group) => (
              <Badge key={group.id} variant="outline" className="font-normal">
                {group.name}
              </Badge>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function PeoplePage() {
  const t = useTranslations("people");
  const locale = useLocale();
  const changes = usePupilChangeWrites();
  const tWorkTime = useTranslations("teacherWorkTime");
  const tStaffing = useTranslations("staffing");
  const tCommon = useTranslations("common");
  const tChanges = useTranslations("pupilChanges");
  const tRoles = useTranslations("roles");
  const tAreas = useTranslations("adminAreas");
  const tCsvImport = useTranslations("csvImport");
  const { data: people, isLoading, isError } = usePeople();
  /*
   * Roller i skolan: who may change roles, profiles and HR-läs (rektor and a
   * full administrator, who also write the posts), and every administrator's
   * profile for the role chooser. A profile not read with the session (a
   * fixture) reads as full, as every administrator was before profiles.
   */
  const router = useRouter();
  const me = useProfile().profile;
  const myProfile = me?.adminProfile === undefined ? "FULL" : me.adminProfile;
  const decides = profileDecides(myProfile);
  // The page is every administrator's (Roller i skolan): the register is
  // personal's to change, the arbetstid, behörigheter and uppdrag beside it
  // planering's, and each control is offered to the profile that writes it.
  const writesPeople = profileWrites(myProfile, "PERSONAL");
  const writesPlanning = profileWrites(myProfile, "PLANERING");
  const administratorsQuery = useAdministrators();
  const administrators = administratorsQuery.data;
  const groupsQuery = useGroups();
  const groups = groupsQuery.data;
  const membershipsQuery = useGroupMemberships();
  const memberships = membershipsQuery.data;
  const subjectsQuery = useSubjects();
  const subjects = subjectsQuery.data;
  const yearsQuery = useAcademicYears();
  const years = yearsQuery.data;
  const activeYear = years?.find((year) => year.isActive) ?? years?.[0] ?? null;
  // The year the import writes into, for the exports: the active one, never
  // the fallback above, which a file could not be read back into.
  const exportYearId = years?.find((year) => year.isActive)?.id ?? null;
  const activeYearId = activeYear?.id ?? null;
  // Kommande ändringar: a class of another läsår than the active one is not moved into.
  const classesThisYear = useMemo(
    () => (groups && exportYearId ? new Set(groups.filter((group) => group.academicYearId === exportYearId).map((group) => group.id)) : null),
    [groups, exportYearId],
  );
  const requirementsQuery = useRequirements(activeYearId);
  const requirements = requirementsQuery.data;
  /**
   * The staff's posts for the active year, their behörigheter and the policy
   * that turns a post into a target — read once for the whole list, like the
   * working-time rules, and looked up per row.
   */
  const employmentsQuery = useTeacherEmployments(activeYearId);
  const employments = employmentsQuery.data;
  const qualificationsQuery = useTeacherQualifications();
  const qualifications = qualificationsQuery.data;
  const policyQuery = useStaffingPolicy();
  const policy = policyQuery.data;
  const employmentActions = useTeacherEmploymentActions();
  const employmentOf = (userId: string) =>
    employments?.find((row) => row.userId === userId) ?? null;
  const staffingFor = (person: Person): StaffingContext | null =>
    activeYear
      ? {
          academicYearId: activeYear.id,
          academicYearName: activeYear.name,
          groups: (groups ?? []).filter((group) => group.academicYearId === activeYear.id),
          employment: employmentOf(person.id),
          qualifications: qualifications?.filter((row) => row.userId === person.id),
          policy,
          subjects: subjects ?? [],
          readOnly: !writesPlanning,
        }
      : null;
  /**
   * The staff's working-time rules, read once for the whole list.
   *
   * At most one row per person and no row for most of them, so this is a lookup
   * by userId rather than an index — see useTeacherWorkRules.
   */
  const workRulesQuery = useTeacherWorkRules();
  const workRules = workRulesQuery.data;
  /*
   * The register itself is usePeople; everything a row says beyond the name
   * — the class, the groups, what a teacher teaches, the post, the working
   * time — comes from reads of its own. When one of those fails the row
   * would read "—" or "nothing" as if that were the answer, so the page says
   * once, above the table, that some of it could not be read.
   */
  const detailsFailed = [
    groupsQuery,
    membershipsQuery,
    subjectsQuery,
    yearsQuery,
    requirementsQuery,
    employmentsQuery,
    qualificationsQuery,
    // The policy turns a post into the target the Anställning card shows.
    policyQuery,
    workRulesQuery,
    // An administrator's profile and HR-läs, for the role chooser.
    administratorsQuery,
  ].some((query) => query.isError);
  const workRuleOf = (teacherId: string) =>
    workRules?.find((rule) => rule.userId === teacherId);
  const [workTimeFor, setWorkTimeFor] = useState<Person | null>(null);
  const [guardiansFor, setGuardiansFor] = useState<Person | null>(null);
  // ?guardians=<pupil id> opens that pupil's guardians, once: the link the
  // SS12000 diff review gives for a guardian the register no longer names
  // (a sync never unlinks one; the admin does it here). Read after mount, as
  // the staffing page reads ?year=, not with useSearchParams.
  const [linkedPupilId, setLinkedPupilId] = useState<string | null>(null);
  useEffect(() => setLinkedPupilId(new URLSearchParams(window.location.search).get("guardians")), []);
  useEffect(() => {
    if (!linkedPupilId || !people) return;
    const pupil = people.find((person) => person.id === linkedPupilId && person.role === "STUDENT");
    if (pupil) setGuardiansFor(pupil);
    setLinkedPupilId(null);
  }, [linkedPupilId, people]);
  // ?workRule=<work rule id> opens that teacher's Arbetstid with the day's cap in focus, once: the link Generera's card of what to change
  // gives for a cap that would let a refused week be laid (Åtgärdsförslag vid vägran). Read after mount, as ?guardians= is. The id is
  // looked up in the rules THIS school has (a row another school's administrator cannot read is not in the list), and an id that is
  // none of them, or whose teacher is not on this list, opens nothing and says nothing.
  const [linkedRuleId, setLinkedRuleId] = useState<string | null>(null);
  const [focusCap, setFocusCap] = useState(false);
  // Read only by a profile that is offered Arbetstid on the row (writesPlanning): the link is not another way in for a läsare or an expedition.
  useEffect(
    () => setLinkedRuleId(writesPlanning ? new URLSearchParams(window.location.search).get("workRule") : null),
    [writesPlanning],
  );
  useEffect(() => {
    if (!linkedRuleId || !people || !workRules) return;
    const owner = workRules.find((rule) => rule.id === linkedRuleId)?.userId;
    const teacher = people.find((person) => person.id === owner);
    // The row's own condition (MAY_HAVE_WORK_TIME): a rule that outlived its teacher's role is not opened.
    if (teacher && MAY_HAVE_WORK_TIME.includes(teacher.role)) {
      setFocusCap(true);
      setWorkTimeFor(teacher);
    }
    setLinkedRuleId(null);
    // Read once, in the address as well: left in it, the link would open the dialog again at every reload and at every step back to this entry.
    const rest = new URLSearchParams(window.location.search);
    rest.delete("workRule");
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${String(rest) ? `?${rest}` : ""}${window.location.hash}`);
  }, [linkedRuleId, people, workRules]);
  const guardiansQuery = useStudentGuardians(guardiansFor?.id ?? null);
  const studentGuardians = guardiansQuery.data;
  const guardianLinks = useGuardianLinkActions();
  const [newGuardianId, setNewGuardianId] = useState("");
  /** The guardian link a click asked to remove, held until the admin confirms it. */
  const [unlinking, setUnlinking] = useState<{ id: string; name: string } | null>(null);
  /** A change of role away from guardian that the gateway holds until the links to this many children may go. */
  const [linksInTheWay, setLinksInTheWay] = useState<number | null>(null);
  /** The save after the yes is on its way: the person, and whatever the same save writes after them. */
  const [removingLinks, setRemovingLinks] = useState(false);
  /** The person the edit dialog stands open on, for an answer that comes after it was left. */
  const openPerson = useRef<string | null>(null);
  const mutations = useCrudMutations<{
    firstName: string;
    lastName: string;
    /** null for a pupil or a guardian added with no address (Personer utan e-postadress). */
    email?: string | null;
    phone?: string | null;
    role?: UserRole;
    studentGroupId?: string | null;
    isActive?: boolean;
    adminProfile?: AdminProfile;
    hrRead?: boolean;
    /** The mark as an administrator who teaches; its own call, after the post (see submit). */
    teaches?: boolean;
    /** The day of age (K6b), or null to take it away: sent only when the dialog changed it. */
    adultFrom?: string | null;
    /** Opt-in only; see the toggle in the create dialog. */
    sendInvitation?: boolean;
    /** Said with a role change away from guardian, once the dialog has asked. */
    removeGuardianLinks?: boolean;
  }>(
    "/api/v1/users",
    // A pupil moved to another class leaves the old class's halves
    // (Halvklasser), which the database does as the class is written: the
    // memberships and the rosters drawn from them are stale with the people.
    // And a class changed by hand removes a waiting class change (the database does it).
    [["people"], ["groupMemberships"], ["groupMembers"], ["lessonRoster"], ["pupilChanges"], ["studentGuardians"]],
  );

  const [filter, setFilter] = useState<"ALL" | UserRole>("ALL");
  const [search, setSearch] = useState("");
  /** Which person's detail row is open; one at a time keeps the table readable. */
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // ?person=<id> is Sök's link: the list is narrowed to that person by name and their row opened, once. Read after mount, as ?guardians= is.
  const [linkedPersonId, setLinkedPersonId] = useState<string | null>(null);
  useEffect(() => setLinkedPersonId(new URLSearchParams(window.location.search).get("person")), []);
  useEffect(() => {
    if (!linkedPersonId || !people) return;
    const found = people.find((person) => person.id === linkedPersonId);
    if (found) {
      setSearch(`${found.firstName} ${found.lastName}`);
      setExpandedId(found.id);
    }
    setLinkedPersonId(null);
  }, [linkedPersonId, people]);

  const subjectName = (id: string) =>
    subjects?.find((subject) => subject.id === id)?.name ?? "—";

  /**
   * Class name for export: blank rather than an em dash when there is none, and for a class of a later läsår. The file names no
   * year and is read back into the active one, where next year's 7A would be this year's.
   */
  const exportClassName = (id: string | null) => {
    const group = id ? groups?.find((candidate) => candidate.id === id) : undefined;
    return group && !laterYearIds(years, activeYearId).has(group.academicYearId) ? group.name : "";
  };

  /**
   * A file of people without those the school has marked as having a
   * protected identity (skyddad identitet), built at the click: the marks
   * are read then, from a module the page loads only for an export. A read
   * that fails downloads nothing, rather than a file with them in it.
   */
  const unmarked =
    (about: UserRole | ((person: Person) => boolean), build: (kept: Person[]) => string | null | Promise<string | null>) => () =>
      import("@/lib/protected-people")
        .then(({ withoutMarked }) => withoutMarked(people ?? [], about, build))
        .catch(() => {
          toast.error(tCommon("error"));
          return null;
        });

  // A class of a later läsår is said with its year: next year's 7A is not this year's.
  const groupName = (id: string | null) => {
    const group = id ? groups?.find((candidate) => candidate.id === id) : undefined;
    if (!group) return "—";
    return laterYearIds(years, activeYearId).has(group.academicYearId) ? groupLabel(group, years, activeYearId) : group.name;
  };
  const [dialogOpen, setDialogOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<Person | null>(null);
  const [deleting, setDeleting] = useState<Person | null>(null);
  /** The pupil whose Ta bort, Avsluta or Börja igen is open. */
  const [pupil, setPupil] = useState<{ mode: PupilMode; person: Person } | null>(null);
  /**
   * The home classes the form offers: the active year's classes, plus the
   * class the pupil is in now when that is elsewhere, named with its year.
   * Every year's groups would list each name twice between a rollover and
   * its activation — next year's 8A beside this year's — and a click on the
   * wrong one puts the pupil in the wrong cohort (lib/year-scope.ts).
   */
  const homeClasses = useMemo(
    () => homeClassOptions(groups, years, activeYearId, editing?.studentGroupId ?? null),
    [groups, years, activeYearId, editing],
  );
  const [form, setForm] = useState<PersonForm>(EMPTY_FORM);
  // A class of the following year is a start date to come: the form says it, and who sees the class before then.
  const followingYear = nextYearOf(years, activeYearId);
  const chosenNextYear = groups?.find((group) => group.id === form.studentGroupId)?.academicYearId === followingYear?.id ? followingYear : undefined;
  const [sendInvitation, setSendInvitation] = useState(false);
  const invitations = useInvitations();

  const filtered = useMemo(() => {
    if (!people) return [];
    const byRole =
      filter === "ALL" ? people : people.filter((person) => person.role === filter);
    // Name, email and class: the three things an admin actually has to hand
    // when they are looking for somebody.
    return filterByQuery(byRole, search, (person) => [
      person.firstName,
      person.lastName,
      person.email ?? "",
      groupName(person.studentGroupId),
    ]);
  }, [people, filter, search, groups]);

  /*
   * Massval over the pupils the search and the tab show (lib/bulk-selection.ts):
   * the bulk routes are the pupils' (src/users/users.service.ts), so only a
   * pupil's row has a box, and "Markera alla" ticks the pupils shown.
   */
  const shownStudents = useMemo(
    () => filtered.filter((person) => person.role === "STUDENT").map((person) => person.id),
    [filtered],
  );
  const selection = useBulkSelection(shownStudents);
  const [bulkMode, setBulkMode] = useState<BulkMode | null>(null);
  /** The register's columns: a box first for a profile that writes it. */
  const columns = COLUMNS + (writesPeople ? 1 : 0);

  /**
   * Active people who have never been contacted — what "invite all" targets.
   *
   * Derived from the FILTERED list on purpose: with a role tab or a search
   * active, the button invites exactly the people on screen, which is how an
   * admin invites one class at a time. The count in its label is what makes
   * that honest, so it must keep coming from the same list.
   */
  const uninvited = useMemo(
    () => filtered.filter((person) => person.invitedAt === null && person.isActive && person.email !== null),
    [filtered],
  );
  /** Active people with no address on screen: nobody to send an invitation to (Personer utan e-postadress). */
  const withoutAddress = useMemo(
    () => filtered.filter((person) => person.email === null && person.isActive).length,
    [filtered],
  );

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    // Off every time the dialog opens: an invitation is a decision, never a
    // setting that quietly carries over from the last person added.
    setSendInvitation(false);
    setDialogOpen(true);
  };

  const openEdit = (person: Person) => {
    setEditing(person);
    // An invitation is a decision, as when adding: off every time the dialog opens.
    setSendInvitation(false);
    const post = employmentOf(person.id);
    setForm({
      firstName: person.firstName,
      lastName: person.lastName,
      email: person.email ?? "",
      phone: person.phone ?? "",
      role: person.role,
      studentGroupId: person.studentGroupId ?? NO_GROUP,
      employmentPercent: post && post.employmentPercent !== null ? String(post.employmentPercent) : "",
      signature: post?.signature ?? "",
      adminProfile: administrators?.get(person.id)?.adminProfile ?? "FULL",
      hrRead: administrators?.get(person.id)?.hrRead ?? false,
      profileTouched: false,
      teaches: administrators?.get(person.id)?.teaches === true,
      teachesTouched: false,
      adultFrom: person.adultFrom ?? "",
      classWhen: "now",
      classFrom: "",
    });
    setDialogOpen(true);
  };

  /** Whether the dialog shows the two post fields: a member of staff, and a year to write into. */
  // A post is rektor's or a full administrator's to write (Roller i skolan).
  const showsPost = MAY_HAVE_WORK_TIME.includes(form.role) && activeYearId !== null && decides;
  // The address the save would leave is empty and the role must have one, or the person had one and the field was cleared (the gateway does not remove an address).
  const needsAddress = form.email.trim() === "" && (!mayHaveNoAddress(form.role) || (editing !== null && editing.email !== null));

  /**
   * The post the dialog would write: the stored row with the two fields
   * replaced, or a fresh one from them. Built on the stored draft so a
   * nedsättning or an own riktmärke set on the card survives a name change
   * here — PUT replaces the row whole.
   */
  const postDraft = () => ({
    ...employmentToDraft(editing ? employmentOf(editing.id) : null),
    employmentPercent: form.employmentPercent,
    signature: form.signature,
  });
  const postProblem: EmploymentProblem | null =
    showsPost && form.employmentPercent.trim() !== "" ? validateEmploymentDraft(postDraft()) : null;
  const postProblemText = (p: EmploymentProblem) => {
    const { reason, ...values } = p;
    return tStaffing(`problem_${reason}`, values as Record<string, number>);
  };

  /*
   * An administrator's stored profile, while the dialog edits one: null until
   * GET /users/administrators has answered (or when it failed), and then the
   * chooser is locked and the save sends no profile — a default would quietly
   * make the person full or take their HR-läs.
   */
  const storedProfile =
    editing?.role === "SCHOOL_ADMIN" ? (administrators?.get(editing.id) ?? null) : null;
  const profileUnknown = editing?.role === "SCHOOL_ADMIN" && storedProfile === null;
  const shownProfile =
    storedProfile && !form.profileTouched
      ? storedProfile
      : { adminProfile: form.adminProfile, hrRead: form.hrRead };
  // Sent when somebody becomes an administrator, or when the chooser changed a known one.
  const sendsProfile =
    decides &&
    form.role === "SCHOOL_ADMIN" &&
    (editing?.role !== "SCHOOL_ADMIN" || (form.profileTouched && !profileUnknown));
  /*
   * The mark as an administrator who teaches. What is shown is the stored one until the switch is touched. It is
   * for an administrator whose profile is not the läsare's (who changes nothing, and so teaches nothing: the
   * database refuses it and zeroes it), it is sent only when it differs from the stored one and only by somebody who
   * decides, and never for a person whose stored profile is not known (the switch is locked then).
   */
  const storedTeaches = storedProfile?.teaches === true;
  const shownTeaches = form.teachesTouched ? form.teaches : storedTeaches;
  const mayTeach = form.role === "SCHOOL_ADMIN" && shownProfile.adminProfile !== "LASARE";
  const sendsTeaches = decides && mayTeach && !profileUnknown && form.teachesTouched && shownTeaches !== storedTeaches;
  // The day of age is a pupil's already in the register, and is sent only when it differs from the stored one.
  const sendsAdultFrom = editing !== null && form.role === "STUDENT" && form.adultFrom !== (editing.adultFrom ?? "");
  // A day set today or in the past makes the pupil of age at once: said before it is saved (the rule is Stockholm's day).
  const setsPastAdultDay =
    sendsAdultFrom && form.adultFrom !== "" && form.adultFrom <= new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });

  // A class from a day (E3a, E3b), asked where the chosen one is of the active läsår: a move from another of its classes for a
  // pupil at school, or a first day for a pupil who is new or in no class.
  const yearOfClass = (id: string | null) => groups?.find((group) => group.id === id)?.academicYearId;
  const atSchool = editing !== null && editing.role === "STUDENT" && editing.isActive;
  const startsFromNoClass = editing === null || (atSchool && editing.studentGroupId === null);
  const movesBetweenClasses =
    atSchool &&
    editing.studentGroupId !== null &&
    form.studentGroupId !== editing.studentGroupId &&
    yearOfClass(editing.studentGroupId) === activeYearId;
  const classCanWait =
    form.role === "STUDENT" &&
    activeYearId !== null &&
    yearOfClass(form.studentGroupId) === activeYearId &&
    (startsFromNoClass || movesBetweenClasses);
  const changeKind = startsFromNoClass ? "START" : "MOVE";
  const plansChange = classCanWait && form.classWhen === "date" && form.classFrom !== "";
  // With Ett datum chosen nothing is saved without a day: an empty field never stands for now.
  const dayMissing = classCanWait && form.classWhen === "date" && form.classFrom === "";
  // Said before anything is made: the gateway's refusal of a typed day would come after a new pupil is saved.
  const dayOutside = plansChange && dayIsOutside(form.classFrom, activeYear?.endDate.slice(0, 10));
  // What the pupil has waiting, and what this save takes away of it (the database does the taking).
  const waitingQuery = usePupilChanges(editing?.id ?? "", editing?.role === "STUDENT");
  const waitingChanges = waitingQuery.data ?? [];
  const removedPlans =
    editing?.role !== "STUDENT"
      ? []
      : form.role !== "STUDENT"
        ? waitingChanges
        : classCanWait && form.classWhen === "date"
          ? waitingChanges.filter((change) => change.kind !== "END")
          : removedByClassChange(waitingChanges, {
              from: editing.studentGroupId,
              to: form.studentGroupId === NO_GROUP ? null : form.studentGroupId,
              groups: groups ?? [],
              activeYearId,
              today: new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" }),
            });
  const plansUnknown =
    waitingQuery.isError &&
    !waitingQuery.data &&
    (form.role !== "STUDENT" || form.studentGroupId !== (editing?.studentGroupId ?? NO_GROUP));

  useEffect(() => {
    openPerson.current = dialogOpen ? (editing?.id ?? null) : null;
  }, [dialogOpen, editing]);

  const submit = async (removeGuardianLinks = false) => {
    const body = {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      phone: form.phone.trim() || null,
      role: form.role,
      // A change that waits for its day leaves the class as it is until then.
      studentGroupId: plansChange
        ? (editing?.studentGroupId ?? null)
        : form.role === "STUDENT" && form.studentGroupId !== NO_GROUP
          ? form.studentGroupId
          : null,
      // The profile and HR-läs travel only from somebody who may change them,
      // and only when they are chosen (sendsProfile above).
      ...(sendsProfile ? { adminProfile: shownProfile.adminProfile, hrRead: shownProfile.hrRead } : {}),
      ...(sendsAdultFrom ? { adultFrom: form.adultFrom || null } : {}),
    };
    // The one green message of a save. With a mark to send it waits for the mark's answer, so that a refused mark is
    // one message ("saved, but the mark was refused: why") and not a green "Uppdaterad" followed by a red error.
    let saved: string | null = null;
    const said = (message: string) => {
      if (sendsTeaches) saved = message;
      else toast.success(message);
    };
    // An invitation goes to an address: with none there is nothing to send (Personer utan e-postadress).
    const address = form.email.trim();
    const invite = sendInvitation && address !== "";
    // A person just created is the one being edited from here on, so that a second save does not create them again.
    const stayOn = (id: string) =>
      setEditing({
        id,
        role: form.role,
        firstName: body.firstName,
        lastName: body.lastName,
        email: address || null,
        phone: body.phone,
        isActive: true,
        // Made and invited is both or neither in the gateway: a second save does not invite them again.
        invitedAt: invite ? new Date().toISOString() : null,
        studentGroupId: body.studentGroupId,
      });
    const planTheChange = async (studentId: string) => {
      await changes.plan.mutateAsync({ studentId, kind: changeKind, date: form.classFrom, studentGroupId: form.studentGroupId });
      toast.success(t(changeKind === "START" ? "startPlanned" : "classPlanned", { date: formatDay(form.classFrom, locale) }));
    };
    try {
      let userId = editing?.id ?? null;
      // The plan first where the pupil is there already: a day or a class it refuses leaves everything unsaved.
      if (plansChange && editing) await planTheChange(editing.id);
      if (editing) {
        // Only what was changed in the dialog is sent: a field left as it was when the dialog opened must not undo what
        // somebody else has written since (a class move above all: it takes the halves with it).
        const opened: Partial<Record<keyof typeof body, unknown>> = {
          firstName: editing.firstName,
          lastName: editing.lastName,
          phone: editing.phone ?? null,
          role: editing.role,
          studentGroupId: editing.studentGroupId ?? null,
        };
        const changed = Object.fromEntries(
          Object.entries(body).filter(([key, value]) => !(key in opened) || opened[key as keyof typeof body] !== value),
        );
        // An address given to a person who has none, or corrected on one who was never invited (the gateway refuses it for an
        // invited person, whose login has the address it has); the dialog leaves the field alone for those.
        const addressChanged = address !== "" && address !== (editing.email ?? "");
        await mutations.update.mutateAsync({
          id: editing.id,
          ...changed,
          ...(addressChanged ? { email: address } : {}),
          ...(removeGuardianLinks ? { removeGuardianLinks: true } : {}),
        });
        if (invite && editing.invitedAt === null) {
          await invitations.inviteOne.mutateAsync(editing.id);
          said(t("addressGivenAndInvited"));
        } else {
          said(tCommon("updated"));
        }
      } else {
        const created = (await mutations.create.mutateAsync({
          ...body,
          email: address === "" ? null : address,
          sendInvitation: invite,
        })) as { id?: string } | undefined;
        userId = created?.id ?? null;
        said(invite ? t("createdAndInvited") : tCommon("created"));
        if (plansChange && userId) {
          try {
            await planTheChange(userId);
          } catch (error) {
            // The pupil is saved, in no class: the dialog stays on them, and a second save plans the start.
            stayOn(userId);
            toast.error(t("startNotPlanned", { reason: apiErrorText(error, tCommon) }));
            return;
          }
        }
      }
      /*
       * The post, written only when the dialog SAYS something about it. An
       * empty tjänst leaves a stored post alone rather than deleting it —
       * the card is where a post is taken away, with its own button — and
       * an unchanged pair sends nothing, so editing a phone number does not
       * rewrite HR data.
       */
      if (showsPost && userId && activeYearId && form.employmentPercent.trim() !== "") {
        const stored = editing ? employmentOf(editing.id) : null;
        const next = employmentDraftToBody(postDraft());
        const unchanged =
          stored !== null &&
          stored.employmentPercent === next.employmentPercent &&
          (stored.signature ?? null) === next.signature;
        if (!unchanged) {
          await employmentActions.save.mutateAsync({ userId, academicYearId: activeYearId, ...next });
        }
      }
      /*
       * The mark as an administrator who teaches, last and in a call of its own: the database refuses it on a person
       * with no tjänst for a läsår (TEACHES_NEEDS_A_POST), so the post the dialog may just have written comes first.
       * The person and the post are saved by now; a refused mark is said in its own words and the dialog stays open,
       * on the person (a person just created is the one being edited, so that a second save does not create her again).
       */
      if (sendsTeaches && userId) {
        try {
          await mutations.update.mutateAsync({ id: userId, teaches: shownTeaches });
        } catch (error) {
          if (!editing) stayOn(userId);
          const refused = teachesErrorOf(error);
          const why = refused ? tAreas(`teaches.errors.${refused}`) : apiErrorText(error, tCommon);
          toast.error(tAreas("teaches.markRefused", { reason: why }));
          return;
        }
        if (saved) toast.success(saved);
        saved = null;
      }
      setDialogOpen(false);
    } catch (error) {
      // Nothing is written: the gateway asks before a guardian's links go.
      // A dialog that was left or turned to somebody else meanwhile is not asked: the sentence is said instead.
      if (error instanceof ApiError && error.code === "PERSON_HAS_GUARDIAN_LINKS" && openPerson.current === editing?.id) {
        setLinksInTheWay(Number(error.params?.links));
        return;
      }
      // The post failed after the person was saved: the held message is still true, and is said before the error.
      if (saved) toast.success(saved);
      toast.error(apiErrorText(error, tCommon));
    }
  };

  const inviteOne = async (person: Person) => {
    try {
      const result = await invitations.inviteOne.mutateAsync(person.id);
      toast.success(
        result.emailSent
          ? t("invitationSent", { name: person.firstName })
          : result.loginMoved
            ? t("invitationLoginMoved", { name: person.firstName })
            : result.sharedLogin
              ? t("invitationSharedLogin", { name: person.firstName })
              : t("invitationAlreadyRegistered", { name: person.firstName }),
      );
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  /**
   * The mass invitation's dialog, with the people on screen who were never invited as its scope, fixed when it opens. What is left to do
   * is asked of the register each time a run starts (readPending), never remembered: a run taken up again after a stop, a refusal or a
   * closed tab invites nobody twice.
   */
  const [inviteAll, setInviteAll] = useState<string[] | null>(null);
  const channel = useInvitationChannel();
  const readPending = async (): Promise<string[]> => {
    const scope = new Set(inviteAll ?? []);
    const fresh = await invitations.readPeople();
    return fresh
      .filter((person) => scope.has(person.id) && person.invitedAt === null && person.isActive && person.email !== null)
      .map((person) => person.id);
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await mutations.remove.mutateAsync(deleting.id);
      toast.success(tCommon("deleted"));
      setDeleting(null);
    } catch (error) {
      // A booked rastvaktspass ahead (Rastvakt i vardagen): said in the
      // reader's language, with the first date, rather than the gateway's Swedish.
      if (error instanceof ApiError && error.code === "USER_HAS_BOOKED_PASS_COVERS") {
        toast.error(t("removeHasPassCovers", { date: String(error.params?.date ?? "") }));
        return;
      }
      toast.error(apiErrorText(error, tCommon));
    }
  };

  /*
   * A guardian taken off a pupil stops seeing the pupil's week and can no
   * longer report the pupil sick, so the click asks first, as every other
   * removal on this page does — and a refusal says so instead of vanishing.
   */
  const confirmUnlink = async () => {
    if (!unlinking) return;
    try {
      await guardianLinks.unlink.mutateAsync(unlinking.id);
      toast.success(t("guardianUnlinked", { name: unlinking.name }));
      setUnlinking(null);
    } catch (error) {
      toast.error(apiErrorText(error, tCommon));
    }
  };

  /**
   * A row's actions in order of use: edit first, then what only that role
   * has (guardians, working time), then the invitation, then a pupil's Avsluta
   * or Börja igen, and delete last. The invitation stays an icon on every row
   * (PEOPLE_INLINE_ACTIONS): the manual sends the reader to the envelope.
   */
  // The imports this profile writes: the register personal's, behörigheter and uppdrag planering's.
  const importKinds = [
    ...(writesPeople ? (["students", "teachers", "guardians"] as const) : []),
    ...(writesPlanning ? (["teacherQualifications", "teacherDuties"] as const) : []),
  ];

  const actionsOf = (person: Person): RowAction[] => {
    const name = `${person.firstName} ${person.lastName}`;
    // An administrator's row is rektor's or a full administrator's to change,
    // invite or remove (Roller i skolan); the gateway refuses anybody else.
    const lockedAdmin = person.role === "SCHOOL_ADMIN" && !decides;
    const actions: RowAction[] = [];
    if (writesPeople) {
      actions.push({
        label: tCommon("edit"),
        icon: Pencil,
        ariaLabel: tCommon("editNamed", { name }),
        onSelect: () => openEdit(person),
        disabled: lockedAdmin,
      });
    }
    // The guardians are every profile's to read (and logged as read); the
    // dialog's link and unlink are personal's, marked inside it.
    if (person.role === "STUDENT") {
      actions.push({
        label: writesPeople ? t("manageGuardians") : t("showGuardians"),
        icon: Link2,
        ariaLabel: t("guardiansTitle", { name }),
        onSelect: () => {
          setNewGuardianId("");
          setGuardiansFor(person);
        },
      });
    }
    // Only on a member of staff's row, the way the guardian link is only on
    // a student's: see MAY_HAVE_WORK_TIME for why the undervisande rektor
    // counts and a pupil does not.
    if (MAY_HAVE_WORK_TIME.includes(person.role) && writesPlanning) {
      actions.push({
        label: t("workTimeLabel"),
        icon: Clock,
        ariaLabel: tWorkTime("editFor", { name }),
        onSelect: () => setWorkTimeFor(person),
      });
    }
    if (person.isActive && writesPeople) {
      actions.push({
        label: person.invitedAt ? t("resendInvitation") : t("sendInvitation"),
        icon: Mail,
        ariaLabel: person.invitedAt
          ? t("resendInvitationTo", { name })
          : t("sendInvitationTo", { name }),
        onSelect: () => void inviteOne(person),
        // A person with no address has nowhere to be invited: the row says so, and an address is given by editing the person.
        disabled: invitations.inviteOne.isPending || lockedAdmin || person.email === null,
      });
    }
    // The pupil's own page: what is left to do, section by section. Read by every administrator. Not for a pupil who has left:
    // the page has nothing to fill in, and a fifth action would put Börja igen behind the menu.
    if (person.role === "STUDENT" && person.isActive) {
      actions.push({
        label: t("pupilPage"),
        icon: ClipboardList,
        ariaLabel: t("pupilPageFor", { name }),
        onSelect: () => router.push(`/admin/people/pupil?id=${person.id}`),
      });
    }
    // A pupil who leaves is ended, and keeps their history; one who returns is enrolled again.
    if (person.role === "STUDENT" && writesPeople) {
      actions.push({
        label: person.isActive ? t("endPupil") : t("returnPupil"),
        icon: person.isActive ? UserMinus : UserPlus,
        ariaLabel: person.isActive ? t("endPupilNamed", { name }) : t("returnPupilNamed", { name }),
        onSelect: () => setPupil({ mode: person.isActive ? "end" : "return", person }),
      });
    }
    if (writesPeople) {
      actions.push({
        label: tCommon("delete"),
        icon: Trash2,
        ariaLabel: tCommon("deleteNamed", { name }),
        // A pupil's delete counts what goes with it first, as for several.
        onSelect: () => (person.role === "STUDENT" ? setPupil({ mode: "delete", person }) : setDeleting(person)),
        disabled: lockedAdmin,
      });
    }
    return actions;
  };

  return (
    <Page>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <>
            {withoutAddress > 0 && writesPeople ? (
              <span className="self-center text-xs text-muted-foreground">{t("withoutAddressNote", { count: withoutAddress })}</span>
            ) : null}
            {uninvited.length > 0 && writesPeople ? (
              <Button
                variant="outline"
                // Not `disabled` while the dialog is open: a button that becomes disabled loses the focus, and the dialog then has no opener to give it back to (A11y-1). It says it is
                // unavailable (aria-disabled) and is not pressed twice; the page behind a modal is out of reach anyway.
                aria-disabled={inviteAll !== null || undefined}
                onClick={() => {
                  if (inviteAll === null) setInviteAll(uninvited.map((person) => person.id));
                }}
              >
                <Mail aria-hidden="true" />
                {t("inviteAll", { count: uninvited.length })}
              </Button>
            ) : null}
            <CsvExportButton
              exports={[
                /*
                 * Each file waits for every list it is built from, as the
                 * timplan's export does: built from a list still in flight,
                 * a file looks complete and is not — every teacher without
                 * a tjänst, every pupil without a class, a behörighet left
                 * out for want of its subject.
                 *
                 * And each leaves out the persons the school has marked as
                 * having a protected identity, and every row naming one
                 * (unmarked, above).
                 */
                {
                  kind: "teachers",
                  // With the active year's posts, so the file imports back
                  // with the tjänst it showed; a teacher without one gets
                  // empty post cells, which the importer leaves alone. No
                  // active year, no posts: the import would have none to
                  // write them into.
                  build: unmarked(teachesLike, (kept) =>
                    teachersToCsv(
                      kept,
                      exportYearId === null ? undefined : (userId) => employmentOf(userId) ?? undefined,
                    ),
                  ),
                  empty:
                    !people?.some(teachesLike) ||
                    (exportYearId !== null && employments === undefined),
                },
                {
                  kind: "teacherQualifications",
                  build: unmarked(teachesLike, (kept) => teacherQualificationsToCsv(qualifications ?? [], kept, subjects ?? [])),
                  empty: (qualifications ?? []).length === 0 || people === undefined || subjects === undefined,
                },
                {
                  kind: "teacherDuties",
                  // Read and built at the click: the page holds no uppdrag,
                  // and sits close to its bundle budget.
                  build: unmarked(teachesLike, (kept) =>
                    exportYearId === null
                      ? null
                      : import("@/lib/duties-csv-export").then(({ teacherDutiesCsvFor }) =>
                          teacherDutiesCsvFor(exportYearId, kept, subjects ?? [], groups ?? []),
                        ),
                  ),
                  empty:
                    exportYearId === null ||
                    !people?.some(teachesLike) ||
                    subjects === undefined ||
                    groups === undefined,
                },
                {
                  kind: "students",
                  // Not `groupName`: that renders an em dash for "no class",
                  // and an exported file saying "—" is one the importer would
                  // reject on the way back in.
                  build: unmarked("STUDENT", (kept) => studentsToCsv(kept, exportClassName)),
                  empty: !people?.some((person) => person.role === "STUDENT") || groups === undefined,
                },
                {
                  kind: "guardians",
                  // Read and built at the click: the page holds no links, and
                  // sits close to its bundle budget. The gateway lists the
                  // school's links in one read that the läslogg records.
                  // The gateway holds out a link where the pupil or the guardian
                  // has a protected identity, and counts it.
                  build: () =>
                    import("@/lib/guardians-csv-export")
                      .then(async ({ guardiansCsvFor }) => {
                        const file = await guardiansCsvFor();
                        if (file.content === null) toast.info(tCsvImport("noGuardianLinks"));
                        return file;
                      })
                      .catch(() => {
                        toast.error(tCommon("error"));
                        return null;
                      }),
                  empty: !people?.some((person) => person.role === "GUARDIAN" && person.isActive),
                },
              ]}
            />
            {importKinds.length > 0 ? (
              <Button variant="outline" onClick={() => setImportOpen(true)}>
                <Upload aria-hidden="true" />
                {tCsvImport("button")}
              </Button>
            ) : null}
            {writesPeople ? (
              <Button asChild variant="outline">
                <Link href="/admin/people/pupil">
                  <UserPlus aria-hidden="true" />
                  {t("newPupil")}
                </Link>
              </Button>
            ) : null}
            {writesPeople ? (
              <Button onClick={openCreate}>
                <Plus aria-hidden="true" />
                {t("addPerson")}
              </Button>
            ) : null}
          </>
        }
      />

      <FilterBar>
        <Tabs value={filter} onValueChange={(value) => setFilter(value as "ALL" | UserRole)}>
          {/* Five roles do not fit a 390 px phone in one row (418 px): the
              pill wraps rather than widen the page into a sideways scroll. */}
          <TabsList aria-label={t("role")} className="h-auto flex-wrap justify-start">
            <TabsTrigger value="ALL">{t("filterAll")}</TabsTrigger>
            {ROLES.map((role) => (
              <TabsTrigger key={role} value={role}>
                {tRoles(role)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <SearchField
          id="people-search"
          label={t("searchLabel")}
          value={search}
          onValueChange={setSearch}
        />
      </FilterBar>

      {isLoading ? (
        <div aria-busy="true">
          <Skeleton className="h-64 w-full" />
        </div>
      ) : isError ? (
        <LoadError title={t("loadFailed")} hint={t("loadFailedHint")} headingLevel={2} />
      ) : !people || people.length === 0 ? (
        <EmptyState
          icon={UserCheck}
          title={t("emptyTitle")}
          description={t("emptyHint")}
          headingLevel={2}
          action={
            writesPeople ? (
              <Button onClick={openCreate}>
                <Plus aria-hidden="true" />
                {t("addPerson")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          {detailsFailed ? (
            <LoadError variant="inline" title={t("detailsFailed")} hint={t("detailsFailedHint")} />
          ) : null}
          {writesPeople ? (
            <Suspense fallback={null}>
              <LeftSchoolSelection />
            </Suspense>
          ) : null}
          <TableCard caption={t("tableCaption")}>
            <TableHeader>
              <TableRow>
                {writesPeople ? (
                  <TableHead data-writes="PERSONAL" className="w-10">
                    <SelectAllCheckbox
                      entity="students"
                      state={selection.header}
                      shown={shownStudents.length}
                      onToggle={selection.toggleAll}
                    />
                  </TableHead>
                ) : null}
                <TableHead>{tCommon("name")}</TableHead>
                <TableHead>{t("email")}</TableHead>
                <TableHead>{t("role")}</TableHead>
                <TableHead>{t("class")}</TableHead>
                <TableHead>{tCommon("status")}</TableHead>
                <TableHead>{t("invitationState")}</TableHead>
                <TableHead className="w-40 text-right">{tCommon("actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                // A search or a role tab that matches nobody is a miss, not a
                // school without people: said in the table, under the filters
                // that caused it.
                <TableRow>
                  <TableCell colSpan={columns} className="py-8 text-center text-muted-foreground">
                    {t("noMatch")}
                  </TableCell>
                </TableRow>
              ) : null}
              {filtered.map((person) => (
                <Fragment key={person.id}>
                <TableRow data-state={selection.isTicked(person.id) ? "selected" : undefined}>
                  {writesPeople ? (
                    <TableCell data-writes="PERSONAL">
                      {person.role === "STUDENT" ? (
                        <SelectRowCheckbox
                          name={`${person.firstName} ${person.lastName}`}
                          checked={selection.isTicked(person.id)}
                          onToggle={(extend) => selection.toggle(person.id, extend)}
                        />
                      ) : null}
                    </TableCell>
                  ) : null}
                  <TableCell className="font-medium">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedId(expandedId === person.id ? null : person.id)
                      }
                      aria-expanded={expandedId === person.id}
                      aria-controls={`person-detail-${person.id}`}
                      className="flex items-center gap-1.5 rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <ChevronRight
                        aria-hidden="true"
                        className={
                          expandedId === person.id
                            ? "size-3.5 rotate-90 transition-transform"
                            : "size-3.5 transition-transform"
                        }
                      />
                      {person.firstName} {person.lastName}
                    </button>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {person.email ?? <span className="italic">{t("noAddress")}</span>}
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">{tRoles(person.role)}</Badge>
                    {/* An administrator who also teaches (Users.teaches): a small text beside the role. */}
                    {person.role === "SCHOOL_ADMIN" && person.teaches === true ? (
                      <span className="ml-2 text-xs text-muted-foreground">{t("teaching.mark")}</span>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {person.studentGroupId ? (
                      groupName(person.studentGroupId)
                    ) : person.start ? (
                      person.start.date < todayInSweden() ? (
                        t("startOverdue", { date: formatDay(person.start.date, locale) })
                      ) : (
                        t("startsOn", { group: person.start.className, date: formatDay(person.start.date, locale) })
                      )
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {person.isActive ? (
                      <Badge variant="success">{t("activeState")}</Badge>
                    ) : (
                      <Badge variant="outline">{t("inactive")}</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {person.invitedAt ? (
                      <Badge variant="secondary">{t("invited")}</Badge>
                    ) : person.email === null ? (
                      <Badge variant="outline">{t("noLogin")}</Badge>
                    ) : (
                      <Badge variant="outline">{t("notInvited")}</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right" data-person-actions={person.id}>
                    <RowActions
                      name={`${person.firstName} ${person.lastName}`}
                      actions={actionsOf(person)}
                      inlineMax={PEOPLE_INLINE_ACTIONS}
                    />
                  </TableCell>
                </TableRow>
                {expandedId === person.id ? (
                  <TableRow id={`person-detail-${person.id}`} className="bg-muted/40 hover:bg-muted/40">
                    <TableCell colSpan={columns} className="py-3">
                      <PersonDetail
                        person={person}
                        homeClass={groupName(person.studentGroupId)}
                        teachingGroups={teachingGroupsOf(
                          person.id,
                          groups ?? [],
                          memberships ?? [],
                        )}
                        taught={taughtGroupsOf(
                          person.id,
                          requirements ?? [],
                          groups ?? [],
                        )}
                        workRule={workRuleOf(person.id)}
                        staffing={staffingFor(person)}
                        subjectName={subjectName}
                        t={t}
                      />
                      <div className="mt-3 space-y-3">
                        <Suspense fallback={null}>
                          {person.role === "STUDENT" ? (
                            <PupilChanges
                              studentId={person.id}
                              name={`${person.firstName} ${person.lastName}`}
                              writes={writesPeople}
                              classesThisYear={classesThisYear}
                            />
                          ) : null}
                          <RoleHistory userId={person.id} />
                          <ProtectedIdentity userId={person.id} writes={writesPeople} decides={profileDecides(myProfile)} />
                        </Suspense>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : null}
                </Fragment>
              ))}
            </TableBody>
          </TableCard>
          {writesPeople ? (
            <BulkSelectionBar
              entity="students"
              count={selection.ticked.length}
              shown={shownStudents.length}
              onClear={selection.clear}
              onEdit={() => setBulkMode("edit")}
              onDelete={() => setBulkMode("delete")}
              writes="PERSONAL"
            />
          ) : null}
        </>
      )}

      {bulkMode ? (
        <Suspense fallback={null}>
          <StudentsBulkDialogs
            mode={bulkMode}
            ids={selection.ticked}
            people={people ?? []}
            groups={groups ?? []}
            years={years ?? []}
            activeYearId={activeYearId}
            onClose={() => setBulkMode(null)}
            onDeleted={() => {
              setBulkMode(null);
              selection.clear();
            }}
          />
        </Suspense>
      ) : null}

      {pupil ? (
        <Suspense fallback={null}>
          <PupilDialog
            key={pupil.person.id}
            mode={pupil.mode}
            person={pupil.person}
            groups={groups ?? []}
            years={years ?? []}
            activeYearId={activeYearId}
            update={(body) => mutations.update.mutateAsync(body)}
            onMode={(mode) => setPupil({ mode, person: pupil.person })}
            onClose={() => setPupil(null)}
          />
        </Suspense>
      ) : null}

      {inviteAll ? (
        <Suspense fallback={null}>
          <InviteAllDialog
            open
            onClose={() => setInviteAll(null)}
            count={inviteAll.length}
            perHour={channel.data?.perHour ?? null}
            send={(ids) => invitations.inviteMany.mutateAsync(ids)}
            readPending={readPending}
            onRunEnded={invitations.endRun}
          />
        </Suspense>
      ) : null}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? t("editPerson") : t("addPerson")}</DialogTitle>
            <DialogDescription>{editing ? t("editHint") : t("authHint")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
              <FormField id="person-first" label={t("firstName")}>
                <Input
                  value={form.firstName}
                  onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                />
              </FormField>
              <FormField id="person-last" label={t("lastName")}>
                <Input
                  value={form.lastName}
                  onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                />
              </FormField>
            </div>
            <FormField
              id="person-email"
              label={t("email")}
              optional={mayHaveNoAddress(form.role)}
              hint={mayHaveNoAddress(form.role) ? t("emailOptionalHint") : undefined}
              // A pupil or guardian with no address is made a teacher or an administrator only with one (users.service.ts ADDRESS_REQUIRED): said here, and Spara is off.
              error={needsAddress && editing?.email === null ? t("emailRequiredForRole", { role: form.role }) : undefined}
            >
              <Input
                type="email"
                value={form.email}
                // An invited person's login has the address it has; one never invited has none to move.
                disabled={editing !== null && editing.invitedAt !== null}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
              <FormField id="person-phone" label={t("phone")} optional>
                <Input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </FormField>
              <FormField id="person-role" label={t("role")}>
                {(control) => (
                  <Select
                    value={form.role}
                    // A role is changed by rektor or a full administrator; the
                    // expedition picks one only for somebody new, never Administratör.
                    disabled={editing !== null && !decides}
                    onValueChange={(value) => setForm({ ...form, role: value as UserRole })}
                  >
                    <SelectTrigger {...control}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ROLES.filter((role) => decides || role !== "SCHOOL_ADMIN" || form.role === role).map((role) => (
                        <SelectItem key={role} value={role}>
                          {tRoles(role)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            </div>
            {form.role === "SCHOOL_ADMIN" ? (
              <Suspense fallback={null}>
                <AdminRoleFields
                  adminProfile={shownProfile.adminProfile}
                  hrRead={shownProfile.hrRead}
                  teaches={shownTeaches}
                  decides={decides}
                  unavailable={
                    profileUnknown ? (administratorsQuery.isError ? "failed" : "loading") : undefined
                  }
                  onChange={(next) => setForm({ ...form, ...next, profileTouched: true })}
                  onTeachesChange={(teaches) => setForm({ ...form, teaches, teachesTouched: true })}
                />
              </Suspense>
            ) : null}
            {form.role === "STUDENT" ? (
              <FormField
                id="person-class"
                label={t("class")}
                hint={chosenNextYear ? t("nextYearClass", { year: chosenNextYear.name }) : undefined}
              >
                {(control) => (
                  <Select
                    value={form.studentGroupId}
                    // Radix reports "" when the value has no item: that is no choice.
                    onValueChange={(value) => value !== "" && setForm({ ...form, studentGroupId: value })}
                  >
                    <SelectTrigger {...control}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_GROUP}>{tCommon("none")}</SelectItem>
                      {homeClasses.map((option) => (
                        <SelectItem key={option.id} value={option.id}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            ) : null}

            {classCanWait ? (
              <div className="space-y-2">
                <WhenChoice id="person-class" value={form.classWhen} onChange={(classWhen) => setForm({ ...form, classWhen })} />
                {form.classWhen === "date" ? (
                  <FormField
                    id="person-class-from"
                    label={t(changeKind === "START" ? "startDate" : "classFrom")}
                    hint={dayMissing ? tChanges("dayMissing") : t(changeKind === "START" ? "startDateHint" : "classFromHint")}
                    error={dayOutside ? tChanges("dayOutside") : undefined}
                  >
                    <DateField
                      id="person-class-from"
                      label={t(changeKind === "START" ? "startDate" : "classFrom")}
                      min={tomorrow()}
                      max={activeYear?.endDate.slice(0, 10)}
                      value={form.classFrom}
                      onChange={(classFrom) => setForm({ ...form, classFrom })}
                    />
                  </FormField>
                ) : null}
              </div>
            ) : null}
            <RemovedPlans changes={removedPlans} unknown={plansUnknown} />

            {editing && form.role === "STUDENT" ? (
              <div className="space-y-1">
                <FormField id="person-adult-from" label={t("adultFrom")} optional hint={t("adultFromHelp")}>
                  <DateField label={t("adultFrom")} id="person-adult-from" value={form.adultFrom} onChange={(adultFrom) => setForm({ ...form, adultFrom })} />
                </FormField>
                {setsPastAdultDay ? (
                  <p role="status" className="text-sm text-warning-strong">
                    {t("adultFromPast")}
                  </p>
                ) : null}
                {form.adultFrom ? (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setForm({ ...form, adultFrom: "" })}>
                    {t("adultFromClear")}
                  </Button>
                ) : null}
              </div>
            ) : null}

            {showsPost ? (
              <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
                <FormField
                  id="person-employment"
                  label={tStaffing("employmentPercent")}
                  optional
                  hint={tStaffing("employmentHint", { year: activeYear?.name ?? "" })}
                >
                  <Input
                    inputMode="decimal"
                    value={form.employmentPercent}
                    onChange={(e) => setForm({ ...form, employmentPercent: e.target.value })}
                  />
                </FormField>
                <FormField
                  id="person-signature"
                  label={tStaffing("signature")}
                  optional
                  hint={tStaffing("signatureHint")}
                >
                  <Input
                    maxLength={8}
                    value={form.signature}
                    onChange={(e) => setForm({ ...form, signature: e.target.value })}
                  />
                </FormField>
                {postProblem ? (
                  <Notice tone="destructive" className="sm:col-span-2">
                    {postProblemText(postProblem)}
                  </Notice>
                ) : null}
              </div>
            ) : null}

            {!editing || editing.invitedAt === null ? (
              <div className="flex items-start justify-between gap-4 rounded-md border p-3">
                <div className="space-y-1">
                  <Label htmlFor="send-invitation">{t("sendInvitation")}</Label>
                  <p id="send-invitation-hint" className="text-xs text-muted-foreground">
                    {t("sendInvitationHelp")}
                  </p>
                </div>
                <Switch
                  id="send-invitation"
                  checked={sendInvitation && form.email.trim() !== ""}
                  disabled={form.email.trim() === ""}
                  onCheckedChange={setSendInvitation}
                  aria-describedby="send-invitation-hint"
                />
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              {tCommon("cancel")}
            </Button>
            <Button
              onClick={() => void submit()}
              disabled={
                form.firstName.trim().length === 0 ||
                form.lastName.trim().length === 0 ||
                needsAddress ||
                postProblem !== null ||
                dayMissing ||
                dayOutside ||
                mutations.create.isPending ||
                mutations.update.isPending ||
                employmentActions.save.isPending
              }
            >
              {classCanWait && form.classWhen === "date" ? t(changeKind === "START" ? "saveAndPlanStart" : "saveAndPlan") : tCommon("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={guardiansFor !== null}
        onOpenChange={(open) => !open && setGuardiansFor(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("guardiansTitle", {
                name: guardiansFor
                  ? `${guardiansFor.firstName} ${guardiansFor.lastName}`
                  : "",
              })}
            </DialogTitle>
            <DialogDescription>{t("guardiansHint")}</DialogDescription>
          </DialogHeader>
          {/* "Inga vårdnadshavare" only once the links have been read: while
              they load, or when the read failed, the pupil may well have some. */}
          {guardiansQuery.isLoading ? (
            <div aria-busy="true">
              <Skeleton className="h-16 w-full" />
            </div>
          ) : guardiansQuery.isError ? (
            <LoadError
              variant="inline"
              title={t("guardiansLoadFailed")}
              hint={t("guardiansLoadFailedHint")}
            />
          ) : (studentGuardians ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("guardiansEmpty")}</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {(studentGuardians ?? []).map((entry) => {
                const name = `${entry.guardian.firstName} ${entry.guardian.lastName}`;
                return (
                  <li key={entry.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium">{name}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {entry.guardian.email ?? t("noAddress")}
                      </div>
                    </div>
                    {/* Reached from ?guardians= by any profile, so the link's writes are marked here. */}
                    <div className="contents" data-writes="PERSONAL">
                      <RowActions
                        name={name}
                        actions={[
                          {
                            label: t("unlinkConfirm"),
                            icon: Unlink,
                            ariaLabel: t("unlinkGuardian", { name }),
                            onSelect: () => setUnlinking({ id: entry.id, name }),
                          },
                        ]}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="flex items-end gap-2" data-writes="PERSONAL">
            <FormField id="person-add-guardian" label={t("addGuardianLabel")} className="min-w-0 flex-1">
              {(control) => (
                <Select value={newGuardianId || undefined} onValueChange={setNewGuardianId}>
                  <SelectTrigger {...control}>
                    <SelectValue placeholder={t("selectGuardian")} />
                  </SelectTrigger>
                  <SelectContent>
                    {(people ?? [])
                      .filter(
                        (person) =>
                          person.role === "GUARDIAN" &&
                          !(studentGuardians ?? []).some(
                            (entry) => entry.guardianId === person.id,
                          ),
                      )
                      .map((person) => (
                        <SelectItem key={person.id} value={person.id}>
                          {person.firstName} {person.lastName}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <Button
              onClick={() => {
                if (!guardiansFor || !newGuardianId) return;
                void guardianLinks.link
                  .mutateAsync({ guardianId: newGuardianId, studentId: guardiansFor.id })
                  .then(() => setNewGuardianId(""))
                  .catch((error: unknown) =>
                    toast.error(
                      apiErrorText(error, tCommon),
                    ),
                  );
              }}
              disabled={!newGuardianId || guardianLinks.link.isPending}
            >
              {t("linkGuardian")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/*
        Mounted only while it is open, and KEYED BY THE TEACHER AND THEIR ROW.
        The dialog fills its draft once, at mount, so that a background refetch
        of the rules query cannot throw away half-typed input; the key is what
        makes the other direction work too — a row that arrives after the dialog
        was opened, or one replaced by a save, changes the key and the form is
        filled again from what is now stored. Fetched on the first open, so
        the first click waits for the chunk with nothing drawn, as the role
        chooser in the person dialog does.
      */}
      {workTimeFor ? (
        <Suspense fallback={null}>
          <TeacherWorkTimeDialog
            key={`${workTimeFor.id}:${workRuleOf(workTimeFor.id)?.id ?? "none"}`}
            open
            onOpenChange={(open) => {
              if (open) return;
              setWorkTimeFor(null);
              setFocusCap(false);
            }}
            teacher={workTimeFor}
            rule={workRuleOf(workTimeFor.id)}
            // Opened from the link (focusCap), there is no button to give focus back to and it would fall to the page: the row's own button for it, or the menu that holds it (g390 L-3).
            returnFocus={
              focusCap
                ? () => {
                    const buttons = [...document.querySelectorAll<HTMLButtonElement>(`[data-person-actions="${workTimeFor.id}"] button`)];
                    const own = tWorkTime("editFor", { name: `${workTimeFor.firstName} ${workTimeFor.lastName}` });
                    (buttons.find((button) => button.getAttribute("aria-label") === own) ?? buttons.at(-1))?.focus();
                  }
                : undefined
            }
            focusCap={focusCap}
          />
        </Suspense>
      ) : null}

      <LazyCsvImportDialog
        kinds={importKinds}
        mayWritePosts={decides}
        open={importOpen}
        onOpenChange={setImportOpen}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={tCommon("deleteConfirmTitle", {
          name: deleting ? `${deleting.firstName} ${deleting.lastName}` : "",
        })}
        description={tCommon("deleteConfirmBody")}
        confirmLabel={tCommon("delete")}
        loading={mutations.remove.isPending}
        onConfirm={confirmDelete}
      />

      <ConfirmDialog
        open={unlinking !== null}
        onOpenChange={(open) => !open && setUnlinking(null)}
        title={t("unlinkTitle", { guardian: unlinking?.name ?? "" })}
        description={t("unlinkBody", {
          guardian: unlinking?.name ?? "",
          pupil: guardiansFor ? `${guardiansFor.firstName} ${guardiansFor.lastName}` : "",
        })}
        confirmLabel={t("unlinkConfirm")}
        loading={guardianLinks.unlink.isPending}
        onConfirm={() => void confirmUnlink()}
      />

      <ConfirmDialog
        open={linksInTheWay !== null}
        onOpenChange={(open) => !open && setLinksInTheWay(null)}
        title={t("roleLinksTitle", { name: editing ? `${editing.firstName} ${editing.lastName}` : "" })}
        description={t("roleLinksBody", {
          name: editing ? `${editing.firstName} ${editing.lastName}` : "",
          count: linksInTheWay ?? 0,
        })}
        confirmLabel={t("roleLinksConfirm", { count: linksInTheWay ?? 0 })}
        // Not only the PATCH: the tjänst and the invitation follow it, and a second press then would send both again.
        loading={removingLinks}
        onConfirm={() => {
          setRemovingLinks(true);
          void submit(true).finally(() => {
            setRemovingLinks(false);
            setLinksInTheWay(null);
          });
        }}
      />
    </Page>
  );
}
