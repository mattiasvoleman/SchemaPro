import { IntlMessageFormat } from "intl-messageformat";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { PROBLEM_CODES } from "@/lib/problem-codes";
import { runEnding } from "./run-ending";

/*
 * HOW A RUN THAT GAVE NO ANSWER IS SAID (omgång 13, M2). The page shows the sentence this picks: one that says as
 * much of the gateway's figures as it has, and the plain one each ending always had where it has none.
 */

describe("an engine ceiling that fell (ENGINE_TIMED_OUT)", () => {
  it("says the step the solve was in, with its seconds and the seconds since the request came in, in that order", () => {
    expect(
      runEnding("ENGINE_TIMED_OUT", { ceilingSeconds: 230, stage: "SEARCH_CLONE", stageSeconds: 160, elapsedSeconds: 230 }),
    ).toEqual({
      key: "ENGINE_TIMED_OUT_AT",
      values: { ceilingSeconds: 230, stage: "SEARCH_CLONE", stageSeconds: 160, elapsedSeconds: 230 },
    });
  });

  it.each(["PRECHECKS", "START", "BUILD", "SITES", "SEARCH_CLEAN", "YEARS", "SEARCH_CLONE", "PROBE"])("knows the step %s", (stage) => {
    expect(runEnding("ENGINE_TIMED_OUT", { ceilingSeconds: 40, stage, stageSeconds: 1, elapsedSeconds: 2 })?.key).toBe(
      "ENGINE_TIMED_OUT_AT",
    );
  });

  it("says the ceiling alone from an engine that names no step", () => {
    expect(runEnding("ENGINE_TIMED_OUT", { ceilingSeconds: 230 })).toEqual({
      key: "ENGINE_TIMED_OUT_CEILING",
      values: { ceilingSeconds: 230 },
    });
  });

  it("says the plain sentence when nothing is known, as every run before the figures did", () => {
    expect(runEnding("ENGINE_TIMED_OUT", null)).toEqual({ key: "ENGINE_TIMED_OUT" });
    expect(runEnding("ENGINE_TIMED_OUT", undefined)).toEqual({ key: "ENGINE_TIMED_OUT" });
    expect(runEnding("ENGINE_TIMED_OUT", {})).toEqual({ key: "ENGINE_TIMED_OUT" });
  });

  it("says the step only with all three of its figures, and only for a step it has a sentence for", () => {
    const said = { ceilingSeconds: 230, stage: "BUILD", stageSeconds: 4, elapsedSeconds: 5 };
    for (const without of ["stageSeconds", "elapsedSeconds", "stage"]) {
      const params: Record<string, string | number> = { ...said };
      delete params[without];
      expect(runEnding("ENGINE_TIMED_OUT", params)?.key).toBe("ENGINE_TIMED_OUT_CEILING");
    }
    expect(runEnding("ENGINE_TIMED_OUT", { ...said, stage: "THINKING" })?.key).toBe("ENGINE_TIMED_OUT_CEILING");
    expect(runEnding("ENGINE_TIMED_OUT", { ...said, stage: 7 })?.key).toBe("ENGINE_TIMED_OUT_CEILING");
  });

  it("does not say a figure that is not a number of seconds", () => {
    expect(runEnding("ENGINE_TIMED_OUT", { ceilingSeconds: "230" })).toEqual({ key: "ENGINE_TIMED_OUT" });
    expect(runEnding("ENGINE_TIMED_OUT", { ceilingSeconds: -1 })).toEqual({ key: "ENGINE_TIMED_OUT" });
    expect(runEnding("ENGINE_TIMED_OUT", { ceilingSeconds: Number.NaN })).toEqual({ key: "ENGINE_TIMED_OUT" });
    expect(runEnding("ENGINE_TIMED_OUT", { ceilingSeconds: Number.POSITIVE_INFINITY })).toEqual({ key: "ENGINE_TIMED_OUT" });
    // Zero seconds is a figure: a step that had just begun.
    expect(
      runEnding("ENGINE_TIMED_OUT", { ceilingSeconds: 230, stage: "PROBE", stageSeconds: 0, elapsedSeconds: 0 })?.key,
    ).toBe("ENGINE_TIMED_OUT_AT");
  });
});

describe("the API's own wait that ran out (ENGINE_WAIT_EXPIRED)", () => {
  it("says a wait shorter than the engine can need as that, and not the school's to fix", () => {
    expect(runEnding("ENGINE_WAIT_EXPIRED", { waitSeconds: 120, engineCeilingSeconds: 230 })).toEqual({
      key: "ENGINE_WAIT_EXPIRED_SHORT",
      values: { waitSeconds: 120, engineCeilingSeconds: 230 },
    });
  });

  it("says only the wait when it was as long as the engine says it can need, or the engine has not said", () => {
    expect(runEnding("ENGINE_WAIT_EXPIRED", { waitSeconds: 230, engineCeilingSeconds: 230 })).toEqual({
      key: "ENGINE_WAIT_EXPIRED_AFTER",
      values: { waitSeconds: 230 },
    });
    expect(runEnding("ENGINE_WAIT_EXPIRED", { waitSeconds: 240 })).toEqual({
      key: "ENGINE_WAIT_EXPIRED_AFTER",
      values: { waitSeconds: 240 },
    });
  });

  it("says the plain sentence when the wait is not known", () => {
    expect(runEnding("ENGINE_WAIT_EXPIRED", null)).toEqual({ key: "ENGINE_WAIT_EXPIRED" });
    expect(runEnding("ENGINE_WAIT_EXPIRED", { engineCeilingSeconds: 230 })).toEqual({ key: "ENGINE_WAIT_EXPIRED" });
  });
});

describe("the road between the service and the engine closed the call (ENGINE_PATH_CLOSED)", () => {
  it("says how long the call went on and what the road holds, where both are known", () => {
    expect(runEnding("ENGINE_PATH_CLOSED", { elapsedSeconds: 303, pathLimitSeconds: 300, engineCeilingSeconds: 590 })).toEqual({
      key: "ENGINE_PATH_CLOSED_AFTER",
      values: { elapsedSeconds: 303, pathLimitSeconds: 300 },
    });
  });

  it("says the plain sentence when either figure is missing or is not a number of seconds: the two go together or not at all", () => {
    expect(runEnding("ENGINE_PATH_CLOSED", null)).toEqual({ key: "ENGINE_PATH_CLOSED" });
    expect(runEnding("ENGINE_PATH_CLOSED", { elapsedSeconds: 303 })).toEqual({ key: "ENGINE_PATH_CLOSED" });
    expect(runEnding("ENGINE_PATH_CLOSED", { pathLimitSeconds: 300 })).toEqual({ key: "ENGINE_PATH_CLOSED" });
    expect(runEnding("ENGINE_PATH_CLOSED", { elapsedSeconds: "303", pathLimitSeconds: 300 })).toEqual({ key: "ENGINE_PATH_CLOSED" });
    expect(runEnding("ENGINE_PATH_CLOSED", { elapsedSeconds: -1, pathLimitSeconds: 300 })).toEqual({ key: "ENGINE_PATH_CLOSED" });
  });
});

describe("an engine that was not reached, and a run that was abandoned", () => {
  it("says the engine was not reached with no figure", () => {
    expect(runEnding("ENGINE_NOT_REACHED", null)).toEqual({ key: "ENGINE_NOT_REACHED" });
  });

  it("says how long an abandoned run had gone on when it was last heard from, where it is known", () => {
    expect(runEnding("ENGINE_RUN_ABANDONED", { lastSeenSeconds: 150 })).toEqual({
      key: "ENGINE_RUN_ABANDONED_AFTER",
      values: { lastSeenSeconds: 150 },
    });
    expect(runEnding("ENGINE_RUN_ABANDONED", null)).toEqual({ key: "ENGINE_RUN_ABANDONED" });
    expect(runEnding("ENGINE_RUN_ABANDONED", { lastSeenSeconds: "150" })).toEqual({ key: "ENGINE_RUN_ABANDONED" });
  });
});

describe("a code that is not one of these endings", () => {
  it.each([
    null,
    "GENERATE_STALE",
    "SCHEDULE_BUSY",
    "ENGINE_LACKS_PERIODS",
    "ENGINE_LACKS_PINNED_LESSONS",
    "ENGINE_MEALS_INCONSISTENT",
    "ENGINE_ERROR",
    "",
    // Not in the registry, and not a property of an object either.
    "NO_SUCH_CODE_ANYWHERE",
    "constructor",
    "toString",
  ])("is left to the page (%s)", (code) => {
    expect(runEnding(code, { ceilingSeconds: 230 })).toBeNull();
  });
});

describe("a code the gateway's catalogue has and this file does not name (K2b, g726 LÅG-6)", () => {
  // A run stores the code of the throw that ended it: a request the gateway found not valid, a class that was gone. Said as a refused run, in the reader's language.
  it.each(["REQUEST_NOT_VALID", "STUDENT_GROUP_NOT_FOUND", "SUBJECT_NOT_FOUND", "ROOM_NOT_FOUND"])("%s is said as a refused run", (code) => {
    expect(PROBLEM_CODES, code).toHaveProperty(code);
    expect(runEnding(code, null, true)).toEqual({ key: "GENERATE_REFUSED" });
    expect(runEnding(code, { reason: "TO_MUST_NOT_BE_BEFORE" }, true)).toEqual({ key: "GENERATE_REFUSED" });
  });

  // The page asks for an ending of a request it made as well (the refusal of starting a run, page.tsx startRun): a throttle's wait, a permission and a login are said by apiErrorText there.
  it.each(["TOO_MANY_REQUESTS", "ACTION_NOT_PERMITTED", "ACCESS_DENIED", "NO_SCHOOL_ON_ACCOUNT", "AUTH_TOKEN_INVALID", "REQUEST_NOT_VALID", "STUDENT_GROUP_NOT_FOUND"])(
    "%s of a request is left to apiErrorText, which says it",
    (code) => {
      expect(PROBLEM_CODES, code).toHaveProperty(code);
      expect(runEnding(code, { seconds: 60 })).toBeNull();
    },
  );

  it("leaves to the page every code the page says itself, whether or not the registry has it", () => {
    for (const code of ["GENERATE_STALE", "SCHEDULE_BUSY", "ENGINE_LACKS_PERIODS", "ENGINE_LACKS_PINNED_LESSONS", "ENGINE_MEALS_INCONSISTENT"]) {
      expect(runEnding(code, null, true), code).toBeNull();
    }
  });

  it("never shadows a sentence of the engine's own catalogue, which the page says after this", () => {
    const engine = (sv as { engineMessages: Record<string, string> }).engineMessages;
    expect(Object.keys(engine).length).toBeGreaterThan(100);
    for (const code of Object.keys(engine)) expect(Object.prototype.hasOwnProperty.call(PROBLEM_CODES, code), code).toBe(false);
  });
});

describe("what a school reads when the API's own wait ran out short of the engine (ENGINE_WAIT_EXPIRED_SHORT)", () => {
  const say = (messages: unknown, locale: string, values: Record<string, number>): string =>
    new IntlMessageFormat(
      (messages as { scheduleCandidates: { jobErrors: Record<string, string> } }).scheduleCandidates.jobErrors.ENGINE_WAIT_EXPIRED_SHORT!,
      locale,
    ).format(values) as string;
  const values = { waitSeconds: 120, engineCeilingSeconds: 230 };

  it("names both figures and the advice, which is to contact whoever runs the service", () => {
    for (const [messages, locale, advice] of [
      [sv, "sv", /Hör av dig till den som driver tjänsten\./],
      [en, "en", /Contact whoever runs the service\./],
    ] as const) {
      const sentence = say(messages, locale, values);
      expect(sentence, locale).toContain("120");
      expect(sentence, locale).toContain("230");
      expect(sentence, locale).toMatch(advice);
    }
  });

  it("does not name the length of the wait as the cause: since the engine is sent the caller's deadline, a wait that still ran out is as likely a hung engine or a hung network", () => {
    // True of an older engine, which does not take `deadlineSeconds`, and of nothing else that is always the case.
    for (const [messages, locale] of [[sv, "sv"], [en, "en"]] as const) {
      const sentence = say(messages, locale, values);
      expect(sentence, locale).not.toMatch(/inställning|setting/i);
      expect(sentence, locale).not.toMatch(/inget i ditt schema|nothing in your timetable/i);
    }
  });

  it("does not say that the engine needs the time, which is how the cause was read before: the engine's figure is said as its own limit, and the advice is the one its sibling gives", () => {
    // A request that carries its deadline is answered inside it, so "which can need up to N s" was the cause under another name; and the
    // engine may go on working after the wait, which ENGINE_WAIT_EXPIRED_AFTER says and this sentence did not.
    for (const [messages, locale, needs, wait] of [
      [sv, "sv", /behöva/, /vänta några minuter innan du kör Generera igen/],
      [en, "en", /\bneed\b/, /wait a few minutes before you run Generate again/],
    ] as const) {
      const sentence = say(messages, locale, values);
      expect(sentence, locale).not.toMatch(needs);
      expect(sentence, locale).toMatch(wait);
    }
  });

  it("says what it cannot tell, and the three things it may be", () => {
    expect(say(sv, "sv", values)).toMatch(/syns inte härifrån/);
    expect(say(sv, "sv", values)).toMatch(/för kort för en äldre motor/);
    expect(say(sv, "sv", values)).toMatch(/motorn eller nätet mellan tjänsten och motorn kan ha hängt sig/);
    expect(say(en, "en", values)).toMatch(/cannot be told from here/);
    expect(say(en, "en", values)).toMatch(/too short for an older engine/);
    expect(say(en, "en", values)).toMatch(/the engine, or the network between the service and the engine, may have hung/);
  });
});

describe("what a school reads when the road closed the call (ENGINE_PATH_CLOSED_AFTER)", () => {
  const say = (messages: unknown, locale: string, values: Record<string, number>): string =>
    new IntlMessageFormat(
      (messages as { scheduleCandidates: { jobErrors: Record<string, string> } }).scheduleCandidates.jobErrors.ENGINE_PATH_CLOSED_AFTER!,
      locale,
    ).format(values) as string;

  it.each([
    ["the API's own wait, ten seconds before the road would have closed it", 290, 300],
    ["the road's own close, a little after its limit", 303, 300],
  ])("is true of %s: it names how long there was no answer and what the road allows, and never says the call was closed after a time other than the road's", (_name, elapsedSeconds, pathLimitSeconds) => {
    for (const [messages, locale] of [[sv, "sv"], [en, "en"]] as const) {
      const sentence = say(messages, locale, { elapsedSeconds, pathLimitSeconds });
      expect(sentence).toContain(String(elapsedSeconds));
      expect(sentence).toContain(String(pathLimitSeconds));
      expect(sentence).not.toMatch(/stängdes efter|was closed after/);
    }
  });
});

describe("a schedule to start from that cannot be one (Ett schema som start, M9)", () => {
  it("says the two refusals of the click by their code alone", () => {
    expect(runEnding("START_NO_PREVIOUS_YEAR", null)).toEqual({ key: "START_NO_PREVIOUS_YEAR" });
    expect(runEnding("START_VERSION_NOT_FOUND", {})).toEqual({ key: "START_VERSION_NOT_FOUND" });
  });

  it("says a schedule with no lesson at all as 'nothing yet', with or without the figures", () => {
    expect(runEnding("START_NOTHING_TO_START_FROM", { source: "CURRENT", offered: 0 })).toEqual({ key: "START_NOTHING_EMPTY" });
    expect(runEnding("START_NOTHING_TO_START_FROM", null)).toEqual({ key: "START_NOTHING_EMPTY" });
    expect(runEnding("START_NOTHING_TO_START_FROM", { offered: "many" })).toEqual({ key: "START_NOTHING_EMPTY" });
  });

  it("says last year's classes when every one of the lessons belonged to a class with no successor", () => {
    expect(runEnding("START_NOTHING_TO_START_FROM", { source: "PREVIOUS_YEAR", offered: 60, noSuccessor: 60 })).toEqual({
      key: "START_NOTHING_NO_SUCCESSOR",
    });
  });

  it("says the number of lessons that match no post otherwise, and never claims a successor as the cause when it was only some", () => {
    expect(runEnding("START_NOTHING_TO_START_FROM", { source: "PREVIOUS_YEAR", offered: 60, noSuccessor: 40, noPost: 20 })).toEqual({
      key: "START_NOTHING_USABLE",
      values: { offered: 60 },
    });
    expect(runEnding("START_NOTHING_TO_START_FROM", { source: "VERSION", offered: 12, noPost: 12 })).toEqual({
      key: "START_NOTHING_USABLE",
      values: { offered: 12 },
    });
  });

  it.each(["START_NO_PREVIOUS_YEAR", "START_VERSION_NOT_FOUND", "START_NOTHING_EMPTY", "START_NOTHING_NO_SUCCESSOR", "START_NOTHING_USABLE"])(
    "has a sentence for %s in both languages, and the figure it says fills",
    (key) => {
      for (const [messages, locale] of [[sv, "sv"], [en, "en"]] as const) {
        const text = (messages as { scheduleCandidates: { jobErrors: Record<string, string> } }).scheduleCandidates.jobErrors[key];
        expect(text, `${locale} ${key}`).toBeTruthy();
        const said = new IntlMessageFormat(text!, locale).format({ offered: 12 }) as string;
        expect(said).not.toMatch(/[{}]/);
        if (key === "START_NOTHING_USABLE") expect(said).toContain("12");
      }
    },
  );

  // E9: every run ends with a code (src/optimization/run-failure.ts), and the page says each as a sentence of its own, in both languages.
  const RUN_FAILURES = [
    "ENGINE_ANSWER_KEPT",
    "ENGINE_UNAVAILABLE",
    "GENERATE_REFUSED",
    "GENERATE_SERVICE_ERROR",
    "DATABASE_BUSY",
    "DATABASE_CONNECTION_LOST",
    "GENERATE_WRITE_CONFLICT",
    "GENERATE_LOCK_TIMEOUT",
    "TRANSACTION_TIMED_OUT",
    "GENERATE_DATABASE_ERROR",
    "GENERATE_FAILED_UNEXPECTED",
    "GENERATE_END_NOT_RECORDED",
  ] as const;

  it.each(RUN_FAILURES)("says %s by a sentence of its own, with no figure that is not there", (code) => {
    expect(runEnding(code, null)).toEqual({ key: code });
    expect(runEnding(code, { cause: "GENERATE_WRITE_CONFLICT" })).toEqual({ key: code });
    for (const [messages, locale] of [[sv, "sv"], [en, "en"]] as const) {
      const text = (messages as { scheduleCandidates: { jobErrors: Record<string, string> } }).scheduleCandidates.jobErrors[code];
      expect(text, `${locale} ${code}`).toBeTruthy();
      expect(new IntlMessageFormat(text!, locale).format({}) as string).not.toMatch(/[{}]/);
    }
  });

  // g736b F1: a failure after the engine's answer is stored as this code, and every other sentence of a failure says that nothing was written, which is false of it. The sentence is pinned in
  // both languages: that the run finished, and where what it wrote is. A sentence that said "nothing was written" would pass every test above it.
  it("says of GENERATE_END_NOT_RECORDED that the run finished and where to look, and never that nothing was written", () => {
    const jobErrors = (messages: unknown) => (messages as { scheduleCandidates: { jobErrors: Record<string, string> } }).scheduleCandidates.jobErrors;
    const nothingWritten = /ingenting skrevs|inget schema sparades|inget sparades|oförändrat|nothing was written|no (timetable|schedule) was saved|unchanged/i;
    expect(jobErrors(sv).GENERATE_END_NOT_RECORDED).toMatch(/blev klar/);
    expect(jobErrors(sv).GENERATE_END_NOT_RECORDED).toMatch(/grundschemat/);
    expect(jobErrors(en).GENERATE_END_NOT_RECORDED).toMatch(/had finished/);
    expect(jobErrors(en).GENERATE_END_NOT_RECORDED).toMatch(/base timetable/);
    expect(jobErrors(sv).GENERATE_END_NOT_RECORDED).not.toMatch(nothingWritten);
    expect(jobErrors(en).GENERATE_END_NOT_RECORDED).not.toMatch(nothingWritten);
  });

  // g705 R8: a run that was given up may have written the week before its process went (the answer was gone or the sweep took it), so its sentence sends the reader to the grundschema first.
  it.each(["ENGINE_RUN_ABANDONED", "ENGINE_RUN_ABANDONED_AFTER"])("says of %s that the base timetable is to be looked at before the run is run again, in both languages", (key) => {
    const jobErrors = (messages: unknown) => (messages as { scheduleCandidates: { jobErrors: Record<string, string> } }).scheduleCandidates.jobErrors;
    expect(jobErrors(sv)[key]).toMatch(/Titta i grundschemat om något hann skrivas/);
    expect(jobErrors(en)[key]).toMatch(/Look at the base timetable to see whether anything was written/);
  });

  it("says the database's net, a run with no code that became FAILED, as the last resort", () => {
    expect(runEnding("RUN_FAILED_UNCLASSIFIED", null)).toEqual({ key: "GENERATE_FAILED_UNEXPECTED" });
    // A year that is gone while the run writes (K2): the gateway's own code, said as a refused run and not as the English it was stored with.
    expect(runEnding("ACADEMIC_YEAR_NOT_FOUND", null)).toEqual({ key: "GENERATE_REFUSED" });
  });

  it.each(["KEPT_ANSWER_GONE", "KEPT_ANSWER_STALE", "KEPT_ANSWER_STALE_PARTS"])("has a sentence for the refusal %s of writing a kept answer in both languages", (key) => {
    for (const [messages, locale] of [[sv, "sv"], [en, "en"]] as const) {
      const text = (messages as { scheduleCandidates: { jobErrors: Record<string, string> } }).scheduleCandidates.jobErrors[key];
      expect(text, `${locale} ${key}`).toBeTruthy();
      expect(new IntlMessageFormat(text!, locale).format({ parts: "kraven" }) as string).not.toMatch(/[{}]/);
    }
  });

  it("says that the school had not answered the question in Direkt, of a stored run and of a kept answer that waits for it (g502 L-7)", () => {
    expect(runEnding("DIRECT_REACH_UNANSWERED", null, true)).toEqual({ key: "DIRECT_REACH_UNANSWERED" });
    // At the click the page asks the question; a refusal that still reaches the toast is said by the registry's sentence.
    expect(runEnding("DIRECT_REACH_UNANSWERED", null)).toBeNull();
    expect(runEnding("ENGINE_ANSWER_KEPT", { cause: "DIRECT_REACH_UNANSWERED" }, true)).toEqual({ key: "ENGINE_ANSWER_KEPT_REACH" });
    expect(runEnding("ENGINE_ANSWER_KEPT", { cause: "GENERATE_WRITE_CONFLICT" }, true)).toEqual({ key: "ENGINE_ANSWER_KEPT" });
    for (const [messages, locale] of [[sv, "sv"], [en, "en"]] as const) {
      const jobErrors = (messages as { scheduleCandidates: { jobErrors: Record<string, string> } }).scheduleCandidates.jobErrors;
      for (const key of ["DIRECT_REACH_UNANSWERED", "ENGINE_ANSWER_KEPT_REACH"]) expect(jobErrors[key], `${locale} ${key}`).toBeTruthy();
    }
  });
});
