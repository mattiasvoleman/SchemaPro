"use client";

import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Notice } from "@/components/ui/notice";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Download } from "lucide-react";
import { engineMessage, type MessageLookup } from "@/lib/engine-message";
import {
  downloadTemplate,
  mapClassRows,
  mapGuardianRows,
  mapMembershipRows,
  mapRequirementRows,
  mapRoomRows,
  mapRoomTypeRows,
  mapSubjectRows,
  mapStudentRows,
  mapTeacherDutyRows,
  mapTeacherQualificationRows,
  mapTeacherRows,
  fileProblems,
  guardianDetailsThatDiffer,
  namesWithQuestionMarks,
  type ImportKind,
  type ParsedCsv,
  type RowError,
  statesAnyPost,
} from "@/lib/csv";
import {
  IMPORT_NEEDS_YEAR,
  IMPORT_UPDATES_ROWS,
  useAcademicYears,
  useImportCsv,
  type ImportReport,
} from "@/lib/queries";
import type { TableSource } from "@/lib/column-source";
import { useImportTemplates } from "@/lib/column-template-queries";
import type { MappingTemplate } from "@/lib/column-mapping";
import { ColumnMappingPanel } from "@/components/import/column-mapping-panel";
import { useTableReading } from "@/components/import/use-table-reading";
import { PasteTable } from "@/components/import/paste-table";
import { nextYearOf } from "@/lib/year-scope";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiErrorText } from "@/lib/api-error-text";

// Its own chunk: only a pupil file in a school with a following läsår reads the register.
const StudentPlacementReview = lazy(() => import("@/components/import/student-placement-review"));

/** Parsed CSV -> typed rows + row-numbered errors, per import kind. */
const MAPPERS: Record<
  ImportKind,
  (parsed: ParsedCsv) => {
    rows: Array<Record<string, unknown>>;
    errors: RowError[];
    /** The file row of each posted row, sent so the gateway's report names it too. */
    rowNumbers: number[];
    /**
     * Which columns the file had. Only a kind that UPDATES needs it — for the
     * six create-only kinds an absent column cannot overwrite anything, so
     * they do not report one.
     */
    columns?: string[];
  }
> = {
  students: mapStudentRows,
  guardians: mapGuardianRows,
  teachers: mapTeacherRows,
  classes: mapClassRows,
  teachingGroups: mapMembershipRows,
  roomTypes: mapRoomTypeRows,
  rooms: mapRoomRows,
  subjects: mapSubjectRows,
  requirements: mapRequirementRows,
  teacherQualifications: mapTeacherQualificationRows,
  teacherDuties: mapTeacherDutyRows,
};

const PREVIEW_ROWS = 5;

/**
 * The detail the gateway answers a body its ValidationPipe refuses with
 * (src/common/filters/http-exception.filter.ts): English, and with no row in
 * it, since the fields it names sit in a list this client does not read. The
 * mappers in lib/csv.ts ask the DTOs' own questions first so a file should
 * never get here; if one does, the reader is told in their language that
 * nothing was imported, rather than shown a sentence written for a log.
 */
const REFUSED_BODY = "One or more fields failed validation.";

/**
 * The warning code the students import gives a pupil it created without a
 * class (ImportService.importStudents): counted in a sentence of its own,
 * not listed as a tjänstefördelning warning.
 */
const WITHOUT_CLASS = "IMPORT_STUDENT_WITHOUT_CLASS";
/** The same for a pupil created with no address (Personer utan e-postadress): counted in a sentence of its own. */
const WITHOUT_ADDRESS = "IMPORT_STUDENT_WITHOUT_ADDRESS";

const NO_TEMPLATES: MappingTemplate[] = [];

interface FilePreview {
  fileName: string;
  headers: string[];
  /** First rows of the raw parse, for the preview table. */
  previewRows: string[][];
  /** Typed rows ready to POST (invalid rows already excluded). */
  rows: Array<Record<string, unknown>>;
  errors: RowError[];
  rowNumbers: number[];
  /** The file's own column set, where the mapper reports one. */
  columns?: string[];
  /** The code page a file that was not UTF-8 was read in, said above the preview. */
  legacyEncoding: string | null;
  /** Pupils of a students file with an empty klass cell, who are created without a class. */
  withoutClass: number;
  /** Pupils of a students file with an empty epost cell, who are created with no address and so no login. */
  withoutAddress: number;
  /** What the school may want to look at before importing, by row; none of it stops the import. */
  warnings: FileWarning[];
}

type FileWarning =
  | { kind: "questionMarkInName"; row: number; name: string }
  | { kind: "guardianDetailsDiffer"; row: number; first: number; email: string };

export interface CsvImportDialogProps {
  /** Which import kinds this page offers (first one is preselected). */
  kinds: ImportKind[];
  /**
   * The läsår to import into, for a page that lets one be picked.
   *
   * The dialog used to always resolve this itself, to whichever year carries
   * `isActive`. That is right for a page with no year picker, and wrong for the
   * timplan, which has one: an admin planning next autumn selects 2027/2028,
   * sees that year's matrix, exports that year's file — and the import put it
   * into 2026/2027, because that is the year still flagged active. Nothing on
   * screen named a year, so there was nothing to notice.
   *
   * Omitted, the old behaviour stands, which is what the five year-less call
   * sites want. Given, it wins outright rather than being a fallback: a page
   * that knows which year it is showing is never the less reliable source.
   */
  academicYearId?: string | null;
  /**
   * Whether the profile takes decisions (rektor, a full administrator). A teacher file that states a tjänst writes posts, which are theirs alone and are refused whole
   * for anybody else (import.service.ts importTeachers), so the dialog says it and does not offer the import. Omitted is true.
   */
  mayWritePosts?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * A table the page already holds, pasted or chosen there (the schedule exchange's card for a Tjänstefördelning): read as soon as
   * the dialog opens, as if it had been chosen here, and the columns pointed out in the dialog like any other.
   */
  source?: TableSource | null;
}

/**
 * One-dialog import flow: pick a kind, download the matching template, choose
 * a CSV file, review the parse (first rows + mapping errors), import, and read
 * the created/skipped/errors report. Parsing happens entirely in the browser
 * (web/lib/csv.ts); the API receives typed rows.
 *
 * A kind that OVERWRITES rather than skips (IMPORT_UPDATES_ROWS — the timplan,
 * so far) says so in both halves of the flow, and the `updated` counter it
 * answers with joins the summary. Both are driven off the data rather than off
 * the kind name, so the six create-only kinds render byte for byte what they
 * rendered before.
 */
export function CsvImportDialog({
  kinds,
  academicYearId,
  open,
  onOpenChange,
  source = null,
  mayWritePosts = true,
}: CsvImportDialogProps) {
  const t = useTranslations("csvImport");
  const tMap = useTranslations("columnMapping");
  const tCommon = useTranslations("common");
  const tEngine = useTranslations("engineMessages") as unknown as MessageLookup;
  const { data: years } = useAcademicYears();
  const activeYear = years?.find((year) => year.isActive) ?? null;
  const followingYear = nextYearOf(years, activeYear?.id ?? null);
  // A pupil file may go into the following year, for next year's intake, from a page that has no year picker of its own.
  const [intoFollowing, setIntoFollowing] = useState(false);
  const importCsv = useImportCsv();

  const [kind, setKind] = useState<ImportKind>(kinds[0]);
  const offersFollowing = kind === "students" && (academicYearId === undefined || academicYearId === null) && followingYear !== undefined;
  const targetYear =
    academicYearId !== undefined && academicYearId !== null
      ? (years?.find((year) => year.id === academicYearId) ?? null)
      : offersFollowing && intoFollowing
        ? followingYear
        : activeYear;
  const { reading, mapping, setMapping, load: readInto, clear } = useTableReading((problem) => tMap(problem));
  const [pasted, setPasted] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  // Remounting the input is the reliable way to clear a picked file.
  const [fileInputKey, setFileInputKey] = useState(0);
  const templates = useImportTemplates(open ? kind : null);

  const reset = () => {
    clear();
    setReport(null);
    setPasted("");
    setIntoFollowing(false);
    setFileInputKey((key) => key + 1);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const changeKind = (value: string) => {
    setKind(value as ImportKind);
    // A table belongs to the kind it was mapped with — start over.
    reset();
  };

  /** Reads a file or a paste into a table; the panel below then asks which column is which field. */
  const load = (from: TableSource, name: string) => {
    setReport(null);
    return readInto(from, name);
  };

  const onFileChosen = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void load({ file }, file.name);
  };

  // The page's own table is read when the dialog opens, and again for another kind or another table.
  useEffect(() => {
    if (open && source !== null) void load(source, "file" in source ? source.file.name : tMap("pasted"));
    // `load` and `tMap` are new functions every render; a new language or render is no new table.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, source, kind]);

  // What the importer's own mapper makes of the mapped table, which is what the preview shows and the import sends.
  const preview = useMemo<FilePreview | null>(() => {
    if (reading === null) return null;
    if (reading.state === "problem") {
      return { fileName: reading.name, headers: [], previewRows: [], rows: [], errors: [{ row: 0, message: reading.problem }], rowNumbers: [], legacyEncoding: null, withoutClass: 0, withoutAddress: 0, warnings: [] };
    }
    if (mapping === null) return null;
    const { applied } = mapping;
    const mapped = MAPPERS[kind](applied.parsed);
    const warnings: FileWarning[] = [];
    // A name Excel wrote a "?" in, which only a file that is not UTF-8 can hold.
    if (reading.encoding !== null) {
      for (const found of namesWithQuestionMarks(mapped.rows, mapped.rowNumbers)) {
        warnings.push({ kind: "questionMarkInName", ...found });
      }
    }
    if (kind === "guardians") {
      for (const found of guardianDetailsThatDiffer(
        mapped.rows as Parameters<typeof guardianDetailsThatDiffer>[0],
        mapped.rowNumbers,
      )) {
        warnings.push({ kind: "guardianDetailsDiffer", ...found });
      }
    }
    warnings.sort((a, b) => a.row - b.row);
    return {
      fileName: reading.name,
      headers: applied.headers,
      previewRows: applied.rows.slice(0, PREVIEW_ROWS),
      rows: mapped.rows,
      // What the file itself says is wrong comes first: until it is fixed, the rows below it are not what the school wrote. A
      // mapping that cannot be applied is told by the panel, with the columns to choose, and not a second time here.
      errors: applied.problems.length > 0 ? [] : [...fileProblems(applied.parsed), ...mapped.errors],
      rowNumbers: mapped.rowNumbers,
      ...(mapped.columns ? { columns: mapped.columns } : {}),
      legacyEncoding: reading.encoding,
      withoutClass: kind === "students" ? mapped.rows.filter((row) => row.className === null).length : 0,
      withoutAddress: kind === "students" ? mapped.rows.filter((row) => row.email === null).length : 0,
      warnings,
    };
  }, [reading, mapping, kind]);
  // A row held back by the mapping (a personnummer in a column that is read) stops the import like any other row error.
  const mappingHolds = mapping !== null && !mapping.applied.ok;

  const missingYear = IMPORT_NEEDS_YEAR[kind] && targetYear === null;
  const postsRefused = !mayWritePosts && kind === "teachers" && preview !== null && statesAnyPost(preview.rows);
  const createdWithoutClass = (report?.warnings ?? []).filter((warning) => warning.code === WITHOUT_CLASS).length;
  const createdWithoutAddress = (report?.warnings ?? []).filter((warning) => warning.code === WITHOUT_ADDRESS).length;
  const staffingWarnings = (report?.warnings ?? []).filter((warning) => warning.code !== WITHOUT_CLASS && warning.code !== WITHOUT_ADDRESS);

  /**
   * The sentence an admin has to read before they draw the wrong conclusion
   * from a partial file.
   *
   * An import that updates looks, from the outside, like the file replacing
   * what was there — so an admin who uploads a spreadsheet holding only
   * årskurs 7 can reasonably read the result as "the rest is gone". Nothing
   * was removed, and there is no undo to reach for either way; saying it in
   * the code comment where the decision was made helps nobody standing in
   * front of the dialog.
   *
   * Rendered before the file is chosen AND on the report, because the two are
   * different worries: beforehand it is "what will this do to what I already
   * entered", afterwards it is "did the rows I left out just disappear".
   */
  const overwriteNotice = IMPORT_UPDATES_ROWS[kind] ? (
    // foreground on muted: 17.00:1 light, 13.19:1 dark — AAA both ways. The
    // fill is what marks the box off; a border-token outline here would be a
    // 1.15:1 line doing work the fill already does.
    <p className="rounded-md bg-muted px-3 py-2 text-sm text-foreground">
      {t("updatesNotDeletes")}
    </p>
  ) : null;

  const submit = async () => {
    if (!preview) return;
    try {
      const result = await importCsv.mutateAsync({
        kind,
        ...(targetYear !== null ? { academicYearId: targetYear.id } : {}),
        ...(preview.columns ? { columns: preview.columns } : {}),
        rows: preview.rows,
        rowNumbers: preview.rowNumbers,
      });
      setReport(result);
    } catch (error) {
      const message = apiErrorText(error, tCommon);
      toast.error(message === REFUSED_BODY ? t("rejectedByServer") : message);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
        </DialogHeader>

        {report ? (
          <>
            <div className="space-y-3">
              {/*
                Two whole sentences rather than one with a clause appended when
                the counter happens to be there: `updated` is absent for every
                create-only kind, and a translator needs to see the sentence
                they are translating rather than a fragment that may or may not
                be glued on. `=== undefined`, not falsiness — a real zero
                updated rows is still an import that could have overwritten and
                must say so.
              */}
              <p className="text-sm font-medium">
                {report.linked !== undefined
                  ? t("resultSummaryGuardians", {
                      created: report.created,
                      linked: report.linked,
                      skipped: report.skipped,
                    })
                  : report.updated === undefined
                    ? t("resultSummary", {
                        created: report.created,
                        skipped: report.skipped,
                      })
                    : t("resultSummaryUpdated", {
                        created: report.created,
                        updated: report.updated,
                        skipped: report.skipped,
                      })}
              </p>
              {overwriteNotice}
              {report.errors.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium text-destructive">{t("rowErrors")}</p>
                  <p className="text-sm text-muted-foreground">{t("rowNumbering")}</p>
                  <ul className="max-h-48 space-y-1 overflow-y-auto text-sm text-destructive">
                    {report.errors.map((error, index) => (
                      <li key={`${error.row}-${index}`}>
                        {t("rowError", {
                          row: error.row,
                          // A later batch refused whole lands here (importCsvInBatches).
                          message:
                            error.failure !== undefined
                              ? apiErrorText(error.failure, tCommon)
                              : error.message === REFUSED_BODY
                                ? t("rejectedByServer")
                                : error.message,
                        })}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {/*
                Rows that WERE saved, and that the school's tjänstefördelning
                policy warns about — an obehörig lärare, a mål passed. Apart
                from the errors and not in red: nothing here failed, and a
                list that looks like one would send the admin to fix a file
                that landed. A refused row is in the errors above instead.
              */}
              {createdWithoutAddress > 0 ? (
                <p className="text-sm text-foreground">{t("createdWithoutAddress", { count: createdWithoutAddress })}</p>
              ) : null}
              {createdWithoutClass > 0 ? (
                <p className="text-sm text-foreground">
                  {t("createdWithoutClass", { count: createdWithoutClass })}
                </p>
              ) : null}
              {staffingWarnings.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium">{t("rowWarnings")}</p>
                  <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
                    {staffingWarnings.map((warning, index) => (
                      <li key={`${warning.row}-${index}`}>
                        {t("rowError", {
                          row: warning.row,
                          // The catalogue's sentence in the reader's language;
                          // the gateway's Swedish when the web lacks the code.
                          message: engineMessage(tEngine, warning),
                        })}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
            <DialogFooter>

              <Button onClick={() => handleOpenChange(false)}>{tCommon("close")}</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            {/* min-w-0: the dialog is a grid, and the column table inside would otherwise widen it past a phone's edge (it scrolls in its own box). */}
            <div className="min-w-0 space-y-4">
              <div className="space-y-2">
                <Label>{t("kindLabel")}</Label>
                <div className="flex items-center gap-2">
                  <Select value={kind} onValueChange={changeKind}>
                    <SelectTrigger aria-label={t("kindLabel")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {kinds.map((entry) => (
                        <SelectItem key={entry} value={entry}>
                          {t(`kinds.${entry}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="outline"
                    className="shrink-0"
                    onClick={() => downloadTemplate(kind)}
                  >
                    <Download />
                    {t("downloadTemplate")}
                  </Button>
                </div>
              </div>

              {/* Above the file picker, so it is read before a file is picked
                  and not discovered afterwards. */}
              {overwriteNotice}
              {kind === "guardians" ? (
                <div className="space-y-2 rounded-md bg-muted px-3 py-2 text-sm text-foreground">
                  <p>{t("guardiansNotice")}</p>
                  {/* The school does not store which pupils have a protected identity, so the file cannot leave them out. */}
                  <p>{t("protectedNotice")}</p>
                </div>
              ) : null}

              {offersFollowing && activeYear !== null ? (
                <div className="space-y-2">
                  <Label>{t("yearLabel")}</Label>
                  <Select value={intoFollowing ? followingYear.id : activeYear.id} onValueChange={(value) => setIntoFollowing(value === followingYear.id)}>
                    <SelectTrigger aria-label={t("yearLabel")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={activeYear.id}>{activeYear.name}</SelectItem>
                      <SelectItem value={followingYear.id}>{followingYear.name}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : null}

              <div className="space-y-2">
                <Label htmlFor="csv-import-file">{t("chooseFile")}</Label>
                <Input
                  key={fileInputKey}
                  id="csv-import-file"
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv"
                  onChange={onFileChosen}
                />
              </div>

              <div className="space-y-2">
                <PasteTable id="csv-import-paste" label={t("pasteLabel")} hint={t("pasteHint")} value={pasted} onChange={setPasted} />
                <Button variant="outline" disabled={pasted.trim() === ""} onClick={() => void load({ text: pasted }, tMap("pasted"))}>
                  {t("pasteRead")}
                </Button>
              </div>

              {missingYear ? (
                <p className="text-sm text-destructive">{t("noActiveYear")}</p>
              ) : targetYear && IMPORT_NEEDS_YEAR[kind] ? (
                /*
                  The year the rows will land in, named on the way in.
                  An import that writes into a year is a big enough thing to
                  say out loud, and this is the only place in the flow a year
                  appears at all — the report afterwards counts rows, not years.
                */
                <p className="text-sm text-muted-foreground">
                  {t("importingIntoYear", { year: targetYear.name })}
                </p>
              ) : null}

              {reading?.state === "table" ? (
                <ColumnMappingPanel
                  key={reading.serial}
                  kind={kind}
                  table={reading.table}
                  templates={templates.data ?? NO_TEMPLATES}
                  onChange={setMapping}
                  compact
                />
              ) : null}

              {preview ? (
                <div className="space-y-3">
                  {preview.errors.length > 0 ? (
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-destructive">
                        {t("mappingErrors")}
                      </p>
                      <p className="text-sm text-muted-foreground">{t("rowNumbering")}</p>
                      <ul className="max-h-40 space-y-1 overflow-y-auto text-sm text-destructive">
                        {preview.errors.map((error, index) => (
                          <li key={`${error.row}-${index}`}>{error.message}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {preview.legacyEncoding ? (
                    <p className="text-sm text-muted-foreground">
                      {t("readAs", { encoding: preview.legacyEncoding })}
                    </p>
                  ) : null}
                  {preview.withoutClass > 0 ? (
                    <p className="text-sm text-foreground">
                      {t("withoutClass", { count: preview.withoutClass })}
                    </p>
                  ) : null}
                  {preview.withoutAddress > 0 ? (
                    <p className="text-sm text-foreground">{t("withoutAddress", { count: preview.withoutAddress })}</p>
                  ) : null}
                  {preview.warnings.length > 0 ? (
                    <div className="space-y-1">
                      <p className="text-sm font-medium">{t("fileWarnings")}</p>
                      <p className="text-sm text-muted-foreground">{t("rowNumbering")}</p>
                      <ul className="max-h-40 space-y-1 overflow-y-auto text-sm text-foreground">
                        {preview.warnings.map((warning, index) => (
                          <li key={`${warning.kind}-${warning.row}-${index}`}>
                            {warning.kind === "questionMarkInName"
                              ? t("questionMarkInName", { row: warning.row, name: warning.name })
                              : t("guardianDetailsDiffer", {
                                  row: warning.row,
                                  first: warning.first,
                                  email: warning.email,
                                })}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {preview.previewRows.length > 0 ? (
                    <div className="max-h-56 overflow-auto rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            {preview.headers.map((header, index) => (
                              <TableHead key={index}>{header}</TableHead>
                            ))}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {preview.previewRows.map((row, rowIndex) => (
                            <TableRow key={rowIndex}>
                              {row.map((value, columnIndex) => (
                                <TableCell key={columnIndex}>{value}</TableCell>
                              ))}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  ) : null}
                  {offersFollowing && targetYear !== null && activeYear !== null && preview.rows.length > 0 && preview.errors.length === 0 ? (
                    <Suspense fallback={null}>
                      <StudentPlacementReview
                        rows={preview.rows as unknown as Parameters<typeof StudentPlacementReview>[0]["rows"]}
                        rowNumbers={preview.rowNumbers}
                        yearName={targetYear.name}
                        intoFollowing={intoFollowing}
                        otherYear={intoFollowing ? activeYear : followingYear}
                      />
                    </Suspense>
                  ) : null}
                  <p className="text-sm text-muted-foreground">
                    {t("rowsReady", { count: preview.rows.length })}
                  </p>
                </div>
              ) : null}
            </div>

            {postsRefused ? (
              <Notice tone="warning" role="status">
                <p>{t("postsNeedDecider")}</p>
              </Notice>
            ) : null}

            <DialogFooter>
              <Button variant="outline" onClick={() => handleOpenChange(false)}>
                {tCommon("cancel")}
              </Button>
              <Button
                onClick={() => void submit()}
                disabled={
                  preview === null ||
                  preview.rows.length === 0 ||
                  preview.errors.length > 0 ||
                  mappingHolds ||
                  missingYear ||
                  postsRefused ||
                  importCsv.isPending
                }
              >
                {importCsv.isPending ? t("importing") : t("import")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
