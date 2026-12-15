import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { conflictPairsOf, planProvskola, type WeekDocument } from '../../prisma/provskola';
import { pristine } from '../../test/utils/pristine-source';
import type { DemoSpec } from './demo-guard';

/*
 * PROVSKOLAN (M12): a week of the corpus as the rows of a school. `planProvskola` is what `db:seed-provskola` writes, and the week the repo holds
 * (prisma/provskola-vecka.json, the generator's own with invented names) must come out of it as the school the engine was given: the same posts, the same
 * lessons to lay, the same pairs of groups that share a pupil, and a group as big as the post says.
 */

const SPEC: DemoSpec = { slug: 'provskolan', name: 'Provskolan', domain: 'provskolan.example.com' };
const week = JSON.parse(readFileSync(pristine(join(__dirname, '../../prisma/provskola-vecka.json')), 'utf8')) as WeekDocument & { conflictPairs: number };
const blockWeek = JSON.parse(readFileSync(pristine(join(__dirname, '../../prisma/provskola-vecka-block.json')), 'utf8')) as WeekDocument & { conflictPairs: number };

describe('the week the repo holds, as the rows of a school', () => {
  const rows = planProvskola(week, SPEC);

  it('has every post and every lesson the week asks to lay', () => {
    expect(rows.requirements).toHaveLength(week.request.requirements.length);
    expect(rows.requirements.reduce((sum, row) => sum + row.lessonsPerWeek, 0)).toBe(week.lessonCount);
    expect(week.lessonCount).toBe(724);
  });

  it('makes classes of years 4 to 9 and the rest as teaching groups with no year of their own', () => {
    const classes = rows.groups.filter((group) => group.kind === 'CLASS');
    expect(classes).toHaveLength(week.request.groups.length);
    expect(new Set(classes.map((group) => group.gradeLevel))).toEqual(new Set([4, 5, 6, 7, 8, 9]));
    expect(rows.groups.filter((group) => group.kind === 'TEACHING_GROUP').every((group) => group.gradeLevel === null)).toBe(true);
    expect(new Set(rows.groups.map((group) => group.name)).size).toBe(rows.groups.length);
  });

  it('has as many pupils as the lists say, each in one class', () => {
    expect(rows.pupils).toHaveLength((week.cohortSizes ?? []).reduce((sum, size) => sum + size, 0));
    const classIds = new Set(rows.groups.filter((group) => group.kind === 'CLASS').map((group) => group.id));
    expect(rows.pupils.every((pupil) => classIds.has(pupil.classId))).toBe(true);
    expect(rows.pupils.flatMap((pupil) => pupil.groupIds).every((id) => !classIds.has(id))).toBe(true);
  });

  it('has the pairs of groups that share a pupil that the engine was given', () => {
    expect(conflictPairsOf(rows)).toHaveLength(week.conflictPairs);
  });

  it('has every group as big as its post says', () => {
    const size = new Map<string, number>();
    for (const pupil of rows.pupils) for (const id of [pupil.classId, ...pupil.groupIds]) size.set(id, (size.get(id) ?? 0) + 1);
    const idOfDoc = new Map([...rows.docIdOf].map(([rowId, docId]) => [docId, rowId]));
    for (const requirement of week.request.requirements) {
      expect(size.get(idOfDoc.get(requirement.studentGroupId)!)).toBe(requirement['studentGroupSize']);
    }
  });

  it('refers only to what it makes, and names no teacher twice', () => {
    const known = new Set([...rows.subjects, ...rows.groups, ...rows.teachers].map((row) => row.id));
    for (const requirement of rows.requirements) {
      expect(known.has(requirement.subjectId) && known.has(requirement.studentGroupId)).toBe(true);
      if (requirement.teacherId !== null) expect(known.has(requirement.teacherId)).toBe(true);
    }
    expect(rows.unavailable.every((entry) => known.has(entry.teacherId))).toBe(true);
    expect(new Set(rows.teachers.map((teacher) => teacher.email)).size).toBe(rows.teachers.length);
  });

  it('puts every person at the spec’s domain, once, in a name nobody has', () => {
    const everyone = [rows.admin, ...rows.teachers, ...rows.pupils];
    expect(everyone.every((person) => person.email.endsWith(`@${SPEC.domain}`))).toBe(true);
    expect(new Set(everyone.map((person) => person.email.toLowerCase())).size).toBe(everyone.length);
    expect(everyone.every((person) => /^[a-z0-9.-]+@/.test(person.email))).toBe(true);
    expect(rows.pupils.every((pupil) => pupil.firstName === 'Elev' && /^\d{4}$/.test(pupil.lastName))).toBe(true);
  });

  it('makes the room types the subjects need, and the rooms of the types the week has', () => {
    expect(new Set(rows.subjects.map((subject) => subject.requiredRoomType).filter((type) => type !== null))).toEqual(
      new Set(['Laborationssal', 'Gymnastiksal', 'Musiksal', 'Hemkunskapssal', 'Bildsal', 'Trä- och metallslöjd']),
    );
    expect(rows.rooms).toHaveLength(week.request.rooms.length);
    expect(rows.rooms.every((room) => rows.roomTypes.includes(room.roomType))).toBe(true);
    expect(new Set(rows.rooms.map((room) => room.name)).size).toBe(rows.rooms.length);
  });

  it('names the rooms so that a name says nothing of a room’s kind, unless asked to name them by it', () => {
    // The board puts a lesson that asks for no kind of room in the first room by name that fits as well as any other (roomsByFit): a name that starts with the kind
    // puts the art room and the gymnasium first, and the lessons that do not need them fill them (DEPLOYMENT §35.15).
    const firstTen = [...rows.rooms].sort((a, b) => a.name.localeCompare(b.name, 'sv')).slice(0, 10);
    expect(rows.rooms.every((room) => /^Sal \d\d$/.test(room.name))).toBe(true);
    expect(new Set(firstTen.map((room) => room.roomType)).size).toBeGreaterThan(1);
    const byType = planProvskola(week, SPEC, { roomNames: 'BY_TYPE' });
    expect(byType.rooms.map((room) => room.name)).toContain('Gymnastiksal 1');
    expect([...byType.rooms].sort((a, b) => a.name.localeCompare(b.name, 'sv'))[0]!.name).toBe('Bildsal 1');
  });

  it('gives a teaching group the lowest year of its members’ classes only when asked to', () => {
    const none = planProvskola(week, SPEC);
    expect(none.groups.filter((group) => group.kind === 'TEACHING_GROUP').every((group) => group.gradeLevel === null)).toBe(true);
    const years = planProvskola(week, SPEC, { teachingGroupYears: true });
    const classYear = new Map(years.groups.filter((group) => group.kind === 'CLASS').map((group) => [group.id, group.gradeLevel!]));
    const lowest = new Map<string, number>();
    for (const pupil of years.pupils) for (const id of pupil.groupIds) lowest.set(id, Math.min(lowest.get(id) ?? 99, classYear.get(pupil.classId)!));
    const teaching = years.groups.filter((group) => group.kind === 'TEACHING_GROUP');
    expect(teaching.length).toBeGreaterThan(100);
    for (const group of teaching) expect(group.gradeLevel).toBe(lowest.get(group.id));
  });

  it('keeps the frame times with their changeover, and the teachers’ unavailable times', () => {
    expect(rows.frames).toHaveLength(5);
    expect(rows.frames.every((frame) => frame.changeoverMinutes === 5 && frame.minGradeLevel === 4 && frame.maxGradeLevel === 9)).toBe(true);
    expect(rows.unavailable).toHaveLength(week.request.constraints!.length);
    expect(rows.lunch).toEqual({ start: '10:30:00', end: '13:00:00', minutes: 15, maxLessonsPerDayPerGroup: 7 });
  });
});

describe('a week without labels, or without the pupils counted', () => {
  const small = (over: Partial<WeekDocument> = {}): WeekDocument => ({
    name: 'liten',
    request: {
      requirements: [
        { id: 'r1', subjectId: 's1', studentGroupId: 'a', teacherId: 't1', lessonsPerWeek: 2, minutesPerLesson: 60 },
        { id: 'r2', subjectId: 's2', studentGroupId: 'g', teacherId: 't2', lessonsPerWeek: 1, minutesPerLesson: 60, requiredRoomType: 'LABORATORY' },
      ],
      groups: [
        { id: 'a', lunchHeadcount: 5, minGradeLevel: 7, maxGradeLevel: 7 },
        { id: 'b', lunchHeadcount: 4, minGradeLevel: 7, maxGradeLevel: 7 },
      ],
      rooms: [{ id: 'room', capacity: 30, type: 'CLASSROOM' }],
    },
    cohorts: [['a'], ['a', 'g'], ['b', 'g']],
    ...over,
  });

  it('names what the labels do not, by number, and splits a class’s headcount over its lists', () => {
    const rows = planProvskola(small(), SPEC);
    expect(rows.subjects.map((subject) => subject.name)).toEqual(['Ämne 01', 'Ämne 02']);
    expect(rows.groups.map((group) => group.name)).toEqual(['Klass 7-001', 'Klass 7-002', 'Grupp 001']);
    expect(rows.teachers.map((teacher) => teacher.lastName)).toEqual(['001', '002']);
    // class a: five pupils over two lists (3 and 2); class b: four over one.
    expect(rows.pupils).toHaveLength(9);
    expect(rows.pupils.filter((pupil) => pupil.groupIds.length === 1)).toHaveLength(2 + 4);
  });

  it('refuses a pupil list that names two classes or none', () => {
    expect(() => planProvskola(small({ cohorts: [['a', 'b']] }), SPEC)).toThrow('names 2 classes');
    expect(() => planProvskola(small({ cohorts: [['g']] }), SPEC)).toThrow('names 0 classes');
  });

  it('refuses what the rows have no place for, so that no other week is measured', () => {
    const withField = (field: string, value: unknown) => {
      const doc = small();
      doc.request.requirements[0] = { ...doc.request.requirements[0]!, [field]: value };
      return doc;
    };
    for (const field of ['periods', 'pinnedLessons', 'lessonLengths', 'maxLessonsPerDay', 'minDaysBetween', 'lessonTeacherIds', 'pupilGroupId']) {
      expect(() => planProvskola(withField(field, 'x'), SPEC)).toThrow(field);
    }
    expect(() => planProvskola(withField('lockedDays', [1]), SPEC)).toThrow('locked days');
    const rasts = small();
    rasts.request['rasts'] = [{}];
    expect(() => planProvskola(rasts, SPEC)).toThrow('rasts');
    const started = small();
    started.request['startLessons'] = [{}];
    expect(() => planProvskola(started, SPEC)).toThrow('startLessons');
    const placed = small();
    placed.request['placements'] = { blocks: [] };
    expect(() => planProvskola(placed, SPEC)).toThrow('placements');
    const other = small();
    other.request.constraints = [{ resourceKind: 'ROOM', resourceId: 'room', dayOfWeek: 1, startTime: '08:00:00', endTime: '09:00:00', kind: 'UNAVAILABLE' }];
    expect(() => planProvskola(other, SPEC)).toThrow('a ROOM');
  });

  it('refuses a subject that needs a room type in one post and not in another, and a type it has no name for', () => {
    const both = small();
    both.request.requirements.push({ id: 'r3', subjectId: 's2', studentGroupId: 'a', teacherId: 't2', lessonsPerWeek: 1, minutesPerLesson: 60 });
    expect(() => planProvskola(both, SPEC)).toThrow('one post and not in another');
    const odd = small();
    odd.request.requirements[1] = { ...odd.request.requirements[1]!, requiredRoomType: 'POOL' };
    expect(() => planProvskola(odd, SPEC)).toThrow('POOL');
  });
});

describe('a room of the kind OTHER', () => {
  it('is made as the school\u2019s Övrigt, for the room and for the subject that asks for it', () => {
    const doc: WeekDocument = {
      name: 'liten',
      request: {
        requirements: [{ id: 'r1', subjectId: 's1', studentGroupId: 'a', teacherId: 't1', lessonsPerWeek: 1, minutesPerLesson: 60, requiredRoomType: 'OTHER' }],
        groups: [{ id: 'a', lunchHeadcount: 4, minGradeLevel: 7, maxGradeLevel: 7 }],
        rooms: [{ id: 'room', capacity: 30, type: 'OTHER' }],
      },
      cohorts: [['a']],
    };
    const rows = planProvskola(doc, SPEC);
    expect(rows.rooms.map((room) => room.roomType)).toEqual(['Övrigt']);
    expect(rows.subjects.map((subject) => subject.requiredRoomType)).toEqual(['Övrigt']);
    expect(rows.roomTypes).toContain('Övrigt');
  });
});

describe('a week with parallel blocks, and posts on odd or even weeks', () => {
  const rows = planProvskola(blockWeek, SPEC);

  it('makes a block of each year\u2019s language choice and gives its posts the block, and every other post none', () => {
    expect(blockWeek.request.requirements.filter((requirement) => requirement.blockId).length).toBe(9);
    expect(rows.blocks.map((block) => block.name)).toEqual(['Block sprakval 7', 'Block sprakval 8', 'Block sprakval 9']);
    expect(new Set(rows.blocks.map((block) => block.id)).size).toBe(3);
    const inBlock = rows.requirements.filter((requirement) => requirement.blockId !== null);
    expect(inBlock).toHaveLength(9);
    for (const block of rows.blocks) expect(inBlock.filter((requirement) => requirement.blockId === block.id)).toHaveLength(3);
    expect(rows.requirements.every((requirement) => requirement.recurrence === 'ALL_WEEKS')).toBe(true);
  });

  it('is the week the engine was given: the lessons, the pairs of groups that share a pupil and every group as big as its post says', () => {
    expect(rows.requirements.reduce((sum, row) => sum + row.lessonsPerWeek, 0)).toBe(blockWeek.lessonCount);
    expect(conflictPairsOf(rows)).toHaveLength(blockWeek.conflictPairs);
    const size = new Map<string, number>();
    for (const pupil of rows.pupils) for (const id of [pupil.classId, ...pupil.groupIds]) size.set(id, (size.get(id) ?? 0) + 1);
    const idOfDoc = new Map([...rows.docIdOf].map(([rowId, docId]) => [docId, rowId]));
    for (const requirement of blockWeek.request.requirements) expect(size.get(idOfDoc.get(requirement.studentGroupId)!)).toBe(requirement['studentGroupSize']);
  });

  it('keeps a post on odd or even weeks as it is, and refuses a recurrence a school has no word for', () => {
    const doc: WeekDocument = {
      name: 'liten',
      request: {
        requirements: [
          { id: 'r1', subjectId: 's1', studentGroupId: 'a', teacherId: 't1', lessonsPerWeek: 1, minutesPerLesson: 60, recurrence: 'ODD_WEEKS' },
          { id: 'r2', subjectId: 's2', studentGroupId: 'a', teacherId: 't1', lessonsPerWeek: 1, minutesPerLesson: 60, recurrence: 'EVEN_WEEKS' },
          { id: 'r3', subjectId: 's3', studentGroupId: 'a', teacherId: 't1', lessonsPerWeek: 2, minutesPerLesson: 60 },
        ],
        groups: [{ id: 'a', lunchHeadcount: 4, minGradeLevel: 7, maxGradeLevel: 7 }],
        rooms: [{ id: 'room', capacity: 30, type: 'CLASSROOM' }],
      },
      cohorts: [['a']],
    };
    expect(planProvskola(doc, SPEC).requirements.map((requirement) => requirement.recurrence)).toEqual(['ODD_WEEKS', 'EVEN_WEEKS', 'ALL_WEEKS']);
    doc.request.requirements[2] = { ...doc.request.requirements[2]!, recurrence: 'EVERY_THIRD_WEEK' };
    expect(() => planProvskola(doc, SPEC)).toThrow('EVERY_THIRD_WEEK');
  });
});
