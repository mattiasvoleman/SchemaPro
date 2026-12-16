/*
 * What web/lib/fill-rounds.ts takes of web/lib/board-tray.ts, for the bench's typecheck only (tsconfig.json maps "@/lib/board-tray" here): the part of a brick that the rounds read.
 * The real module reaches the web's own dependencies (the API client, the query library), which the API job's install has not got, so the bench is checked against this and runs
 * against the real one. The fields are those of web/lib/board-tray.ts's `TrayBrick` that fill-rounds.ts reads; the web's own typecheck holds that file to the real type.
 */
export interface TrayBrick {
  studentGroupId: string;
  blockId: string | null;
  card?: number;
}
