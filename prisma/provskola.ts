/**
 * Provskolan: a week of the corpus (or any week in the same document form) as a school in the database.
 *
 * M10 and M11 measured *Lägg det som går* on weeks that stood in memory (scripts/bench/first-schedule-fill.ts): the planner without the
 * judge, the database or *Ta in*. This is what lets the same weeks go through the gateway's own services, with the rows a school has:
 * a school, a läsår, subjects, rooms of their types, classes and teaching groups, pupils in them, teachers, the posts of the week
 * (`TeachingRequirement`), the teachers' unavailable times, the frame times with their changeover, and the lunch.
 *
 * A WEEK DOCUMENT is what `scripts/bench/first-schedule-export.py` writes (and `optimization-engine/benchmarks/form_week.py`, for a week
 * built on a school's form that lives outside the repo): `request` (requirements, groups, rooms, constraints, frameTimes, rules), `cohorts`
 * (the distinct lists of groups a pupil sits in, one per kind of pupil), `cohortSizes` (how many pupils have each list) and `labels` (what
 * the generator called each id). Names are made from the labels: they are the generator's, invented, and say a subject, a year and a
 * number. A document without labels gets numbered names. Nothing here reads a name, a number or a file of a real school: the document
 * does, and the path of one is the operator's (docs/DEPLOYMENT.md §35.15).
 * A post may be a part of a parallel block (`TeachingBlock`) and may run on odd or even weeks only (`recurrence`): the generator's week with a language choice has the first,
 * and M11's week built on a school's form has both. Terms (`periods`), pinned lessons, lesson lengths and locked days are still refused.
 *
 * The school's people are at the spec's domain (the guard of prisma/demo-reset.ts judges a school by it) and none has a login.
 *
 * `planProvskola` is pure, and the tests read it; `createProvskola` writes what it planned.
 */
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { DEFAULT_ROOM_TYPES } from '../src/resources/default-room-types';
import type { DemoSpec } from '../src/demo-school/demo-guard';

export type Db = Prisma.TransactionClient;

export interface WeekRequirement {
  id: string;
  subjectId: string;
  studentGroupId: string;
  teacherId?: string | null;
  coTeacherId?: string | null;
  lessonsPerWeek: number;
  minutesPerLesson: number;
  minutesBefore?: number;
  minutesAfter?: number;
  requiredRoomType?: string | null;
  /** The parallel block the post is a part of (`TeachingBlock`): its posts are laid at one time. */
  blockId?: string | null;
  /** `ALL_WEEKS` (the default), `ODD_WEEKS` or `EVEN_WEEKS`. */
  recurrence?: string | null;
  minGradeLevel?: number | null;
  maxGradeLevel?: number | null;
  /** Fields the builder does not read are refused when they would change the week: see `refuseWhatItWouldLose`. */
  [key: string]: unknown;
}

export interface WeekDocument {
  name: string;
  view?: string;
  lessonCount?: number;
  request: {
    requirements: WeekRequirement[];
    groups: Array<{ id: string; lunchHeadcount?: number; minGradeLevel: number; maxGradeLevel: number }>;
    rooms: Array<{ id: string; capacity?: number | null; type: string }>;
    constraints?: Array<{ resourceKind: string; resourceId: string; dayOfWeek: number; startTime: string; endTime: string; kind: string }>;
    frameTimes?: Array<{ minGradeLevel: number; maxGradeLevel: number; dayOfWeek: number; startTime: string; endTime: string; changeoverMinutes?: number }>;
    rules?: { lunchStartTime: string; lunchEndTime: string; lunchMinutes: number; maxLessonsPerDayPerGroup?: number };
    [key: string]: unknown;
  };
  cohorts: string[][];
  cohortSizes?: number[];
  labels?: Record<string, string>;
}

/** The engine's room type names, and the school's room types they are made as (the names a new school starts with). */
const ROOM_TYPE_NAME: Record<string, (typeof DEFAULT_ROOM_TYPES)[number]> = {
  CLASSROOM: 'Klassrum',
  LABORATORY: 'Laborationssal',
  GYMNASIUM: 'Gymnastiksal',
  KITCHEN: 'Hemkunskapssal',
  WORKSHOP: 'Trä- och metallslöjd',
  ART: 'Bildsal',
  MUSIC: 'Musiksal',
  OTHER: 'Övrigt',
};

/** What the generator's subject codes are called in a school. The others are named by their code. */
const SUBJECT_NAME: Record<string, string> = {
  MA: 'Matematik',
  SV: 'Svenska',
  EN: 'Engelska',
  NO: 'NO',
  SO: 'SO',
  IDH: 'Idrott',
  MU: 'Musik',
  BL: 'Bild',
  SL: 'Slöjd',
  HKK: 'Hem- och konsumentkunskap',
  TK: 'Teknik',
};

/** The reasons a week is refused: a field that the rows have no place for would be dropped, and the measurement would be of another week. */
const UNSUPPORTED_REQUIREMENT_FIELDS = [
  'periods',
  'pinnedLessons',
  'lessonLengths',
  'weekPattern',
  // The engine reads these too and the rows have a place for two of them, but this builder carries none: made without them the week would be another one.
  'maxLessonsPerDay',
  'minDaysBetween',
  'lessonTeacherIds',
  'pupilGroupId',
] as const;

const RECURRENCES = ['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const;

export interface PlannedRows {
  school: { name: string; slug: string; timezone: string };
  lunch: { start: string; end: string; minutes: number; maxLessonsPerDayPerGroup: number };
  roomTypes: string[];
  subjects: Array<{ id: string; name: string; code: string; requiredRoomType: string | null }>;
  /** The parallel blocks, by the name a school gives them (one for a year's choice of language, say). */
  blocks: Array<{ id: string; name: string }>;
  rooms: Array<{ id: string; name: string; code: string; capacity: number | null; roomType: string }>;
  groups: Array<{ id: string; name: string; kind: 'CLASS' | 'TEACHING_GROUP'; gradeLevel: number | null }>;
  /** Pupils: the class they are in, and the teaching groups. The id is made here; a pupil has no id in the week. */
  pupils: Array<{ id: string; firstName: string; lastName: string; email: string; classId: string; groupIds: string[] }>;
  teachers: Array<{ id: string; firstName: string; lastName: string; email: string }>;
  admin: { firstName: string; lastName: string; email: string };
  requirements: Array<{
    subjectId: string;
    studentGroupId: string;
    teacherId: string | null;
    coTeacherId: string | null;
    lessonsPerWeek: number;
    minutesPerLesson: number;
    minutesBefore: number;
    minutesAfter: number;
    blockId: string | null;
    recurrence: (typeof RECURRENCES)[number];
  }>;
  unavailable: Array<{ teacherId: string; dayOfWeek: number; startTime: string; endTime: string }>;
  frames: Array<{ minGradeLevel: number; maxGradeLevel: number; dayOfWeek: number; startTime: string; endTime: string; changeoverMinutes: number }>;
  /** The id a row has, and the id the document gave it (a group's, a teacher's, a subject's, a room's). */
  docIdOf: ReadonlyMap<string, string>;
}

const pad = (n: number, width = 3): string => String(n).padStart(width, '0');

/** `group-7A` → `7A`; `group-7-MA-1` → `7 MA 1`; `group-6-språkval-2` → `6 språkval 2`. */
function groupNameOf(label: string | undefined, isClass: boolean, fallback: string): string {
  if (label === undefined) return fallback;
  const rest = label.replace(/^group-/, '');
  return isClass ? rest : rest.replace(/-/g, ' ');
}

function subjectOf(label: string | undefined, index: number): { code: string; name: string } {
  if (label === undefined) return { code: `Ä${pad(index + 1, 2)}`, name: `Ämne ${pad(index + 1, 2)}` };
  const code = label.replace(/^subject-/, '');
  const language = /^M2-(\d+)$/.exec(code);
  if (language) return { code, name: `Moderna språk ${Number(language[1]) + 1}` };
  return { code, name: SUBJECT_NAME[code] ?? code };
}

/** The slug part of an address: lower case letters, digits and hyphens only. */
const slugOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function refuseWhatItWouldLose(doc: WeekDocument): void {
  for (const requirement of doc.request.requirements) {
    for (const field of UNSUPPORTED_REQUIREMENT_FIELDS) {
      if (requirement[field] !== undefined && requirement[field] !== null) {
        throw new Error(`The week ${doc.name} has a post with ${field}, which a school's rows are not made with here: it would be measured as another week.`);
      }
    }
    if (requirement.recurrence !== undefined && requirement.recurrence !== null && !(RECURRENCES as readonly string[]).includes(requirement.recurrence)) {
      throw new Error(`The week ${doc.name} has a post that recurs ${requirement.recurrence}, which a school's rows are not made with here.`);
    }
    if ((requirement['lockedDays'] as unknown[] | undefined)?.length) {
      throw new Error(`The week ${doc.name} has a post with locked days, which a school's rows are not made with here.`);
    }
  }
  for (const key of ['fixedLessons', 'previousLessons', 'startLessons', 'rasts', 'lunchServings', 'lunchPlacements', 'teacherWorkRules', 'teacherDayLimits', 'roomPreferences', 'siteTravelTimes']) {
    const value = doc.request[key];
    if (Array.isArray(value) && value.length > 0) throw new Error(`The week ${doc.name} has ${key}, which a school's rows are not made with here.`);
  }
  if (doc.request['placements'] !== undefined && doc.request['placements'] !== null) throw new Error(`The week ${doc.name} has placements, which a school's rows are not made with here.`);
  if (doc.request['lunchPerPeriod'] === true) throw new Error(`The week ${doc.name} has lunch per period, which a school's rows are not made with here.`);
}

export interface PlanOptions {
  /**
   * How the rooms are named. `MIXED` (the default): `Sal 01`, `Sal 02` … in the order of the document's ids, which has no relation to a room's type, so that a name says nothing of a
   * room's kind, as a number on a door often does not. `BY_TYPE`: `Bildsal 1`, `Gymnastiksal 1` … The board puts a lesson that asks for no kind of room in the first room by the
   * name among those that fit equally well (src/calendar/possible-times.ts, `roomsByFit`), and the corpus's rooms all hold 32: with the names by type, the first rooms are the
   * art room, the gymnasium and the kitchen, and the lessons that do not need them fill them (DEPLOYMENT §35.15). Since E18 (§35.20) a room of a kind that some subject demands comes after the
   * others for a lesson that asks for no kind, so the names no longer decide the share; the option stays as the arm of that measurement.
   */
  roomNames?: 'MIXED' | 'BY_TYPE';
  /**
   * Whether a teaching group is given a year (the school has filled in *Årskurs* for it): the lowest of its members' classes. Off by default: a teaching group has none of its own
   * (the demo school's Ma71, and what an import makes), and the board's rounds put the groups with no year last (web/lib/fill-rounds.ts; DEPLOYMENT §35.15).
   */
  teachingGroupYears?: boolean;
}

/** The rows of a week, with ids made here. Pure: the same document and spec give the same rows but for the ids. */
export function planProvskola(doc: WeekDocument, spec: DemoSpec, options: PlanOptions = {}): PlannedRows {
  refuseWhatItWouldLose(doc);
  const labels = doc.labels ?? {};
  const { requirements, groups: classGroups } = doc.request;
  const isClass = new Set(classGroups.map((group) => group.id));
  const idOf = new Map<string, string>();
  const made = (docId: string): string => {
    let id = idOf.get(docId);
    if (id === undefined) idOf.set(docId, (id = randomUUID()));
    return id;
  };

  // Subjects, and the room type each needs (the engine asks it of a post; a school holds it of the subject: it is one value for every post of a subject, checked).
  const subjectIds = [...new Set(requirements.map((requirement) => requirement.subjectId))].sort((a, b) => (labels[a] ?? a).localeCompare(labels[b] ?? b));
  const typeOfSubject = new Map<string, string | null>();
  for (const requirement of requirements) {
    const type = requirement.requiredRoomType ?? null;
    const seen = typeOfSubject.get(requirement.subjectId);
    if (seen !== undefined && seen !== type) throw new Error(`The subject ${labels[requirement.subjectId] ?? requirement.subjectId} needs a room type in one post and not in another: a school holds it of the subject.`);
    typeOfSubject.set(requirement.subjectId, type);
  }
  const subjects = subjectIds.map((docId, index) => {
    const { code, name } = subjectOf(labels[docId], index);
    const type = typeOfSubject.get(docId) ?? null;
    return { id: made(docId), name, code, requiredRoomType: type === null ? null : (ROOM_TYPE_NAME[type] ?? null) };
  });
  for (const requirement of requirements) {
    const type = requirement.requiredRoomType ?? null;
    if (type !== null && ROOM_TYPE_NAME[type] === undefined) throw new Error(`A post asks for the room type ${type}, which a school has no name for here.`);
  }

  // Parallel blocks: a block is a name, and the posts that name it are laid at one time. Named by the generator's label (`block-sprakval-7` is `Block sprakval 7`: the generator's labels are ASCII, and so are the names).
  const blockIds = [...new Set(requirements.map((requirement) => requirement.blockId).filter((id): id is string => typeof id === 'string'))].sort((a, b) =>
    (labels[a] ?? a).localeCompare(labels[b] ?? b, 'en', { numeric: true }),
  );
  const blocks = blockIds.map((docId, index) => ({ id: made(docId), name: labels[docId] ? `Block ${labels[docId]!.replace(/^block-/, '').replace(/-/g, ' ')}` : `Block ${pad(index + 1, 2)}` }));

  // Rooms, numbered by type.
  const perType = new Map<string, number>();
  const byType = options.roomNames === 'BY_TYPE';
  const rooms = [...doc.request.rooms]
    .sort((a, b) => (byType ? (labels[a.id] ?? a.id).localeCompare(labels[b.id] ?? b.id, 'en', { numeric: true }) : a.id < b.id ? -1 : 1))
    .map((room, index) => {
      const roomType = ROOM_TYPE_NAME[room.type];
      if (roomType === undefined) throw new Error(`A room has the type ${room.type}, which a school has no name for here.`);
      const nth = (perType.get(room.type) ?? 0) + 1;
      perType.set(room.type, nth);
      return {
        id: made(room.id),
        name: byType ? `${roomType} ${nth}` : `Sal ${pad(index + 1, 2)}`,
        code: `${room.type.slice(0, 3)}${nth}`,
        capacity: room.capacity ?? null,
        roomType,
      };
    });

  // Groups: the classes of `request.groups`, and every other group a post or a pupil names is a teaching group.
  const groupDocIds = new Set<string>([...isClass, ...requirements.map((requirement) => requirement.studentGroupId), ...doc.cohorts.flat()]);
  let teachingNo = 0;
  let classNo = 0;
  const gradeOfClass = new Map(classGroups.map((group) => [group.id, group.minGradeLevel]));
  const yearOfGroup = new Map<string, number>();
  if (options.teachingGroupYears === true) {
    for (const cohort of doc.cohorts) {
      const year = Math.min(...cohort.filter((id) => isClass.has(id)).map((id) => gradeOfClass.get(id)!));
      for (const id of cohort) if (!isClass.has(id)) yearOfGroup.set(id, Math.min(yearOfGroup.get(id) ?? year, year));
    }
  }
  const groups = [...groupDocIds]
    .sort((a, b) => Number(isClass.has(b)) - Number(isClass.has(a)) || (labels[a] ?? a).localeCompare(labels[b] ?? b, 'en', { numeric: true }))
    .map((docId) => {
      const klass = isClass.has(docId);
      if (klass) classNo += 1;
      else teachingNo += 1;
      return {
        id: made(docId),
        name: groupNameOf(labels[docId], klass, klass ? `Klass ${gradeOfClass.get(docId)}-${pad(classNo)}` : `Grupp ${pad(teachingNo)}`),
        kind: klass ? ('CLASS' as const) : ('TEACHING_GROUP' as const),
        // A teaching group has no year of its own unless the school gave it one (`teachingGroupYears`): its members' classes' is its year (the board reads that from them).
        gradeLevel: klass ? (gradeOfClass.get(docId) ?? null) : (yearOfGroup.get(docId) ?? null),
      };
    });

  // Pupils: each distinct list of groups has `cohortSizes[i]` of them. A document without sizes gets a class's headcount split over its lists.
  const sizes = doc.cohortSizes ?? sizesFromHeadcount(doc);
  const pupils: PlannedRows['pupils'] = [];
  doc.cohorts.forEach((cohort, index) => {
    const classes = cohort.filter((groupId) => isClass.has(groupId));
    if (classes.length !== 1) throw new Error(`A pupil list of the week names ${classes.length} classes: a pupil is in one.`);
    for (let nth = 0; nth < (sizes[index] ?? 0); nth += 1) {
      const number = pupils.length + 1;
      pupils.push({
        id: randomUUID(),
        firstName: 'Elev',
        lastName: pad(number, 4),
        email: `elev-${pad(number, 4)}@${spec.domain}`,
        classId: made(classes[0]!),
        groupIds: cohort.filter((groupId) => !isClass.has(groupId)).map(made),
      });
    }
  });

  // Teachers: every one a post or an unavailable time names.
  const teacherDocIds = [
    ...new Set([
      ...requirements.flatMap((requirement) => [requirement.teacherId, requirement.coTeacherId ?? null]),
      ...(doc.request.constraints ?? []).filter((constraint) => constraint.resourceKind === 'TEACHER').map((constraint) => constraint.resourceId),
    ].filter((id): id is string => typeof id === 'string')),
  ].sort((a, b) => (labels[a] ?? a).localeCompare(labels[b] ?? b, 'en', { numeric: true }));
  const teachers = teacherDocIds.map((docId, index) => {
    const label = labels[docId]?.replace(/^teacher-/, '') ?? pad(index + 1);
    return { id: made(docId), firstName: 'Lärare', lastName: label, email: `larare-${slugOf(label)}@${spec.domain}` };
  });

  const unavailable = (doc.request.constraints ?? [])
    .filter((constraint) => constraint.resourceKind === 'TEACHER' && constraint.kind === 'UNAVAILABLE')
    .map((constraint) => ({ teacherId: made(constraint.resourceId), dayOfWeek: constraint.dayOfWeek, startTime: constraint.startTime, endTime: constraint.endTime }));
  const otherConstraint = (doc.request.constraints ?? []).find((constraint) => constraint.resourceKind !== 'TEACHER' || constraint.kind !== 'UNAVAILABLE');
  if (otherConstraint) throw new Error(`The week has a ${otherConstraint.kind} on a ${otherConstraint.resourceKind}, which a school's rows are not made with here.`);

  const rules = doc.request.rules ?? { lunchStartTime: '11:00:00', lunchEndTime: '13:00:00', lunchMinutes: 30, maxLessonsPerDayPerGroup: 7 };
  return {
    school: { name: spec.name, slug: spec.slug, timezone: 'Europe/Stockholm' },
    lunch: { start: rules.lunchStartTime, end: rules.lunchEndTime, minutes: rules.lunchMinutes, maxLessonsPerDayPerGroup: rules.maxLessonsPerDayPerGroup ?? 7 },
    roomTypes: [...DEFAULT_ROOM_TYPES],
    subjects,
    blocks,
    rooms,
    groups,
    pupils,
    teachers,
    admin: { firstName: 'Admin', lastName: 'Provskola', email: `admin@${spec.domain}` },
    requirements: requirements.map((requirement) => ({
      subjectId: made(requirement.subjectId),
      studentGroupId: made(requirement.studentGroupId),
      teacherId: requirement.teacherId ? made(requirement.teacherId) : null,
      coTeacherId: requirement.coTeacherId ? made(requirement.coTeacherId) : null,
      lessonsPerWeek: requirement.lessonsPerWeek,
      minutesPerLesson: requirement.minutesPerLesson,
      minutesBefore: requirement.minutesBefore ?? 0,
      minutesAfter: requirement.minutesAfter ?? 0,
      blockId: requirement.blockId ? made(requirement.blockId) : null,
      recurrence: (requirement.recurrence ?? 'ALL_WEEKS') as (typeof RECURRENCES)[number],
    })),
    unavailable,
    frames: (doc.request.frameTimes ?? []).map((frame) => ({ ...frame, changeoverMinutes: frame.changeoverMinutes ?? 0 })),
    docIdOf: new Map([...idOf].map(([docId, rowId]) => [rowId, docId] as const)),
  };
}

/** A document that does not say how many pupils have each list: a class's `lunchHeadcount`, split over the lists that name it (the first ones one more). */
function sizesFromHeadcount(doc: WeekDocument): number[] {
  const headcount = new Map(doc.request.groups.map((group) => [group.id, group.lunchHeadcount ?? 0]));
  const listsOf = new Map<string, number[]>();
  doc.cohorts.forEach((cohort, index) => {
    for (const groupId of cohort) if (headcount.has(groupId)) listsOf.set(groupId, [...(listsOf.get(groupId) ?? []), index]);
  });
  const sizes = new Array<number>(doc.cohorts.length).fill(0);
  for (const [groupId, lists] of listsOf) {
    const total = headcount.get(groupId) ?? 0;
    lists.forEach((cohortIndex, position) => {
      sizes[cohortIndex] = Math.floor(total / lists.length) + (position < total % lists.length ? 1 : 0);
    });
  }
  return sizes;
}

/** The week's pairs of groups that share a pupil, by the document's ids: what the engine is given as `groupConflicts`, from the pupils the rows have. */
export function conflictPairsOf(rows: Pick<PlannedRows, 'pupils' | 'docIdOf'>): Array<[string, string]> {
  const docId = (id: string): string => rows.docIdOf.get(id) ?? id;
  const pairs = new Set<string>();
  for (const pupil of rows.pupils) {
    const ids = [docId(pupil.classId), ...pupil.groupIds.map(docId)].sort();
    for (let a = 0; a < ids.length; a += 1) for (let b = a + 1; b < ids.length; b += 1) pairs.add(`${ids[a]}|${ids[b]}`);
  }
  return [...pairs].sort().map((pair) => pair.split('|') as [string, string]);
}

const time = (clock: string): Date => {
  const [h, m, s] = clock.split(':').map(Number);
  const date = new Date(0);
  date.setUTCHours(h ?? 0, m ?? 0, s ?? 0, 0);
  return date;
};

function currentSchoolYear(): { name: string; startDate: Date; endDate: Date } {
  const now = new Date();
  const startYear = now.getUTCMonth() >= 7 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  return { name: `${startYear}/${startYear + 1}`, startDate: new Date(Date.UTC(startYear, 7, 15)), endDate: new Date(Date.UTC(startYear + 1, 5, 12)) };
}

export interface ProvskolaSummary {
  schoolId: string;
  schoolName: string;
  academicYearId: string;
  adminUserId: string;
  week: string;
  subjects: number;
  blocks: number;
  rooms: number;
  classes: number;
  teachingGroups: number;
  teachers: number;
  pupils: number;
  requirements: number;
  lessons: number;
}

/** The lines `npm run db:seed-provskola` prints when it has made the school. Counts and the week's name only. */
export function describeProvskola(summary: ProvskolaSummary): string {
  return [
    `Provskolan seeded: ${summary.schoolName} (${summary.schoolId})`,
    `  week:            ${summary.week}`,
    `  subjects:        ${summary.subjects}`,
    `  blocks:          ${summary.blocks}`,
    `  rooms:           ${summary.rooms}`,
    `  classes:         ${summary.classes}`,
    `  teaching groups: ${summary.teachingGroups}`,
    `  teachers:        ${summary.teachers}`,
    `  pupils:          ${summary.pupils}`,
    `  posts:           ${summary.requirements} (${summary.lessons} lessons a week to lay)`,
    '',
    'Nothing is laid on the board. Run the week through the board: npm run bench:first-schedule-judge (docs/DEPLOYMENT.md §35.15).',
  ].join('\n');
}

const chunks = <T>(list: readonly T[], size = 1000): T[][] => {
  const out: T[][] = [];
  for (let at = 0; at < list.length; at += size) out.push(list.slice(at, at + size));
  return out;
};

/** Writes the rows of `planProvskola` in a transaction the caller holds. */
export async function createProvskola(tx: Db, doc: WeekDocument, spec: DemoSpec, options: PlanOptions = {}): Promise<ProvskolaSummary> {
  const rows = planProvskola(doc, spec, options);
  const school = await tx.school.create({ data: rows.school });
  const schoolId = school.id;
  const year = await tx.academicYear.create({ data: { schoolId, ...currentSchoolYear(), gradeNumbering: 'NIOARIG', isActive: true } });
  await tx.lunchSetting.create({
    data: {
      schoolId,
      lunchEnabled: true,
      lunchStartTime: time(rows.lunch.start),
      lunchEndTime: time(rows.lunch.end),
      lunchMinutes: rows.lunch.minutes,
      maxLessonsPerDayPerGroup: rows.lunch.maxLessonsPerDayPerGroup,
    },
  });
  await tx.frameTime.createMany({
    data: rows.frames.map((frame) => ({ schoolId, ...frame, startTime: time(frame.startTime), endTime: time(frame.endTime) })),
  });

  await tx.roomType.createMany({ data: rows.roomTypes.map((name) => ({ schoolId, name })), skipDuplicates: true });
  const typeId = new Map((await tx.roomType.findMany({ where: { schoolId } })).map((type) => [type.name, type.id]));
  await tx.subject.createMany({
    data: rows.subjects.map((subject) => ({
      id: subject.id,
      schoolId,
      name: subject.name,
      code: subject.code,
      requiredRoomTypeId: subject.requiredRoomType === null ? null : (typeId.get(subject.requiredRoomType) ?? null),
    })),
  });
  await tx.room.createMany({
    data: rows.rooms.map((room) => ({ id: room.id, schoolId, name: room.name, code: room.code, capacity: room.capacity, roomTypeId: typeId.get(room.roomType) ?? null })),
  });
  await tx.studentGroup.createMany({
    data: rows.groups.map((group) => ({ id: group.id, schoolId, academicYearId: year.id, name: group.name, kind: group.kind, gradeLevel: group.gradeLevel })),
  });

  const person = (role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', who: { firstName: string; lastName: string; email: string }, extra: Record<string, unknown> = {}) => ({
    schoolId,
    authId: randomUUID(),
    role,
    firstName: who.firstName,
    lastName: who.lastName,
    email: who.email,
    ...extra,
  });
  const admin = await tx.user.create({ data: person('SCHOOL_ADMIN', rows.admin) });
  await tx.user.createMany({ data: rows.teachers.map((teacher) => ({ id: teacher.id, ...person('TEACHER', teacher) })) });
  for (const part of chunks(rows.pupils)) {
    await tx.user.createMany({ data: part.map((pupil) => ({ id: pupil.id, ...person('STUDENT', pupil, { studentGroupId: pupil.classId }) })) });
  }
  const members = rows.pupils.flatMap((pupil) => pupil.groupIds.map((studentGroupId) => ({ schoolId, studentGroupId, studentId: pupil.id })));
  for (const part of chunks(members)) await tx.studentGroupMember.createMany({ data: part });

  if (rows.blocks.length > 0) {
    await tx.teachingBlock.createMany({ data: rows.blocks.map((block) => ({ id: block.id, schoolId, academicYearId: year.id, name: block.name })) });
  }
  for (const part of chunks(rows.requirements)) {
    await tx.teachingRequirement.createMany({ data: part.map((requirement) => ({ schoolId, academicYearId: year.id, ...requirement })) });
  }
  await tx.availabilityConstraint.createMany({
    data: rows.unavailable.map((entry) => ({
      schoolId,
      resourceType: 'TEACHER' as const,
      userId: entry.teacherId,
      dayOfWeek: entry.dayOfWeek,
      startTime: time(entry.startTime),
      endTime: time(entry.endTime),
      type: 'UNAVAILABLE' as const,
      reason: 'Provskolan: lärarens fria tid',
    })),
  });

  return {
    schoolId,
    schoolName: rows.school.name,
    academicYearId: year.id,
    adminUserId: admin.id,
    week: doc.name,
    subjects: rows.subjects.length,
    blocks: rows.blocks.length,
    rooms: rows.rooms.length,
    classes: rows.groups.filter((group) => group.kind === 'CLASS').length,
    teachingGroups: rows.groups.filter((group) => group.kind === 'TEACHING_GROUP').length,
    teachers: rows.teachers.length,
    pupils: rows.pupils.length,
    requirements: rows.requirements.length,
    lessons: rows.requirements.reduce((sum, requirement) => sum + requirement.lessonsPerWeek, 0),
  };
}
