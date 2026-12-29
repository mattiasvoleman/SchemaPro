"use client";

import { useTranslations } from "next-intl";
import { ArrowLeftRight, Printer } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { useFormatPercent } from "@/lib/staffing-view";
import { useTeacherDuties } from "@/lib/staffing-queries";
import type { TeacherTravel } from "@/lib/staffing-travel";
import type { TeacherSupervision } from "@/lib/staffing-supervision";
import type { LoadModel, TeacherLoad, UnqualifiedAssignment } from "@/lib/teacher-load";
import type {
  StaffingPolicy,
  Subject,
  TeacherEmployment,
  TeacherQualification,
} from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { EmploymentCard } from "@/components/staffing/employment-card";
import { QualificationsCard } from "@/components/staffing/qualifications-card";
import { LoadBar } from "@/components/staffing/load-bar";
import { StatusBadge } from "@/components/staffing/staffing-matrix";
import { DutiesCard } from "@/components/staffing/duties-card";
import { AnnualCard } from "@/components/staffing/annual-card";
import { ScopeCard } from "@/components/staffing/scope-card";
import { ScopeAssessmentCard } from "@/components/staffing/scope-assessment-card";
import type { ScopeAssessmentSlot, ScopeCardData } from "@/lib/assignment-scope";
import { EmploymentHistoryCard } from "@/components/staffing/employment-history-card";
import { PeriodLoadList } from "@/components/staffing/period-load-list";
import { SectionCard } from "@/components/ui/section-card";
import {
  TeacherRequirementsCard,
  type TeacherRequirementRow,
} from "@/components/staffing/teacher-requirements-card";

export interface TeacherDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teacher: { id: string; firstName: string; lastName: string };
  load: TeacherLoad | undefined;
  unqualified: UnqualifiedAssignment[];
  employment: TeacherEmployment | null | undefined;
  qualifications: TeacherQualification[] | undefined;
  policy: StaffingPolicy | null | undefined;
  subjects: Subject[];
  academicYearId: string;
  academicYearName: string;
  /** The year's timplansposter; the drawer lists the ones this teacher carries. */
  requirements: TeacherRequirementRow[];
  /** The year's groups, for the names and the mentorskap picker. */
  groups: { id: string; name: string }[];
  teacherName: (userId: string) => string;
  /** The report's model: under FACTOR the teaching figures are räknad tid. */
  loadModel?: LoadModel;
  /** A person's name, or null when the people list has none (Historik's actor). */
  personName?: (userId: string) => string | null;
  /** The teacher's restid between sites (travelOf); null at a school with no travel figure. */
  travel?: TeacherTravel | null;
  /** The teacher's passes in the rastvaktsschema (supervisionOf); null without one. */
  supervision?: TeacherSupervision | null;
  /**
   * The teacher's omfattning under SFS 2026:1487 (scopeCardOf): their teaching hours against the ordinance's span for their
   * stage. Null where there is nothing to say (a läsår the ordinance does not reach).
   */
  scope?: ScopeCardData | null;
  /**
   * Where the rektor's assessment is written (scopeAssessmentOf): the teacher's row of the report, with or without teaching hours. Not
   * `scope`'s, which is null for a teacher with nothing to judge, and that is a teacher a level is wanted for.
   */
  scopeAssessment?: ScopeAssessmentSlot | null;
}

/**
 * One teacher, in full: the bar, the post, the behörigheter, the uppdrag, the
 * timplansposter they carry (each one can be handed on from here — Fas 2's
 * "change a row's teacher from the drawer") and the subjects.
 *
 * A side panel rather than a centred dialog, because the matrix stays
 * readable behind it: an admin compares the row they opened with its
 * neighbours while editing the post. Built on the same Dialog primitive the
 * rest of the app uses, repositioned — a second overlay implementation would
 * be a second Escape ordering to get wrong.
 */
export function TeacherDrawer({
  open,
  onOpenChange,
  teacher,
  load,
  unqualified,
  employment,
  qualifications,
  policy,
  subjects,
  academicYearId,
  academicYearName,
  requirements,
  groups,
  teacherName,
  loadModel = "MINUTES",
  travel = null,
  supervision = null,
  scope = null,
  scopeAssessment = null,
  personName = () => null,
}: TeacherDrawerProps) {
  const t = useTranslations("staffing");
  const formatPercent = useFormatPercent();
  // The same query (and cache entry) DutiesCard reads: Historik names an
  // uppdrag whose version does not carry its label by today's label.
  const { data: duties } = useTeacherDuties(academicYearId, teacher.id);
  const name = `${teacher.firstName} ${teacher.lastName}`;
  const subjectName = (id: string) => subjects.find((subject) => subject.id === id)?.name ?? "—";
  const groupName = (id: string) => groups.find((group) => group.id === id)?.name ?? "—";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="inset-y-0 left-auto right-0 top-0 h-dvh max-h-dvh w-full max-w-xl translate-x-0 translate-y-0 rounded-none data-[state=closed]:zoom-out-100 data-[state=open]:zoom-in-100 sm:rounded-none">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {name}
            {load ? <StatusBadge status={load.status} /> : null}
          </DialogTitle>
          {load ? (
            <DialogDescription>
              {load.targetMinutesPerWeek === null || load.percentOfTarget === null
                ? t("drawerSubtitleNoTarget", { assigned: load.countedMinutesPerWeek })
                : t("drawerSubtitle", {
                    percent: formatPercent(load.percentOfTarget),
                    // Counted, since Fas 2: what the percentage and the status read.
                    assigned: load.countedMinutesPerWeek,
                    target: load.targetMinutesPerWeek,
                  })}
            </DialogDescription>
          ) : null}
        </DialogHeader>

        {load ? <LoadBar teacher={load} /> : null}

        {/* A post that changes during the year: the status above is its
            worst stretch, and here is which one, each with its own verdict. */}
        {load && (load.periods?.length ?? 0) > 0 ? (
          <SectionCard
            id={`drawer-periods-${teacher.id}`}
            headingLevel={3}
            title={t("periodsTimeline")}
            description={t("drawerPeriodsIntro")}
          >
            <PeriodLoadList periods={load.periods!} />
          </SectionCard>
        ) : null}

        {/* The print action as the app draws one: an outline button with its icon. */}
        <Button variant="outline" size="sm" asChild className="justify-self-start">
          <Link
            href={`/admin/staffing/uppdragsbeskrivning?teacher=${encodeURIComponent(teacher.id)}&year=${encodeURIComponent(academicYearId)}`}
          >
            <Printer aria-hidden="true" />
            {t("printUppdrag")}
          </Link>
        </Button>

        {/* The whole tjänst to a successor from a date: the page asks and checks before anything is written. */}
        <Button variant="outline" size="sm" asChild className="justify-self-start" data-writes="PLANERING SCHEMALAGGNING">
          <Link href={`/admin/staffing/handover?teacher=${encodeURIComponent(teacher.id)}&year=${encodeURIComponent(academicYearId)}`}>
            <ArrowLeftRight aria-hidden="true" />
            {t("handover")}
          </Link>
        </Button>

        <EmploymentCard
          teacher={teacher}
          academicYearId={academicYearId}
          academicYearName={academicYearName}
          employment={employment}
          policy={policy}
        />

        <QualificationsCard teacher={teacher} qualifications={qualifications} subjects={subjects} />

        <DutiesCard
          teacher={teacher}
          academicYearId={academicYearId}
          academicYearName={academicYearName}
          subjects={subjects}
          groups={groups}
          supervision={supervision}
        />

        <TeacherRequirementsCard
          teacherId={teacher.id}
          rows={requirements}
          subjectName={subjectName}
          groupName={groupName}
          teacherName={teacherName}
        />

        {load && load.subjects.length > 0 ? (
          <SectionCard
            id={`drawer-subjects-${teacher.id}`}
            headingLevel={3}
            title={loadModel === "FACTOR" ? t("drawerSubjectsFactor") : t("drawerSubjects")}
          >
            <ul className="space-y-1 text-sm">
              {load.subjects.map((subject) => (
                <li key={subject.subjectId} className="flex justify-between gap-3">
                  <span className="font-medium">{subject.subjectName}</span>
                  <span className="text-right text-muted-foreground">
                    {subject.percentOfEmployment === null
                      ? t("drawerSubjectRow", {
                          minutes: subject.minutesPerWeek,
                          share: formatPercent(subject.shareOfTeaching * 100),
                        })
                      : t("drawerSubjectRowEmployment", {
                          minutes: subject.minutesPerWeek,
                          share: formatPercent(subject.shareOfTeaching * 100),
                          percent: formatPercent(subject.percentOfEmployment),
                        })}
                  </span>
                </li>
              ))}
            </ul>
            {unqualified.length > 0 ? (
              <p className="text-sm font-medium text-destructive">
                {t("drawerUnqualified", { count: unqualified.length })}:{" "}
                {unqualified.map((row) => `${row.groupName} · ${row.subjectName}`).join(", ")}
              </p>
            ) : null}
          </SectionCard>
        ) : null}

        {load ? <AnnualCard annual={load.annual} loadModel={loadModel} showSettingsPath travel={travel} supervision={supervision} /> : null}

        {scope ? <ScopeCard data={scope} /> : null}

        {scopeAssessment ? (
          <ScopeAssessmentCard
            teacher={teacher}
            academicYearId={academicYearId}
            assessment={scopeAssessment.assessment}
            fullTimeHighestHours={scopeAssessment.fullTimeHighestHours}
          />
        ) : null}

        <EmploymentHistoryCard
          userId={teacher.id}
          academicYearId={academicYearId}
          personName={personName}
          subjectName={(id) => subjects.find((subject) => subject.id === id)?.name ?? null}
          groupName={(id) => groups.find((group) => group.id === id)?.name ?? null}
          dutyLabel={(id) => duties?.find((duty) => duty.id === id)?.label ?? null}
        />
      </DialogContent>
    </Dialog>
  );
}
