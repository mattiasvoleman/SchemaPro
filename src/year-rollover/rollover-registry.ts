/**
 * Every table a läsårsrullning could be expected to carry, and what it does
 * with each — decided once, in writing, and checked against the schema.
 *
 * WHY A REGISTRY. "Nytt läsår" is the feature that quietly forgets a table:
 * somebody adds a per-year table in March, nobody thinks of the rollover, and
 * in June the new year arrives without it — no error, just a school that has
 * to type it all in again, or worse, a year that looks complete and is not.
 * rollover-registry.spec.ts enumerates every model that points at a läsår or a
 * group (from prisma/schema.prisma, and every *YearId column from the
 * generated DMMF) and fails until each one has an entry here. A table added
 * later fails that test until somebody decides, and says why — as timplan
 * P2's AcademicYearTimplans did until it got its entry below (carried by
 * cohort), and as staffing Fas 5's tjänster and uppdrag did (carried when the
 * admin asks for them).
 *
 * DISPOSITIONS.
 *  - ROOT: AcademicYear itself, the row the rollover creates first.
 *  - PROMOTED / COPIED: written into the new year, column by column per
 *    `columns`, by the step named in `step` (rollover-apply.ts). The spec
 *    checks the columns against the DMMF, so a column added to a carried
 *    table fails until it has a rule here too.
 *  - AT_ACTIVATION: not written by the rollover at all; the activation of the
 *    new year moves it (User.studentGroupId).
 *  - SKIPPED: left behind, with the reason a schemaläggare would ask for.
 *    `previewCount` means the preview counts the rows left behind.
 *  - FOLLOWS: a child of a SKIPPED model, left behind with its parent.
 *
 * OPTIONAL CARRIES. A PROMOTED or COPIED entry with an `option` is written
 * only when the request turns that option on; with it off the entry is left
 * behind exactly as its `whenOff` says — the reason and the preview count a
 * SKIPPED entry would have — so carriedModels() and skippedModels() take the
 * request's options. Today only staffing Fas 5's `carryStaffing` is one: a
 * rollover without it lists TeacherEmployment and TeacherDuty as skipped, in
 * the words it always has.
 *
 * SECOND WRITERS. A table one step copies may also be written by another
 * step, with other rows and other rules: an uppdrag's blocked slot is an
 * AvailabilityConstraints row the `duties` step writes, beside the class
 * rules the `classRules` step copies. `alsoWrittenBy` names that step, which
 * rows, and their column rules, held to the DMMF like the entry's own.
 */

/** How one column of a carried row is filled. */
export type ColumnRule =
  /**
   * A fresh id: the database default, or — for an uppdrag and the
   * constraints holding its times — a random UUID the duties step draws, so
   * the step's link rows can name both in the same run.
   */
  | 'NEW_ID'
  /** The source row's value, unchanged. */
  | 'COPY'
  /**
   * The source row's value, unchanged — written only when it is not the
   * column's default, and otherwise left to that default. For a column added
   * with a default every existing row holds (TeachingRequirement.lessonLengths,
   * '{}' on every uniform row): naming it in every write would change the SQL,
   * and the planHash over the writes, of a school that never uses it.
   */
  | 'COPY_UNLESS_DEFAULT'
  /** The new year's id. */
  | 'TARGET_YEAR'
  /** The source group's successor (or intake twin) in the new year. */
  | 'MAP_GROUP'
  /**
   * The new block this run carried the source row's block into: the block of
   * the rows carried with it to the successor groups, or of those carried to
   * the intake twins. Written only for a row in a block, so a school that has
   * none writes what it always wrote. See rollover-plan.ts.
   */
  | 'MAP_BLOCK'
  /**
   * A parallel block's name, promoted as its rows' cohorts are: promoteName()
   * when every carried row's group, or for one without an årskurs the pupils
   * carried with it, moves one årskurs up ("Språkval åk 7" → "Språkval åk
   * 8"); the source's name for the intake twins' copy, or when the members
   * are in different årskurser; the source year's name after it when the
   * cohort's årskurs is unknown ("Språkval åk 7 (2026/27)"); and " (2)",
   * " (3)" … after a name another carried block already took.
   */
  | 'PROMOTE_BLOCK_NAME'
  /**
   * The copy, on the same side, of the block whose times the source block
   * takes (a term split's spring on its autumn), when that block is carried
   * too; null otherwise. Written after every copy exists, and only for a
   * block on another's times. See rollover-plan.ts.
   */
  | 'MAP_SAME_TIMES_BLOCK'
  /** The source row's own id: the predecessor link. */
  | 'SOURCE_ID'
  /** The source grade + 1 (null stays null; CARRY and INTAKE keep it). */
  | 'PROMOTE_GRADE'
  /** promoteName(), or the admin's override (src/common/year-rollover.ts). */
  | 'PROMOTE_NAME'
  /** mapDate(): whole-week shift, anchored at the year's bounds. */
  | 'SHIFT_DATE'
  /** proposeBreak(), or the dates the admin typed. */
  | 'BREAK_DATE'
  /** The teacher, unless the rollover clears them (inactive, twice, REFUSE). */
  | 'KEEP_TEACHER'
  /** The request: the new year's name, dates and graduating grade. */
  | 'FROM_REQUEST'
  /**
   * The new year's numbering (20261126091000): the source's, or TIOARIG when
   * the rollover crosses into HT 2028 and renumbers. Written only for a year
   * starting from 2028-07-01; an earlier one is left to the database's NIOARIG
   * and writes, and hashes, what it always did.
   */
  | 'NUMBERING'
  /**
   * A grade of the new year's timplan per årskurs: the grade above a source
   * row whose class moves up (g−1 → g), or a grade the source attaches. See
   * rollover-timplans.ts.
   */
  | 'COHORT_GRADE'
  /**
   * The plan that grade follows: the source row's for g−1 when a class moves
   * up from g−1, kept whatever its status; otherwise the newest DECIDED plan
   * that speaks for the grade, of the form of the grade's own source row and
   * of the lydelse the cohort entering the grade started under, or that own
   * row's plan when no decided plan does.
   */
  | 'COHORT_PLAN'
  /** The column's default (timestamps, isActive false). */
  | 'DEFAULT'
  /**
   * An uppdrag's label with every whole-token occurrence of its group's name
   * replaced by the successor's ("Mentor 7B" → "Mentor 8B"); the source label
   * when the group has no successor or the result would pass 80 characters.
   * See rollover-staffing.ts.
   */
  | 'PROMOTE_LABEL'
  /**
   * The uppdrag's group's successor through StudentGroup.predecessorId (never
   * an INTAKE twin), or null when it has none.
   */
  | 'FOLLOW_GROUP'
  /**
   * A NEW constraint holding one of the uppdrag's times in the new year, made
   * by dutySlotConstraintData: one link per time of the source uppdrag that is
   * on the solver's grid. The source's own constraints stay with their year.
   */
  | 'NEW_SLOT'
  /** The new uppdrag this run wrote for the source uppdrag the link's time belongs to. */
  | 'NEW_DUTY'
  /** The new timplanspost this run wrote for the source row the share belongs to. */
  | 'NEW_REQUIREMENT'
  /**
   * Written as null whatever the source row holds. An uppdrag's Från and Till:
   * a carried uppdrag runs the whole new year, and one whose Till ended
   * before the source year did is not carried at all (rollover-staffing.ts).
   */
  | 'CLEARED'
  /** DUTY_SLOT_REASON, the bare word a colleague may read; never the source row's reason. */
  | 'DUTY_SLOT_REASON'
  /**
   * Always null in a carried row, because of which rows are carried: a weekly
   * STUDENT_GROUP class rule has no user, no room and no date. Written as
   * null rather than "copied" so the write audit can tell a column the copy
   * forgot from one it never has a value for.
   */
  | 'NULL';

/** The rollover's write steps, in the order they run. */
export type RolloverStepName =
  | 'year'
  | 'groups'
  | 'members'
  | 'blocks'
  | 'requirements'
  | 'breaks'
  | 'classRules'
  | 'timplans'
  | 'employments'
  | 'duties';

export const ROLLOVER_STEP_ORDER: readonly RolloverStepName[] = [
  'year',
  'groups',
  'members',
  // Before the rows, which name the block they are carried into.
  'blocks',
  'requirements',
  'breaks',
  'classRules',
  'timplans',
  'employments',
  'duties',
];

/** The request switches an entry's carry can depend on. */
export type RolloverOption = 'carryStaffing';
export type RolloverOptions = Partial<Record<RolloverOption, boolean>>;

/** Another step that writes rows of the same table, with its own rules. */
export interface SecondWriter {
  step: RolloverStepName;
  rows: string;
  columns: Record<string, ColumnRule>;
}

export type Disposition =
  | { kind: 'ROOT'; columns: Record<string, ColumnRule>; step: 'year'; reason: string }
  | {
      kind: 'PROMOTED' | 'COPIED';
      columns: Record<string, ColumnRule>;
      step: RolloverStepName;
      reason: string;
      /** Carried only when the request turns this on. */
      option?: RolloverOption;
      /** What the entry is with its option off: a SKIPPED entry's reason and count. */
      whenOff?: { reason: string; previewCount: true };
      alsoWrittenBy?: SecondWriter[];
    }
  | { kind: 'AT_ACTIVATION'; reason: string }
  | { kind: 'SKIPPED'; reason: string; previewCount?: true }
  | { kind: 'FOLLOWS'; parent: string; reason: string };

const timestamps = { createdAt: 'DEFAULT', updatedAt: 'DEFAULT' } as const;

export const ROLLOVER_REGISTRY: Readonly<Record<string, Disposition>> = {
  AcademicYear: {
    kind: 'ROOT',
    step: 'year',
    reason: 'The new läsår itself, linked to the source by predecessorId.',
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      name: 'FROM_REQUEST',
      startDate: 'FROM_REQUEST',
      endDate: 'FROM_REQUEST',
      isActive: 'DEFAULT',
      predecessorId: 'SOURCE_ID',
      graduatingGradeLevel: 'FROM_REQUEST',
      gradeNumbering: 'NUMBERING',
      ...timestamps,
    },
  },

  StudentGroup: {
    kind: 'PROMOTED',
    step: 'groups',
    reason:
      'Classes move up a grade (7A becomes 8A) and keep a link to the group they continue; ' +
      'graduating and skipped groups get no successor, an INTAKE class opens beside its successor without one.',
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      academicYearId: 'TARGET_YEAR',
      name: 'PROMOTE_NAME',
      kind: 'COPY',
      gradeLevel: 'PROMOTE_GRADE',
      predecessorId: 'SOURCE_ID',
      // The SS12000 source's id of the old year's group (20261014100000).
      // Never carried: next year's class is another group at the source, with
      // its own id, and an id is unique per school. A sync LINKs the successor
      // when the source has it (an admin's apply), by name within its year.
      ss12000Id: 'DEFAULT',
      // Halvklasser (20261113090000): a half's class is its class's successor,
      // or the class's intake twin for the half's twin. Written only on a
      // half, in a second statement after the classes.
      halfOfId: 'MAP_GROUP',
      // Ersättande grupper (20261211090000): SvA7 becomes SvA8 and still
      // replaces Svenska — a subject is the school's, not the year's. Written
      // only where set, so a school whose groups replace nothing writes, and
      // hashes, what it always did.
      replacesSubjectId: 'COPY_UNLESS_DEFAULT',
      ...timestamps,
    },
  },

  StudentGroupMember: {
    kind: 'COPIED',
    step: 'members',
    reason:
      'A carried teaching group keeps its active pupils, except those whose home class graduates or has no successor.',
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      studentGroupId: 'MAP_GROUP',
      studentId: 'COPY',
      // The class of the half a membership is in: the trigger copies it from
      // the group whatever the writer sends, so the copy sends nothing.
      halfOfId: 'DEFAULT',
      createdAt: 'DEFAULT',
    },
  },

  TeachingRequirement: {
    kind: 'COPIED',
    step: 'requirements',
    reason:
      'Timplansposter follow their cohort: 7A’s rows become 8A’s, with the teacher kept where the staffing policy allows.',
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      academicYearId: 'TARGET_YEAR',
      subjectId: 'COPY',
      studentGroupId: 'MAP_GROUP',
      teacherId: 'KEEP_TEACHER',
      coTeacherId: 'KEEP_TEACHER',
      lessonsPerWeek: 'COPY',
      minutesPerLesson: 'COPY',
      lessonLengths: 'COPY_UNLESS_DEFAULT',
      minutesBefore: 'COPY',
      minutesAfter: 'COPY',
      // Ämnesfördelning: a row with its own rule keeps it; a row following its
      // subject (false, with no numbers — every row of every school until one
      // writes a rule) writes what it always wrote, and its planHash with it.
      ownDistribution: 'COPY_UNLESS_DEFAULT',
      maxLessonsPerDay: 'COPY_UNLESS_DEFAULT',
      minDaysBetween: 'COPY_UNLESS_DEFAULT',
      // Parallella block: the row joins its block's copy in the new year.
      blockId: 'MAP_BLOCK',
      teacherLoadPercent: 'COPY',
      coTeacherLoadPercent: 'COPY',
      recurrence: 'COPY',
      startDate: 'SHIFT_DATE',
      endDate: 'SHIFT_DATE',
      ...timestamps,
    },
  },

  TeachingRequirementShare: {
    kind: 'COPIED',
    step: 'requirements',
    reason:
      'Delade lektioner follow their timplanspost: Bo’s one of 7A’s three matematik is Bo’s one of 8A’s, with the teacher kept where the lead would be, and the share left without a teacher where the lead would be cleared.',
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      requirementId: 'NEW_REQUIREMENT',
      teacherId: 'KEEP_TEACHER',
      lessons: 'COPY',
      minutes: 'COPY',
      ...timestamps,
    },
  },

  // Förlagda poster (20270207090000): a child of a COPIED post that is not carried with it, so SKIPPED and not
  // FOLLOWS. Not counted in the preview: counting them is the rollover's own read, which a later change can add
  // (`previewCount: true`) with the count in rollover-source.
  TeachingRequirementPlacement: {
    kind: 'SKIPPED',
    reason:
      'A förläggning is a day, a time and a room the school gave one of a post’s lessons against this year’s ramtider, sittningar and classes; the new year has others, so the post is carried without them and its lessons are placed again where they still must be.',
  },

  // Släppt för motorn (20270226090000): the school's statement that Föreslå bemanning may move a post this year. A new year is a new
  // post with a new id and no row: the school decides again what the engine may touch, never inheriting a yes from last year.
  TeachingRequirementRelease: {
    kind: 'SKIPPED',
    reason:
      'Att en post är släppt för motorn är skolans besked för det här läsåret: det nya läsåret är nya poster, och skolan avgör på nytt vad Föreslå bemanning får flytta.',
  },

  // Rektorns bedömning av lärarens omfattning (20270306090000): the level a rektor placed a teacher at inside the ordinance's span (8 §) and an
  // exception registered under 11 §. Both are a decision about one läsår's teaching (its groups, its pupils, its stage mix), and an exception
  // under 11 § p. 1 is registered with the day the teacher took the initiative: the new year starts without one and the rektor decides again,
  // rather than a level or an exception being inherited from a year whose circumstances were other.
  AssignmentScopeAssessment: {
    kind: 'SKIPPED',
    reason:
      'Rektorns bedömning av var i förordningens spann en lärare ligger, och ett undantag enligt 11 §, gäller ett läsår och dess grupper och elever: det nya läsåret börjar utan bedömning, och rektorn avgör på nytt.',
  },

  // Förlagda block (20270218090000): as a post's förläggning, and for the same reason: a lesson of a block is a day and a time against this
  // year's ramtider and classes, and the room rows are the members' own choices for it. The block is carried without them.
  TeachingBlockPlacement: {
    kind: 'SKIPPED',
    reason:
      'A block’s förläggning is a day and a time the school gave one of the block’s lessons against this year’s ramtider, sittningar and classes; the new year has others, so the block is carried without them and its lessons are placed again where they still must be.',
  },
  TeachingBlockPlacementRoom: {
    kind: 'SKIPPED',
    reason:
      'A member’s own room for a block’s förläggning goes with the förläggning, which is not carried; the room is the engine’s to choose again.',
  },

  TeachingBlock: {
    kind: 'COPIED',
    step: 'blocks',
    reason:
      'A parallel block follows its timplansposter: Språkval åk 7 over Ty7, Fr7 and Sp7 becomes Språkval åk 8 over the rows carried to Ty8, Fr8 and Sp8.',
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      academicYearId: 'TARGET_YEAR',
      name: 'PROMOTE_BLOCK_NAME',
      sameTimesAsBlockId: 'MAP_SAME_TIMES_BLOCK',
      ...timestamps,
    },
  },

  SchoolBreak: {
    kind: 'COPIED',
    step: 'breaks',
    reason:
      'Lov are carried only when ticked, at proposed dates the admin can edit: jullov and påsklov do not follow week numbers.',
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      academicYearId: 'TARGET_YEAR',
      name: 'COPY',
      kind: 'COPY',
      startDate: 'BREAK_DATE',
      endDate: 'BREAK_DATE',
      minGradeLevel: 'COPY',
      maxGradeLevel: 'COPY',
      ...timestamps,
    },
  },

  AvailabilityConstraint: {
    kind: 'COPIED',
    step: 'classRules',
    reason:
      'Weekly class rules move to the successor group; dated rows belong to a day of the old year, ' +
      'and TEACHER, ROOM and GRADE_LEVEL rows carry no year at all. TEACHER rows are written only as uppdrag ' +
      'slots, by the duties step; a teacher’s own rows have no year and are never written.',
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      resourceType: 'COPY',
      userId: 'NULL',
      roomId: 'NULL',
      studentGroupId: 'MAP_GROUP',
      minGradeLevel: 'COPY',
      maxGradeLevel: 'COPY',
      dayOfWeek: 'COPY',
      date: 'NULL',
      startTime: 'COPY',
      endTime: 'COPY',
      type: 'COPY',
      reason: 'COPY',
      ...timestamps,
    },
    alsoWrittenBy: [
      {
        step: 'duties',
        rows: "resourceType = 'TEACHER': a carried uppdrag's slot, a new row for the duty's teacher",
        columns: {
          id: 'NEW_ID',
          schoolId: 'COPY',
          resourceType: 'COPY',
          userId: 'COPY',
          roomId: 'NULL',
          studentGroupId: 'NULL',
          minGradeLevel: 'NULL',
          maxGradeLevel: 'NULL',
          dayOfWeek: 'COPY',
          date: 'NULL',
          startTime: 'COPY',
          endTime: 'COPY',
          type: 'COPY',
          reason: 'DUTY_SLOT_REASON',
          ...timestamps,
        },
      },
    ],
  },

  AcademicYearTimplan: {
    kind: 'PROMOTED',
    step: 'timplans',
    reason:
      'Timplan per årskurs follows the cohort: next year’s åk g follows the plan this year’s åk g−1 follows when a class ' +
      'moves up from it, a draft included; a grade no class moves into takes the newest decided plan that speaks for it, ' +
      'as a new läsår does, or keeps its own plan when no decided plan does.',
    columns: {
      schoolId: 'COPY',
      academicYearId: 'TARGET_YEAR',
      gradeLevel: 'COHORT_GRADE',
      localTimplanId: 'COHORT_PLAN',
      ...timestamps,
    },
  },

  User: {
    kind: 'AT_ACTIVATION',
    reason:
      'A pupil’s home class (studentGroupId) moves when the new year is activated, not at the rollover: the old year is still running.',
  },

  /**
   * Who sat in which class (timplan P4). The rollover writes no history and
   * moves no pupil; the activation's moves are what the Users trigger
   * records, in the activation's own transaction (migration 20261010120000),
   * and the old year's segments stay with the old year as its record.
   */
  StudentEnrollment: {
    kind: 'AT_ACTIVATION',
    reason:
      'A pupil’s class history is written by the database when the activation moves them; the rollover writes none, and the old year’s history stays with it.',
  },

  /**
   * A change of class or an end of school planned for a day (20270508090000): it names a class of the year it was made in, and the database refuses one
   * whose class is not of the active year. The rollover moves the pupils itself.
   */
  PupilChange: {
    kind: 'SKIPPED',
    reason:
      'A planned change names a class of the old year and is not carried; one still waiting after the year change is planned again against the new classes.',
  },

  MasterLesson: {
    kind: 'SKIPPED',
    previewCount: true,
    // M9 (Ett schema som start): the rows stay with the old year, and Generera can start from them (last year's lessons under each
    // class's successor), which is what this used to say they were not a valid start for.
    reason:
      'A weekly schedule is generated for the new year’s groups and rooms, so last year’s lessons are not copied as rows, locked ones included. Generera can start from them instead, held where they were under each class’s successor (Utgå från ett schema).',
  },
  MasterLessonGroup: {
    kind: 'FOLLOWS',
    parent: 'MasterLesson',
    reason: 'The extra classes of a lesson that is not carried.',
  },
  MasterLessonStudent: {
    kind: 'FOLLOWS',
    parent: 'MasterLesson',
    reason: 'The named pupils of a lesson that is not carried.',
  },
  CalendarLesson: {
    kind: 'SKIPPED',
    reason: 'Dated lessons of the old year; the new year publishes its own calendar from its own schedule.',
  },
  CalendarLessonGroup: {
    kind: 'FOLLOWS',
    parent: 'CalendarLesson',
    reason: 'The extra classes of a dated lesson of the old year.',
  },
  CalendarLessonStudent: {
    kind: 'FOLLOWS',
    parent: 'CalendarLesson',
    reason: 'The named pupils of a dated lesson of the old year.',
  },
  CalendarLessonTeacher: {
    kind: 'FOLLOWS',
    parent: 'CalendarLesson',
    reason: 'The teacher assignments of a dated lesson of the old year.',
  },
  AttendanceRecord: {
    kind: 'FOLLOWS',
    parent: 'CalendarLesson',
    reason: 'Närvaro recorded on the old year’s lessons stays with them, as history.',
  },
  /**
   * Lektionslogg (20261203090000): what an old lesson was about, its
   * homework and the note its substitute was left. Keyed by the lesson, not
   * the year, so not in the set this registry must cover; written down all
   * the same, as a FOLLOWS of its real parent.
   */
  LessonLog: {
    kind: 'FOLLOWS',
    parent: 'CalendarLesson',
    reason: 'Ämne och läxa written on the old year’s lessons stay with them: they are that year’s klassbok.',
  },
  LessonSubstituteNote: {
    kind: 'FOLLOWS',
    parent: 'CalendarLesson',
    reason: 'A note to the substitute of an old year’s lesson stays with the lesson it was written for.',
  },
  /** Kommande (20270419090000): a test or a hand-in is a date of the old year. */
  ComingTask: {
    kind: 'SKIPPED',
    reason: 'Prov och inlämningar with a date in the old year; the new year’s are added by those who teach it.',
  },
  CalendarRast: {
    kind: 'SKIPPED',
    reason: 'Dated raster of the old year; the new year’s are placed when its calendar is published.',
  },
  CalendarLunch: {
    kind: 'SKIPPED',
    reason: 'Dated lunches of the old year; the new year’s are placed when its calendar is published.',
  },
  LunchSitting: {
    kind: 'SKIPPED',
    previewCount: true,
    reason:
      'Lunch sittings are placed against the new year’s schedule; hand-pinned sittings are counted so they can be pinned again.',
  },
  TeacherEmployment: {
    kind: 'COPIED',
    step: 'employments',
    option: 'carryStaffing',
    reason:
      'Tjänster carry into the next year when the admin asks for them ("Ta med tjänster och uppdrag"): ' +
      'an active TEACHER or SCHOOL_ADMIN keeps percent, nedsättning, contract, target, deltid in days and signature, ' +
      'and the preview names every nedsättning, target override and day limit, which are often agreed for one year.',
    whenOff: {
      reason: 'Tjänster are rolled by staffing Fas 5, which decides what a post carries into the next year.',
      previewCount: true,
    },
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      userId: 'COPY',
      academicYearId: 'TARGET_YEAR',
      employmentPercent: 'COPY',
      reductionPercent: 'COPY',
      contractKind: 'COPY',
      teachingTargetMinutesPerWeek: 'COPY',
      signature: 'COPY',
      note: 'COPY',
      // A new post, a new key: the next year's Duties are named by its own (20261104090000).
      ss12000StretchKey: 'DEFAULT',
      // Anställningsform and karriärtjänst (20261111090000) belong to the
      // person's employment, not to the year: a tillsvidare stays one, and a
      // förstelärare is appointed for years. Null for a school that does not
      // record them, and then not named in the write (the planHash stays).
      employmentForm: 'COPY_UNLESS_DEFAULT',
      firstTeacherPercent: 'COPY_UNLESS_DEFAULT',
      lecturerPercent: 'COPY_UNLESS_DEFAULT',
      // Deltid in days (20261123090000) carries with the post, from the post
      // itself: a period never states it, so the post's is the one in force
      // on the year's last day. Like a nedsättning it is often agreed for a
      // year, so the preview names every post that carries one
      // (withDayLimit), to the deciders it is shown to. Null on most posts,
      // and then not named in the write (the planHash stays).
      maxTeachingDaysPerWeek: 'COPY_UNLESS_DEFAULT',
      // The limit on teaching in a row (20261218090000) travels the same way,
      // as a pair: both columns are copied, or neither is named in the write.
      // It is the days' sibling, HR data on the post, agreed for a year like
      // them, and so the preview names every post that carries one
      // (withStretchLimit) to the deciders it is shown to. A period never
      // states it either.
      maxConsecutiveTeachingMinutes: 'COPY_UNLESS_DEFAULT',
      consecutiveBreakMinutes: 'COPY_UNLESS_DEFAULT',
      // Löne-id (20270206090000): the payroll system's number belongs to the
      // anställning, which goes on into the next year like the signature. Null
      // on a post the school has written none for, and then not named in the
      // write (the planHash stays). Unlike the signature it is unique nowhere,
      // so no other post can hold it already.
      payrollNumber: 'COPY_UNLESS_DEFAULT',
      ...timestamps,
    },
  },
  TeacherDuty: {
    kind: 'COPIED',
    step: 'duties',
    option: 'carryStaffing',
    reason:
      'Uppdrag carry with the tjänster: a mentorskap follows its class to the successor ("Mentor 7B" becomes ' +
      '"Mentor 8B") and is left behind with a class that graduates or ends; another uppdrag of such a class is ' +
      'carried without it; one whose Till ended before the year did is left behind; a carried uppdrag runs the ' +
      'whole new year, and each of its times becomes a new time of the new year.',
    whenOff: {
      reason:
        'Uppdrag and their blocked slots are rolled by staffing Fas 5 (mentorskap through the group link); ' +
        'until then the new year has none, and the preview says how many slots that frees.',
      previewCount: true,
    },
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      userId: 'COPY',
      academicYearId: 'TARGET_YEAR',
      kind: 'COPY',
      label: 'PROMOTE_LABEL',
      minutesPerWeek: 'COPY',
      countsAsTeaching: 'COPY',
      subjectId: 'COPY',
      studentGroupId: 'FOLLOW_GROUP',
      validFrom: 'CLEARED',
      validTo: 'CLEARED',
      note: 'COPY',
      ...timestamps,
    },
  },
  /**
   * An uppdrag's times (20261017090000): one link per time, a child of the
   * carried uppdrag and so carried with it, by the same step and option.
   */
  TeacherDutySlot: {
    kind: 'COPIED',
    step: 'duties',
    option: 'carryStaffing',
    reason:
      'Each time of a carried uppdrag on the schedule’s grid becomes a new time of the new year, linking the new ' +
      'uppdrag to a new constraint of its teacher; a time off the grid is left behind and named.',
    whenOff: {
      reason: 'An uppdrag’s fixed times stay with the uppdrag, which is left behind; the preview counts them.',
      previewCount: true,
    },
    columns: {
      id: 'NEW_ID',
      schoolId: 'COPY',
      teacherDutyId: 'NEW_DUTY',
      availabilityConstraintId: 'NEW_SLOT',
      createdAt: 'DEFAULT',
    },
  },
  ScheduleVersion: {
    kind: 'SKIPPED',
    reason: 'Saved snapshots of the old year’s schedule are its history, not a starting point.',
  },
  ScheduleChangeLog: {
    kind: 'SKIPPED',
    reason: 'The change log of the old year’s schedule is its history and stays with it.',
  },
  OptimizationJob: {
    kind: 'SKIPPED',
    reason: 'Generation runs of the old year are its history; the new year runs its own.',
  },
  ScheduleCandidateRun: {
    kind: 'SKIPPED',
    reason: 'Candidates of the old year’s schedule were solved from its draft; they live a week and are never a starting point.',
  },
  ScheduleCandidate: {
    kind: 'FOLLOWS',
    parent: 'ScheduleCandidateRun',
    reason: 'A candidate belongs to its run, which is not carried.',
  },
  StaffingSearchRun: {
    kind: 'SKIPPED',
    reason: 'A search for the choice of teachers was made against the old year’s week; it lives a day and is never a starting point.',
  },
  // Överlämningen (20270413090000): the new year's posts carry the successor already (the post's teacher is carried), and the dates of the old year's
  // handovers are its history.
  TeacherHandover: {
    kind: 'SKIPPED',
    reason: 'A handover moved the old year’s posts from a date; the new year’s posts carry the successor already.',
  },
  TeacherHandoverPost: {
    kind: 'SKIPPED',
    reason: 'What a post was before a handover’s date is the old year’s history.',
  },
  TeacherHandoverPostShare: {
    kind: 'FOLLOWS',
    parent: 'TeacherHandoverPost',
    reason: 'The shares of a post’s history, which is not carried.',
  },
  TeacherHandoverItem: {
    kind: 'FOLLOWS',
    parent: 'TeacherHandover',
    reason: 'What a handover’s run wrote in the old year, for Ångra allt.',
  },
  FirstScheduleRun: {
    kind: 'SKIPPED',
    reason: 'A run that laid the old year’s week is its history; it lives a month and is never a starting point.',
  },
  /**
   * Klasslärarens schema (20270128090000). An appointment names a teacher for
   * ONE class of ONE läsår, in the name of the administrator who made it, and
   * next year's classes are other rows: the new year's appointments are made
   * again, by someone who then answers for them. The open hours are the
   * schemaläggare's decision about the old year's raster, and the drafts are
   * changes to the old year's lessons that were never published.
   */
  ClassTeacherAppointment: {
    kind: 'SKIPPED',
    reason:
      'A klasslärare is appointed for one class of one läsår, by the administrator the work then runs as; next year has other classes and is appointed again.',
  },
  ClassTeacherOpenTime: {
    kind: 'SKIPPED',
    reason: 'The hours open to klasslärare are the schemaläggare’s decision about the old year’s schedule and are opened again for the new one.',
  },
  ClassTeacherChange: {
    kind: 'SKIPPED',
    reason: 'Drafts of changes to the old year’s lessons; a draft that was never published stays with the year it was written for.',
  },
  /**
   * Not carried, and not counted in the preview. A credit is the school's
   * decision about ONE date of the old year ("the friluftsdag 25 September
   * counts as 300 min idrott"); next year's friluftsdagar fall on other dates
   * and are decided again. Carrying one to a guessed date would credit
   * minutes for a day that may hold no friluftsdag at all — overstating the
   * delivered time, which is the very figure Skolinspektionen checks. The lov
   * that carry are where the breaks page offers "Räkna tid för dagen" again.
   */
  TimplanCredit: {
    kind: 'SKIPPED',
    reason:
      'A credit is the school’s decision about one date of the old year; next year’s friluftsdagar have their own dates and are decided again.',
  },
  /**
   * Not carried, and not counted. The history of a post (staffing Fas 3) is a
   * record of what the old year's tjänst WAS, version by version, cited by
   * that year's samverkan protokoll; copied into the new year it would claim
   * changes nobody made there. A post carried with `carryStaffing` starts the
   * new year's history itself — the trigger logs it as created, by the admin
   * who ran the rollover.
   */
  /**
   * A post's periods (20261022120000) are this year's changes to this year's
   * post, and no period row is copied: the carried post is the post as it
   * stands at the year's end (planStaffingCarry). The period in force on the
   * last day, its Till empty or that day, gives its three figures to the post
   * the new year gets; one whose Till is earlier ended in this year. The
   * preview names both.
   */
  TeacherEmploymentPeriod: {
    kind: 'SKIPPED',
    reason:
      'A period changes this year’s post from a date. No period is copied: the period in force on the last day becomes ' +
      'the carried post’s figures, and one that ended before it is not carried.',
  },
  TeacherEmploymentLog: {
    kind: 'SKIPPED',
    reason:
      'The history of the old year’s tjänster is that year’s record; a carried tjänst starts the new year’s history as created.',
  },
  /**
   * Not carried, and not counted. The school's published "Undervisningstid"
   * (timplan P4) is a snapshot computed for the year that was active; the card
   * stops showing it once another year is activated, and the new year's is
   * published again from the new year's figures.
   */
  TimplanStatementPublication: {
    kind: 'SKIPPED',
    reason:
      'The pupils’ published undervisningstid is a snapshot of the old year; the new year’s is published again from its own figures.',
  },
  TimplanStatement: {
    kind: 'FOLLOWS',
    parent: 'TimplanStatementPublication',
    reason: 'The rows of a statement that is not carried.',
  },
  /**
   * Publicering (20261011090000): a publication says which grundschema was
   * valid over which dates of ITS year. The new year has published nothing
   * yet; its first publication starts its own timeline.
   */
  TimetablePublication: {
    kind: 'SKIPPED',
    reason: 'The old year’s publications and their validity stay with it; the new year is published on its own.',
  },
  PublishedLesson: {
    kind: 'FOLLOWS',
    parent: 'TimetablePublication',
    reason: 'The lessons a publication of the old year published.',
  },
  PublishedLunchSitting: {
    kind: 'FOLLOWS',
    parent: 'TimetablePublication',
    reason: 'The meals a publication of the old year published (20261011130000).',
  },
  /**
   * Bulk avbokning (20261011110000): a batch is a decision about dates of
   * ITS year — prao in week 12 — and its rows are that year's lessons.
   */
  CancellationBatch: {
    kind: 'SKIPPED',
    reason: 'A bulk avbokning cancelled dates of the old year; the new year has its own.',
  },
  CancellationBatchLesson: {
    kind: 'FOLLOWS',
    parent: 'CancellationBatch',
    reason: 'The lessons a batch of the old year cancelled.',
  },
  CancellationBatchCredit: {
    kind: 'FOLLOWS',
    parent: 'CancellationBatch',
    reason: 'The credits a batch of the old year handed off.',
  },
  /**
   * Schemabrytande aktivitet (20270101090000): the avbokning it owns is dated
   * to its year, and so are its replacement lessons and the teachers named
   * for that year's classes. The new year has its own activities.
   */
  ScheduleActivity: {
    kind: 'SKIPPED',
    reason: 'An activity cancelled and replaced dates of the old year; the new year has its own.',
  },
  ScheduleActivityTeacher: {
    kind: 'FOLLOWS',
    parent: 'ScheduleActivity',
    reason: 'The teachers named responsible for the old year’s classes during an activity.',
  },
  ScheduleActivityLesson: {
    kind: 'FOLLOWS',
    parent: 'ScheduleActivity',
    reason: 'The replacement lessons an activity of the old year wrote.',
  },
  /**
   * Provplanering (20270127090000): an exam is of its year, and what it laid
   * (an activity, bookings, invigilators) dated that year's days. The school's
   * decisions (ExamPlanSettings) and the rooms it lets exams be written in
   * (ExamRooms) are the school's, not a year's, and stay where they are.
   */
  Exam: {
    kind: 'SKIPPED',
    reason: 'An exam asked for and laid dates of the old year; the new year has its own exams.',
  },
  ExamGroup: {
    kind: 'FOLLOWS',
    parent: 'Exam',
    reason: 'The classes and groups an exam of the old year was for.',
  },
  ExamSitting: {
    kind: 'FOLLOWS',
    parent: 'Exam',
    reason: 'The rooms an exam of the old year was written in.',
  },
  ExamInvigilator: {
    kind: 'FOLLOWS',
    parent: 'ExamSitting',
    reason: 'The teachers who kept watch at an exam of the old year.',
  },
  /**
   * The public viewer (20261011120000): a share link names a class or a
   * year's index of classes, so it is the old year's; the new year's classes
   * are shared again, by links of their own.
   */
  PublicTimetableLink: {
    kind: 'SKIPPED',
    reason: 'A share link of the old year names its classes; the new year is shared with links of its own.',
  },
  PublicationPendingRemoval: {
    kind: 'FOLLOWS',
    parent: 'CalendarLesson',
    reason: 'A dated lesson of the old year whose template a draft deleted; it stays with its lesson.',
  },  /**
   * Which SS12000 Duty a teacher held in the old year (20261014100000). A
   * source's duties are its own records, dated by the source; the new year's
   * links are what the next applied sync writes for the new active year.
   */
  Ss12000DutyLink: {
    kind: 'SKIPPED',
    reason:
      'A teacher’s duty at the school’s student register is that register’s record for the year; the new year’s links come from the next sync.',
  },
  /**
   * Rastvaktsschema (20261207090000): a pass names a teacher, a weekday and a
   * time of the old year's breaks. The areas are the school's and stay; the
   * new year's schedule is planned against its own staff and rasts.
   */
  SupervisionShift: {
    kind: 'SKIPPED',
    reason:
      'The rastvaktsschema is the old year’s: the new year’s passes are planned against its own staff and rasts; the areas stay.',
  },
  /**
   * Frånvarostatistik över tid (20270121090000): the sums of a class's month,
   * counted by a nightly job from that month's lessons and marks, with no
   * pupil in a row. A class of the old year stays (the activation closes it,
   * it does not delete it) and keeps its months: they are the history the
   * statistics read three läsår back, and the cohort is followed from class to
   * class by predecessorId, not by copying a row.
   */
  AbsenceStatsMonth: {
    kind: 'SKIPPED',
    reason:
      'The sums of the old year’s months stay with the old year’s classes, which the activation closes and keeps; the new year’s classes get their own months from the nightly count of their own lessons.',
  },
};

const isOn = (disposition: Disposition, options: RolloverOptions): boolean =>
  !('option' in disposition) || disposition.option === undefined || options[disposition.option] === true;

/** The models the rollover writes with these options, with their step. */
export function carriedModels(options: RolloverOptions = {}): { model: string; step: RolloverStepName }[] {
  return Object.entries(ROLLOVER_REGISTRY).flatMap(([model, disposition]) =>
    (disposition.kind === 'ROOT' || disposition.kind === 'PROMOTED' || disposition.kind === 'COPIED') &&
    isOn(disposition, options)
      ? [{ model, step: disposition.step }]
      : [],
  );
}

/**
 * The SKIPPED and FOLLOWS entries, as the preview lists them — and, with its
 * option off, an optional carry as its `whenOff` describes it, in its place.
 */
export function skippedModels(options: RolloverOptions = {}): { model: string; reason: string; counted: boolean }[] {
  return Object.entries(ROLLOVER_REGISTRY).flatMap(([model, disposition]) => {
    if (disposition.kind === 'SKIPPED') {
      return [{ model, reason: disposition.reason, counted: disposition.previewCount === true }];
    }
    if (disposition.kind === 'FOLLOWS') return [{ model, reason: disposition.reason, counted: false }];
    if ((disposition.kind === 'PROMOTED' || disposition.kind === 'COPIED') && !isOn(disposition, options)) {
      return disposition.whenOff
        ? [{ model, reason: disposition.whenOff.reason, counted: disposition.whenOff.previewCount === true }]
        : [];
    }
    return [];
  });
}
